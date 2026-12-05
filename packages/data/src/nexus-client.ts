/**
 * Nexus HTTP/JSON-RPC client entry point.
 *
 * Reuses the typed RPC transport from packages/core and exposes a narrow,
 * explicitly optional data-client surface. No ambient daemon connection is
 * created until a caller constructs an adapter.
 */

import {
  DATA_CAPABILITY_DECLARATION,
  DataAdapterError,
  NexusDataAdapter,
  type DataResult,
  type JsonObject,
  type NexusDataAdapterConfig,
  type NexusHealth,
} from "./data";

export {
  DATA_CAPABILITY_DECLARATION,
  DataAdapterError,
  DATA_PROTOCOL_VERSION,
  type DataError,
  type DataRequestOptions,
  type DataResult,
  type JsonObject,
  type JsonValue,
  type NexusHealth,
} from "./data";

export const NEXUS_PROTOCOL_VERSION = DATA_CAPABILITY_DECLARATION.protocolVersion;
export const NEXUS_CAPABILITY_ID = "mw-dx.nexus-client" as const;

export type NexusClientOptions = NexusDataAdapterConfig;

export interface NexusClient {
  readonly endpoint: string;
  request<T>(method: string, params?: JsonObject): Promise<DataResult<T>>;
  health(): Promise<DataResult<NexusHealth>>;
  raw(): ReturnType<NexusDataAdapter["rawClient"]>;
}

/** Create a bounded nexus client. Failures are returned as typed results. */
export function createNexusClient(options: NexusClientOptions = {}): NexusClient {
  const adapter = new NexusDataAdapter(options);

  return {
    endpoint: adapter.endpoint,
    async request<T>(method: string, params?: JsonObject): Promise<DataResult<T>> {
      if (!method.trim()) {
        return {
          ok: false,
          availability: "unavailable",
          error: { code: "INVALID_INPUT", message: "method must be non-empty", service: "nexus", retryable: false },
        };
      }
      return adapter.call<T>(method, params);
    },
    async health(): Promise<DataResult<NexusHealth>> {
      return adapter.health();
    },
    raw(): ReturnType<NexusDataAdapter["rawClient"]> {
      return adapter.rawClient();
    },
  };
}

export function createOptionalNexusClient(options: NexusClientOptions = {}): NexusClient | null {
  try {
    return createNexusClient(options);
  } catch (error) {
    if (error instanceof DataAdapterError && error.code === "REMOTE_ENDPOINT_REJECTED") return null;
    throw error;
  }
}
