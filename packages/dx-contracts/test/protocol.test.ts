import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  CapabilityDeclarationSchema,
  CapabilityManifestSchema,
  DX_CONTRACTS_PACKAGE_NAME,
  DX_CONTRACTS_PACKAGE_VERSION,
  DX_PROTOCOL_JSON_SCHEMAS,
  DX_PROTOCOL_VERSION,
  DX_PACKAGE_SURFACE,
  EventEnvelopeJSONSchema,
  ModuleManifestJSONSchema,
  ModuleManifestSchema,
  isCompatible,
  zodSchemaToJsonSchema,
} from "../src/protocol";

const validManifest = () => ({
  protocolVersion: DX_PROTOCOL_VERSION,
  id: "mw-dx.core",
  version: "1.0.0",
  provides: ["core.eventbus"],
  requires: [],
  requiresDaemon: [],
  configSchema: z.object({ verbose: z.boolean().optional() }),
  entryPoint: "./src/index.ts",
});

describe("DX protocol package surface", () => {
  test("exports the 2025.12 protocol and package metadata", () => {
    expect(DX_PROTOCOL_VERSION).toBe("2025.12");
    expect(DX_CONTRACTS_PACKAGE_NAME).toBe("@moonwitness/dx-contracts");
    expect(DX_CONTRACTS_PACKAGE_VERSION).toBe("1.0.0");
    expect(DX_PACKAGE_SURFACE.protocolVersion).toBe("2025.12");
  });

  test("module manifests validate and reject incompatible protocol versions", () => {
    expect(ModuleManifestSchema.safeParse(validManifest()).success).toBe(true);
    expect(ModuleManifestSchema.safeParse({ ...validManifest(), protocolVersion: "2026.01" }).success).toBe(false);
    expect(isCompatible(validManifest(), validManifest())).toBe(true);
  });

  test("capability declarations support named module capabilities", () => {
    const declaration = {
      protocolVersion: DX_PROTOCOL_VERSION,
      id: "editor.codemirror",
      name: "CodeMirror Editor",
      moduleId: "mw-dx.editor",
      description: "CodeMirror editor host",
      provides: ["editor", "diff-view"],
      requires: ["core.eventbus"],
      requiresDaemon: [],
    };

    expect(CapabilityDeclarationSchema.safeParse(declaration).success).toBe(true);
    expect(CapabilityDeclarationSchema.safeParse({ protocolVersion: DX_PROTOCOL_VERSION }).success).toBe(false);
  });

  test("capability manifests accept modules and declarations", () => {
    expect(CapabilityManifestSchema.safeParse({
      protocolVersion: DX_PROTOCOL_VERSION,
      modules: [validManifest()],
    }).success).toBe(true);

    expect(CapabilityManifestSchema.safeParse({
      protocolVersion: DX_PROTOCOL_VERSION,
      capabilities: [{ capability: "core.eventbus", moduleId: "mw-dx.core" }],
    }).success).toBe(true);

    expect(CapabilityManifestSchema.safeParse({
      protocolVersion: DX_PROTOCOL_VERSION,
      modules: [],
    }).success).toBe(false);
  });

  test("Zod and event contracts export Draft 2020-12 JSON Schemas", () => {
    expect(zodSchemaToJsonSchema(ModuleManifestSchema)).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
    });

    expect(ModuleManifestJSONSchema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
    });

    expect(EventEnvelopeJSONSchema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
    });

    expect(DX_PROTOCOL_JSON_SCHEMAS.protocolVersion).toBe("2025.12");
    expect(DX_PROTOCOL_JSON_SCHEMAS.moduleManifest).toBe(ModuleManifestJSONSchema);
  });
});
