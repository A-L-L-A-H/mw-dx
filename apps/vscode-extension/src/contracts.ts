/**
 * VS Code bridge adapters for the shared MoonWitness DX contracts.
 *
 * This module is the single mapping surface between VS Code command/view IDs
 * and the protocolVersion `2025.12` types owned by `@moonwitness/dx-contracts`.
 * It deliberately imports the package source instead of redefining schemas:
 * protocol validation stays in the shared package.
 */
import {
  CapabilityDeclarationSchema,
  CapabilityManifestSchema,
  DX_PACKAGE_SURFACE,
  DX_PROTOCOL_JSON_SCHEMAS,
  DX_PROTOCOL_VERSION,
  EventEnvelopeSchema,
  isCompatible,
} from "../../../packages/dx-contracts/src/index";

export type VscodeCapabilityDeclaration = ReturnType<typeof CapabilityDeclarationSchema.parse>;
export type VscodeCapabilityManifest = ReturnType<typeof CapabilityManifestSchema.parse>;
export type VscodeEventEnvelope = ReturnType<typeof EventEnvelopeSchema.parse>;
export type VscodeProtocolVersion = typeof DX_PROTOCOL_VERSION;

/** The exact DX package surface consumed by this extension. */
export const EXTENSION_DX_SURFACE = Object.freeze({
  ...DX_PACKAGE_SURFACE,
  eventEnvelopeJsonSchema: DX_PROTOCOL_JSON_SCHEMAS.eventEnvelope,
});

export const VSCODE_EXTENSION_MODULE_ID = "moonwitness.vscode.antigravity" as const;

export const VSCODE_COMMAND_IDS = Object.freeze({
  refreshTaskosTree: "moonwitness.refreshTaskosTree",
  refreshBoardFeed: "moonwitness.refreshBoardFeed",
} as const);
export type VscodeCommandId = (typeof VSCODE_COMMAND_IDS)[keyof typeof VSCODE_COMMAND_IDS];

export const VSCODE_VIEW_IDS = Object.freeze({
  taskosTree: "moonwitness.taskosTree",
  boardFeed: "moonwitness.boardFeed",
} as const);
export type VscodeViewId = (typeof VSCODE_VIEW_IDS)[keyof typeof VSCODE_VIEW_IDS];

const COMMAND_CAPABILITY_IDS = Object.freeze({
  [VSCODE_COMMAND_IDS.refreshTaskosTree]: "moonwitness.vscode.taskos.refresh",
  [VSCODE_COMMAND_IDS.refreshBoardFeed]: "moonwitness.vscode.board.refresh",
} as const);

/**
 * Capability declarations are validated by the imported DX schema, so a wrong
 * protocolVersion, moduleId, or empty `provides` list is rejected at load time.
 */
export const VSCODE_EXTENSION_CAPABILITIES: readonly VscodeCapabilityDeclaration[] = Object.freeze([
  CapabilityDeclarationSchema.parse({
    protocolVersion: DX_PROTOCOL_VERSION,
    id: COMMAND_CAPABILITY_IDS[VSCODE_COMMAND_IDS.refreshTaskosTree],
    name: "MoonWitness: Refresh .plan TaskOS Tree",
    moduleId: VSCODE_EXTENSION_MODULE_ID,
    description: "Refreshes the TaskOS tree from the local .plan surface.",
    provides: [`command:${VSCODE_COMMAND_IDS.refreshTaskosTree}`],
    requires: [],
    requiresDaemon: [],
  }),
  CapabilityDeclarationSchema.parse({
    protocolVersion: DX_PROTOCOL_VERSION,
    id: COMMAND_CAPABILITY_IDS[VSCODE_COMMAND_IDS.refreshBoardFeed],
    name: "MoonWitness: Refresh Board Feed",
    moduleId: VSCODE_EXTENSION_MODULE_ID,
    description: "Refreshes the local mw-dock board feed.",
    provides: [`command:${VSCODE_COMMAND_IDS.refreshBoardFeed}`],
    requires: [],
    requiresDaemon: ["mw-dock"],
  }),
]);

/** A validated protocolVersion 2025.12 capability manifest for the extension. */
export function extensionCapabilityManifest(): VscodeCapabilityManifest {
  return CapabilityManifestSchema.parse({
    protocolVersion: DX_PROTOCOL_VERSION,
    declarations: VSCODE_EXTENSION_CAPABILITIES.map((declaration) => ({ ...declaration })),
    capabilities: VSCODE_EXTENSION_CAPABILITIES.map((declaration) => ({
      capability: declaration.provides[0] ?? declaration.id,
      moduleId: declaration.moduleId,
    })),
  });
}

/** Strict protocol gate: only the shared package's version is accepted. */
export function assertProtocolVersion(value: unknown): VscodeProtocolVersion {
  if (value !== DX_PROTOCOL_VERSION) {
    throw new Error(`Unsupported DX protocol version: ${String(value)}; expected ${DX_PROTOCOL_VERSION}`);
  }
  return DX_PROTOCOL_VERSION;
}

/** Non-throwing compatibility check against the shared DX contract. */
export function isProtocolCompatible(value: unknown): boolean {
  return isCompatible({ protocolVersion: value }, { protocolVersion: DX_PROTOCOL_VERSION });
}

export function isVscodeCommandId(value: unknown): value is VscodeCommandId {
  if (typeof value !== "string") return false;
  return Object.values(VSCODE_COMMAND_IDS).includes(value as VscodeCommandId);
}

/** Map a VS Code command ID to its validated protocolVersion 2025.12 capability. */
export function mapCommandToCapability(commandId: VscodeCommandId): VscodeCapabilityDeclaration {
  const capabilityId = COMMAND_CAPABILITY_IDS[commandId];
  const declaration = VSCODE_EXTENSION_CAPABILITIES.find((entry) => entry.id === capabilityId);
  if (!declaration) throw new Error(`No DX capability mapped for command: ${commandId}`);
  assertProtocolVersion(declaration.protocolVersion);
  return declaration;
}

export interface VscodeProtocolEvent {
  readonly protocolVersion: VscodeProtocolVersion;
  readonly type: string;
  readonly commandId: VscodeCommandId;
  readonly source: string;
  readonly timestamp: number;
}

const EVENT_COMMAND_MAP = Object.freeze({
  "review.queue": VSCODE_COMMAND_IDS.refreshTaskosTree,
  "workspace.lease.acquired": VSCODE_COMMAND_IDS.refreshTaskosTree,
  "workspace.lease.released": VSCODE_COMMAND_IDS.refreshTaskosTree,
  "capability.register": VSCODE_COMMAND_IDS.refreshBoardFeed,
  "capability.unregister": VSCODE_COMMAND_IDS.refreshBoardFeed,
} as const);

export type VscodeEventType = keyof typeof EVENT_COMMAND_MAP;

/** Parse an untrusted event through the shared schema and map it to a command. */
export function mapEventToCommand(payload: unknown): VscodeProtocolEvent | null {
  const parsed = EventEnvelopeSchema.safeParse(payload);
  if (!parsed.success) return null;
  const envelope: VscodeEventEnvelope = parsed.data;
  const commandId = EVENT_COMMAND_MAP[envelope.type as VscodeEventType];
  if (!commandId) return null;
  return Object.freeze({
    protocolVersion: assertProtocolVersion(DX_PROTOCOL_VERSION),
    type: envelope.type,
    commandId,
    source: envelope.source,
    timestamp: envelope.timestamp,
  });
}

/** Validate a command result envelope against the shared event schema. */
export function parseEventEnvelope(payload: unknown): VscodeEventEnvelope | null {
  const parsed = EventEnvelopeSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
