// Dynamic, loopback-first daemon endpoint discovery for the desktop shell.

export type RocksoulDaemonName = "gateway" | "core" | "mcp" | "sandbox" | "rid" | "taskos";
export type EcosystemDaemonId =
  | "mw-rid"
  | "mw-dock"
  | "mw-rocksoul"
  | "mw-taskos"
  | "mw-corpus"
  | "mw-nexus"
  | "mw-lab"
  | "mw-cp"
  | "mw-mission"
  | "mw-stack"
  | "mw-echo"
  | "mw-pocket"
  | "mw-ww";
export type DaemonName = RocksoulDaemonName | EcosystemDaemonId;
export type DaemonId = EcosystemDaemonId;

export type DaemonEndpoints = Partial<Record<DaemonName, string>>;

export interface DaemonConfigInput {
  readonly endpoints?: DaemonEndpoints;
  readonly baseUrls?: DaemonEndpoints;
  readonly allowRemoteEndpoints?: boolean;
  readonly timeoutMs?: number;
  readonly healthPath?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface DaemonConfig {
  readonly endpoints: DaemonEndpoints;
  readonly allowRemoteEndpoints: boolean;
  readonly timeoutMs: number;
  readonly healthPath: string;
  readonly fetchImpl: typeof fetch;
}

export interface DaemonHealth {
  readonly daemon: DaemonName;
  readonly url: string;
  readonly ok: boolean;
  readonly status: number | null;
  readonly latencyMs: number;
  readonly error?: string;
}

export interface FleetHealthSnapshot {
  readonly healthy: boolean;
  readonly daemons: readonly DaemonHealth[];
}

export interface DaemonHealthOptions {
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly healthPath?: string;
  readonly allowRemoteEndpoints?: boolean;
}

export interface DaemonCapabilityDeclaration {
  readonly protocolVersion: "2025.12";
  readonly id: string;
  readonly name: string;
  readonly moduleId: string;
  readonly description: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly requiresDaemon: readonly EcosystemDaemonId[];
}

/** Loopback-only fallback endpoints. Ecosystem ports exist only in these defaults. */
export const DEFAULT_DAEMON_ENDPOINTS: Readonly<Record<RocksoulDaemonName, string>> = Object.freeze({
  gateway: "http://127.0.0.1:4510",
  core: "http://127.0.0.1:4520",
  mcp: "http://127.0.0.1:4530",
  sandbox: "http://127.0.0.1:4540",
  rid: "http://127.0.0.1:4480",
  taskos: "http://127.0.0.1:4550",
});

export const DEFAULT_DAEMON_BASE_URLS = DEFAULT_DAEMON_ENDPOINTS;
export const DEFAULT_BASE_URLS = DEFAULT_DAEMON_ENDPOINTS;
export const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_HEALTH_PATH = "/health";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const IPV4_MAPPED_LOOPBACK = /^::ffff:(?:127\.0\.0\.1|7f00:1)$/i;
const IPV4_MAPPED_LOOPBACK_AUTHORITY = /^::ffff:(?:127\.0\.0\.1|7f00:1)(?::\d{1,5})?$/i;
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;

function isIpv4MappedLoopback(hostname: string): boolean {
  return IPV4_MAPPED_LOOPBACK.test(hostname);
}

export function isLoopbackEndpoint(endpoint: string): boolean {
  // Raw host or malformed unbracketed URL host with an optional port.
  if (IPV4_MAPPED_LOOPBACK_AUTHORITY.test(endpoint)) return true;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    let hostname = url.hostname.toLowerCase();
    hostname = hostname.replace(/^\[|\]$/g, "");

    if (LOOPBACK_HOSTS.has(hostname)) return true;
    if (isIpv4MappedLoopback(hostname)) return true;
    if (IPV4_LOOPBACK.test(hostname)) {
      return hostname.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
    }
    return hostname === "::1";
  } catch {
    // URL without brackets around raw IPv6 (e.g. http://::ffff:127.0.0.1:4520).
    const authorityMatch = endpoint.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/);
    if (!authorityMatch) return false;
    return IPV4_MAPPED_LOOPBACK_AUTHORITY.test(authorityMatch[1]);
  }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

export function normalizeDaemonEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed) throw new Error("Daemon endpoint must not be empty");

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    const rawIpv4Mapped = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(::ffff:(?:127\.0\.0\.1|7f00:1))(?::(\d{1,5}))?(\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/);
    if (!rawIpv4Mapped) throw new Error(`Invalid daemon endpoint: ${trimmed}`);
    const [, protocol, hostname, port, path = ""] = rawIpv4Mapped;
    const portSegment = port ? `:${port}` : "";
    url = new URL(`${protocol}://[${hostname}]${portSegment}${path}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported daemon endpoint protocol: ${url.protocol}`);
  }
  if (url.username || url.password) throw new Error("Daemon endpoint credentials are not allowed");
  url.search = "";
  url.hash = "";
  return trimTrailingSlashes(url.href);
}

