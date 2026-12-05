/**
 * VS Code bridge over the dependency-free `@moonwitness/mcp-host`.
 *
 * Security contract (W5-T03):
 * - raw tool calls are never exposed without explicit capability grants;
 * - mutating or non-idempotent tools are filtered out before they can be called;
 * - all policy metadata comes from the authoritative MCP host discovery result;
 * - HTTP endpoints are loopback-only by default;
 * - stdio uses argv arrays only, never a shell;
 * - command output is typed and serializable, with bounded timeouts.
 */
import {
  MCP_HOST_CAPABILITY_DECLARATION,
  createHttpMcpTransport,
  createMcpHost,
  createStdioMcpTransport,
  type McpCallPolicy,
  type McpDiscoveredTool,
  type McpHost,
  type McpToolDescriptor,
  type McpTransport,
} from "../../../packages/mcp-host/src/mcp-host";
import {
  deniedCommandResult,
  extractToolResultText,
  toCommandResult,
  type VscodeMcpCommandResult,
  type VscodeMcpDiscoveryItem,
} from "./rpc";

export interface VscodeMcpCapabilityGrant {
  readonly serverId: string;
  readonly capability: string;
  readonly tool?: string;
}

export interface VscodeMcpHttpServerConfig {
  readonly kind: "http";
  readonly serverId: string;
  readonly endpoint: string;
  readonly timeoutMs?: number;
  readonly allowRemoteEndpoints?: boolean;
}

export interface VscodeMcpStdioServerConfig {
  readonly kind: "stdio";
  readonly serverId: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
}

export type VscodeMcpServerConfig = VscodeMcpHttpServerConfig | VscodeMcpStdioServerConfig;

