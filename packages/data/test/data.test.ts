import { describe, expect, test } from "bun:test";
import {
  DATA_CAPABILITY_DECLARATION,
  DATA_PROTOCOL_VERSION,
  CorpusDataAdapter,
  DataAdapterError,
  DockDataAdapter,
  NexusDataAdapter,
  createCorpusManifest,
  createCorpusProvenance,
  createCorpusDataAdapter,
  createDockDataAdapter,
  createNexusDataAdapter,
} from "../src/data";
import {
  NEXUS_CAPABILITY_ID,
  NEXUS_PROTOCOL_VERSION,
  createNexusClient,
  createOptionalNexusClient,
} from "../src/nexus-client";
import type { RPCClient, RPCResponseEnvelope } from "../../core/src/rpc";

const jsonResponse = (payload: unknown, init: ResponseInit = {}): Response =>
  Response.json(payload, { status: 200, ...init });

const fetchFromQueue = (queue: Array<Response | Error>) => {
  let calls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    const next = queue.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    return jsonResponse({ error: "not mocked" }, { status: 503 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
};

describe("Data protocol and capability declaration", () => {
  test("declares versioned, baseline-safe data capability", () => {
    expect(DATA_PROTOCOL_VERSION).toBe("2025.12");
    expect(DATA_CAPABILITY_DECLARATION.protocolVersion).toBe(DATA_PROTOCOL_VERSION);
    expect(DATA_CAPABILITY_DECLARATION.id).toBe("mw-dx.data");
    expect(DATA_CAPABILITY_DECLARATION.baselineSafe).toBe(true);
    expect(DATA_CAPABILITY_DECLARATION.requiresDaemon).toEqual([]);
    expect(DATA_CAPABILITY_DECLARATION.provides).toContain("data.dock.collections");
    expect(DATA_CAPABILITY_DECLARATION.provides).toContain("data.corpus.provenance");
    expect(DATA_CAPABILITY_DECLARATION.provides).toContain("data.nexus.call");
  });

  test("nexus client shares protocol identity and exposes explicit capability", () => {
    expect(NEXUS_PROTOCOL_VERSION).toBe(DATA_PROTOCOL_VERSION);
    expect(NEXUS_CAPABILITY_ID).toBe("mw-dx.nexus-client");
  });
});

describe("Corpus provenance and manifests", () => {
  test("creates immutable provenance with normalized sha256 and metadata", () => {
    const provenance = createCorpusProvenance({
      corpusId: "research",
      sha256: "ABC123",
      label: "  Research Corpus  ",
      metadata: { source: "mw-dock", nested: { ok: true } },
    });
    expect(provenance.id).toBe("provenance:research");
    expect(provenance.sha256).toBe("abc123");
    expect(provenance.label).toBe("Research Corpus");
    expect(Object.isFrozen(provenance)).toBe(true);
    expect(provenance.metadata).toEqual({ source: "mw-dock", nested: { ok: true } });
  });

  test("rejects provenance without a sha256 fingerprint", () => {
    expect(() => createCorpusProvenance({ corpusId: "research" })).toThrow(DataAdapterError);
  });

  test("builds a canonical corpus manifest and freezes nested structures", () => {
    const result = createCorpusManifest({
      corpusId: "research",
      manifestPath: "corpus/manifests/research.json",
      sha256: "ABCD",
      artifacts: [{ path: "corpus/reference/a.txt", sha256: "EF01", mediaType: "text/plain", bytes: 12 }],
      metadata: { ontology: "1.0.0" },
    });
    expect(result.ok).toBe(true);
    expect(result.availability).toBe("available");
    expect(result.data?.sha256).toBe("abcd");
    expect(result.data?.artifacts[0]?.sha256).toBe("ef01");
    expect(Object.isFrozen(result.data)).toBe(true);
    expect(Object.isFrozen(result.data?.artifacts)).toBe(true);
    expect(result.data?.provenance.corpusId).toBe("research");
  });

  test("fails closed for empty artifact lists", () => {
    const result = createCorpusManifest({ corpusId: "research", manifestPath: "x.json", artifacts: [], sha256: "abc" });
    expect(result.ok).toBe(false);
    expect(result.availability).toBe("unavailable");
    expect(result.error?.code).toBe("INVALID_INPUT");
    expect(result.error?.service).toBe("corpus");
  });
});

describe("Dock collection adapter", () => {
  test("defaults to loopback and rejects remote endpoints without opt-in", () => {
    const adapter = new DockDataAdapter();
    expect(adapter.endpoint).toBe("http://127.0.0.1:17070");
    expect(() => new DockDataAdapter({ endpoint: "https://dock.example.invalid" })).toThrow(DataAdapterError);
    const remote = new DockDataAdapter({ endpoint: "https://dock.example.invalid", allowRemoteEndpoints: true });
    expect(remote.endpoint).toBe("https://dock.example.invalid");
  });

  test("lists typed collections through injected fetch", async () => {
    const { fetchImpl, calls } = fetchFromQueue([
      jsonResponse({ collections: [{ id: "c1", name: "Research", tags: ["ai"], metadata: { a: 1 } }] }),
    ]);
    const adapter = createDockDataAdapter();
    const result = await adapter.listCollections({ fetchImpl });
    expect(calls()).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.data?.[0]).toEqual({
      id: "c1",
      name: "Research",
      description: "",
      tags: ["ai"],
      metadata: { a: 1 },
      createdAt: "1970-01-01T00:00:00.000Z",
    });
  });

  test("creates a collection with JSON body and normalizes response", async () => {
    const { fetchImpl, calls } = fetchFromQueue([jsonResponse({ id: "c2", name: "Manuscripts" })]);
    const adapter = new DockDataAdapter();
    const result = await adapter.createCollection({ name: "  Manuscripts  ", tags: ["text"] }, { fetchImpl });
    expect(calls()).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.data?.name).toBe("Manuscripts");
    expect(result.data?.description).toBe("");
  });

  test("maps HTTP failures to explicit unavailable results", async () => {
    const { fetchImpl } = fetchFromQueue([jsonResponse({ error: "missing" }, { status: 404 })]);
    const adapter = new DockDataAdapter();
    const result = await adapter.listCollections({ fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.availability).toBe("unavailable");
    expect(result.error?.code).toBe("HTTP_404");
    expect(result.error?.retryable).toBe(false);
  });

  test("maps timeouts and cancellations distinctly", async () => {
    const timeoutFetch = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return jsonResponse([]);
    }) as unknown as typeof fetch;
    const timeoutResult = await new DockDataAdapter().listCollections({ fetchImpl: timeoutFetch, timeoutMs: 5 });
    expect(timeoutResult.error?.code).toBe("TIMEOUT");
    expect(timeoutResult.error?.retryable).toBe(true);

    const controller = new AbortController();
    controller.abort();
    const cancelFetch = (async () => jsonResponse([])) as unknown as typeof fetch;
    const cancelResult = await new DockDataAdapter().listCollections({ fetchImpl: cancelFetch, signal: controller.signal });
    expect(cancelResult.error?.code).toBe("CANCELLED");
  });
});

