export type DesktopMode = "baseline" | "daemon" | "mesh";

export type CapabilitySurface =
  | "filesystem"
  | "editor"
  | "terminal"
  | "daemon-rpc"
  | "daemon-git"
  | "daemon-terminal"
  | "mesh-rpc"
  | "mesh-peers";

export interface DaemonFleetHealth {
  available: boolean;
  meshAvailable: boolean;
}

export type IpcModeErrorCode =
  | "INVALID_MODE"
  | "INVALID_ARGUMENT"
  | "DAEMON_FLEET_UNAVAILABLE"
  | "MESH_TRANSPORT_UNAVAILABLE";

export interface IpcModeError {
  code: IpcModeErrorCode;
  message: string;
}

export interface IpcModeStatus {
  mode: DesktopMode;
  requestedMode: DesktopMode;
  activeMode: DesktopMode;
  daemonFleet: DaemonFleetHealth;
  daemonOnlyLoaded: boolean;
  baselineModulesActive: boolean;
  capabilities: CapabilitySurface[];
}

export interface IpcModeResult {
  ok: boolean;
  status?: IpcModeStatus;
  error?: IpcModeError;
}

const BASELINE_CAPABILITIES: readonly CapabilitySurface[] = [
  "filesystem",
  "editor",
  "terminal",
];

const DAEMON_CAPABILITIES: readonly CapabilitySurface[] = [
  "daemon-rpc",
  "daemon-git",
  "daemon-terminal",
];

const MESH_CAPABILITIES: readonly CapabilitySurface[] = ["mesh-rpc", "mesh-peers"];

const MODES: readonly DesktopMode[] = ["baseline", "daemon", "mesh"];

export const IPC_MODE_EVENT = "ipc:mode";
export const IPC_STATUS_COMMAND = "ipc:status";
export const IPC_MODE_SET_COMMAND = "ipc:mode:set";
export const IPC_CAPABILITIES_COMMAND = "ipc:capabilities";

export function isDesktopMode(value: unknown): value is DesktopMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

export function parseDesktopMode(value: unknown): DesktopMode {
  if (!isDesktopMode(value)) {
    throw new Error(`mode must be one of baseline, daemon, mesh; got ${String(value)}`);
  }
  return value;
}

export function unavailableDaemonFleet(): DaemonFleetHealth {
  return { available: false, meshAvailable: false };
}

export function capabilitiesFor(
  mode: DesktopMode,
  daemonOnlyLoaded: boolean,
): CapabilitySurface[] {
  const capabilities: CapabilitySurface[] = [...BASELINE_CAPABILITIES];
  if (!daemonOnlyLoaded) {
    return capabilities;
  }
  capabilities.push(...DAEMON_CAPABILITIES);
  if (mode === "mesh") {
    capabilities.push(...MESH_CAPABILITIES);
  }
  return capabilities;
}

export function initialModeStatus(): IpcModeStatus {
  const daemonFleet = unavailableDaemonFleet();
  return {
    mode: "baseline",
    requestedMode: "baseline",
    activeMode: "baseline",
    daemonFleet,
    daemonOnlyLoaded: false,
    baselineModulesActive: true,
    capabilities: capabilitiesFor("baseline", false),
  };
}

function resultError(code: IpcModeErrorCode, message: string): IpcModeResult {
  return { ok: false, error: { code, message } };
}

/**
 * Resolve a requested desktop mode against daemon availability.
 *
 * Daemon connection loss degrades to baseline and unloads daemon-only
 * capability surfaces. Baseline modules are always left active.
 */
export function resolveModeStatus(
  requested: DesktopMode,
  daemonFleet: DaemonFleetHealth,
): IpcModeResult {
  if ((requested === "daemon" || requested === "mesh") && !daemonFleet.available) {
    return resultError(
      "DAEMON_FLEET_UNAVAILABLE",
      `mode \`${requested}\` requires an available daemon fleet; baseline remains active`,
    );
  }
  if (requested === "mesh" && !daemonFleet.meshAvailable) {
    return resultError(
      "MESH_TRANSPORT_UNAVAILABLE",
      "mesh mode requires an explicit mesh transport; baseline remains active",
    );
  }
  const status: IpcModeStatus = {
    mode: requested,
    requestedMode: requested,
    activeMode: requested,
    daemonFleet: { ...daemonFleet },
    daemonOnlyLoaded: requested !== "baseline",
    baselineModulesActive: true,
    capabilities: capabilitiesFor(requested, requested !== "baseline"),
  };
  return { ok: true, status };
}

/** Apply a fleet health update; never terminates baseline modules. */
export function applyDaemonFleetHealth(
  current: IpcModeStatus,
  daemonFleet: DaemonFleetHealth,
): IpcModeStatus {
  const requested = current.requestedMode;
  if (requested !== "baseline" && !daemonFleet.available) {
    return initialModeStatus();
  }
  if (requested === "mesh" && !daemonFleet.meshAvailable) {
    const resolved = resolveModeStatus("daemon", daemonFleet);
    return resolved.status ?? initialModeStatus();
  }
  const resolved = resolveModeStatus(requested, daemonFleet);
  return resolved.status ?? initialModeStatus();
}

/** Explicitly unload daemon-only surfaces and return to baseline. */
export function unloadDaemonSurfaces(): IpcModeStatus {
  return initialModeStatus();
}

/**
 * Decide which capability surfaces remain loaded for a feature set and fleet
 * health snapshot. Use this before mounting daemon-only UI modules.
 */
export function modeFromFeatures(
  features: readonly string[],
  daemonFleet: DaemonFleetHealth = unavailableDaemonFleet(),
): IpcModeResult {
  if (!features.includes("daemon-enhanced")) {
    return { ok: true, status: initialModeStatus() };
  }
  return resolveModeStatus("daemon", daemonFleet);
}

/** Convert an IPC mode event payload into a typed status. */
export function statusFromEvent(payload: unknown): IpcModeStatus | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const value = payload as Record<string, unknown>;
  if (!isDesktopMode(value.activeMode) || !isDesktopMode(value.requestedMode)) {
    return null;
  }
  const fleetRaw = value.daemonFleet;
  const fleetObject =
    typeof fleetRaw === "object" && fleetRaw !== null
      ? (fleetRaw as Record<string, unknown>)
      : {};
  const daemonFleet: DaemonFleetHealth = {
    available: fleetObject.available === true,
    meshAvailable: fleetObject.meshAvailable === true,
  };
  const capabilities: CapabilitySurface[] = Array.isArray(value.capabilities)
    ? value.capabilities.filter(
        (entry): entry is CapabilitySurface =>
          typeof entry === "string" &&
          [...BASELINE_CAPABILITIES, ...DAEMON_CAPABILITIES, ...MESH_CAPABILITIES].includes(
            entry as CapabilitySurface,
          ),
      )
    : capabilitiesFor(value.activeMode, value.daemonOnlyLoaded === true);
  return {
    mode: value.activeMode,
    requestedMode: value.requestedMode,
    activeMode: value.activeMode,
    daemonFleet,
    daemonOnlyLoaded: value.daemonOnlyLoaded === true,
    baselineModulesActive: value.baselineModulesActive !== false,
    capabilities,
  };
}
