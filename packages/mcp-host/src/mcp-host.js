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
import { PolicyEngine, FAIL_CLOSED_POLICY, } from '../../core/src/policy.js';
// ---------------------------------------------------------------------------
// JSON-RPC 2.0 primitives
// ---------------------------------------------------------------------------
export const MCP_HOST_PROTOCOL_VERSION = '2025.12';
export const MCP_JSON_RPC_VERSION = '2.0';
export const MCP_JSON_RPC_ERROR_CODES = Object.freeze({
    PARSE_ERROR: -32700,
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    POLICY_DENIED: -32003,
    TIMEOUT: -32029,
});
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isRiskTier(value) {
    return value === 'R0' || value === 'R1' || value === 'R2' || value === 'R3';
}
/** Validate an untrusted JSON-RPC response envelope without throwing. */
export function isMcpJsonRpcResponse(value) {
    if (!isRecord(value))
        return false;
    if (value['jsonrpc'] !== MCP_JSON_RPC_VERSION)
        return false;
    const id = value['id'];
    if (!(typeof id === 'string' || typeof id === 'number' || id === null))
        return false;
    const hasResult = Object.prototype.hasOwnProperty.call(value, 'result');
    const hasError = Object.prototype.hasOwnProperty.call(value, 'error');
    if (hasResult === hasError)
        return false; // exactly one of result/error
    if (hasError) {
        const error = value['error'];
        if (!isRecord(error))
            return false;
        if (typeof error['code'] !== 'number' || typeof error['message'] !== 'string')
            return false;
    }
    return true;
}
/** Parse a `tools/list` JSON-RPC result into validated descriptors. */
export function parseToolList(response) {
    if (response.error) {
        throw new Error(`MCP tools/list failed: ${response.error.code} ${response.error.message}`);
    }
    if (!isRecord(response.result))
        return [];
    const rawTools = response.result['tools'];
    if (!Array.isArray(rawTools))
        return [];
    const tools = [];
    for (const candidate of rawTools) {
        const parsed = parseToolDescriptor(candidate);
        if (parsed)
            tools.push(parsed);
    }
    return tools;
}
/** Strict descriptor validation. Malformed metadata is rejected, never defaulted. */
export function parseToolDescriptor(value) {
    if (!isRecord(value))
        return null;
    const name = value['name'];
    const description = value['description'];
    const riskTier = value['riskTier'];
    const capability = value['requiredCapability'];
    const inputSchema = value['inputSchema'];
    if (typeof name !== 'string' || name.length === 0)
        return null;
    if (typeof riskTier !== 'string' || !isRiskTier(riskTier))
        return null;
    if (typeof capability !== 'string' || capability.length === 0)
        return null;
    if (!isRecord(inputSchema))
        return null;
    return {
        name,
        description: typeof description === 'string' ? description : '',
        riskTier,
        requiredCapability: capability,
        readOnly: value['readOnly'] === true,
        idempotent: value['idempotent'] === true,
        inputSchema,
    };
}
/** Conservative loopback check: parse the URL and inspect its hostname. */
export function defaultIsLoopbackUrl(url) {
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
            return true;
        }
        // IPv4-mapped loopback: ::ffff:7f00:1 / ::ffff:127.0.0.1
        if (host === '[::ffff:7f00:1]' || host === '::ffff:7f00:1')
            return true;
        if (host === '[::ffff:127.0.0.1]' || host === '::ffff:127.0.0.1')
            return true;
        return false;
    }
    catch {
        return false;
    }
}
export function createHttpMcpTransport(config) {
    const loopback = config.isLoopback ?? defaultIsLoopbackUrl;
    if (!loopback(config.endpoint) && config.allowRemoteEndpoints !== true) {
        throw new Error(`MCP HTTP endpoint rejected: ${config.endpoint}. Only loopback endpoints are allowed unless allowRemoteEndpoints=true.`);
    }
    const fetchImpl = config.fetchImpl ?? fetch;
    const timeoutMs = config.timeoutMs ?? 5000;
    let closed = false;
    async function post(request, signal) {
        if (closed)
            throw new Error('MCP HTTP transport is closed');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const combined = signal
            ? combineSignals([signal, controller.signal])
            : controller.signal;
        try {
            const response = await fetchImpl(config.endpoint, {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify(request),
                signal: combined,
                redirect: 'error',
            });
            if (!response.ok) {
                throw new Error(`MCP HTTP ${response.status}: ${response.statusText}`);
            }
            const json = await response.json();
            if (!isMcpJsonRpcResponse(json)) {
                throw new Error('Invalid MCP JSON-RPC response envelope');
            }
            if (json.id !== request.id) {
                throw new Error(`MCP response id mismatch: expected ${request.id}, got ${json.id}`);
            }
            return json;
        }
        finally {
            clearTimeout(timer);
        }
    }
    return {
        kind: 'http',
        serverId: config.serverId,
        async discover(signal) {
            const response = await post({ jsonrpc: MCP_JSON_RPC_VERSION, id: 1, method: 'tools/list' }, signal);
            return parseToolList(response);
        },
        async call(name, args, signal) {
            return post({
                jsonrpc: MCP_JSON_RPC_VERSION,
                id: 2,
                method: 'tools/call',
                params: { name, arguments: args },
            }, signal);
        },
        close() {
            closed = true;
        },
    };
}
function combineSignals(signals) {
    const anySignal = AbortSignal.any;
    if (typeof anySignal === 'function')
        return anySignal([...signals]);
    const controller = new AbortController();
    for (const signal of signals) {
        if (signal.aborted)
            controller.abort();
        else
            signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller.signal;
}
export function createStdioMcpTransport(config) {
    const spawnImpl = config.spawnImpl ?? defaultBunSpawnHandle;
    const handle = spawnImpl(config.command, config.args ?? []);
    const timeoutMs = config.timeoutMs ?? 5000;
    let nextId = 1;
    let closed = false;
    async function roundTrip(method, params) {
        if (closed)
            throw new Error('MCP stdio transport is closed');
        const id = nextId++;
        const request = {
            jsonrpc: MCP_JSON_RPC_VERSION,
            id,
            method,
            ...(params !== undefined ? { params } : {}),
        };
        await handle.writeLine(JSON.stringify(request));
        const line = await handle.readLine(timeoutMs);
        let json;
        try {
            json = JSON.parse(line);
        }
        catch {
            throw new Error('MCP stdio response was not valid JSON');
        }
        if (!isMcpJsonRpcResponse(json)) {
            throw new Error('Invalid MCP JSON-RPC response envelope');
        }
        if (json.id !== id) {
            throw new Error(`MCP stdio response id mismatch: expected ${id}, got ${json.id}`);
        }
        return json;
    }
    return {
        kind: 'stdio',
        serverId: config.serverId,
        async discover() {
            return parseToolList(await roundTrip('tools/list'));
        },
        async call(name, args) {
            return roundTrip('tools/call', { name, arguments: { ...args } });
        },
        close() {
            closed = true;
            handle.kill();
        },
    };
}
/** Default stdio handle using Bun.spawn. No shell is involved. */
function defaultBunSpawnHandle(command, args) {
    const bun = globalThis.Bun;
    if (!bun)
        throw new Error('Bun.spawn is unavailable; provide spawnImpl for stdio transport');
    const proc = bun.spawn([command, ...args], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
    });
    let buffer = '';
    const waiters = [];
    const decoder = new TextDecoder();
    void (async () => {
        try {
            const reader = proc.stdout.getReader();
            while (true) {
                const chunk = await reader.read();
                if (chunk.done)
                    break;
                buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
                let index = buffer.indexOf('\n');
                while (index >= 0) {
                    const line = buffer.slice(0, index).trim();
                    buffer = buffer.slice(index + 1);
                    if (line.length > 0)
                        waiters.shift()?.resolve(line);
                    index = buffer.indexOf('\n');
                }
            }
        }
        catch (error) {
            const reason = error instanceof Error ? error : new Error(String(error));
            while (waiters.length > 0)
                waiters.shift()?.reject(reason);
        }
    })();
    return {
        writeLine(line) {
            proc.stdin.write(`${line}\n`);
        },
        readLine(timeoutMs) {
            return new Promise((resolve, reject) => {
                const entry = {
                    resolve: (line) => {
                        clearTimeout(timer);
                        resolve(line);
                    },
                    reject: (error) => {
                        clearTimeout(timer);
                        reject(error);
                    },
                };
                waiters.push(entry);
                const timer = setTimeout(() => {
                    const at = waiters.indexOf(entry);
                    if (at >= 0)
                        waiters.splice(at, 1);
                    reject(new Error(`MCP stdio response timed out after ${timeoutMs}ms`));
                }, timeoutMs);
            });
        },
        kill() {
            proc.kill();
        },
    };
}
export function createMcpHost(options = {}) {
    const engine = options.policyEngine ?? new PolicyEngine({
        document: options.policyDocument ?? FAIL_CLOSED_POLICY,
    });
    const transports = new Map();
    const cache = new Map();
    function need(serverId) {
        const transport = transports.get(serverId);
        if (!transport)
            throw new Error(`Unknown MCP server: ${serverId}`);
        return transport;
    }
    function decide(tool, serverId, policy) {
        const action = {
            id: `mcp.${serverId}.${tool.name}`,
            name: tool.name,
            tier: tool.riskTier,
            capability: tool.requiredCapability,
            daemon: `mcp:${serverId}`,
            resource: tool.name,
            metadata: { transport: 'mcp', serverId, tool: tool.name },
        };
        const context = {
            capabilities: policy.grantedCapabilities,
            approvals: policy.approvals,
            challenges: policy.challenges,
            verifyChallenge: policy.verifyChallenge,
            now: policy.now,
        };
        return engine.evaluate(action, context);
    }
    return {
        capabilities: MCP_HOST_CAPABILITY_DECLARATION,
        register(transport) {
            if (transports.has(transport.serverId)) {
                throw new Error(`MCP server already registered: ${transport.serverId}`);
            }
            transports.set(transport.serverId, transport);
        },
        async discover(policy, signal) {
            const discovered = [];
            for (const [serverId, transport] of transports) {
                let tools = cache.get(serverId);
                if (!tools) {
                    tools = await transport.discover(signal);
                    cache.set(serverId, tools);
                }
                for (const tool of tools) {
                    const decision = decide(tool, serverId, policy);
                    // Discovery lists every tool with its policy decision metadata; it never executes.
                    discovered.push({
                        ...tool,
                        serverId,
                        transport: transport.kind,
                        allowed: decision.allowed,
                        decisionCodes: decision.codes,
                    });
                }
            }
            return discovered;
        },
        async callTool(serverId, tool, args, policy, signal) {
            const transport = need(serverId);
            // Authoritative policy metadata comes from the discovered descriptor, never
            // from a caller-supplied copy. This prevents downgrading R1+ tools to R0.
            let tools = cache.get(serverId);
            if (!tools) {
                tools = await transport.discover();
                cache.set(serverId, tools);
            }
            const authoritative = tools.find((t) => t.name === tool.name);
            if (!authoritative) {
                return {
                    tool: tool.name,
                    serverId,
                    allowed: false,
                    decision: {
                        allowed: false,
                        verdict: 'deny',
                        tier: null,
                        codes: ['UNKNOWN_ACTION'],
                        reasons: ['Tool was not present in the authoritative MCP discovery result.'],
                        matchedRuleId: null,
                        requiresHumanApproval: false,
                    },
                    error: {
                        code: MCP_JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
                        message: `MCP tool not discovered on server ${serverId}: ${tool.name}`,
                    },
                };
            }
            const decision = decide(authoritative, serverId, policy);
            if (!decision.allowed) {
                return {
                    tool: tool.name,
                    serverId,
                    allowed: false,
                    decision,
                    error: {
                        code: MCP_JSON_RPC_ERROR_CODES.POLICY_DENIED,
                        message: `MCP tool denied by policy: ${decision.codes.join(', ')}`,
                        data: { reasons: decision.reasons },
                    },
                };
            }
            const response = await transport.call(tool.name, args, signal);
            if (response.error) {
                return { tool: tool.name, serverId, allowed: true, decision, error: response.error };
            }
            return { tool: tool.name, serverId, allowed: true, decision, response };
        },
        close() {
            for (const transport of transports.values())
                transport.close();
            transports.clear();
            cache.clear();
        },
    };
}
/**
 * Build an explicit policy document that allows a known set of tools.
 * Callers opt in deliberately; the host never auto-allows discovered tools.
 */
