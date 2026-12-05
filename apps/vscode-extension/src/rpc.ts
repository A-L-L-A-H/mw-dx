/**
 * Typed RPC helpers for the VS Code MCP bridge.
 *
 * These helpers are intentionally dependency-free. They only shape already
 * validated JSON-RPC responses into stable, readonly command output; policy and
 * transport validation stay in `@moonwitness/mcp-host`.
 */
import type { McpJsonRpcError, McpJsonRpcResponse } from "../../../packages/mcp-host/src/mcp-host";

export type VscodeMcpCommandStatus = "ok" | "error" | "denied";

export interface VscodeMcpCommandResult<T = unknown> {
  readonly ok: boolean;
  readonly status: VscodeMcpCommandStatus;
  readonly serverId: string;
  readonly tool?: string;
  readonly result?: T;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export interface VscodeMcpDiscoveryItem {
  readonly serverId: string;
  readonly name: string;
  readonly description: string;
  readonly riskTier: string;
  readonly requiredCapability: string;
  readonly allowed: boolean;
  readonly decisionCodes: readonly string[];
  readonly readOnly: boolean;
  readonly idempotent: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeMcpError(error: McpJsonRpcError | undefined): VscodeMcpCommandResult["error"] {
  if (!error) return undefined;
  const serialized: {
    code: number;
    message: string;
    data?: unknown;
  } = {
    code: error.code,
    message: error.message,
  };
  if (error.data !== undefined) serialized.data = error.data;
  return Object.freeze(serialized);
}

export function toCommandResult<T = unknown>(
  serverId: string,
  response: McpJsonRpcResponse<T> | undefined,
  error?: McpJsonRpcError,
): VscodeMcpCommandResult<T> {
  if (error || response?.error) {
    const rpcError = error ?? response?.error;
    return Object.freeze({
      ok: false,
      status: "error" as const,
      serverId,
      error: serializeMcpError(rpcError),
    });
  }
  return Object.freeze({
    ok: true,
    status: "ok" as const,
    serverId,
    result: response?.result,
  });
}

export function deniedCommandResult(
  serverId: string,
  tool: string,
  codes: readonly string[],
  reasons: readonly string[],
): VscodeMcpCommandResult {
  return Object.freeze({
    ok: false,
    status: "denied" as const,
    serverId,
    tool,
    error: Object.freeze({
      code: -32003,
      message: `MCP tool denied by policy: ${codes.join(", ")}`,
      data: Object.freeze({ codes: [...codes], reasons: [...reasons] }),
    }),
  });
}

export function extractToolResultText(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const content = value["content"];
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item["type"] !== "text") continue;
    const text = item["text"];
    if (typeof text === "string") parts.push(text);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}