describe("Corpus data adapter", () => {
  test("publishes validated manifests without requiring a live daemon", async () => {
    const { fetchImpl, calls } = fetchFromQueue([jsonResponse({ sha256: "FFFF" })]);
    const adapter = createCorpusDataAdapter();
    const result = await adapter.publishManifest({
      corpusId: "quran",
      manifestPath: "corpus/manifests/quran.json",
      sha256: "ABCD",
      artifacts: [{ path: "corpus/reference/quran.txt" }],
    }, { fetchImpl });
    expect(calls()).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.data?.sha256).toBe("ffff");
    expect(result.data?.provenance.corpusId).toBe("quran");
  });

  test("invalid manifest never performs a network call", async () => {
    const { fetchImpl, calls } = fetchFromQueue([]);
    const adapter = new CorpusDataAdapter();
    const result = await adapter.publishManifest({
      corpusId: "quran",
      manifestPath: "corpus/manifests/quran.json",
      sha256: "ABCD",
      artifacts: [],
    }, { fetchImpl });
    expect(calls()).toBe(0);
    expect(result.error?.code).toBe("INVALID_INPUT");
  });

  test("rejects remote corpus endpoints by default", () => {
    expect(() => new CorpusDataAdapter({ endpoint: "http://192.168.1.5:17071" })).toThrow(DataAdapterError);
  });
});

