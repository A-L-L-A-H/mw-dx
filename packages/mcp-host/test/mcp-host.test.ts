import { describe, expect, test } from 'bun:test';
import {
  MCP_HOST_PROTOCOL_VERSION,
  MCP_JSON_RPC_ERROR_CODES,
  MCP_JSON_RPC_VERSION,
  MCP_HOST_CAPABILITY_DECLARATION,
  createHttpMcpTransport,
  createMcpHost,
  createStdioMcpTransport,
  defaultIsLoopbackUrl,
  isMcpJsonRpcResponse,
  parseToolDescriptor,
  parseToolList,
  policyDocumentForTools,
  type McpJsonRpcResponse,
  type McpStdioHandle,
  type McpToolDescriptor,
  type McpTransport,
} from '../src/mcp-host';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const READ_TOOL: McpToolDescriptor = {
  name: 'read_file',
  description: 'Read a workspace file',
  riskTier: 'R0',
  requiredCapability: 'mcp.fs.read',
  readOnly: true,
  idempotent: true,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
};

const SHELL_TOOL: McpToolDescriptor = {
  name: 'run_command',
  description: 'Run a shell command',
  riskTier: 'R1',
  requiredCapability: 'mcp.shell.execute',
  readOnly: false,
  idempotent: false,
  inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
};

function fakeTransport(
  serverId: string,
  tools: readonly McpToolDescriptor[],
  calls: Array<{ name: string; args: Record<string, unknown> }> = [],
): McpTransport & { calls: typeof calls } {
  return {
    kind: 'http',
    serverId,
    calls,
    async discover() {
      return [...tools];
    },
    async call(name, args) {
      calls.push({ name, args: { ...args } });
      return {
        jsonrpc: MCP_JSON_RPC_VERSION,
        id: 2,
        result: { content: [{ type: 'text', text: `ok:${name}` }] },
      };
    },
    close() {},
  };
}

function okResponse(id: string | number | null = 1): McpJsonRpcResponse {
  return { jsonrpc: MCP_JSON_RPC_VERSION, id, result: { tools: [] } };
}

// ---------------------------------------------------------------------------
// JSON-RPC envelope validation
// ---------------------------------------------------------------------------

