import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { DX_PROTOCOL_VERSION, ModuleManifestSchema } from "../../src/protocol";

const validManifest = () => ({
  protocolVersion: DX_PROTOCOL_VERSION,
  id: "mw-dx.core",
  version: "1.0.0",
  provides: ["core.eventbus"],
  requires: [],
  requiresDaemon: [],
  configSchema: z.object({}),
  entryPoint: "./src/index.ts",
});

describe("ModuleManifestSchema", () => {
  test("valid manifest passes", () => expect(ModuleManifestSchema.safeParse(validManifest()).success).toBe(true));
  test("wrong protocolVersion fails", () => expect(ModuleManifestSchema.safeParse({ ...validManifest(), protocolVersion: "2026.01" }).success).toBe(false));
  test("bad id pattern fails", () => expect(ModuleManifestSchema.safeParse({ ...validManifest(), id: "Mw DX" }).success).toBe(false));
  test("empty provides fails", () => expect(ModuleManifestSchema.safeParse({ ...validManifest(), provides: [] }).success).toBe(false));
  test("unknown daemon id fails", () => expect(ModuleManifestSchema.safeParse({ ...validManifest(), requiresDaemon: ["unknown-daemon"] }).success).toBe(false));
  test("configSchema is required", () => {
    const { configSchema: _configSchema, ...withoutConfig } = validManifest();
    expect(ModuleManifestSchema.safeParse(withoutConfig).success).toBe(false);
  });
});
