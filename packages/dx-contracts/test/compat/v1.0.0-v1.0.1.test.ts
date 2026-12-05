import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { isCompatible, ModuleManifestSchema, DX_PROTOCOL_VERSION } from "../../src/protocol";

const legacyManifest = {
  protocolVersion: "2025.12" as const,
  id: "mw-dx.core",
  version: "1.0.0",
  provides: ["core.eventbus"],
  requires: [],
  requiresDaemon: [],
  configSchema: z.object({}),
  entryPoint: "./src/index.ts",
};

describe("protocol compatibility", () => {
  test("a 1.0.0 manifest still validates against the current 1.0.1 schema", () => {
    expect(ModuleManifestSchema.safeParse(legacyManifest).success).toBe(true);
  });
  test("a v2-style manifest with a different protocol is rejected as incompatible", () => {
    const v2 = { ...legacyManifest, protocolVersion: "2026.01" as const };
    expect(isCompatible(v2, legacyManifest)).toBe(false);
    expect(ModuleManifestSchema.safeParse(v2).success).toBe(false);
  });
  test("isCompatible returns true only for the current protocol", () => {
    expect(isCompatible(legacyManifest, legacyManifest)).toBe(true);
    expect(DX_PROTOCOL_VERSION).toBe("2025.12");
  });
});