export interface VscodeMcpBridgeConfig {
  readonly servers: readonly VscodeMcpServerConfig[];
  readonly grants: readonly VscodeMcpCapabilityGrant[];
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface VscodeMcpCommandContext {
  readonly serverId: string;
  readonly tool: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
}

export interface VscodeMcpBridge {
  readonly capabilities: typeof MCP_HOST_CAPABILITY_DECLARATION;
  listTools(signal?: AbortSignal): Promise<readonly VscodeMcpDiscoveryItem[]>;
  callTool(context: VscodeMcpCommandContext): Promise<VscodeMcpCommandResult>;
  close(): void;
}

const READ_ONLY_CAPABILITY_MODULE = "moonwitness.vscode.mcp";

function isSafeTool(tool: McpToolDescriptor): boolean {
  return tool.readOnly === true && tool.idempotent === true && (tool.riskTier === "R0" || tool.riskTier === "R1");
}

function grantMatches(
  grant: VscodeMcpCapabilityGrant,
  tool: McpDiscoveredTool,
): boolean {
  if (grant.serverId !== tool.serverId) return false;
  if (grant.capability !== tool.requiredCapability) return false;
  return grant.tool === undefined || grant.tool === tool.name;
}

function buildCallPolicy(grants: readonly VscodeMcpCapabilityGrant[], tool: McpDiscoveredTool): McpCallPolicy {
  const capabilities = grants
    .filter((grant) => grantMatches(grant, tool))
    .map((grant) => grant.capability);
  return Object.freeze({ grantedCapabilities: capabilities });
}

function createTransport(
  config: VscodeMcpServerConfig,
  timeoutMs: number,
  fetchImpl?: typeof fetch,
): McpTransport {
  if (config.kind === "http") {
    return createHttpMcpTransport({
      serverId: config.serverId,
      endpoint: config.endpoint,
      timeoutMs: config.timeoutMs ?? timeoutMs,
      allowRemoteEndpoints: config.allowRemoteEndpoints,
      fetchImpl,
    });
  }
  return createStdioMcpTransport({
    serverId: config.serverId,
    command: config.command,
    args: config.args,
    timeoutMs: config.timeoutMs ?? timeoutMs,
  });
}

/** Create a VS Code-facing MCP bridge with fail-closed capability handling. */
export function createVscodeMcpBridge(config: VscodeMcpBridgeConfig): VscodeMcpBridge {
  if (config.servers.length === 0) throw new Error("At least one MCP server must be configured");
  const timeoutMs = config.timeoutMs ?? 5000;
  const host: McpHost = createMcpHost();
  const discovered = new Map<string, McpDiscoveredTool>();

  for (const server of config.servers) {
    host.register(createTransport(server, timeoutMs, config.fetchImpl));
  }

  async function listTools(signal?: AbortSignal): Promise<readonly VscodeMcpDiscoveryItem[]> {
    const tools = await host.discover({ grantedCapabilities: [] }, signal);
    discovered.clear();
    const safe: VscodeMcpDiscoveryItem[] = [];
    for (const tool of tools) {
      if (!isSafeTool(tool)) continue;
      const policy = buildCallPolicy(config.grants, tool);
      const allowed = config.grants.some((grant) => grantMatches(grant, tool)) && policy.grantedCapabilities.length > 0;
      const item: VscodeMcpDiscoveryItem = Object.freeze({
        serverId: tool.serverId,
        name: tool.name,
        description: tool.description,
        riskTier: tool.riskTier,
        requiredCapability: tool.requiredCapability,
        allowed,
        decisionCodes: Object.freeze([...tool.decisionCodes]),
        readOnly: tool.readOnly,
        idempotent: tool.idempotent,
      });
      if (allowed) discovered.set(`${tool.serverId}:${tool.name}`, tool);
      safe.push(item);
    }
    return Object.freeze(safe);
  }

  return {
    capabilities: MCP_HOST_CAPABILITY_DECLARATION,
    listTools,
    async callTool(context): Promise<VscodeMcpCommandResult> {
      if (context.tool.length === 0) {
        return deniedCommandResult(context.serverId, context.tool, ["INVALID_TOOL"], ["Tool name must not be empty."]);
      }
      const key = `${context.serverId}:${context.tool}`;
      let tool = discovered.get(key);
      if (!tool) {
        const tools = await listTools(context.signal);
        const item = tools.find((entry) => `${entry.serverId}:${entry.name}` === key);
        if (!item?.allowed) {
          return deniedCommandResult(
            context.serverId,
            context.tool,
            ["MISSING_CAPABILITY"],
            ["Tool is not discovered, safe, and explicitly granted."],
          );
        }
      } else if (!config.grants.some((grant) => grantMatches(grant, tool!))) {
        return deniedCommandResult(
          context.serverId,
          context.tool,
          ["MISSING_CAPABILITY"],
          ["Tool capability grant is no longer present."],
        );
      }

      // Re-resolve the authoritative descriptor from a fresh discovery so a
      // caller cannot downgrade risk/capability metadata.
      const authoritativeTools = await host.discover({ grantedCapabilities: [] }, context.signal);
      tool = authoritativeTools.find((entry) => entry.serverId === context.serverId && entry.name === context.tool);
      if (!tool || !isSafeTool(tool)) {
        return deniedCommandResult(
          context.serverId,
          context.tool,
          ["UNKNOWN_ACTION"],
          ["Tool was not present as a read-only/idempotent MCP discovery result."],
        );
      }

      const result = await host.callTool(
        context.serverId,
        tool,
        context.args ?? {},
        buildCallPolicy(config.grants, tool),
        context.signal,
      );
      if (!result.allowed) {
        return deniedCommandResult(context.serverId, context.tool, result.decision.codes, result.decision.reasons);
      }
      const commandResult = toCommandResult(context.serverId, result.response, result.error);
      if (commandResult.ok) {
        const text = extractToolResultText(commandResult.result);
        if (text !== null) {
          return Object.freeze({
            ...commandResult,
            result: Object.freeze({ text }),
          });
        }
      }
      return commandResult;
    },
    close() {
      host.close();
      discovered.clear();
    },
  };
}

export function mcpBridgeModuleId(): string {
  return READ_ONLY_CAPABILITY_MODULE;
}
