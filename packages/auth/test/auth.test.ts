import { describe, expect, test } from 'bun:test';
import {
  AuthError,
  DEFAULT_REDIRECT_URI,
  DEFAULT_RID_BASE_URL,
  RidAuthClient,
  createMemoryKeychainStore,
  createOsKeychainStore,
  createPkceChallenge,
  parseMwDxCallback,
  type CallbackParams,
  type FetchLike,
  type KeychainStore,
  type RsaJwk,
} from '../src/auth';

const CLIENT_ID = 'mw-dx-test';
const ISSUER = DEFAULT_RID_BASE_URL;
const AUDIENCE = CLIENT_ID;

function encodeBase64Url(value: string | Uint8Array): string {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createRsaKeyPair(): Promise<{ privateKey: CryptoKey; jwk: RsaJwk }> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const exported = await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey;
  if (!exported.n || !exported.e) throw new Error('RSA JWK export failed');
  return {
    privateKey: pair.privateKey,
    jwk: { kty: 'RSA', n: exported.n, e: exported.e, kid: 'test-key', alg: 'RS256', use: 'sig' },
  };
}

async function createIdToken(
  privateKey: CryptoKey,
  overrides: { aud?: string; exp?: number; nbf?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-key' }));
  const payload = encodeBase64Url(JSON.stringify({
    sub: 'rid-user-1',
    iss: ISSUER,
    aud: overrides.aud ?? AUDIENCE,
    exp: overrides.exp ?? now + 3600,
    nbf: overrides.nbf ?? now - 60,
  }));
  const signatureBytes = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${encodeBase64Url(new Uint8Array(signatureBytes))}`;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface HarnessOptions {
  keychain?: KeychainStore;
  jwk?: RsaJwk;
  tokenResponse?: (params: URLSearchParams, privateKey: CryptoKey) => Record<string, unknown> | Promise<Record<string, unknown>>;
  tokenStatus?: number;
  onFetch?: (url: string, init?: RequestInit) => void;
}

async function createHarness(options: HarnessOptions = {}) {
  const { privateKey, jwk } = await createRsaKeyPair();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    options.onFetch?.(url, init);
    if (url.includes('jwks.json')) return jsonResponse({ keys: [options.jwk ?? jwk] });
    const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const idToken = await createIdToken(privateKey);
    const payload = await options.tokenResponse?.(params, privateKey) ?? {
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      id_token: idToken,
      token_type: 'Bearer',
      expires_in: 3600,
    };
    return jsonResponse(payload, options.tokenStatus ?? 200);
  };
  const keychain = options.keychain ?? createMemoryKeychainStore();
  const client = new RidAuthClient({
    clientId: CLIENT_ID,
    keychain,
    fetch: fetchImpl,
  });
  return { client, keychain, calls, privateKey, jwk };
}

function callback(code: string, state: string): CallbackParams {
  return parseMwDxCallback(`${DEFAULT_REDIRECT_URI}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
}

describe('sovereign RID authentication', () => {
  test('PKCE uses S256 and authorization URL stays on mw-dx://callback and loopback RID', async () => {
    const { client } = await createHarness();
    const request = await client.createAuthorizationRequest({ state: 'test-state', verifier: 'a'.repeat(43) });
    const expected = await createPkceChallenge('a'.repeat(43));
    const url = new URL(request.authorizationUrl);
    expect(url.origin).toBe(DEFAULT_RID_BASE_URL);
    expect(url.pathname).toBe('/oauth/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe(DEFAULT_REDIRECT_URI);
    expect(url.searchParams.get('state')).toBe('test-state');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(expected.challenge);
    expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
  });

  test('rejects remote RID endpoints unless explicitly allowed', () => {
    expect(() => new RidAuthClient({
      clientId: CLIENT_ID,
      keychain: createMemoryKeychainStore(),
      baseUrl: 'https://rid.example.com',
    })).toThrow(expect.objectContaining<Partial<AuthError>>({ code: 'remote_endpoint_rejected' }));
  });

  test('rejects non-mw-dx callbacks', () => {
    expect(() => parseMwDxCallback('https://evil.example/callback?code=x&state=y'))
      .toThrow(expect.objectContaining<Partial<AuthError>>({ code: 'invalid_callback' }));
  });

  test('callback rejects state mismatch and missing code', async () => {
    const { client } = await createHarness();
    const pending = { state: 'expected-state', verifier: 'a'.repeat(43) };
    await expect(client.handleCallback(callback('code-1', 'wrong-state'), pending))
      .rejects.toMatchObject({ code: 'state_mismatch' });
    await expect(client.handleCallback(parseMwDxCallback(`${DEFAULT_REDIRECT_URI}?state=expected-state`), pending))
      .rejects.toMatchObject({ code: 'invalid_callback' });
  });

  test('exchanges code, verifies JWT through JWKS, and persists session in keychain', async () => {
    const { client, keychain, calls } = await createHarness();
    const pending = { state: 'callback-state', verifier: 'a'.repeat(43) };
    const session = await client.handleCallback(callback('code-1', pending.state), pending);
    expect(session.accessToken).toBe('access-token-1');
    expect(session.refreshToken).toBe('refresh-token-1');
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringMatching(/\/oauth\/token$/),
      expect.stringMatching(/\/\.well-known\/jwks\.json$/),
    ]);
    expect(await keychain.get('session')).toContain('"accessToken":"access-token-1"');
    expect(await client.getStoredSession()).toMatchObject({ accessToken: 'access-token-1' });
  });

  test('fails closed on wrong audience, expired id_token, and bad signature', async () => {
    const { privateKey } = await createRsaKeyPair();
    const { client: expiredClient } = await createHarness({
      tokenResponse: async (_params, signingKey) => ({
        access_token: 'x',
        id_token: await createIdToken(signingKey, { exp: Math.floor(Date.now() / 1000) - 10 }),
      }),
    });
    await expect(expiredClient.handleCallback(
      callback('code-1', 'state-1'),
      { state: 'state-1', verifier: 'a'.repeat(43) },
    )).rejects.toMatchObject({ code: 'jwks_verification_failed' });

    const { privateKey: wrongAudienceKey } = await createRsaKeyPair();
    const { client: wrongAudienceClient } = await createHarness({
      tokenResponse: async () => ({
        access_token: 'x',
        id_token: await createIdToken(wrongAudienceKey, { aud: 'other' }),
      }),
    });
    await expect(wrongAudienceClient.handleCallback(
      callback('code-1', 'state-audience'),
      { state: 'state-audience', verifier: 'a'.repeat(43) },
    )).rejects.toMatchObject({ code: 'jwks_verification_failed' });

    const { client: badSignatureClient } = await createHarness({
      jwk: {
        kty: 'RSA',
        n: 'x',
        e: 'AQAB',
        kid: 'test-key',
        alg: 'RS256',
        use: 'sig',
      },
    });
    await expect(badSignatureClient.handleCallback(
      callback('code-1', 'state-2'),
      { state: 'state-2', verifier: 'a'.repeat(43) },
    )).rejects.toMatchObject({ code: 'jwks_verification_failed' });
  });

  test('refresh rotation replaces old refresh token and serializes concurrent refreshes', async () => {
    const keychain = createMemoryKeychainStore();
    const calls: Array<Record<string, string>> = [];
    const { privateKey, jwk } = await createRsaKeyPair();
    let exchangeCount = 0;
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('jwks.json')) return jsonResponse({ keys: [jwk] });
      const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      calls.push(Object.fromEntries(params.entries()));
      exchangeCount += 1;
      const idToken = await createIdToken(privateKey);
      if (params.get('grant_type') === 'authorization_code') {
        return jsonResponse({ access_token: 'access-1', refresh_token: 'refresh-1', id_token: idToken });
      }
      return jsonResponse({ access_token: 'access-2', refresh_token: 'refresh-2', id_token: idToken });
    };
    const client = new RidAuthClient({ clientId: CLIENT_ID, keychain, fetch: fetchImpl });
    await client.handleCallback(
      callback('code-1', 'state-1'),
      { state: 'state-1', verifier: 'a'.repeat(43) },
    );
    const [refreshedA, refreshedB] = await Promise.all([client.refreshSession(), client.refreshSession()]);
    expect(exchangeCount).toBe(2);
    expect(refreshedA?.refreshToken).toBe('refresh-2');
    expect(refreshedB?.refreshToken).toBe('refresh-2');
    expect(calls[0]?.grant_type).toBe('authorization_code');
    expect(calls[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    expect((await client.getStoredSession())?.refreshToken).toBe('refresh-2');
    await expect(client.refreshSession()).rejects.toMatchObject({ code: 'refresh_failed' });
  });

  test('OS keychain adapter errors become typed keychain errors', async () => {
    const store = createOsKeychainStore({
      async get() { throw new Error('os denied'); },
      async set() { throw new Error('os denied'); },
      async delete() { throw new Error('os denied'); },
    });
    await expect(store.get('session')).rejects.toMatchObject({ code: 'keychain_error' });
    await expect(store.set('session', 'secret')).rejects.toMatchObject({ code: 'keychain_error' });
    await expect(store.delete('session')).rejects.toMatchObject({ code: 'keychain_error' });
  });

  test('abort and timeout map to typed errors', async () => {
    const abortClient = new RidAuthClient({
      clientId: CLIENT_ID,
      keychain: createMemoryKeychainStore(),
      fetch: async () => {
        throw Object.assign(new Error('abort'), { name: 'AbortError' });
      },
    });
    await expect(abortClient.handleCallback(
      callback('code-1', 'state-1'),
      { state: 'state-1', verifier: 'a'.repeat(43) },
    )).rejects.toMatchObject({ code: 'aborted' });

    const timeoutClient = new RidAuthClient({
      clientId: CLIENT_ID,
      keychain: createMemoryKeychainStore(),
      timeoutMs: 1,
      fetch: async (_input, init) => await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')), { once: true });
      }),
    });
    await expect(timeoutClient.handleCallback(
      callback('code-1', 'state-1'),
      { state: 'state-1', verifier: 'a'.repeat(43) },
    )).rejects.toMatchObject({ code: 'timeout' });
  });
});
