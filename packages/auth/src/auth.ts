// Sovereign RID authentication integration.
// No secrets are logged or written by this package; all persistence goes through an injected keychain adapter.

export type AuthErrorCode =
  | 'configuration_error'
  | 'remote_endpoint_rejected'
  | 'invalid_callback'
  | 'state_mismatch'
  | 'token_exchange_failed'
  | 'refresh_failed'
  | 'jwks_verification_failed'
  | 'keychain_error'
  | 'request_failed'
  | 'invalid_response'
  | 'aborted'
  | 'timeout';

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly status?: number;
  override readonly cause?: unknown;

  constructor(
    message: string,
    {
      code = 'request_failed',
      status,
      cause,
    }: { code?: AuthErrorCode; status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause });
    this.name = code === 'aborted' ? 'AbortError' : 'AuthError';
    this.code = code;
    this.status = status;
  }
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface KeychainStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface OsKeychainAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface RidAuthConfig {
  clientId: string;
  keychain: KeychainStore;
  baseUrl?: string;
  allowRemoteEndpoints?: boolean;
  redirectUri?: string;
  issuer?: string;
  audience?: string | string[];
  scope?: string[];
  authorizePath?: string;
  tokenPath?: string;
  jwksPath?: string;
  storageKey?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface PkceChallenge {
  verifier: string;
  challenge: string;
  method: 'S256';
}

export interface AuthorizationRequest {
  authorizationUrl: string;
  state: string;
  verifier: string;
  challenge: string;
  method: 'S256';
  redirectUri: string;
}

export interface AuthorizationRequestOptions {
  state?: string;
  verifier?: string;
  extraParams?: Record<string, string>;
}

export interface PendingAuthorization {
  state: string;
  verifier: string;
  redirectUri?: string;
}

export interface CallbackParams {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  error_description?: string | null;
}

export interface AuthSession {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  tokenType?: string;
  expiresAt?: number;
  scope?: string;
}

export interface VerifiedIdToken {
  sub: string;
  iss: string;
  aud: string | string[];
  exp: number;
  nbf?: number;
  claims: Record<string, unknown>;
}

export const DEFAULT_RID_BASE_URL = 'http://127.0.0.1:4480';
export const DEFAULT_REDIRECT_URI = 'mw-dx://callback';
export const DEFAULT_AUTH_TIMEOUT_MS = 10_000;

const DEFAULT_AUTHORIZE_PATH = '/oauth/authorize';
const DEFAULT_TOKEN_PATH = '/oauth/token';
const DEFAULT_JWKS_PATH = '/.well-known/jwks.json';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && (value as { name?: unknown }).name === 'AbortError');
}

function hasCrypto(): boolean {
  return typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.subtle !== 'undefined';
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new AuthError('Invalid base64url value', { code: 'invalid_response' });
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomToken(byteLength = 32): string {
  if (!hasCrypto()) {
    throw new AuthError('WebCrypto is unavailable', { code: 'configuration_error' });
  }
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) {
    difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return difference === 0;
}

function assertLoopbackSafe(url: string, allowRemoteEndpoints: boolean): void {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AuthError('RID endpoints must use HTTP or HTTPS', { code: 'configuration_error' });
  }
  if (allowRemoteEndpoints) return;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  const loopback = LOOPBACK_HOSTS.has(hostname)
    || hostname === '0.0.0.0'
    || hostname.startsWith('127.')
    || hostname === '::ffff:0.0.0.0';
  if (!loopback) {
    throw new AuthError(`Remote RID endpoint rejected: ${parsed.origin}`, { code: 'remote_endpoint_rejected' });
  }
}

function endpointUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return new URL(path).href;
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  return new URL(path.replace(/^\/+/, ''), base).href;
}

function requireString(value: unknown, field: string, code: AuthErrorCode): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AuthError(`Missing or invalid ${field}`, { code });
  }
  return value;
}

function validateTokenResponse(value: unknown): TokenResponse {
  if (!isRecord(value)) {
    throw new AuthError('Token response must be an object', { code: 'invalid_response' });
  }
  const token: TokenResponse = {
    access_token: requireString(value.access_token, 'access_token', 'invalid_response'),
  };
  if (value.refresh_token !== undefined) token.refresh_token = requireString(value.refresh_token, 'refresh_token', 'invalid_response');
  if (value.id_token !== undefined) token.id_token = requireString(value.id_token, 'id_token', 'invalid_response');
  if (value.token_type !== undefined) token.token_type = requireString(value.token_type, 'token_type', 'invalid_response');
  if (value.scope !== undefined) token.scope = requireString(value.scope, 'scope', 'invalid_response');
  if (value.expires_in !== undefined) {
    if (typeof value.expires_in !== 'number' || !Number.isFinite(value.expires_in) || value.expires_in < 0) {
      throw new AuthError('Invalid expires_in', { code: 'invalid_response' });
    }
    token.expires_in = value.expires_in;
  }
  return token;
}

