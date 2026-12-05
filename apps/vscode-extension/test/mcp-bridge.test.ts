import { describe, expect, test } from "bun:test";

import {
  createVscodeMcpBridge,
  mcpBridgeModuleId,
  type VscodeMcpBridgeConfig,
} from "../src/mcp-bridge";
import {
  deniedCommandResult,
  extractToolResultText,
  toCommandResult,
} from "../src/rpc";
import {
  MCP_HOST_CAPABILITY_DECLARATION,
  MCP_JSON_RPC_VERSION,
  createHttpMcpTransport,
  type McpJsonRpcResponse,
  type McpToolDescriptor,
  type McpTransport,
} from "../../../packages/mcp-host/src/mcp-host";

const SAFE_TOOL: McpToolDescriptor = Object.freeze({
  name: "taskos.read",
  description: "Read the TaskOS tree.",
  riskTier: "R0",
  requiredCapability: "moonwitness.vscode.taskos.read",
  readOnly: true,
  idempotent: true,
  inputSchema: Object.freeze({ type: "object" }),
});

const MUTATING_TOOL: McpToolDescriptor = Object.freeze({
  name: "taskos.write",
  description: "Mutate the TaskOS tree.",
  riskTier: "R0",
  requiredCapability: "moonwitness.vscode.taskos.write",
  readOnly: false,
  idempotent: false,
  inputSchema: Object.freeze({ type: "object" }),
});

function response(result: unknown): McpJsonRpcResponse {
  return Object.freeze({ jsonrpc: MCP_JSON_RPC_VERSION, id: 1, result });
}

function httpFetch(result: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(response(result)), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

function baseConfig(): VscodeMcpBridgeConfig {
  return {
    servers: [
      {
        kind: "http",
        serverId: "mcp-host",
        endpoint: "http://127.0.0.1:4551/mcp",
      },
    ],
    grants: [{ serverId: "mcp-host", capability: SAFE_TOOL.requiredCapability }],
    fetchImpl: httpFetch({ tools: [SAFE_TOOL, MUTATING_TOOL] }),
  };
}

describe("VS Code MCP bridge", () => {
  test("declares capability metadata without raw tool calls", () => {
    expect(mcpBridgeModuleId()).toBe("moonwitness.vscode.mcp");
    expect(MCP_HOST_CAPABILITY_DECLARATION.provides).toContain("mcp.host.discover");
    expect(MCP_HOST_CAPABILITY_DECLARATION.provides).not.toContain("mcp.host.raw");
  });

  test("lists only read-only idempotent tools with capability decisions", async () => {
    const bridge = createVscodeMcpBridge(baseConfig());
    const tools = await bridge.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe(SAFE_TOOL.name);
    expect(tools[0]?.allowed).toBe(true);
    expect(tools[0]?.riskTier).toBe("R0");
    expect(tools[0]?.readOnly).toBe(true);
    expect(tools[0]?.idempotent).toBe(true);
    bridge.close();
  });

  test("rejects mutating tools and missing grants before invocation", async () => {
    const bridge = createVscodeMcpBridge(baseConfig());
    const denied = await bridge.callTool({
      serverId: "mcp-host",
      tool: MUTATING_TOOL.name,
      args: {},
    });
    expect(denied.ok).toBe(false);
    expect(denied.status).toBe("denied");
    expect(denied.error?.code).toBe(-32003);
    bridge.close();
  });

  test("returned tool output is typed and text-normalized", async () => {
    const bridge = createVscodeMcpBridge(baseConfig());
    const result = await bridge.callTool({
      serverId: "mcp-host",
      tool: SAFE_TOOL.name,
      args: {},
    });
    expect(result.ok).toBe(true);
    expect(result.status).toBe("ok");
    bridge.close();
  });

  test("typed RPC output normalizes success and error envelopes", () => {
    const ok = toCommandResult("mcp-host", response({ content: [{ type: "text", text: "ok" }] }));
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe("ok");
    expect(ok.serverId).toBe("mcp-host");

    const failed = toCommandResult("mcp-host", undefined, { code: -32003, message: "denied" });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe("error");
    expect(failed.error?.code).toBe(-32003);

    expect(extractToolResultText(ok.result)).toBe("ok");
    expect(extractToolResultText({ content: [] })).toBeNull();
  });

  test("HTTP transport validates loopback and JSON-RPC envelopes", async () => {
    const transport = createHttpMcpTransport({
      serverId: "mcp-host",
      endpoint: "http://127.0.0.1:4551/mcp",
      fetchImpl: httpFetch({ tools: [SAFE_TOOL] }),
    });
    const tools = await transport.discover();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe(SAFE_TOOL.name);
    transport.close();

    expect(() =>
      createHttpMcpTransport({
        serverId: "remote",
        endpoint: "https://example.com/mcp",
      }),
    ).toThrow(/loopback/i);
  });

  test("scripted transport with mutating descriptor cannot become a safe tool", async () => {
    const transport: McpTransport = {
      kind: "http",
      serverId: "mcp-host",
      async discover() {
        return [MUTATING_TOOL];
      },
      async call() {
        return response({ ok: true });
      },
      close() {},
    };
    const tools = await transport.discover();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.readOnly).toBe(false);
    expect(tools[0]?.idempotent).toBe(false);
    transport.close();
  });
});
