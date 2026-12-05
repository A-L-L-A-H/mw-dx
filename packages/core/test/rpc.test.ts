import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  RPC_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
  JSONRPCRequestSchema,
  JSONRPCResponseSchema,
  RPCRequestEnvelopeSchema,
  RPCResponseEnvelopeSchema,
  RPCTransportErrorCodeSchema,
  createTransportError,
  mapHttpStatusToRpcCode,
  createRPCClient,
  createRPCServer,
  RPC_ERROR_CODES,
  isRPCErrorCode,
  RPC_CAPABILITY_DECLARATION,
  type RPCTransportError,
  type RPCClient,
  type RPCServer,
  type JSONRPCRequest,
  type JSONRPCResponse,
  type RPCRequestEnvelope,
  type RPCResponseEnvelope,
} from "../src/rpc";
import { resolveDaemonConfig, DEFAULT_DAEMON_ENDPOINTS } from "../src/daemon-config";

const json = (payload: unknown, status = 200): Response =>
  Response.json(payload, { status });

const mockFetch = (responses: Map<string, (Response | Error)[]>) => {
  const callCounts = new Map<string, number>();
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const key = `${method}:${url}`;
    const count = callCounts.get(key) ?? 0;
    callCounts.set(key, count + 1);
    const responseList = responses.get(key);
    if (!responseList || count >= responseList.length) {
      return json({ error: "Not mocked" }, 404);
    }
    const response = responseList[count];
    if (response instanceof Error) throw response;
    return response.clone();
  }) as unknown as typeof fetch;
};