function validateJwks(value: unknown): RsaJwk[] {
  if (!isRecord(value) || !Array.isArray(value.keys)) {
    throw new AuthError('JWKS response must contain keys', { code: 'jwks_verification_failed' });
  }
  return value.keys.filter((entry): entry is RsaJwk => {
    if (!isRecord(entry)) return false;
    return typeof entry.kty === 'string' && typeof entry.n === 'string' && typeof entry.e === 'string';
  });
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

export interface RsaJwk {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

interface AuthRuntimeConfig {
  clientId: string;
  keychain: KeychainStore;
  baseUrl: string;
  allowRemoteEndpoints: boolean;
  redirectUri: string;
  issuer: string;
  audience: string[];
  scope: string[];
  authorizeUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  storageKey: string;
  timeoutMs: number;
  fetchImpl: FetchLike;
}

/** Wrap a host-provided native OS keychain adapter with typed RID errors. */
export function createOsKeychainStore(adapter: OsKeychainAdapter, namespace = 'mw-dx:rid:'): KeychainStore {
  if (!adapter || typeof adapter.get !== 'function' || typeof adapter.set !== 'function' || typeof adapter.delete !== 'function') {
    throw new AuthError('A complete OS keychain adapter is required', { code: 'configuration_error' });
  }
  const scoped = (key: string): string => `${namespace}${key}`;
  return {
    async get(key: string): Promise<string | null> {
      try {
        return await adapter.get(scoped(key));
      } catch (cause) {
        throw new AuthError('OS keychain read failed', { code: 'keychain_error', cause });
      }
    },
    async set(key: string, value: string): Promise<void> {
      try {
        await adapter.set(scoped(key), value);
      } catch (cause) {
        throw new AuthError('OS keychain write failed', { code: 'keychain_error', cause });
      }
    },
    async delete(key: string): Promise<void> {
      try {
        await adapter.delete(scoped(key));
      } catch (cause) {
        throw new AuthError('OS keychain delete failed', { code: 'keychain_error', cause });
      }
    },
  };
}

/** In-memory keychain adapter for offline tests. It never touches disk. */
export function createMemoryKeychainStore(): KeychainStore {
  const values = new Map<string, string>();
  return {
    async get(key: string): Promise<string | null> {
      return values.get(key) ?? null;
    },
    async set(key: string, value: string): Promise<void> {
      values.set(key, value);
    },
    async delete(key: string): Promise<void> {
      values.delete(key);
    },
  };
}

export async function createPkceChallenge(verifier = randomToken(32)): Promise<PkceChallenge> {
  if (!hasCrypto()) {
    throw new AuthError('WebCrypto is unavailable', { code: 'configuration_error' });
  }
  if (verifier.length < 43 || verifier.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(verifier)) {
    throw new AuthError('PKCE verifier is invalid', { code: 'configuration_error' });
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return {
    verifier,
    challenge: encodeBase64Url(new Uint8Array(digest)),
    method: 'S256',
  };
}

export function parseMwDxCallback(callback: string | URL): CallbackParams {
  let url: URL;
  try {
    url = callback instanceof URL ? callback : new URL(callback);
  } catch (cause) {
    throw new AuthError('Callback URL is invalid', { code: 'invalid_callback', cause });
  }
  const path = url.pathname.replace(/\/+$/, '');
  const isCallbackAuthority = url.hostname === 'callback' && (path === '' || path === '/');
  const isCallbackPath = url.hostname === '' && path === '/callback';
  if (url.protocol !== 'mw-dx:' || (!isCallbackAuthority && !isCallbackPath)) {
    throw new AuthError('Only mw-dx://callback is accepted', { code: 'invalid_callback' });
  }
  return {
    code: url.searchParams.get('code'),
    state: url.searchParams.get('state'),
    error: url.searchParams.get('error'),
    error_description: url.searchParams.get('error_description'),
  };
}

function sessionFromTokenResponse(tokens: TokenResponse, previous?: AuthSession): AuthSession {
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? previous?.refreshToken,
    idToken: tokens.id_token ?? previous?.idToken,
    tokenType: tokens.token_type ?? previous?.tokenType,
    expiresAt: tokens.expires_in === undefined ? previous?.expiresAt : Date.now() + tokens.expires_in * 1000,
    scope: tokens.scope ?? previous?.scope,
  };
}

function validateSession(value: unknown): AuthSession {
  if (!isRecord(value)) {
    throw new AuthError('Stored session is invalid', { code: 'keychain_error' });
  }
  const session: AuthSession = {
    accessToken: requireString(value.accessToken, 'accessToken', 'keychain_error'),
  };
  if (value.refreshToken !== undefined) session.refreshToken = requireString(value.refreshToken, 'refreshToken', 'keychain_error');
  if (value.idToken !== undefined) session.idToken = requireString(value.idToken, 'idToken', 'keychain_error');
  if (value.tokenType !== undefined) session.tokenType = requireString(value.tokenType, 'tokenType', 'keychain_error');
  if (value.scope !== undefined) session.scope = requireString(value.scope, 'scope', 'keychain_error');
  if (value.expiresAt !== undefined) {
    if (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt)) {
      throw new AuthError('Stored session expiry is invalid', { code: 'keychain_error' });
    }
    session.expiresAt = value.expiresAt;
  }
  return session;
}

export class RidAuthClient {
  private readonly config: AuthRuntimeConfig;
  private refreshInFlight?: Promise<AuthSession>;

  constructor(config: RidAuthConfig) {
    if (!config || typeof config !== 'object') {
      throw new AuthError('RID auth configuration is required', { code: 'configuration_error' });
    }
    const clientId = requireString(config.clientId, 'clientId', 'configuration_error');
    if (!config.keychain) {
      throw new AuthError('An OS keychain-backed store is required', { code: 'configuration_error' });
    }
    const baseUrl = (config.baseUrl ?? DEFAULT_RID_BASE_URL).replace(/\/+$/, '');
    assertLoopbackSafe(baseUrl, config.allowRemoteEndpoints === true);
    const redirectUri = config.redirectUri ?? DEFAULT_REDIRECT_URI;
    try {
      parseMwDxCallback(redirectUri);
    } catch (cause) {
      throw new AuthError('Only the mw-dx://callback redirect URI is allowed', { code: 'configuration_error', cause });
    }
    const timeoutMs = config.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new AuthError('timeoutMs must be positive', { code: 'configuration_error' });
    }
    const authorizeUrl = endpointUrl(baseUrl, config.authorizePath ?? DEFAULT_AUTHORIZE_PATH);
    const tokenUrl = endpointUrl(baseUrl, config.tokenPath ?? DEFAULT_TOKEN_PATH);
    const jwksUrl = endpointUrl(baseUrl, config.jwksPath ?? DEFAULT_JWKS_PATH);
    for (const url of [authorizeUrl, tokenUrl, jwksUrl]) assertLoopbackSafe(url, config.allowRemoteEndpoints === true);
    const audience = config.audience === undefined
      ? [clientId]
      : Array.isArray(config.audience) ? config.audience : [config.audience];
    if (audience.length === 0 || audience.some((entry) => typeof entry !== 'string' || entry.length === 0)) {
      throw new AuthError('audience must contain non-empty strings', { code: 'configuration_error' });
    }
    this.config = {
      clientId,
      keychain: config.keychain,
      baseUrl,
      allowRemoteEndpoints: config.allowRemoteEndpoints === true,
      redirectUri,
      issuer: config.issuer ?? baseUrl,
      audience,
      scope: config.scope ?? ['openid', 'profile'],
      authorizeUrl,
      tokenUrl,
      jwksUrl,
      storageKey: config.storageKey ?? 'session',
      timeoutMs,
      fetchImpl: config.fetch ?? fetch,
    };
  }

  async createAuthorizationRequest(options: AuthorizationRequestOptions = {}): Promise<AuthorizationRequest> {
    const state = options.state ?? randomToken(24);
    const verifier = options.verifier ?? randomToken(32);
    const pkce = await createPkceChallenge(verifier);
    const url = new URL(this.config.authorizeUrl);
    if (options.extraParams) {
      for (const [key, value] of Object.entries(options.extraParams)) {
        if (typeof value !== 'string') {
          throw new AuthError('Authorization extraParams must be strings', { code: 'configuration_error' });
        }
        url.searchParams.set(key, value);
      }
    }
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', this.config.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkce.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (this.config.scope.length > 0) url.searchParams.set('scope', this.config.scope.join(' '));
    return {
      authorizationUrl: url.href,
      state,
      verifier,
      challenge: pkce.challenge,
      method: 'S256',
      redirectUri: this.config.redirectUri,
    };
  }

  async handleCallback(
    callback: string | URL | CallbackParams,
    pending: PendingAuthorization,
    options: RequestOptions = {},
  ): Promise<AuthSession> {
    if (!pending || typeof pending.state !== 'string' || typeof pending.verifier !== 'string') {
      throw new AuthError('Pending PKCE state and verifier are required', { code: 'configuration_error' });
    }
    if (pending.redirectUri !== undefined && pending.redirectUri !== this.config.redirectUri) {
      throw new AuthError('Pending callback must use mw-dx://callback', { code: 'invalid_callback' });
    }
    const params = this.parseCallback(callback);
    if (params.error) {
      throw new AuthError(`RID callback error: ${params.error}`, { code: 'invalid_callback' });
    }
    const code = requireString(params.code, 'code', 'invalid_callback');
    const state = requireString(params.state, 'state', 'invalid_callback');
    if (!constantTimeEqual(state, pending.state)) {
      throw new AuthError('RID callback state mismatch', { code: 'state_mismatch' });
    }
    const tokens = await this.requestTokens({
      grant_type: 'authorization_code',
      code,
      code_verifier: pending.verifier,
      redirect_uri: this.config.redirectUri,
      client_id: this.config.clientId,
    }, 'token_exchange_failed', options.signal);
    const idToken = requireString(tokens.id_token, 'id_token', 'invalid_response');
    await this.verifyIdToken(idToken, options.signal);
    const session = sessionFromTokenResponse(tokens);
    await this.persistSession(session);
    return session;
  }

  async getStoredSession(): Promise<AuthSession | null> {
    const raw = await this.config.keychain.get(this.config.storageKey);
    if (raw === null) return null;
    try {
      return validateSession(JSON.parse(raw) as unknown);
    } catch (cause) {
      if (cause instanceof AuthError) throw cause;
      throw new AuthError('Stored session could not be parsed', { code: 'keychain_error', cause });
    }
  }

  async refreshSession(options: RequestOptions = {}): Promise<AuthSession> {
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.performRefresh(options).finally(() => {
        this.refreshInFlight = undefined;
      });
    }
    return this.refreshInFlight;
  }

  async logout(): Promise<void> {
    await this.config.keychain.delete(this.config.storageKey);
  }

  private parseCallback(callback: string | URL | CallbackParams): CallbackParams {
    if (typeof callback === 'string' || callback instanceof URL) return parseMwDxCallback(callback);
    if (!isRecord(callback)) {
      throw new AuthError('Callback parameters are invalid', { code: 'invalid_callback' });
    }
    return {
      code: typeof callback.code === 'string' ? callback.code : null,
      state: typeof callback.state === 'string' ? callback.state : null,
      error: typeof callback.error === 'string' ? callback.error : null,
      error_description: typeof callback.error_description === 'string' ? callback.error_description : null,
    };
  }

  private async performRefresh(options: RequestOptions): Promise<AuthSession> {
    const current = await this.getStoredSession();
    const refreshToken = current?.refreshToken;
    if (!refreshToken) {
      throw new AuthError('No refresh token is stored', { code: 'refresh_failed' });
    }
    const tokens = await this.requestTokens({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.clientId,
    }, 'refresh_failed', options.signal);
    const rotatedRefreshToken = requireString(tokens.refresh_token, 'refresh_token', 'refresh_failed');
    if (rotatedRefreshToken === refreshToken) {
      throw new AuthError('Refresh token was not rotated', { code: 'refresh_failed' });
    }
    if (tokens.id_token) await this.verifyIdToken(tokens.id_token, options.signal);
    const rotated: AuthSession = {
      ...sessionFromTokenResponse(tokens, current),
      refreshToken: rotatedRefreshToken,
    };
    await this.persistSession(rotated);
    return rotated;
  }

  private async persistSession(session: AuthSession): Promise<void> {
    await this.config.keychain.set(this.config.storageKey, JSON.stringify(session));
  }

  private async requestTokens(
    params: Record<string, string>,
    errorCode: 'token_exchange_failed' | 'refresh_failed',
    signal?: AbortSignal,
  ): Promise<TokenResponse> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) body.set(key, value);
    const response = await this.performFetch(this.config.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, errorCode, signal);
    if (!response.ok) {
      throw new AuthError(`RID token request failed with HTTP ${response.status}`, { code: errorCode, status: response.status });
    }
    try {
      const payload = await response.json();
      return validateTokenResponse(payload);
    } catch (cause) {
      if (cause instanceof AuthError) throw new AuthError(cause.message, { code: errorCode, cause });
      throw cause;
    }
  }

  private async verifyIdToken(idToken: string, signal?: AbortSignal): Promise<VerifiedIdToken> {
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      throw new AuthError('id_token is malformed', { code: 'jwks_verification_failed' });
    }
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedHeader))) as Record<string, unknown>;
      claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedPayload))) as Record<string, unknown>;
    } catch (cause) {
      throw new AuthError('id_token is not decodable', { code: 'jwks_verification_failed', cause });
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length === 0) {
      throw new AuthError('id_token header must use RS256 with a kid', { code: 'jwks_verification_failed' });
    }
    const requiredClaim = (name: string): unknown => {
      const value = claims[name];
      if (value === undefined) throw new AuthError(`id_token missing ${name}`, { code: 'jwks_verification_failed' });
      return value;
    };
    const sub = requireString(requiredClaim('sub'), 'sub', 'jwks_verification_failed');
    const iss = requireString(requiredClaim('iss'), 'iss', 'jwks_verification_failed');
    if (iss !== this.config.issuer) {
      throw new AuthError('id_token issuer mismatch', { code: 'jwks_verification_failed' });
    }
    const aud = requiredClaim('aud');
    const audienceMatches = typeof aud === 'string'
      ? this.config.audience.includes(aud)
      : Array.isArray(aud) && aud.some((entry) => typeof entry === 'string' && this.config.audience.includes(entry));
    if (!audienceMatches) {
      throw new AuthError('id_token audience mismatch', { code: 'jwks_verification_failed' });
    }
    const exp = requiredClaim('exp');
    if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= Date.now() / 1000) {
      throw new AuthError('id_token is expired or has an invalid exp', { code: 'jwks_verification_failed' });
    }
    let nbf: number | undefined;
    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > Date.now() / 1000) {
        throw new AuthError('id_token is not yet valid', { code: 'jwks_verification_failed' });
      }
      nbf = claims.nbf;
    }
    const response = await this.performFetch(this.config.jwksUrl, { method: 'GET' }, 'jwks_verification_failed', signal);
    if (!response.ok) {
      throw new AuthError(`JWKS request failed with HTTP ${response.status}`, { code: 'jwks_verification_failed', status: response.status });
    }
    let jwksPayload: unknown;
    try {
      jwksPayload = await response.json();
    } catch (cause) {
      throw new AuthError('JWKS response was not JSON', { code: 'jwks_verification_failed', cause });
    }
    const jwk = validateJwks(jwksPayload).find((entry) => entry.kid === header.kid);
    if (!jwk || jwk.kty !== 'RSA' || (jwk.alg !== undefined && jwk.alg !== 'RS256') || (jwk.use !== undefined && jwk.use !== 'sig')) {
      throw new AuthError('No matching RSA signing key in JWKS', { code: 'jwks_verification_failed' });
    }
    if (!hasCrypto()) {
      throw new AuthError('WebCrypto is unavailable', { code: 'configuration_error' });
    }
    let key: CryptoKey;
    let valid = false;
    try {
      key = await globalThis.crypto.subtle.importKey(
        'jwk',
        { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig', kid: jwk.kid } as JsonWebKey,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      valid = await globalThis.crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        key,
        decodeBase64Url(encodedSignature),
        new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
      );
    } catch (cause) {
      throw new AuthError('id_token signature verification failed', { code: 'jwks_verification_failed', cause });
    }
    if (!valid) {
      throw new AuthError('id_token signature verification failed', { code: 'jwks_verification_failed' });
    }
    return { sub, iss, aud: aud as string | string[], exp, nbf, claims };
  }

  private async performFetch(
    url: string,
    init: RequestInit,
    errorCode: AuthErrorCode,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (signal?.aborted) {
      throw new AuthError('RID request aborted', { code: 'aborted', cause: signal.reason });
    }
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = (): void => controller.abort(signal?.reason);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('RID request timed out'));
    }, this.config.timeoutMs);
    try {
      return await this.config.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (cause) {
      if (cause instanceof AuthError) throw cause;
      if (timedOut) throw new AuthError('RID request timed out', { code: 'timeout', cause });
      if (signal?.aborted || isAbortError(cause)) {
        throw new AuthError('RID request aborted', { code: 'aborted', cause });
      }
      throw new AuthError('RID request failed', { code: errorCode, cause });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
}