function buildDaemonHealthUrl(endpoint: string, healthPath: string): string {
  const url = new URL(endpoint);
  const endpointPath = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  const normalizedHealthPath = healthPath === "/" ? "" : healthPath.replace(/\/+$/, "");
  return `${url.origin}${endpointPath}${normalizedHealthPath}`;
}

function envValue(env: Record<string, string | undefined>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function envNameForDaemon(name: DaemonName): readonly string[] {
  const upper = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  if (name === "gateway" || name === "core" || name === "mcp" || name === "sandbox") {
    return [`MW_DAEMON_${upper}_URL`, `MW_DAEMON_${upper}_ENDPOINT`, `ROCKSOUL_${upper}_URL`, `MW_ROCKSOUL_${upper}_URL`];
  }
  if (name === "rid") return ["MW_DAEMON_RID_URL", "MW_DAEMON_RID_ENDPOINT", "MW_RID_URL"];
  if (name === "taskos") return ["MW_DAEMON_TASKOS_URL", "MW_DAEMON_TASKOS_ENDPOINT", "MW_TASKOS_URL"];
  return [`MW_DAEMON_${upper}_URL`, `MW_DAEMON_${upper}_ENDPOINT`, `${upper}_URL`];
}

function parseJsonEndpoints(value: string | undefined): DaemonEndpoints {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: DaemonEndpoints = {};
    for (const [name, endpoint] of Object.entries(parsed)) {
      if (typeof endpoint === "string") (result as Record<string, string>)[name] = endpoint;
    }
    return result;
  } catch {
    return {};
  }
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizeHealthPath(value: string | undefined): string {
  const path = (value ?? DEFAULT_HEALTH_PATH).trim();
  if (!path) return DEFAULT_HEALTH_PATH;
  return path.startsWith("/") ? path : `/${path}`;
}

/** Resolve explicit endpoint overrides and environment overrides. */
export function resolveDaemonConfig(
  input: DaemonConfigInput = {},
  env: Record<string, string | undefined> = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {},
): DaemonConfig {
  const endpoints: DaemonEndpoints = { ...DEFAULT_DAEMON_ENDPOINTS };
  const jsonEndpoints = parseJsonEndpoints(env.MW_DAEMON_ENDPOINTS ?? env.MW_DAEMON_BASE_URLS);

  // Merge ecosystem and Rocksoul names. baseUrls is a compatibility alias;
  // endpoints is the preferred form and therefore has precedence.
  const allNames = new Set<DaemonName>([
    ...Object.keys(DEFAULT_DAEMON_ENDPOINTS) as RocksoulDaemonName[],
    ...Object.keys(jsonEndpoints) as DaemonName[],
    ...Object.keys(input.baseUrls ?? {}) as DaemonName[],
    ...Object.keys(input.endpoints ?? {}) as DaemonName[],
  ]);

  for (const name of allNames) {
    const explicit = input.endpoints?.[name]
      ?? input.baseUrls?.[name]
      ?? envValue(env, envNameForDaemon(name))
      ?? jsonEndpoints[name];
    // Check if endpoint was explicitly provided (even if empty string)
    const wasExplicitlyProvided = name in (input.endpoints ?? {}) || name in (input.baseUrls ?? {}) || envValue(env, envNameForDaemon(name)) !== undefined || name in jsonEndpoints;
    if (wasExplicitlyProvided) {
      if (!explicit || !explicit.trim()) {
        throw new Error("Daemon endpoint must not be empty");
      }
      endpoints[name] = normalizeDaemonEndpoint(explicit);
    }
  }

  const allowRemoteEndpoints = input.allowRemoteEndpoints
    ?? (["1", "true", "yes", "on"].includes((env.MW_ALLOW_REMOTE_DAEMON_ENDPOINTS
      ?? env.MW_DAEMON_ALLOW_REMOTE_ENDPOINTS
      ?? "").toLowerCase()));

  for (const [name, endpoint] of Object.entries(endpoints)) {
    if (endpoint && !isLoopbackEndpoint(endpoint) && !allowRemoteEndpoints) {
      throw new Error(`Remote daemon endpoint rejected for ${name}: ${endpoint}. Set allowRemoteEndpoints=true explicitly to opt in.`);
    }
  }

  const timeoutMs = input.timeoutMs ?? parsePositiveInt(env.MW_DAEMON_TIMEOUT_MS) ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("Daemon timeoutMs must be a positive number");

  return {
    endpoints,
    allowRemoteEndpoints,
    timeoutMs,
    healthPath: normalizeHealthPath(input.healthPath ?? env.MW_DAEMON_HEALTH_PATH),
    fetchImpl: input.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch),
  };
}