describe("RPC Protocol Types & Schemas", () => {
  test("defines protocol version and JSON-RPC version constants", () => {
    expect(RPC_PROTOCOL_VERSION).toBe("2025.12");
    expect(JSON_RPC_VERSION).toBe("2.0");
  });

  test("validates JSON-RPC request envelope", () => {
    const validRequest: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "test.method",
      params: { foo: "bar" },
    };
    const result = JSONRPCRequestSchema.safeParse(validRequest);
    expect(result.success).toBe(true);

    const invalidRequest = { jsonrpc: "1.0", id: 1, method: "test" };
    expect(JSONRPCRequestSchema.safeParse(invalidRequest).success).toBe(false);
  });

  test("validates JSON-RPC response envelope", () => {
    const validResponse: JSONRPCResponse = {
      jsonrpc: "2.0",
      id: 1,
      result: { ok: true },
    };
    expect(JSONRPCResponseSchema.safeParse(validResponse).success).toBe(true);

    const errorResponse: JSONRPCResponse = {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    };
    expect(JSONRPCResponseSchema.safeParse(errorResponse).success).toBe(true);
  });

  test("validates RPC request envelope with protocol version", () => {
    const envelope: RPCRequestEnvelope = {
      protocolVersion: "2025.12",
      request: { jsonrpc: "2.0", id: 1, method: "test", params: {} },
    };
    expect(RPCRequestEnvelopeSchema.safeParse(envelope).success).toBe(true);

    const badVersion = { ...envelope, protocolVersion: "1.0" };
    expect(RPCRequestEnvelopeSchema.safeParse(badVersion).success).toBe(false);
  });

  test("validates RPC response envelope", () => {
    const envelope: RPCResponseEnvelope = {
      protocolVersion: "2025.12",
      response: { jsonrpc: "2.0", id: 1, result: { ok: true } },
    };
    expect(RPCResponseEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  test("validates transport error codes", () => {
    const codes: RPCTransportErrorCode[] = [
      "NETWORK_ERROR",
      "TIMEOUT",
      "CANCELLED",
      "INVALID_RESPONSE",
      "LOOPBACK_VIOLATION",
      "REMOTE_ENDPOINT_REJECTED",
      "SERIALIZATION_ERROR",
      "PROTOCOL_MISMATCH",
      "UNKNOWN_ERROR",
    ];
    for (const code of codes) {
      expect(RPCTransportErrorCodeSchema.safeParse(code).success).toBe(true);
    }
    expect(RPCTransportErrorCodeSchema.safeParse("INVALID_CODE").success).toBe(false);
  });
});

describe("Transport Errors", () => {
  test("creates typed transport errors with metadata", () => {
    const error = createTransportError("TIMEOUT", "Request timed out", {
      endpoint: "http://127.0.0.1:4520",
      method: "test.method",
      requestId: 123,
      status: 408,
    });

    expect(error.code).toBe("TIMEOUT");
    expect(error.message).toBe("Request timed out");
    expect(error.endpoint).toBe("http://127.0.0.1:4520");
    expect(error.method).toBe("test.method");
    expect(error.requestId).toBe(123);
    expect(error.status).toBe(408);
    expect(error).toBeInstanceOf(Error);
  });

  test("maps HTTP status codes to JSON-RPC error codes", () => {
    expect(mapHttpStatusToRpcCode(400)).toBe(-32600); // Invalid Request
    expect(mapHttpStatusToRpcCode(404)).toBe(-32601); // Method Not Found
    expect(mapHttpStatusToRpcCode(408)).toBe(-32603); // Request Timeout
    expect(mapHttpStatusToRpcCode(500)).toBe(-32603); // Internal Error
    expect(mapHttpStatusToRpcCode(503)).toBe(-32603); // Service Unavailable
    expect(mapHttpStatusToRpcCode(999)).toBe(-32603); // Unknown -> Internal Error
  });

  test("defines standard JSON-RPC error codes", () => {
    expect(RPC_ERROR_CODES.PARSE_ERROR).toBe(-32700);
    expect(RPC_ERROR_CODES.INVALID_REQUEST).toBe(-32600);
    expect(RPC_ERROR_CODES.METHOD_NOT_FOUND).toBe(-32601);
    expect(RPC_ERROR_CODES.INVALID_PARAMS).toBe(-32602);
    expect(RPC_ERROR_CODES.INTERNAL_ERROR).toBe(-32603);
    expect(isRPCErrorCode(-32601)).toBe(true);
    expect(isRPCErrorCode(123)).toBe(false);
  });
});

describe("RPC Client", () => {
  let client: RPCClient;

  beforeEach(() => {
    client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      timeoutMs: 1000,
    });
  });

  afterEach(() => {
    client.close();
  });

  test("creates client with loopback endpoint", () => {
    expect(client).toBeDefined();
    expect(typeof client.request).toBe("function");
    expect(typeof client.notify).toBe("function");
    expect(typeof client.close).toBe("function");
  });

  test("rejects remote endpoints without explicit opt-in", () => {
    expect(() =>
      createRPCClient({
        endpoint: "https://daemon.example.com",
        allowRemoteEndpoints: false,
      }),
    ).toThrow("Remote endpoint rejected");
  });

  test("allows remote endpoints with explicit opt-in", () => {
    const client = createRPCClient({
      endpoint: "https://daemon.example.com",
      allowRemoteEndpoints: true,
    });
    expect(client).toBeDefined();
    client.close();
  });

  test("validates loopback endpoints pass through", () => {
    const endpoints = [
      "http://127.0.0.1:4520",
      "http://localhost:4520",
      "http://[::1]:4520",
      "http://[::ffff:127.0.0.1]:4520",
    ];
    for (const endpoint of endpoints) {
      const client = createRPCClient({ endpoint, allowRemoteEndpoints: false });
      expect(client).toBeDefined();
      client.close();
    }
  });

  test("generates unique request IDs", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [
        json({
          protocolVersion: "2025.12",
          response: { jsonrpc: "2.0", id: "test-1", result: { ok: true } },
        }),
        json({
          protocolVersion: "2025.12",
          response: { jsonrpc: "2.0", id: "test-2", result: { ok: true } },
        }),
      ],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    const r1 = await client.request({ method: "test1", params: {}, id: "test-1" });
    const r2 = await client.request({ method: "test2", params: {}, id: "test-2" });

    expect(r1.response.id).toBe("test-1");
    expect(r2.response.id).toBe("test-2");
    client.close();
  });

  test("handles successful request/response cycle", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [
        json({
          protocolVersion: "2025.12",
          response: { jsonrpc: "2.0", id: "generated-id", result: { data: "hello" } },
        }),
      ],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    const result = await client.request<{ data: string }>({
      method: "echo",
      params: { msg: "hello" },
      id: "generated-id",
    });

    expect(result.response.result).toEqual({ data: "hello" });
    expect(result.protocolVersion).toBe("2025.12");
    client.close();
  });

  test("handles RPC error response", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [
        json({
          protocolVersion: "2025.12",
          response: {
            jsonrpc: "2.0",
            id: 1,
            error: { code: -32601, message: "Method not found" },
          },
        }),
      ],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await expect(
      client.request({ method: "nonexistent", id: 1 }),
    ).rejects.toThrow("Method not found");
    client.close();
  });

  test("handles HTTP error status with mapping", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [json({ error: "Not found" }, 404)],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    try {
      await client.request({ method: "test", id: 1 });
    } catch (error) {
      const transportError = error as RPCTransportError;
      expect(transportError.code).toBe("INVALID_RESPONSE");
      expect(transportError.status).toBe(404);
      const rpcCode = (transportError as RPCTransportError & { rpcCode: number }).rpcCode;
      expect(rpcCode).toBe(-32601); // Method Not Found
    }
    client.close();
  });

  test("handles network errors", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await expect(client.request({ method: "test", id: 1 })).rejects.toThrow("Network error");
    client.close();
  });

  test("handles timeout", async () => {
    const fetchImpl = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return json({ ok: true });
    }) as unknown as typeof fetch;

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 50,
    });

    await expect(client.request({ method: "test", id: 1 })).rejects.toThrow("timed out");
    client.close();
  });

  test("handles cancellation via AbortSignal", async () => {
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      await new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
      return json({ ok: true });
    }) as unknown as typeof fetch;

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);

    await expect(
      client.request({ method: "test", id: 1, signal: controller.signal }),
    ).rejects.toThrow("cancelled");
    client.close();
  });

  test("handles invalid response envelope", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [json({ not: "an envelope" }, 200)],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await expect(client.request({ method: "test", id: 1 })).rejects.toThrow("Invalid RPC response");
    client.close();
  });

  test("handles protocol version mismatch", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [
        json({
          protocolVersion: "1.0",
          response: { jsonrpc: "2.0", id: 1, result: {} },
        }),
      ],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await expect(client.request({ method: "test", id: 1 })).rejects.toThrow("Protocol version mismatch");
    client.close();
  });

  test("handles response ID mismatch", async () => {
    const responses = new Map<string, (Response | Error)[]>();
    responses.set(
      "POST:http://127.0.0.1:4520/rpc",
      [
        json({
          protocolVersion: "2025.12",
          response: { jsonrpc: "2.0", id: 999, result: {} },
        }),
      ],
    );

    const fetchImpl = mockFetch(responses);
    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await expect(client.request({ method: "test", id: 1 })).rejects.toThrow("Response ID mismatch");
    client.close();
  });

  test("sends notifications (id: null) without waiting for response", async () => {
    let receivedRequest: Request | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      receivedRequest = req;
      return json({ ok: true }, 202);
    }) as unknown as typeof fetch;

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 1000,
    });

    await client.notify("event.happened", { data: "test" });

    expect(receivedRequest).not.toBeNull();
    const body = await receivedRequest!.json();
    expect(body.request.id).toBeNull();
    expect(body.request.method).toBe("event.happened");
    client.close();
  });

  test("closes client and rejects pending requests", async () => {
    const fetchImpl = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return json({ ok: true });
    }) as unknown as typeof fetch;

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      fetchImpl,
      timeoutMs: 5000,
    });

    const promise = client.request({ method: "slow", id: 1 });
    client.close();

    await expect(promise).rejects.toThrow("RPC client is closed");
  });

  test("uses daemon config for default endpoint", () => {
    const client = createRPCClient({
      daemon: "core",
      config: { timeoutMs: 3000 },
    });
    expect(client).toBeDefined();
    client.close();
  });
});

