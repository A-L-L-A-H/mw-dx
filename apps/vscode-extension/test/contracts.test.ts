import { describe, expect, test } from "bun:test";

import {
  assertProtocolVersion,
  EXTENSION_DX_SURFACE,
  extensionCapabilityManifest,
  isProtocolCompatible,
  isVscodeCommandId,
  mapCommandToCapability,
  mapEventToCommand,
  parseEventEnvelope,
  VSCODE_COMMAND_IDS,
  VSCODE_EXTENSION_CAPABILITIES,
  VSCODE_EXTENSION_MODULE_ID,
  VSCODE_VIEW_IDS,
} from "../src/contracts";

const PROTOCOL_VERSION_2025_12 = "2025.12";

const reviewQueueEvent = {
  type: "review.queue",
  payload: {
    taskId: "W5-T02",
    diff: "",
    testResults: [{ command: "npm test", exitCode: 0, output: "ok" }],
    riskScore: 0.1,
    acceptanceCriteria: ["contracts pass"],
    proofEnvelope: { ok: true },
  },
  timestamp: 1_760_000_000_000,
  source: "mw-taskos",
};

const leaseEvent = {
  type: "workspace.lease.acquired",
  payload: { leaseId: "lease-1", repo: "mw-dx", path: "/worktree" },
  timestamp: 1_760_000_000_001,
  source: "mw-rocksoul",
};

const capabilityEvent = {
  type: "capability.register",
  payload: { capability: "mcp.tool.discover", moduleId: "moonwitness.mcp.host" },
  timestamp: 1_760_000_000_002,
  source: "mw-dock",
};

describe("VS Code DX contracts adapter", () => {
  test("re-exports the exact protocolVersion 2025.12 package surface", () => {
    expect(EXTENSION_DX_SURFACE.protocolVersion).toBe(PROTOCOL_VERSION_2025_12);
    expect(EXTENSION_DX_SURFACE.packageName).toBe("@moonwitness/dx-contracts");
    expect(EXTENSION_DX_SURFACE.name).toBe("@moonwitness/dx-contracts");
    expect(EXTENSION_DX_SURFACE.version).toBe("1.0.0");
    expect(EXTENSION_DX_SURFACE.eventEnvelopeJsonSchema).toBeObject();
    expect(assertProtocolVersion(PROTOCOL_VERSION_2025_12)).toBe(PROTOCOL_VERSION_2025_12);
    expect(() => assertProtocolVersion("1.0")).toThrow(/Unsupported DX protocol version/);
    expect(isProtocolCompatible(PROTOCOL_VERSION_2025_12)).toBe(true);
    expect(isProtocolCompatible("1.0")).toBe(false);
  });

  test("builds a schema-validated capability manifest for both VS Code commands", () => {
    const manifest = extensionCapabilityManifest();
    expect(manifest.protocolVersion).toBe(PROTOCOL_VERSION_2025_12);
    expect(manifest.declarations?.length).toBe(2);
    expect(manifest.capabilities?.length).toBe(2);
    expect(manifest.declarations?.map((declaration) => declaration.id)).toEqual([
      "moonwitness.vscode.taskos.refresh",
      "moonwitness.vscode.board.refresh",
    ]);
    for (const declaration of manifest.declarations ?? []) {
      expect(declaration.moduleId).toBe(VSCODE_EXTENSION_MODULE_ID);
      expect(declaration.protocolVersion).toBe(PROTOCOL_VERSION_2025_12);
      expect(declaration.provides.length).toBeGreaterThan(0);
    }
    expect(VSCODE_EXTENSION_CAPABILITIES.every((capability) => capability.protocolVersion === PROTOCOL_VERSION_2025_12)).toBe(true);
  });

  test("maps VS Code command IDs to protocolVersion 2025.12 capabilities", () => {
    expect(isVscodeCommandId(VSCODE_COMMAND_IDS.refreshTaskosTree)).toBe(true);
    expect(isVscodeCommandId("moonwitness.unknown")).toBe(false);

    const taskosCapability = mapCommandToCapability(VSCODE_COMMAND_IDS.refreshTaskosTree);
    expect(taskosCapability.protocolVersion).toBe(PROTOCOL_VERSION_2025_12);
    expect(taskosCapability.provides).toEqual([`command:${VSCODE_COMMAND_IDS.refreshTaskosTree}`]);
    expect(taskosCapability.requiresDaemon).toEqual([]);

    const boardCapability = mapCommandToCapability(VSCODE_COMMAND_IDS.refreshBoardFeed);
    expect(boardCapability.protocolVersion).toBe(PROTOCOL_VERSION_2025_12);
    expect(boardCapability.requiresDaemon).toEqual(["mw-dock"]);
    expect(VSCODE_VIEW_IDS.taskosTree).toBe("moonwitness.taskosTree");
    expect(VSCODE_VIEW_IDS.boardFeed).toBe("moonwitness.boardFeed");
  });

  test("parses and maps protocolVersion 2025.12 events to VS Code commands", () => {
    expect(mapEventToCommand(reviewQueueEvent)).toEqual({
      protocolVersion: PROTOCOL_VERSION_2025_12,
      type: "review.queue",
      commandId: VSCODE_COMMAND_IDS.refreshTaskosTree,
      source: "mw-taskos",
      timestamp: 1_760_000_000_000,
    });
    expect(mapEventToCommand(leaseEvent)?.commandId).toBe(VSCODE_COMMAND_IDS.refreshTaskosTree);
    expect(mapEventToCommand(capabilityEvent)?.commandId).toBe(VSCODE_COMMAND_IDS.refreshBoardFeed);
    expect(mapEventToCommand({ ...capabilityEvent, type: "unknown.event" })).toBeNull();
    expect(mapEventToCommand({ ...reviewQueueEvent, payload: { ...reviewQueueEvent.payload, riskScore: 2 } })).toBeNull();
  });

  test("rejects malformed or wrong-version envelopes without throwing", () => {
    expect(parseEventEnvelope(capabilityEvent)).toEqual(capabilityEvent);
    expect(parseEventEnvelope({ ...capabilityEvent, timestamp: -1 })).toBeNull();
    expect(parseEventEnvelope({ ...capabilityEvent, payload: {} })).toBeNull();
    expect(parseEventEnvelope(null)).toBeNull();
  });
});
