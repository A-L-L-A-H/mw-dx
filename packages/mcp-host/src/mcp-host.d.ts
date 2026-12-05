/**
 * `@moonwitness/mcp-host` — dependency-free MCP host for mw-dx.
 *
 * STRICT INVARIANTS:
 * - No external MCP libraries. JSON-RPC 2.0 is hand-rolled.
 * - Every tool carries explicit risk-tier + capability metadata.
 * - No tool executes without an `allow` policy decision (fail-closed).
 * - HTTP transport is loopback-only unless explicitly allowed; redirects are rejected.
 * - Stdio transport uses argv arrays (no shell) and bounded timeouts.
 * - Capabilities are explicitly declared and granted by the caller, never inferred.
 */
import { PolicyEngine, type PolicyContext, type PolicyDecision, type PolicyDocument, type RiskTier } from '../../core/src/policy.js';
export declare const MCP_HOST_PROTOCOL_VERSION: "2025.12";
export declare const MCP_JSON_RPC_VERSION: "2.0";
export declare const MCP_JSON_RPC_ERROR_CODES: Readonly<{
    readonly PARSE_ERROR: -32700;
    readonly INVALID_REQUEST: -32600;
    readonly METHOD_NOT_FOUND: -32601;
    readonly INVALID_PARAMS: -32602;
    readonly INTERNAL_ERROR: -32603;
    readonly POLICY_DENIED: -32003;
    readonly TIMEOUT: -32029;
}>;
export interface McpJsonRpcRequest<Params = unknown> {
    readonly jsonrpc: typeof MCP_JSON_RPC_VERSION;
    readonly id: string | number | null;
    readonly method: string;
    readonly params?: Params;
}
export interface McpJsonRpcError {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
}
export interface McpJsonRpcResponse<Result = unknown> {
    readonly jsonrpc: typeof MCP_JSON_RPC_VERSION;
    readonly id: string | number | null;
    readonly result?: Result;
    readonly error?: McpJsonRpcError;
}
/** Validate an untrusted JSON-RPC response envelope without throwing. */
export declare function isMcpJsonRpcResponse(value: unknown): value is McpJsonRpcResponse;
export interface McpToolDescriptor {
    readonly name: string;
    readonly description: string;
    readonly riskTier: RiskTier;
    readonly requiredCapability: string;
    readonly readOnly: boolean;
    readonly idempotent: boolean;
    readonly inputSchema: Readonly<Record<string, unknown>>;
}
export interface McpDiscoveredTool extends McpToolDescriptor {
    readonly serverId: string;
    readonly transport: McpTransportKind;
    /** Whether the caller's current policy would permit invoking this tool. */
    readonly allowed: boolean;
    readonly decisionCodes: readonly string[];
}
export type McpTransportKind = 'http' | 'stdio';
export interface McpCallPolicy {
    /** Capabilities the caller explicitly grants to this host. */
    readonly grantedCapabilities: readonly string[];
    /** Optional human-approval + challenge context (required by PolicyEngine for R1+). */
    readonly approvals?: PolicyContext['approvals'];
    readonly challenges?: PolicyContext['challenges'];
    readonly verifyChallenge?: PolicyContext['verifyChallenge'];
    readonly now?: number;
}
export interface McpCallResult {
    readonly tool: string;
    readonly serverId: string;
    readonly allowed: boolean;
    readonly decision: PolicyDecision;
    readonly response?: McpJsonRpcResponse;
    readonly error?: McpJsonRpcError;
}
export interface McpTransport {
    readonly kind: McpTransportKind;
    readonly serverId: string;
    discover(signal?: AbortSignal): Promise<McpToolDescriptor[]>;
    call(name: string, args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<McpJsonRpcResponse>;
    close(): void;
}
/** Parse a `tools/list` JSON-RPC result into validated descriptors. */
export declare function parseToolList(response: McpJsonRpcResponse): McpToolDescriptor[];
/** Strict descriptor validation. Malformed metadata is rejected, never defaulted. */
export declare function parseToolDescriptor(value: unknown): McpToolDescriptor | null;
export interface HttpMcpTransportConfig {
    readonly serverId: string;
    readonly endpoint: string;
    readonly timeoutMs?: number;
    readonly allowRemoteEndpoints?: boolean;
    readonly isLoopback?: (url: string) => boolean;
    readonly fetchImpl?: typeof fetch;
}
/** Conservative loopback check: parse the URL and inspect its hostname. */
export declare function defaultIsLoopbackUrl(url: string): boolean;
export declare function createHttpMcpTransport(config: HttpMcpTransportConfig): McpTransport;
export interface McpStdioHandle {
    /** Write one newline-terminated JSON-RPC request. */
    writeLine(line: string): void | Promise<void>;
    /** Read one newline-terminated JSON-RPC response within the timeout. */
    readLine(timeoutMs: number): Promise<string>;
    /** Terminate the child process. */
    kill(): void;
}
export interface StdioMcpTransportConfig {
    readonly serverId: string;
    readonly command: string;
    readonly args?: readonly string[];
    readonly timeoutMs?: number;
    /** Injected for tests; defaults to a Bun.spawn-backed handle. */
    readonly spawnImpl?: (command: string, args: readonly string[]) => McpStdioHandle;
}
export declare function createStdioMcpTransport(config: StdioMcpTransportConfig): McpTransport;
export interface McpHostOptions {
    readonly policyDocument?: PolicyDocument;
    readonly policyEngine?: PolicyEngine;
}
export interface McpHost {
    readonly capabilities: McpCapabilityDeclaration;
    register(transport: McpTransport): void;
    discover(policy: McpCallPolicy, signal?: AbortSignal): Promise<McpDiscoveredTool[]>;
    callTool(serverId: string, tool: McpToolDescriptor, args: Readonly<Record<string, unknown>>, policy: McpCallPolicy, signal?: AbortSignal): Promise<McpCallResult>;
    close(): void;
}
export declare function createMcpHost(options?: McpHostOptions): McpHost;
/**
 * Build an explicit policy document that allows a known set of tools.
 * Callers opt in deliberately; the host never auto-allows discovered tools.
 */
export declare function policyDocumentForTools(tools: readonly McpToolDescriptor[], serverId: string): PolicyDocument;
export interface McpCapabilityDeclaration {
    readonly protocolVersion: typeof MCP_HOST_PROTOCOL_VERSION;
    readonly id: string;
    readonly name: string;
    readonly moduleId: string;
    readonly description: string;
    readonly provides: readonly string[];
    readonly requires: readonly string[];
    readonly requiresDaemon: readonly string[];
}
export declare const MCP_HOST_CAPABILITY_DECLARATION: McpCapabilityDeclaration;
