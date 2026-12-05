import { z } from "zod";
import {
  DEFAULT_DAEMON_ENDPOINTS,
  DaemonConfig,
  DaemonConfigInput,
  DaemonEndpoints,
  resolveDaemonConfig,
  isLoopbackEndpoint,
  normalizeDaemonEndpoint,
} from "./daemon-config";

export const RPC_PROTOCOL_VERSION = "2025.12" as const;
export type RPCProtocolVersion = typeof RPC_PROTOCOL_VERSION;

export const JSON_RPC_VERSION = "2.0" as const;

export interface JSONRPCRequest<Params = unknown> {
  jsonrpc: typeof JSON_RPC_VERSION;
  id: string | number | null;
  method: string;
  params?: Params;
}

export interface JSONRPCResponse<Result = unknown> {
  jsonrpc: typeof JSON_RPC_VERSION;
  id: string | number | null;
  result?: Result;
  error?: JSONRPCError;
}

export interface JSONRPCError {
  code: number;
  message: string;
  data?: unknown;
}

export interface RPCRequestEnvelope {
  protocolVersion: RPCProtocolVersion;
  request: JSONRPCRequest;
}

export interface RPCResponseEnvelope<Result = unknown> {
  protocolVersion: RPCProtocolVersion;
  response: JSONRPCResponse<Result>;
}

export const JSONRPCRequestSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: z.union([z.string(), z.number(), z.null()]),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

export const JSONRPCErrorSchema = z.object({
  code: z.number().int(),
  message: z.string().min(1),
  data: z.unknown().optional(),
});

export const JSONRPCResponseSchema = z.object({
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.unknown().optional(),
  error: JSONRPCErrorSchema.optional(),
});

export const RPCRequestEnvelopeSchema = z.object({
  protocolVersion: z.literal(RPC_PROTOCOL_VERSION),
  request: JSONRPCRequestSchema,
});

export const RPCResponseEnvelopeSchema = z.object({
  protocolVersion: z.literal(RPC_PROTOCOL_VERSION),
  response: JSONRPCResponseSchema,
});

export type RPCTransportErrorCode =
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "CANCELLED"
  | "INVALID_RESPONSE"
  | "LOOPBACK_VIOLATION"
  | "REMOTE_ENDPOINT_REJECTED"
  | "SERIALIZATION_ERROR"
  | "PROTOCOL_MISMATCH"
  | "UNKNOWN_ERROR";

export const RPCTransportErrorCodeSchema = z.enum([
  "NETWORK_ERROR",
  "TIMEOUT",
  "CANCELLED",
  "INVALID_RESPONSE",
  "LOOPBACK_VIOLATION",
  "REMOTE_ENDPOINT_REJECTED",
  "SERIALIZATION_ERROR",
  "PROTOCOL_MISMATCH",
  "UNKNOWN_ERROR",
]);

export interface RPCTransportError extends Error {
  readonly code: RPCTransportErrorCode;
  readonly status?: number;
  readonly endpoint?: string;
  readonly method?: string;
  readonly requestId?: string | number | null;
  readonly cause?: Error;
}

export function createTransportError(
  code: RPCTransportErrorCode,
  message: string,
  options: {
    status?: number;
    endpoint?: string;
    method?: string;
    requestId?: string | number | null;
    cause?: Error;
  } = {},
): RPCTransportError {
  const error = new Error(message) as RPCTransportError;
  error.code = code;
  error.status = options.status;
  error.endpoint = options.endpoint;
  error.method = options.method;
  error.requestId = options.requestId;
  error.cause = options.cause;
  return error;
}

export const HTTP_STATUS_TO_RPC_CODE: ReadonlyMap<number, number> = new Map([
  [400, -32600], // Invalid Request
  [401, -32001], // Unauthorized
  [403, -32003], // Forbidden
  [404, -32601], // Method Not Found
  [405, -32005], // Method Not Allowed
  [408, -32603], // Request Timeout
  [429, -32029], // Too Many Requests
  [500, -32603], // Internal Error
  [502, -32603], // Bad Gateway
  [503, -32603], // Service Unavailable
  [504, -32603], // Gateway Timeout
]);