describe("RPC Server", () => {
  let server: RPCServer;

  beforeEach(() => {
    server = createRPCServer("http://127.0.0.1:4520", { timeoutMs: 1000 });
  });

  afterEach(() => {
    server.stop();
  });

  test("creates server with loopback endpoint", () => {
    expect(server).toBeDefined();
    expect(typeof server.register).toBe("function");
    expect(typeof server.unregister).toBe("function");
    expect(typeof server.handle).toBe("function");
    expect(typeof server.start).toBe("function");
    expect(typeof server.stop).toBe("function");
  });

  test("rejects remote endpoints without explicit opt-in", () => {
    expect(() =>
      createRPCServer("https://daemon.example.com", { allowRemoteEndpoints: false }),
    ).toThrow("Remote endpoint rejected");
  });

  test("registers and handles method", async () => {
    server.register(
      {
        name: "echo",
        inputSchema: z.object({ msg: z.string() }),
        outputSchema: z.object({ echo: z.string() }),
      },
      async (params) => ({ echo: (params as { msg: string }).msg }),
    );

    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "echo",
      params: { msg: "hello" },
    };

    const response = await server.handle(request);

    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(1);
    expect(response.result).toEqual({ echo: "hello" });
  });

  test("returns error for unknown method", async () => {
    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "unknown",
    };

    const response = await server.handle(request);

    expect(response.error?.code).toBe(-32601);
    expect(response.error?.message).toBe("Method not found");
  });

  test("validates input params against schema", async () => {
    server.register(
      {
        name: "strict",
        inputSchema: z.object({ value: z.number().int().positive() }),
      },
      async (params) => params,
    );

    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "strict",
      params: { value: -5 },
    };

    const response = await server.handle(request);

    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toBe("Invalid params");
  });

  test("validates output against schema", async () => {
    server.register(
      {
        name: "badOutput",
        outputSchema: z.object({ required: z.string() }),
      },
      async () => ({ wrong: "type" }),
    );

    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "badOutput",
    };

    const response = await server.handle(request);

    expect(response.error?.code).toBe(-32603);
    expect(response.error?.message).toContain("invalid result");
  });

  test("handles handler throwing error", async () => {
    server.register(
      {
        name: "throws",
      },
      async () => {
        throw new Error("Handler crashed");
      },
    );

    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "throws",
    };

    const response = await server.handle(request);

    expect(response.error?.code).toBe(-32603);
    expect(response.error?.message).toBe("Handler crashed");
  });

  test("handles request cancellation", async () => {
    let abortSignal: AbortSignal;
    server.register(
      {
        name: "slow",
      },
      async (_params, signal) => {
        abortSignal = signal;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { done: true };
      },
    );

    server.start();

    const request: JSONRPCRequest = {
      jsonrpc: "2.0",
      id: 1,
      method: "slow",
    };

    const promise = server.handle(request);
    abortSignal!.dispatchEvent(new Event("abort"));
    const response = await promise;

    expect(response.error?.code).toBe(-32603);
    expect(response.error?.message).toBe("Request cancelled");
  });

  test("handles invalid JSON-RPC request", async () => {
    server.start();

    const request = { jsonrpc: "1.0", id: 1, method: "test" } as unknown as JSONRPCRequest;

    const response = await server.handle(request);

    expect(response.error?.code).toBe(-32600);
    expect(response.error?.message).toBe("Invalid Request");
  });

  test("prevents duplicate method registration", () => {
    server.register({ name: "dup" }, async () => {});
    expect(() => server.register({ name: "dup" }, async () => {})).toThrow("already registered");
  });

  test("unregisters method", async () => {
    server.register({ name: "temp" }, async () => ({ ok: true }));
    server.start();

    let response = await server.handle({ jsonrpc: "2.0", id: 1, method: "temp" });
    expect(response.result).toEqual({ ok: true });

    server.unregister("temp");
    response = await server.handle({ jsonrpc: "2.0", id: 2, method: "temp" });
    expect(response.error?.code).toBe(-32601);
  });

  test("server stop clears methods", async () => {
    server.register({ name: "test" }, async () => {});
    server.start();
    server.stop();

    const response = await server.handle({ jsonrpc: "2.0", id: 1, method: "test" });
    // After stop, methods are cleared, so it should return method not found
    expect(response.error?.code).toBe(-32601);
  });
});