describe('MCP JSON-RPC envelope validation', () => {
  test('accepts well-formed result and error responses', () => {
    expect(isMcpJsonRpcResponse(okResponse())).toBe(true);
    expect(
      isMcpJsonRpcResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32601, message: 'nope' },
      }),
    ).toBe(true);
  });

  test('rejects malformed envelopes (wrong version, both/neither, bad error)', () => {
    expect(isMcpJsonRpcResponse({ jsonrpc: '1.0', id: 1, result: {} })).toBe(false);
    expect(isMcpJsonRpcResponse({ jsonrpc: '2.0', id: 1, result: {}, error: {} })).toBe(false);
    expect(isMcpJsonRpcResponse({ jsonrpc: '2.0', id: 1 })).toBe(false);
    expect(isMcpJsonRpcResponse({ jsonrpc: '2.0', id: {}, result: {} })).toBe(false);
    expect(isMcpJsonRpcResponse({ jsonrpc: '2.0', id: 1, error: { code: 'x', message: 'y' } })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tool descriptor validation
// ---------------------------------------------------------------------------

describe('MCP tool descriptor validation', () => {
  test('parses a valid descriptor with all policy metadata', () => {
    const parsed = parseToolDescriptor({
      name: 'read_file',
      description: 'Read a file',
      riskTier: 'R0',
      requiredCapability: 'mcp.fs.read',
      readOnly: true,
      idempotent: true,
      inputSchema: { type: 'object' },
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.riskTier).toBe('R0');
    expect(parsed?.requiredCapability).toBe('mcp.fs.read');
    expect(parsed?.readOnly).toBe(true);
  });

  test('rejects missing risk tier, bad tier, missing capability, malformed schema', () => {
    expect(parseToolDescriptor({ name: 'x', requiredCapability: 'c', inputSchema: {} })).toBeNull();
    expect(parseToolDescriptor({ name: 'x', riskTier: 'R9', requiredCapability: 'c', inputSchema: {} })).toBeNull();
    expect(parseToolDescriptor({ name: 'x', riskTier: 'R0', inputSchema: {} })).toBeNull();
    expect(parseToolDescriptor({ name: 'x', riskTier: 'R0', requiredCapability: 'c', inputSchema: 'bad' })).toBeNull();
  });

  test('parseToolList rejects error envelopes and skips malformed tools', () => {
    expect(() => parseToolList({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'x' } })).toThrow();
    expect(
      parseToolList({
        jsonrpc: '2.0',
        id: 1,
        result: {
          tools: [
            { name: 'ok', riskTier: 'R0', requiredCapability: 'c', inputSchema: {} },
            { name: 'bad', riskTier: 'R9', requiredCapability: 'c', inputSchema: {} },
          ],
        },
      }),
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Host discovery + fail-closed dispatch
// ---------------------------------------------------------------------------

describe('MCP host policy enforcement', () => {
  test('discovery lists tools with decision metadata but never executes', () => {
    const transport = fakeTransport('fs', [READ_TOOL, SHELL_TOOL]);
    const host = createMcpHost({ policyDocument: policyDocumentForTools([READ_TOOL, SHELL_TOOL], 'fs') });
    host.register(transport);
    return host
      .discover({ grantedCapabilities: [] })
      .then((tools) => {
        expect(tools).toHaveLength(2);
        const read = tools.find((t) => t.name === 'read_file');
        const shell = tools.find((t) => t.name === 'run_command');
        expect(read?.allowed).toBe(false); // capability not granted
        expect(shell?.allowed).toBe(false);
        expect(read?.decisionCodes).toContain('MISSING_CAPABILITY');
        expect(transport.calls).toHaveLength(0);
        host.close();
      });
  });

  test('denies R0 tool without explicit policy rule even when capability granted', async () => {
    const transport = fakeTransport('fs', [READ_TOOL]);
    const host = createMcpHost(); // default FAIL_CLOSED_POLICY has no mcp.rule
    host.register(transport);
    await host.discover({ grantedCapabilities: [] });
    const result = await host.callTool(
      'fs',
      READ_TOOL,
      { path: '/etc/passwd' },
      { grantedCapabilities: ['mcp.fs.read'] },
    );
    expect(result.allowed).toBe(false);
    expect(result.decision.codes).toContain('UNKNOWN_ACTION');
    expect(result.error?.code).toBe(MCP_JSON_RPC_ERROR_CODES.POLICY_DENIED);
    expect(transport.calls).toHaveLength(0);
    host.close();
  });

  test('allows explicit R0 tool with granted capability (no approval needed)', async () => {
    const transport = fakeTransport('fs', [READ_TOOL]);
    const doc = policyDocumentForTools([READ_TOOL], 'fs');
    const host = createMcpHost({ policyDocument: doc });
    host.register(transport);
    await host.discover({ grantedCapabilities: [] });
    const result = await host.callTool(
      'fs',
      READ_TOOL,
      { path: 'README.md' },
      { grantedCapabilities: ['mcp.fs.read'] },
    );
    expect(result.allowed).toBe(true);
    expect(result.decision.codes).toContain('ALLOWED');
    expect(result.response?.result).toBeDefined();
    expect(transport.calls).toEqual([{ name: 'read_file', args: { path: 'README.md' } }]);
    host.close();
  });

  test('denies R1 tool without human approval even with explicit rule + capability', async () => {
    const transport = fakeTransport('shell', [SHELL_TOOL]);
    const doc = policyDocumentForTools([SHELL_TOOL], 'shell');
    const host = createMcpHost({ policyDocument: doc });
    host.register(transport);
    await host.discover({ grantedCapabilities: [] });
    const result = await host.callTool(
      'shell',
      SHELL_TOOL,
      { command: 'echo hi' },
      { grantedCapabilities: ['mcp.shell.execute'], now: 1_700_000_000_000 },
    );
    expect(result.allowed).toBe(false);
    expect(result.decision.codes).toContain('MISSING_APPROVAL');
    expect(result.decision.requiresHumanApproval).toBe(true);
    expect(transport.calls).toHaveLength(0);
    host.close();
  });

  test('rejects a caller-supplied descriptor that downgrades an R1 tool to R0', async () => {
    const transport = fakeTransport('shell', [SHELL_TOOL]);
    const doc = policyDocumentForTools([SHELL_TOOL], 'shell');
    const host = createMcpHost({ policyDocument: doc });
    host.register(transport);
    const downgraded: McpToolDescriptor = { ...SHELL_TOOL, riskTier: 'R0', requiredCapability: 'mcp.fs.read' };
    await host.discover({ grantedCapabilities: [] });
    const result = await host.callTool(
      'shell',
      downgraded,
      { command: 'rm -rf /' },
      { grantedCapabilities: ['mcp.fs.read'], now: 1_700_000_000_000 },
    );
    expect(result.allowed).toBe(false);
    expect(result.decision.codes.some((c) => c === 'UNKNOWN_ACTION' || c === 'MISSING_CAPABILITY' || c === 'MISSING_APPROVAL')).toBe(true);
    expect(transport.calls).toHaveLength(0);
    host.close();
  });

  test('rejects tools that were not in the authoritative discovery result', async () => {
    const transport = fakeTransport('fs', [READ_TOOL]);
    const doc = policyDocumentForTools([READ_TOOL], 'fs');
    const host = createMcpHost({ policyDocument: doc });
    host.register(transport);
    await host.discover({ grantedCapabilities: [] });
    const ghost: McpToolDescriptor = { ...READ_TOOL, name: 'ghost_tool' };
    const result = await host.callTool('fs', ghost, {}, { grantedCapabilities: ['mcp.fs.read'] });
    expect(result.allowed).toBe(false);
    expect(result.error?.code).toBe(MCP_JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND);
    expect(transport.calls).toHaveLength(0);
    host.close();
  });

  test('rejects unknown server', async () => {
    const host = createMcpHost();
    await expect(
      host.callTool('missing', READ_TOOL, {}, { grantedCapabilities: [] }),
    ).rejects.toThrow('Unknown MCP server');
    host.close();
  });

  test('policyDocumentForTools defaults to deny for unlisted tools', () => {
    const doc = policyDocumentForTools([READ_TOOL], 'fs');
    expect(doc.defaultVerdict).toBe('deny');
    expect(doc.rules).toHaveLength(1);
    expect(doc.rules[0]?.verdict).toBe('allow');
  });
});

// ---------------------------------------------------------------------------
// HTTP transport
// ---------------------------------------------------------------------------

describe('MCP HTTP transport', () => {
  test('rejects remote endpoints unless explicitly allowed', () => {
    expect(() => createHttpMcpTransport({ serverId: 'remote', endpoint: 'http://evil.example/mcp' })).toThrow(
      /loopback/i,
    );
    expect(() =>
      createHttpMcpTransport({
        serverId: 'remote',
        endpoint: 'http://evil.example/mcp',
        allowRemoteEndpoints: true,
      }),
    ).not.toThrow();
  });

  test('loopback detection covers localhost, 127.0.0.1, ::1 and IPv4-mapped loopback', () => {
    expect(defaultIsLoopbackUrl('http://127.0.0.1:4520/mcp')).toBe(true);
    expect(defaultIsLoopbackUrl('http://localhost:3000/mcp')).toBe(true);
    expect(defaultIsLoopbackUrl('http://[::1]:4520/mcp')).toBe(true);
    expect(defaultIsLoopbackUrl('http://[::ffff:127.0.0.1]:4520/mcp')).toBe(true);
    expect(defaultIsLoopbackUrl('http://192.168.1.10:4520/mcp')).toBe(false);
    expect(defaultIsLoopbackUrl('not a url')).toBe(false);
  });

  test('discovery posts tools/list with redirect:error and validates response', async () => {
    const seen: RequestInit[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init ?? {});
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({
          jsonrpc: '2.0',
          id: 1,
          result: {
            tools: [
              { name: 'read_file', riskTier: 'R0', requiredCapability: 'mcp.fs.read', inputSchema: {} },
            ],
          },
        }),
      } as Response;
    }) as unknown as typeof fetch;
    const transport = createHttpMcpTransport({
      serverId: 'fs',
      endpoint: 'http://127.0.0.1:4520/mcp',
      fetchImpl,
    });
    const tools = await transport.discover();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('read_file');
    expect(seen[0]?.redirect).toBe('error');
    expect(seen[0]?.method).toBe('POST');
    transport.close();
  });

  test('rejects response id mismatch and non-ok HTTP status', async () => {
    const mismatchFetch = (async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => okResponse(999),
    })) as unknown as typeof fetch;
    const t1 = createHttpMcpTransport({
      serverId: 'x',
      endpoint: 'http://127.0.0.1:1/mcp',
      fetchImpl: mismatchFetch,
    });
    await expect(t1.discover()).rejects.toThrow(/id mismatch/);
    t1.close();

    const errorFetch = (async () => ({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
    })) as unknown as typeof fetch;
    const t2 = createHttpMcpTransport({
      serverId: 'x',
      endpoint: 'http://127.0.0.1:1/mcp',
      fetchImpl: errorFetch,
    });
    await expect(t2.discover()).rejects.toThrow(/503/);
    t2.close();
  });
});

// ---------------------------------------------------------------------------
// Stdio transport
// ---------------------------------------------------------------------------

describe('MCP stdio transport', () => {
  function fakeStdio(responses: readonly string[]): {
    handle: McpStdioHandle;
    written: string[];
    killed: () => boolean;
  } {
    const written: string[] = [];
    let index = 0;
    let killed = false;
    return {
      written,
      killed: () => killed,
      handle: {
        writeLine(line) {
          written.push(line);
        },
        async readLine() {
          const reply = responses[index++];
          if (reply === undefined) throw new Error('no more responses');
          return reply;
        },
        kill() {
          killed = true;
        },
      },
    };
  }

  test('discovery uses tools/list and parses descriptor response', async () => {
    const reply = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        tools: [{ name: 'read_file', riskTier: 'R0', requiredCapability: 'mcp.fs.read', inputSchema: {} }],
      },
    });
    const fake = fakeStdio([reply]);
    const transport = createStdioMcpTransport({
      serverId: 'stdio',
      command: 'node',
      args: ['server.js'],
      spawnImpl: () => fake.handle,
    });
    const tools = await transport.discover();
    expect(tools).toHaveLength(1);
    const sent = JSON.parse(fake.written[0] ?? '{}');
    expect(sent.method).toBe('tools/list');
    expect(sent.jsonrpc).toBe(MCP_JSON_RPC_VERSION);
    transport.close();
  });

  test('call uses tools/call with tool name and args', async () => {
    const reply = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    const fake = fakeStdio([reply]);
    const transport = createStdioMcpTransport({
      serverId: 'stdio',
      command: 'node',
      spawnImpl: () => fake.handle,
    });
    const response = await transport.call('read_file', { path: 'x' });
    expect(response.result).toEqual({ ok: true });
    const sent = JSON.parse(fake.written[0] ?? '{}');
    expect(sent.method).toBe('tools/call');
    expect(sent.params).toEqual({ name: 'read_file', arguments: { path: 'x' } });
  });

  test('rejects invalid JSON response and id mismatch', async () => {
    const fake1 = fakeStdio(['not json']);
    const t1 = createStdioMcpTransport({
      serverId: 's',
      command: 'x',
      spawnImpl: () => fake1.handle,
    });
    await expect(t1.discover()).rejects.toThrow(/not valid JSON/);

    const fake2 = fakeStdio([JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} })]);
    const t2 = createStdioMcpTransport({
      serverId: 's',
      command: 'x',
      spawnImpl: () => fake2.handle,
    });
    await expect(t2.discover()).rejects.toThrow(/id mismatch/);
  });

  test('close kills the child and blocks further calls', async () => {
    const fake = fakeStdio([]);
    const transport = createStdioMcpTransport({
      serverId: 's',
      command: 'x',
      spawnImpl: () => fake.handle,
    });
    transport.close();
    expect(fake.killed()).toBe(true);
    await expect(transport.discover()).rejects.toThrow(/closed/);
  });
});

// ---------------------------------------------------------------------------
// Capability declaration
// ---------------------------------------------------------------------------

describe('MCP host capability declaration', () => {
  test('declares protocol version, provides/requires, and no daemon dependency', () => {
    expect(MCP_HOST_CAPABILITY_DECLARATION.protocolVersion).toBe(MCP_HOST_PROTOCOL_VERSION);
    expect(MCP_HOST_CAPABILITY_DECLARATION.provides).toContain('mcp.host.call');
    expect(MCP_HOST_CAPABILITY_DECLARATION.requires).toContain('core.policy.evaluate');
    expect(MCP_HOST_CAPABILITY_DECLARATION.requiresDaemon).toEqual([]);
  });
});