export function mapHttpStatusToRpcCode(status: number): number {
  return HTTP_STATUS_TO_RPC_CODE.get(status) ?? -32603;
}

export interface RPCClientOptions {
  endpoint: string;
  daemon?: keyof DaemonEndpoints;
  config?: DaemonConfigInput;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  allowRemoteEndpoints?: boolean;
}

export interface RPCRequestOptions<Params = unknown> {
  method: string;
  params?: Params;
  timeoutMs?: number;
  signal?: AbortSignal;
  id?: string | number;
}

export interface RPCClient {
  request<Result = unknown, Params = unknown>(
    options: RPCRequestOptions<Params>,
  ): Promise<RPCResponseEnvelope<Result>>;
  notify<Params = unknown>(method: string, params?: Params): Promise<void>;
  close(): void;
}

function generateRequestId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

function validateLoopback(endpoint: string, allowRemote: boolean): void {
  if (!isLoopbackEndpoint(endpoint) && !allowRemote) {
    throw createTransportError(
      "LOOPBACK_VIOLATION",
      `Remote endpoint rejected: ${endpoint}. Only loopback endpoints are allowed unless allowRemoteEndpoints=true.`,
      { endpoint, code: "LOOPBACK_VIOLATION" },
    );
  }
}

export function createRPCClient(input: RPCClientOptions): RPCClient {
  const config = resolveDaemonConfig(input.config ?? {}, {
    MW_ALLOW_REMOTE_DAEMON_ENDPOINTS: input.allowRemoteEndpoints ? "true" : "false",
  });

  const endpoint = input.endpoint ?? config.endpoints[input.daemon ?? "core"];
  if (!endpoint) {
    throw createTransportError(
      "UNKNOWN_ERROR",
      `No endpoint configured for daemon ${input.daemon ?? "core"}`,
      { endpoint: input.endpoint, code: "UNKNOWN_ERROR" },
    );
  }

  const normalizedEndpoint = normalizeDaemonEndpoint(endpoint);
  validateLoopback(normalizedEndpoint, config.allowRemoteEndpoints);

  const fetchImpl = input.fetchImpl ?? config.fetchImpl;
  const defaultTimeoutMs = input.timeoutMs ?? config.timeoutMs;

  const pendingRequests = new Map<
    string | number,
    {
      resolve: (value: RPCResponseEnvelope<unknown>) => void;
      reject: (error: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
      abortController: AbortController;
    }
  >();

  let closed = false;

  async function handleResponse<T>(
    response: Response,
    requestId: string | number,
    method: string,
  ): Promise<RPCResponseEnvelope<T>> {
    if (!response.ok) {
      const rpcCode = mapHttpStatusToRpcCode(response.status);
      let errorData: unknown;
      try {
        errorData = await response.json();
      } catch {
        errorData = await response.text();
      }
      const error = createTransportError(
        "INVALID_RESPONSE",
        `HTTP ${response.status}: ${response.statusText}`,
        {
          status: response.status,
          endpoint: normalizedEndpoint,
          method,
          requestId,
          cause: new Error(JSON.stringify(errorData)),
        },
      );
      (error as RPCTransportError & { rpcCode: number }).rpcCode = rpcCode;
      throw error;
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (e) {
      throw createTransportError(
        "SERIALIZATION_ERROR",
        "Failed to parse JSON response",
        { endpoint: normalizedEndpoint, method, requestId, cause: e instanceof Error ? e : new Error(String(e)) },
      );
    }

    // Check protocol version first before parsing full envelope
    if (typeof json === "object" && json !== null && "protocolVersion" in json) {
      const protocolVersion = (json as { protocolVersion: unknown }).protocolVersion;
      if (protocolVersion !== RPC_PROTOCOL_VERSION) {
        throw createTransportError(
          "PROTOCOL_MISMATCH",
          `Protocol version mismatch: expected ${RPC_PROTOCOL_VERSION}, got ${protocolVersion}`,
          { endpoint: normalizedEndpoint, method, requestId },
        );
      }
    }

    const parseResult = RPCResponseEnvelopeSchema.safeParse(json);
    if (!parseResult.success) {
      throw createTransportError(
        "INVALID_RESPONSE",
        `Invalid RPC response envelope: ${parseResult.error.message}`,
        { endpoint: normalizedEndpoint, method, requestId },
      );
    }

    const envelope = parseResult.data;
    if (envelope.response.id !== requestId) {
      throw createTransportError(
        "INVALID_RESPONSE",
        `Response ID mismatch: expected ${requestId}, got ${envelope.response.id}`,
        { endpoint: normalizedEndpoint, method, requestId },
      );
    }

    if (envelope.response.error) {
      const rpcError = envelope.response.error;
      const error = createTransportError(
        "INVALID_RESPONSE",
        `RPC error ${rpcError.code}: ${rpcError.message}`,
        {
          endpoint: normalizedEndpoint,
          method,
          requestId,
          cause: new Error(JSON.stringify(rpcError.data)),
        },
      );
      (error as RPCTransportError & { rpcCode: number }).rpcCode = rpcError.code;
      throw error;
    }

    return envelope as RPCResponseEnvelope<T>;
  }

  return {
    async request<Result = unknown, Params = unknown>(options: RPCRequestOptions<Params>) {
      if (closed) {
        throw createTransportError("UNKNOWN_ERROR", "RPC client is closed", { code: "UNKNOWN_ERROR" });
      }

      const requestId = options.id ?? generateRequestId();
      const method = options.method;
      const params = options.params;
      const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;

      const abortController = new AbortController();
      const signal = options.signal
        ? AbortSignal.any([options.signal, abortController.signal])
        : abortController.signal;

      const request: JSONRPCRequest<Params> = {
        jsonrpc: JSON_RPC_VERSION,
        id: requestId,
        method,
        params,
      };

      const envelope: RPCRequestEnvelope = {
        protocolVersion: RPC_PROTOCOL_VERSION,
        request,
      };

      const requestParseResult = RPCRequestEnvelopeSchema.safeParse(envelope);
      if (!requestParseResult.success) {
        throw createTransportError(
          "SERIALIZATION_ERROR",
          `Invalid RPC request: ${requestParseResult.error.message}`,
          { endpoint: normalizedEndpoint, method, requestId },
        );
      }

      const body = JSON.stringify(envelope);

      return new Promise<RPCResponseEnvelope<Result>>((resolve, reject) => {
        const fetchPromise = fetchImpl(`${normalizedEndpoint}/rpc`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
          signal,
          redirect: "error",
        });

        const timeout = setTimeout(() => {
          abortController.abort();
          reject(
            createTransportError(
              "TIMEOUT",
              `RPC request timed out after ${timeoutMs}ms`,
              { endpoint: normalizedEndpoint, method, requestId },
            ),
          );
        }, timeoutMs);

        pendingRequests.set(requestId, {
          resolve: resolve as (value: RPCResponseEnvelope<unknown>) => void,
          reject,
          timeout,
          abortController,
        });

        Promise.race([
          fetchPromise,
          new Promise<never>((_, rejectTimeout) =>
            setTimeout(() => rejectTimeout(createTransportError("TIMEOUT", `RPC request timed out after ${timeoutMs}ms`, { endpoint: normalizedEndpoint, method, requestId })), timeoutMs)
          )
        ])
          .then((response) => handleResponse<Result>(response, requestId, method))
          .then(resolve)
          .catch((error) => {
            if (error instanceof Error && (error as RPCTransportError).code === "TIMEOUT") {
              reject(error);
              return;
            }
            if (error instanceof DOMException && error.name === "AbortError") {
              reject(
                createTransportError(
                  "CANCELLED",
                  "RPC request was cancelled",
                  { endpoint: normalizedEndpoint, method, requestId, cause: error },
                ),
              );
              return;
            }
            if (error instanceof TypeError && error.message.includes("fetch")) {
              reject(
                createTransportError(
                  "NETWORK_ERROR",
                  `Network error: ${error.message}`,
                  { endpoint: normalizedEndpoint, method, requestId, cause: error },
                ),
              );
              return;
            }
            reject(error);
          })
          .finally(() => {
            const pending = pendingRequests.get(requestId);
            if (pending) {
              clearTimeout(pending.timeout);
              pendingRequests.delete(requestId);
            }
          });
      });
    },

    async notify<Params = unknown>(method: string, params?: Params) {
      if (closed) {
        throw createTransportError("UNKNOWN_ERROR", "RPC client is closed", { code: "UNKNOWN_ERROR" });
      }

      const requestId = generateRequestId();
      const request: JSONRPCRequest<Params> = {
        jsonrpc: JSON_RPC_VERSION,
        id: null,
        method,
        params,
      };

      const envelope: RPCRequestEnvelope = {
        protocolVersion: RPC_PROTOCOL_VERSION,
        request,
      };

      const body = JSON.stringify(envelope);

      try {
        const response = await fetchImpl(`${normalizedEndpoint}/rpc`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
          signal: AbortSignal.timeout(defaultTimeoutMs),
          redirect: "error",
        });

        if (!response.ok) {
          throw createTransportError(
            "INVALID_RESPONSE",
            `HTTP ${response.status}: ${response.statusText}`,
            { status: response.status, endpoint: normalizedEndpoint, method },
          );
        }
      } catch (error) {
        if (error instanceof TypeError && error.message.includes("fetch")) {
          throw createTransportError(
            "NETWORK_ERROR",
            `Network error: ${error.message}`,
            { endpoint: normalizedEndpoint, method },
          );
        }
        throw error;
      }
    },

    close() {
      closed = true;
      for (const [, pending] of pendingRequests) {
        clearTimeout(pending.timeout);
        pending.abortController.abort();
        pending.reject(createTransportError("CANCELLED", "RPC client is closed", {}));
      }
      pendingRequests.clear();
    },
  };
}