export const loadDaemonConfig = resolveDaemonConfig;
export const createDaemonConfig = resolveDaemonConfig;
export const resolveDaemonEndpointConfig = resolveDaemonConfig;

export async function probeDaemonHealth(
  daemon: DaemonName,
  endpoint: string,
  options: DaemonHealthOptions = {},
): Promise<DaemonHealth> {
  const startedAt = Date.now();
  let url: string;
  try {
    url = normalizeDaemonEndpoint(endpoint);
  } catch (error) {
    return {
      daemon,
      url: endpoint,
      ok: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (!isLoopbackEndpoint(url) && !options.allowRemoteEndpoints) {
    return {
      daemon,
      url,
      ok: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      error: `Remote daemon endpoint rejected: ${url}. Set allowRemoteEndpoints=true explicitly to opt in.`,
    };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  const healthPath = normalizeHealthPath(options.healthPath);

  try {
    const response = await fetchImpl(buildDaemonHealthUrl(url, healthPath), {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    return { daemon, url, ok: response.ok, status: response.status, latencyMs: Date.now() - startedAt };
  } catch (error) {
    return {
      daemon,
      url,
      ok: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function discoverDaemonHealth(
  configOrEndpoints: DaemonConfig | DaemonEndpoints = {},
  options: DaemonHealthOptions = {},
): Promise<FleetHealthSnapshot> {
  const isResolved = "endpoints" in configOrEndpoints;
  const endpoints = isResolved
    ? (configOrEndpoints as DaemonConfig).endpoints
    : (Object.keys(configOrEndpoints).length > 0 ? configOrEndpoints : DEFAULT_DAEMON_ENDPOINTS);
  const timeoutMs = options.timeoutMs
    ?? (isResolved ? (configOrEndpoints as DaemonConfig).timeoutMs : undefined)
    ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl
    ?? (isResolved ? (configOrEndpoints as DaemonConfig).fetchImpl : undefined)
    ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  const healthPath = options.healthPath
    ?? (isResolved ? (configOrEndpoints as DaemonConfig).healthPath : undefined)
    ?? DEFAULT_HEALTH_PATH;
  const allowRemoteEndpoints = options.allowRemoteEndpoints
    ?? (isResolved ? (configOrEndpoints as DaemonConfig).allowRemoteEndpoints : false);

  const entries = Object.entries(endpoints).filter((entry): entry is [DaemonName, string] => typeof entry[1] === "string");
  const daemons = await Promise.all(entries.map(([daemon, endpoint]) => probeDaemonHealth(daemon, endpoint, {
    timeoutMs,
    fetchImpl,
    healthPath,
    allowRemoteEndpoints,
  })));
  return { healthy: daemons.length > 0 && daemons.every((entry) => entry.ok), daemons };
}

export const discoverDaemons = discoverDaemonHealth;
export const getFleetHealth = discoverDaemonHealth;
export const discoverDaemonFleet = discoverDaemonHealth;

export const DAEMON_CAPABILITY_DECLARATIONS: readonly DaemonCapabilityDeclaration[] = Object.freeze([
  Object.freeze({
    protocolVersion: "2025.12",
    id: "mw-dx.daemon.discovery",
    name: "daemon.discovery",
    moduleId: "mw-dx.core",
    description: "Discover loopback daemon endpoints and report health state.",
    provides: Object.freeze(["core.daemon.discovery"]),
    requires: Object.freeze([]),
    requiresDaemon: Object.freeze([]),
  }),
  Object.freeze({
    protocolVersion: "2025.12",
    id: "mw-dx.daemon.rocksoul",
    name: "daemon.rocksoul",
    moduleId: "mw-dx.core",
    description: "Connect to local Rocksoul gateway, core, MCP, sandbox, RID, and TaskOS services.",
    provides: Object.freeze(["core.daemon.rocksoul"]),
    requires: Object.freeze(["core.daemon.discovery"]),
    requiresDaemon: Object.freeze(["mw-rocksoul", "mw-rid", "mw-taskos"]),
  }),
]);

export const DAEMON_CAPABILITIES = DAEMON_CAPABILITY_DECLARATIONS;
export const daemonCapabilityDeclarations = DAEMON_CAPABILITY_DECLARATIONS;
export const getDaemonCapabilities = (): readonly DaemonCapabilityDeclaration[] => DAEMON_CAPABILITY_DECLARATIONS;