export function policyDocumentForTools(tools, serverId) {
    return Object.freeze({
        version: MCP_HOST_PROTOCOL_VERSION,
        defaultVerdict: 'deny',
        rules: Object.freeze(tools.map((tool) => Object.freeze({
            id: `allow.${serverId}.${tool.name}`,
            verdict: 'allow',
            actionId: `mcp.${serverId}.${tool.name}`,
            actionName: tool.name,
            tier: tool.riskTier,
            capability: tool.requiredCapability,
            reason: `Explicit MCP tool registration for ${serverId}/${tool.name}.`,
        }))),
    });
}
export const MCP_HOST_CAPABILITY_DECLARATION = Object.freeze({
    protocolVersion: MCP_HOST_PROTOCOL_VERSION,
    id: 'mw-dx.mcp-host',
    name: 'mcp-host',
    moduleId: 'mw-dx.mcp-host',
    description: 'Dependency-free MCP tool discovery and JSON-RPC dispatch with fail-closed policy metadata, loopback-guarded HTTP and argv-only stdio adapters, and explicit capability declarations.',
    provides: Object.freeze(['mcp.host.discover', 'mcp.host.call', 'mcp.transport.http', 'mcp.transport.stdio']),
    requires: Object.freeze(['core.policy.evaluate']),
    requiresDaemon: Object.freeze([]),
});