export const RPCMethodSchema = z.object({
  name: z.string().min(1),
  inputSchema: z.unknown().optional(),
  outputSchema: z.unknown().optional(),
  description: z.string().optional(),
});

export type RPCMethod = z.infer<typeof RPCMethodSchema>;

export interface RPCServer {
  register(method: RPCMethod, handler: (params: unknown, signal: AbortSignal) => Promise<unknown>): void;
  unregister(method: string): void;
  handle(request: JSONRPCRequest): Promise<JSONRPCResponse>;
  start(): void;
  stop(): void;
}

export function createRPCServer(endpoint: string, config?: DaemonConfigInput): RPCServer {
  const resolvedConfig = resolveDaemonConfig(config ?? {});
  const normalizedEndpoint = normalizeDaemonEndpoint(endpoint);
  validateLoopback(normalizedEndpoint, resolvedConfig.allowRemoteEndpoints);

  const methods = new Map<string, { schema: z.ZodType; handler: (params: unknown, signal: AbortSignal) => Promise<unknown> }>();

  let running = false;

  return {
    register(method: RPCMethod, handler: (params: unknown, signal: AbortSignal) => Promise<unknown>) {
      if (methods.has(method.name)) {
        throw new Error(`Method ${method.name} already registered`);
      }
      let inputSchema: z.ZodType = z.unknown();
      let outputSchema: z.ZodType = z.unknown();
      if (method.inputSchema && isZodSchema(method.inputSchema)) {
        inputSchema = method.inputSchema as z.ZodType;
      }
      if (method.outputSchema && isZodSchema(method.outputSchema)) {
        outputSchema = method.outputSchema as z.ZodType;
      }
      methods.set(method.name, { schema: inputSchema, outputSchema, handler });
    },

    unregister(methodName: string) {
      methods.delete(methodName);
    },

    async handle(request: JSONRPCRequest): Promise<JSONRPCResponse> {
      const requestParseResult = JSONRPCRequestSchema.safeParse(request);
      if (!requestParseResult.success) {
        return {
          jsonrpc: JSON_RPC_VERSION,
          id: request.id ?? null,
          error: { code: -32600, message: "Invalid Request", data: requestParseResult.error.message },
        };
      }

      const parsedRequest = requestParseResult.data;
      const method = methods.get(parsedRequest.method);

      if (!method) {
        return {
          jsonrpc: JSON_RPC_VERSION,
          id: parsedRequest.id,
          error: { code: -32601, message: "Method not found" },
        };
      }

      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(), resolvedConfig.timeoutMs);

      try {
        let params = parsedRequest.params;
        if (params !== undefined) {
          const parseResult = method.schema.safeParse(params);
          if (!parseResult.success) {
            return {
              jsonrpc: JSON_RPC_VERSION,
              id: parsedRequest.id,
              error: { code: -32602, message: "Invalid params", data: parseResult.error.message },
            };
          }
          params = parseResult.data;
        }

        const result = await Promise.race([
          method.handler(params, abortController.signal),
          new Promise<never>((_, reject) =>
            abortController.signal.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          ),
        ]);

        let validatedResult = result;
        const outputSchema = method.outputSchema;
        const resultParseResult = outputSchema.safeParse(result);
        if (!resultParseResult.success) {
          return {
            jsonrpc: JSON_RPC_VERSION,
            id: parsedRequest.id,
            error: { code: -32603, message: "Internal error: invalid result", data: resultParseResult.error.message },
          };
        }
        validatedResult = resultParseResult.data;

        return {
          jsonrpc: JSON_RPC_VERSION,
          id: parsedRequest.id,
          result: validatedResult,
        };
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return {
            jsonrpc: JSON_RPC_VERSION,
            id: parsedRequest.id,
            error: { code: -32603, message: "Request cancelled" },
          };
        }
        return {
          jsonrpc: JSON_RPC_VERSION,
          id: parsedRequest.id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : "Internal error",
            data: error instanceof Error ? error.stack : undefined,
          },
        };
      } finally {
        clearTimeout(timeout);
      }
    },

    start() {
      running = true;
    },

    stop() {
      running = false;
      methods.clear();
    },
  };
}

