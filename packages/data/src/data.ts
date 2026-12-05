/**
 * Typed data adapters for the local dock/corpus surfaces and the nexus HTTP
 * daemon. These adapters are deliberately transport-only: no ORM, no ambient
 * daemon requirement, and explicit `unavailable` results when a service is
 * absent or misconfigured.
 */

import {
  createRPCClient,
  type RPCClient,
} from "../../core/src/rpc";
import { isLoopbackEndpoint, normalizeDaemonEndpoint } from "../../core/src/daemon-config";

export const DATA_PROTOCOL_VERSION = "2025.12" as const;
export const DATA_CAPABILITY_ID = "mw-dx.data" as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type DataAvailability = "available" | "unavailable";
export type DataAdapterName = "dock" | "corpus" | "nexus";

export interface DataError {
  readonly code: string;
  readonly message: string;
  readonly service: DataAdapterName;
  readonly retryable: boolean;
  readonly details?: JsonValue;
}

export interface DataResult<T> {
  readonly ok: boolean;
  readonly availability: DataAvailability;
  readonly data?: T;
  readonly error?: DataError;
}

export interface DataRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface CorpusProvenanceInput {
  readonly corpusId: string;
  readonly manifestPath?: string;
  readonly sha256?: string;
  readonly label?: string;
  readonly metadata?: JsonObject;
}

export interface CorpusProvenanceRecord {
  readonly id: string;
  readonly corpusId: string;
  readonly manifestPath: string;
  readonly sha256: string;
  readonly label: string;
  readonly metadata: JsonObject;
  readonly recordedAt: string;
}

export interface SourceArtifactDescriptor {
  readonly path: string;
  readonly sha256?: string;
  readonly mediaType?: string;
  readonly bytes?: number;
}

export interface CorpusManifestInput {
  readonly corpusId: string;
  readonly manifestPath: string;
  readonly sha256?: string;
  readonly artifacts: readonly SourceArtifactDescriptor[];
  readonly metadata?: JsonObject;
}

export interface CorpusManifest {
  readonly corpusId: string;
  readonly manifestPath: string;
  readonly sha256: string;
  readonly artifacts: readonly SourceArtifactDescriptor[];
  readonly metadata: JsonObject;
  readonly provenance: CorpusProvenanceRecord;
}

export interface DockCollectionInput {
  readonly name: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly metadata?: JsonObject;
}

export interface DockCollection {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly metadata: JsonObject;
  readonly createdAt: string;
}

export interface NexusHealth {
  readonly ok: boolean;
  readonly status: number;
  readonly latencyMs: number;
  readonly service?: string;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_DOCK_ENDPOINT = "http://127.0.0.1:17070";
const DEFAULT_CORPUS_ENDPOINT = "http://127.0.0.1:17071";
const DEFAULT_NEXUS_ENDPOINT = "http://127.0.0.1:4530";

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asJsonValue(value: unknown, fallback: JsonValue = null): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (Array.isArray(value)) return value.map((entry) => asJsonValue(entry, fallback));
  if (isRecord(value)) {
    const result: JsonObject = {};
    for (const [key, entry] of Object.entries(value)) result[key] = asJsonValue(entry, fallback);
    return result;
  }
  return fallback;
}

function asJsonObject(value: unknown): JsonObject {
  const normalized = asJsonValue(value, {});
  return isRecord(normalized) ? normalized : {};
}

function nonEmptyString(service: DataAdapterName, value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new DataAdapterError(service, "INVALID_INPUT", `${fieldName} must be a non-empty string`, false);
  }
  return value.trim();
}

function timeoutMsFrom(value: number | undefined): number {
  const timeout = value ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new DataAdapterError("nexus", "INVALID_INPUT", "timeoutMs must be positive", false);
  }
  return timeout;
}

export class DataAdapterError extends Error implements DataError {
  readonly code: string;
  readonly service: DataAdapterName;
  readonly retryable: boolean;
  readonly details?: JsonValue;

  constructor(
    service: DataAdapterName,
    code: string,
    message: string,
    retryable: boolean,
    details?: JsonValue,
  ) {
    super(message);
    this.name = "DataAdapterError";
    this.code = code;
    this.service = service;
    this.retryable = retryable;
    this.details = details;
  }
}