describe("Nexus data adapter", () => {
  const envelope = <T>(result: T, id: string | number): RPCResponseEnvelope<T> => ({
    protocolVersion: "2025.12",
    response: { jsonrpc: "2.0", id, result },
  });

  function mockClient(id: string | number, result: unknown, rejectWith?: unknown): RPCClient {
    return {
      async request<T>() {
        if (rejectWith) throw rejectWith;
        return envelope(result as T, id);
      },
      async notify() {},
      close() {},
    };
  }

  test("calls JSON-RPC methods with typed results", async () => {
    const client = mockClient("fixed", { ok: true });
    const adapter = new NexusDataAdapter({ createClient: () => client });
    const result = await adapter.call<{ ok: boolean }>("nexus:ping");
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ ok: true });
  });

  test("maps typed transport errors to nexus-scoped unavailable results", async () => {
    const transportError = Object.assign(new Error("timed out"), { code: "TIMEOUT", retryable: true });
    const adapter = new NexusDataAdapter({ createClient: () => mockClient(1, null, transportError) });
    const result = await adapter.call("nexus:slow");
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      code: "TIMEOUT",
      message: "timed out",
      service: "nexus",
      retryable: true,
      details: undefined,
    });
  });

  test("returns typed error for JSON-RPC error envelopes", async () => {
    const client: RPCClient = {
      async request() {
        return {
          protocolVersion: "2025.12",
          response: {
            jsonrpc: "2.0",
            id: "fixed",
            error: { code: -32601, message: "Method not found" },
          },
        };
      },
      async notify() {},
      close() {},
    };
    const adapter = new NexusDataAdapter({ createClient: () => client, endpoint: "http://127.0.0.1:4530" });
    const result = await adapter.call("nexus:missing");
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("RPC_-32601");
    expect(result.error?.message).toBe("Method not found");
  });

  test("rejects remote nexus endpoints unless explicitly enabled", () => {
    expect(() => new NexusDataAdapter({ endpoint: "https://nexus.example.invalid" })).toThrow(DataAdapterError);
    const adapter = new NexusDataAdapter({
      endpoint: "https://nexus.example.invalid",
      allowRemoteEndpoints: true,
    });
    expect(adapter.endpoint).toBe("https://nexus.example.invalid");
  });

  test("healthy result passes through health helper", async () => {
    const health = { ok: true, status: 200, latencyMs: 3, service: "nexus" };
    const adapter = new NexusDataAdapter({ createClient: () => mockClient("h", health) });
    const result = await adapter.health();
    expect(result.ok).toBe(true);
    expect(result.data).toEqual(health);
  });

  test("nexus client wrapper uses one adapter and exposes raw transport", async () => {
    const client = mockClient("w", { value: 42 });
    const nexus = createNexusClient({ createClient: () => client });
    const result = await nexus.request<{ value: number }>("nexus:value");
    expect(result.data?.value).toBe(42);
    expect(nexus.raw()).toBe(client);

    const invalid = await nexus.request("  ");
    expect(invalid.error?.code).toBe("INVALID_INPUT");
  });

  test("optional client returns null for rejected remote endpoints", () => {
    expect(createOptionalNexusClient({ endpoint: "https://nexus.example.invalid" })).toBeNull();
  });
});