function isZodSchema(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as { safeParse?: unknown; parse?: unknown; _zod?: unknown; _def?: unknown };
  if (typeof candidate.safeParse !== "function" || typeof candidate.parse !== "function") return false;
  const hasZodMarker =
    (typeof candidate._zod === "object" && candidate._zod !== null) ||
    (typeof candidate._def === "object" && candidate._def !== null);
  return hasZodMarker && value instanceof z.ZodType;
}

export const RPC_ERROR_CODES = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_ERROR_MIN: -32099,
  SERVER_ERROR_MAX: -32000,
} as const);

export type RPCErrorCode = (typeof RPC_ERROR_CODES)[keyof typeof RPC_ERROR_CODES];

export function isRPCErrorCode(code: number): code is RPCErrorCode {
  return Object.values(RPC_ERROR_CODES).includes(code as RPCErrorCode);
}

export const RPC_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: RPC_PROTOCOL_VERSION,
  id: "mw-dx.rpc",
  name: "rpc",
  moduleId: "mw-dx.core",
  description: "Bounded timeout JSON-RPC 2.0 client/server with typed validation, HTTP status mapping, cancellation, loopback guard, and no implicit remote endpoints.",
  provides: Object.freeze(["core.rpc.client", "core.rpc.server"]),
  requires: Object.freeze(["core.daemon.discovery"]),
  requiresDaemon: Object.freeze([]),
});