function errorFromUnknown(service: DataAdapterName, error: unknown): DataAdapterError {
  if (error instanceof DataAdapterError) return error;
  if (isRecord(error) && typeof error.code === "string") {
    return new DataAdapterError(
      service,
      error.code,
      typeof error.message === "string" ? error.message : "Data adapter failed",
      error.retryable === true,
      error.details,
    );
  }
  return new DataAdapterError(
    service,
    "INTERNAL_ERROR",
    error instanceof Error ? error.message : String(error),
    false,
  );
}

function success<T>(data: T): DataResult<T> {
  return { ok: true, availability: "available", data };
}

function failure<T>(service: DataAdapterName, error: unknown): DataResult<T> {
  return { ok: false, availability: "unavailable", error: errorFromUnknown(service, error) };
}

function safeEndpoint(service: DataAdapterName, endpoint: string, allowRemote: boolean): string {
  const normalized = normalizeDaemonEndpoint(endpoint);
  if (!allowRemote && !isLoopbackEndpoint(normalized)) {
    throw new DataAdapterError(
      service,
      "REMOTE_ENDPOINT_REJECTED",
      `${service} endpoint must be loopback unless remote endpoints are explicitly enabled`,
      false,
    );
  }
  return normalized;
}

function joinUrl(endpoint: string, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${endpoint}${normalizedPath}`;
}

async function fetchJson(
  service: DataAdapterName,
  endpoint: string,
  path: string,
  init: RequestInit,
  options: DataRequestOptions,
): Promise<unknown> {
  const timeout = timeoutMsFrom(options.timeoutMs);
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });
  if (options.signal?.aborted) controller.abort();

  const timer = setTimeout(() => controller.abort(), timeout);
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  if (options.signal?.aborted) {
    clearTimeout(timer);
    throw new DataAdapterError(service, "CANCELLED", `${service} request cancelled`, false);
  }
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await Promise.race([
      fetchImpl(joinUrl(endpoint, path), {
        ...init,
        signal: controller.signal,
      }),
      new Promise<never>((_, rejectTimeout) => {
        timeoutHandle = setTimeout(
          () => rejectTimeout(new DataAdapterError(service, "TIMEOUT", `${service} request timed out`, true)),
          timeout,
        );
      }),
    ]);
    if (!response.ok) {
      throw new DataAdapterError(
        service,
        `HTTP_${response.status}`,
        `${service} HTTP request failed with status ${response.status}`,
        response.status >= 500 || response.status === 429,
      );
    }
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new DataAdapterError(service, "INVALID_JSON", `${service} returned invalid JSON`, false);
    }
  } catch (error) {
    if (error instanceof DataAdapterError) throw error;
    if (controller.signal.aborted && options.signal?.aborted) {
      throw new DataAdapterError(service, "CANCELLED", `${service} request cancelled`, false);
    }
    if (controller.signal.aborted) {
      throw new DataAdapterError(service, "TIMEOUT", `${service} request timed out`, true);
    }
    throw new DataAdapterError(
      service,
      "NETWORK_ERROR",
      error instanceof Error ? error.message : String(error),
      true,
    );
  } finally {
    clearTimeout(timer);
    if (timeoutHandle) clearTimeout(timeoutHandle);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}

/** Validate and freeze corpus provenance metadata without touching a database. */
export function createCorpusProvenance(input: CorpusProvenanceInput): CorpusProvenanceRecord {
  const corpusId = nonEmptyString("corpus", input.corpusId, "corpusId");
  const manifestPath = nonEmptyString("corpus", input.manifestPath ?? `corpus/manifests/${corpusId}.json`, "manifestPath");
  const sha256 = nonEmptyString("corpus", input.sha256 ?? "", "sha256");
  return Object.freeze({
    id: `provenance:${corpusId}`,
    corpusId,
    manifestPath,
    sha256: sha256.toLowerCase(),
    label: input.label?.trim() || corpusId,
    metadata: Object.freeze(asJsonObject(input.metadata)),
    recordedAt: new Date(0).toISOString(),
  });
}

/** Build a canonical, immutable corpus manifest from a source artifact list. */
export function createCorpusManifest(input: CorpusManifestInput): DataResult<CorpusManifest> {
  try {
    const corpusId = nonEmptyString("corpus", input.corpusId, "corpusId");
    const manifestPath = nonEmptyString("corpus", input.manifestPath, "manifestPath");
    const artifacts = input.artifacts.map((artifact) => ({
      path: nonEmptyString("corpus", artifact.path, "artifact.path"),
      sha256: artifact.sha256?.toLowerCase(),
      mediaType: artifact.mediaType,
      bytes: artifact.bytes,
    }));
    if (!artifacts.length) {
      throw new DataAdapterError("corpus", "INVALID_INPUT", "artifacts must not be empty", false);
    }
    const provenance = createCorpusProvenance({
      corpusId,
      manifestPath,
      sha256: input.sha256,
      metadata: input.metadata,
    });
    return success(Object.freeze({
      corpusId,
      manifestPath,
      sha256: provenance.sha256,
      artifacts: Object.freeze(artifacts),
      metadata: Object.freeze(asJsonObject(input.metadata)),
      provenance,
    }));
  } catch (error) {
    return failure("corpus", error);
  }
}

export interface DockDataAdapterConfig {
  readonly endpoint?: string;
  readonly allowRemoteEndpoints?: boolean;
}

/** Dock collection adapter: creates and lists collections over the dock HTTP surface. */
export class DockDataAdapter {
  readonly endpoint: string;
  readonly allowRemoteEndpoints: boolean;

  constructor(config: DockDataAdapterConfig = {}) {
    this.allowRemoteEndpoints = config.allowRemoteEndpoints ?? false;
    this.endpoint = safeEndpoint("dock", config.endpoint ?? DEFAULT_DOCK_ENDPOINT, this.allowRemoteEndpoints);
  }

  async listCollections(options: DataRequestOptions = {}): Promise<DataResult<readonly DockCollection[]>> {
    try {
      const payload = await fetchJson("dock", this.endpoint, "/collections", { method: "GET" }, options);
      const entries = Array.isArray(payload) ? payload : isRecord(payload) && Array.isArray(payload.collections) ? payload.collections : [];
      return success(Object.freeze(entries.map((entry) => normalizeCollection(entry))));
    } catch (error) {
      return failure("dock", error);
    }
  }

  async createCollection(input: DockCollectionInput, options: DataRequestOptions = {}): Promise<DataResult<DockCollection>> {
    try {
      const name = nonEmptyString("dock", input.name, "name");
      const payload = await fetchJson(
        "dock",
        this.endpoint,
        "/collections",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            description: input.description ?? "",
            tags: input.tags ?? [],
            metadata: asJsonObject(input.metadata),
          }),
        },
        options,
      );
      return success(normalizeCollection(payload, name));
    } catch (error) {
      return failure("dock", error);
    }
  }
}

export interface CorpusDataAdapterConfig {
  readonly endpoint?: string;
  readonly allowRemoteEndpoints?: boolean;
}

/** Corpus adapter: publishes validated provenance manifests to the corpus HTTP surface. */
export class CorpusDataAdapter {
  readonly endpoint: string;
  readonly allowRemoteEndpoints: boolean;

  constructor(config: CorpusDataAdapterConfig = {}) {
    this.allowRemoteEndpoints = config.allowRemoteEndpoints ?? false;
    this.endpoint = safeEndpoint("corpus", config.endpoint ?? DEFAULT_CORPUS_ENDPOINT, this.allowRemoteEndpoints);
  }

  async publishManifest(input: CorpusManifestInput, options: DataRequestOptions = {}): Promise<DataResult<CorpusManifest>> {
    const built = createCorpusManifest(input);
    if (!built.ok || !built.data) return built;
    try {
      const payload = await fetchJson(
        "corpus",
        this.endpoint,
        "/manifests",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(built.data),
        },
        options,
      );
      return success(isRecord(payload) ? mergeManifest(built.data, payload) : built.data);
    } catch (error) {
      return failure("corpus", error);
    }
  }
}

export interface NexusDataAdapterConfig {
  readonly endpoint?: string;
  readonly allowRemoteEndpoints?: boolean;
  readonly timeoutMs?: number;
  readonly createClient?: (endpoint: string, timeoutMs: number) => RPCClient;
}

/** Nexus adapter: explicit JSON-RPC client with optional/unavailable degradation. */
export class NexusDataAdapter {
  readonly endpoint: string;
  readonly allowRemoteEndpoints: boolean;
  readonly timeoutMs: number;
  private readonly client: RPCClient;

  constructor(config: NexusDataAdapterConfig = {}) {
    this.allowRemoteEndpoints = config.allowRemoteEndpoints ?? false;
    this.endpoint = safeEndpoint("nexus", config.endpoint ?? DEFAULT_NEXUS_ENDPOINT, this.allowRemoteEndpoints);
    this.timeoutMs = timeoutMsFrom(config.timeoutMs);
    this.client = config.createClient?.(this.endpoint, this.timeoutMs)
      ?? createRPCClient({
        endpoint: this.endpoint,
        timeoutMs: this.timeoutMs,
        allowRemoteEndpoints: this.allowRemoteEndpoints,
      });
  }

  async call<T>(method: string, params?: JsonObject, options: DataRequestOptions = {}): Promise<DataResult<T>> {
    try {
      const response = await this.client.request<T>({
        method,
        params: params ?? {},
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      });
      const envelope = response.response;
      if (envelope.error) {
        return {
          ok: false,
          availability: "unavailable",
          error: {
            code: `RPC_${envelope.error.code}`,
            message: envelope.error.message,
            service: "nexus",
            retryable: false,
            details: asJsonValue(envelope.error.data),
          },
        };
      }
      return success(envelope.result as T);
    } catch (error) {
      if (isRecord(error) && typeof error.code === "string" && typeof error.message === "string") {
        return {
          ok: false,
          availability: "unavailable",
          error: {
            code: error.code,
            message: error.message,
            service: "nexus",
            retryable: error.retryable === true,
            details: error.details,
          },
        };
      }
      return failure("nexus", error);
    }
  }

  async health(options: DataRequestOptions = {}): Promise<DataResult<NexusHealth>> {
    try {
      const response = await this.call<NexusHealth>("nexus:health", {}, options);
      return response;
    } catch (error) {
      return failure("nexus", error);
    }
  }

  rawClient(): RPCClient {
    return this.client;
  }
}

function normalizeCollection(payload: unknown, fallbackName?: string): DockCollection {
  const record = isRecord(payload) ? payload : {};
  const name = typeof record.name === "string" && record.name.trim() ? record.name : fallbackName ?? "untitled";
  const tags = Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [];
  return Object.freeze({
    id: typeof record.id === "string" && record.id ? record.id : `collection:${name}`,
    name,
    description: typeof record.description === "string" ? record.description : "",
    tags: Object.freeze(tags),
    metadata: Object.freeze(asJsonObject(record.metadata)),
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
  });
}

function mergeManifest(base: CorpusManifest, payload: JsonObject): CorpusManifest {
  return Object.freeze({
    ...base,
    sha256: typeof payload.sha256 === "string" && payload.sha256 ? payload.sha256.toLowerCase() : base.sha256,
    metadata: Object.freeze(asJsonObject(payload.metadata ?? base.metadata)),
  });
}

export const DATA_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: DATA_PROTOCOL_VERSION,
  id: DATA_CAPABILITY_ID,
  name: "dock-corpus-nexus-data",
  moduleId: "packages/data",
  description: "Typed dock collection, corpus provenance, and nexus JSON-RPC adapters.",
  provides: [
    "data.dock.collections",
    "data.corpus.provenance",
    "data.nexus.call",
  ],
  requires: [],
  requiresDaemon: [],
  optionalDaemons: ["mw-dock", "mw-corpus", "mw-nexus"],
  baselineSafe: true,
});

export function createDockDataAdapter(config?: DockDataAdapterConfig): DockDataAdapter {
  return new DockDataAdapter(config);
}

export function createCorpusDataAdapter(config?: CorpusDataAdapterConfig): CorpusDataAdapter {
  return new CorpusDataAdapter(config);
}

export function createNexusDataAdapter(config?: NexusDataAdapterConfig): NexusDataAdapter {
  return new NexusDataAdapter(config);
}