describe("Loopback Guard", () => {
  test("allows all loopback variants", () => {
    const loopbackEndpoints = [
      "http://127.0.0.1:4520",
      "http://localhost:4520",
      "http://[::1]:4520",
      "http://[::ffff:127.0.0.1]:4520",
      "http://127.0.0.1:4520/api",
    ];

    for (const endpoint of loopbackEndpoints) {
      const client = createRPCClient({ endpoint, allowRemoteEndpoints: false });
      expect(client).toBeDefined();
      client.close();
    }
  });

  test("rejects non-loopback without opt-in", () => {
    const remoteEndpoints = [
      "https://api.example.com",
      "http://192.168.1.100:4520",
      "http://10.0.0.1:4520",
      "https://daemon.moonwitness.io",
    ];

    for (const endpoint of remoteEndpoints) {
      expect(() => createRPCClient({ endpoint, allowRemoteEndpoints: false })).toThrow(
        "Remote endpoint rejected",
      );
    }
  });

  test("allows remote with explicit opt-in", () => {
    const client = createRPCClient({
      endpoint: "https://api.example.com",
      allowRemoteEndpoints: true,
    });
    expect(client).toBeDefined();
    client.close();
  });
});

describe("Capability Declaration", () => {
  test("declares RPC capability with correct metadata", () => {
    expect(RPC_CAPABILITY_DECLARATION.protocolVersion).toBe("2025.12");
    expect(RPC_CAPABILITY_DECLARATION.id).toBe("mw-dx.rpc");
    expect(RPC_CAPABILITY_DECLARATION.provides).toContain("core.rpc.client");
    expect(RPC_CAPABILITY_DECLARATION.provides).toContain("core.rpc.server");
    expect(RPC_CAPABILITY_DECLARATION.requires).toContain("core.daemon.discovery");
  });
});

describe("Integration with Daemon Config", () => {
  test("uses daemon config timeout as default", async () => {
    const config = resolveDaemonConfig({ timeoutMs: 500 }, {});
    expect(config.timeoutMs).toBe(500);

    const client = createRPCClient({
      endpoint: "http://127.0.0.1:4520",
      config: { timeoutMs: 500 },
    });
    expect(client).toBeDefined();
    client.close();
  });

  test("uses daemon config allowRemoteEndpoints", () => {
    const config = resolveDaemonConfig(
      { endpoints: { core: "https://remote.example.com" }, allowRemoteEndpoints: true },
      {},
    );
    expect(config.allowRemoteEndpoints).toBe(true);

    const client = createRPCClient({
      endpoint: "https://remote.example.com",
      config: { allowRemoteEndpoints: true },
    });
    expect(client).toBeDefined();
    client.close();
  });
});

import { z } from "zod";