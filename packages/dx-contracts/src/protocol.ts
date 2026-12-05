import { z } from "zod";
import { EventEnvelopeSchema } from "./events";

export const DX_CONTRACTS_PACKAGE_NAME = "@moonwitness/dx-contracts" as const;
export const DX_CONTRACTS_PACKAGE_VERSION = "1.0.0" as const;

export const DX_PROTOCOL_VERSION = "2025.12" as const;
export type DXProtocolVersion = typeof DX_PROTOCOL_VERSION;

export const KNOWN_DAEMON_IDS = [
  "mw-rid",
  "mw-dock",
  "mw-rocksoul",
  "mw-taskos",
  "mw-corpus",
  "mw-nexus",
  "mw-lab",
  "mw-cp",
  "mw-mission",
  "mw-stack",
  "mw-echo",
  "mw-pocket",
  "mw-ww",
] as const;

export const DaemonIdSchema = z.enum(KNOWN_DAEMON_IDS);
export type DaemonId = z.infer<typeof DaemonIdSchema>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isZodSchema(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as { safeParse?: unknown; parse?: unknown; _zod?: unknown; _def?: unknown };
  if (typeof candidate.safeParse !== "function" || typeof candidate.parse !== "function") return false;
  const hasZodMarker = (typeof candidate._zod === "object" && candidate._zod !== null)
    || (typeof candidate._def === "object" && candidate._def !== null);
  return hasZodMarker && value instanceof z.ZodType;
}

function isJsonValue(value: unknown, ancestors: WeakSet<object>): boolean {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "undefined":
    case "bigint":
    case "symbol":
    case "function":
      return false;
  }

  if (typeof value !== "object" || ancestors.has(value)) return false;
  ancestors.add(value);

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(value, String(index))
        || !isJsonValue(value[index], ancestors)) {
        ancestors.delete(value);
        return false;
      }
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === "symbol"
        || (typeof key === "string" && key !== "length" && !/^\d+$/.test(key))) {
        ancestors.delete(value);
        return false;
      }
    }
    ancestors.delete(value);
    return true;
  }

  if (!isPlainObject(value)) {
    ancestors.delete(value);
    return false;
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      ancestors.delete(value);
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || "get" in descriptor || "set" in descriptor
      || !isJsonValue(descriptor.value, ancestors)) {
      ancestors.delete(value);
      return false;
    }
  }
  ancestors.delete(value);
  return true;
}

const JSON_SCHEMA_TYPES = new Set(["null", "boolean", "object", "array", "number", "string", "integer"]);

function isSchemaDeclaration(value: unknown, topLevel = false): boolean {
  if (typeof value === "boolean") return !topLevel;
  if (!isPlainObject(value) || !isJsonValue(value, new WeakSet<object>())) return false;

  if (topLevel) {
    const structuralKeys = new Set([
      "$schema", "$ref", "$id", "$anchor", "type", "properties", "required",
      "additionalProperties", "patternProperties", "items", "prefixItems",
      "enum", "const", "allOf", "anyOf", "oneOf", "not", "definitions", "$defs",
      "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
      "minLength", "maxLength", "pattern", "format", "propertyNames", "contains",
      "minContains", "maxContains", "minItems", "maxItems", "uniqueItems",
      "minProperties", "maxProperties", "dependentRequired", "dependentSchemas",
      "unevaluatedProperties", "unevaluatedItems",
    ]);
    if (!Object.keys(value).some((key) => structuralKeys.has(key))) return false;
  }

  if ("$schema" in value
    && (typeof value.$schema !== "string" || value.$schema.trim().length === 0)) return false;

  if ("type" in value) {
    if (typeof value.type === "string") {
      if (!JSON_SCHEMA_TYPES.has(value.type)) return false;
    } else if (Array.isArray(value.type)) {
      if (value.type.length === 0
        || value.type.some((entry) => typeof entry !== "string" || !JSON_SCHEMA_TYPES.has(entry))
        || new Set(value.type).size !== value.type.length) return false;
    } else {
      return false;
    }
  }

  if ("properties" in value) {
    if (!isPlainObject(value.properties)) return false;
    for (const propertySchema of Object.values(value.properties)) {
      if (!isSchemaDeclaration(propertySchema)) return false;
    }
  }

  if ("patternProperties" in value) {
    if (!isPlainObject(value.patternProperties)) return false;
    for (const [pattern, propertySchema] of Object.entries(value.patternProperties)) {
      try {
        new RegExp(pattern);
      } catch {
        return false;
      }
      if (!isSchemaDeclaration(propertySchema)) return false;
    }
  }

  if ("required" in value) {
    if (!Array.isArray(value.required)
      || value.required.some((entry) => typeof entry !== "string")
      || new Set(value.required).size !== value.required.length) return false;
  }

  for (const key of ["additionalProperties", "unevaluatedProperties", "propertyNames", "contains"] as const) {
    if (key in value
      && typeof value[key] !== "boolean"
      && !isSchemaDeclaration(value[key])) return false;
  }

  if ("items" in value) {
    if (typeof value.items === "boolean") {
      // valid
    } else if (Array.isArray(value.items)) {
      if (value.items.some((entry) => typeof entry !== "boolean" && !isSchemaDeclaration(entry))) return false;
    } else if (!isSchemaDeclaration(value.items)) {
      return false;
    }
  }

  if ("prefixItems" in value) {
    if (!Array.isArray(value.prefixItems)
      || value.prefixItems.some((entry) => typeof entry !== "boolean" && !isSchemaDeclaration(entry))) return false;
  }

  if ("unevaluatedItems" in value
    && typeof value.unevaluatedItems !== "boolean"
    && !isSchemaDeclaration(value.unevaluatedItems)) return false;

  if ("enum" in value
    && (!Array.isArray(value.enum) || value.enum.length === 0)) return false;

  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    if (key in value) {
      const declarations = value[key];
      if (!Array.isArray(declarations) || declarations.length === 0
        || declarations.some((entry) => typeof entry !== "boolean" && !isSchemaDeclaration(entry))) return false;
    }
  }

  if ("not" in value
    && typeof value.not !== "boolean"
    && !isSchemaDeclaration(value.not)) return false;

  for (const key of ["definitions", "$defs", "dependentSchemas"] as const) {
    if (key in value) {
      if (!isPlainObject(value[key])) return false;
      for (const declaration of Object.values(value[key])) {
        if (!isSchemaDeclaration(declaration)) return false;
      }
    }
  }

  if ("dependentRequired" in value) {
    if (!isPlainObject(value.dependentRequired)) return false;
    for (const dependencies of Object.values(value.dependentRequired)) {
      if (!Array.isArray(dependencies)
        || dependencies.some((entry) => typeof entry !== "string")
        || new Set(dependencies).size !== dependencies.length) return false;
    }
  }

  if ("pattern" in value) {
    if (typeof value.pattern !== "string") return false;
    try {
      new RegExp(value.pattern);
    } catch {
      return false;
    }
  }

  if ("format" in value && typeof value.format !== "string") return false;

  for (const key of ["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"] as const) {
    if (key in value
      && (typeof value[key] !== "number" || !Number.isInteger(value[key]) || (value[key] as number) < 0)) return false;
  }
  if ("uniqueItems" in value && typeof value.uniqueItems !== "boolean") return false;

  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"] as const) {
    if (key in value
      && (typeof value[key] !== "number" || !Number.isFinite(value[key]))) return false;
  }
  if ("multipleOf" in value && (value.multipleOf as number) <= 0) return false;

  return true;
}

export function isConfigSchema(value: unknown): boolean {
  if (isZodSchema(value)) return true;
  return isSchemaDeclaration(value, true);
}
export const ConfigSchemaSchema = z.custom<z.ZodType | Record<string, unknown>>(
  isConfigSchema,
  "configSchema must be a Zod schema or JSON Schema object",
);

const SemanticVersionSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/, 'version must be a semantic version')
  .refine((version) => {
    const prerelease = version.match(/-([^+]+)/)?.[1];
    if (!prerelease) return true;
    return prerelease.split('.').every((identifier) => !/^\d+$/.test(identifier) || !/^0\d/.test(identifier));
  }, 'numeric prerelease identifiers must not contain leading zeroes');
export const ModuleManifestSchema = z.object({
  protocolVersion: z.literal(DX_PROTOCOL_VERSION),
  id: z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, "module id must contain lowercase dot, dash, or underscore-separated segments"),
  version: SemanticVersionSchema,
  provides: z.array(z.string().min(1)).min(1),
  requires: z.array(z.string().min(1)),
  requiresDaemon: z.array(DaemonIdSchema),
  configSchema: ConfigSchemaSchema,
  entryPoint: z.string().min(1),
});

export const CapabilityDeclarationSchema = z.object({
  protocolVersion: z.literal(DX_PROTOCOL_VERSION),
  id: z.string().min(1),
  name: z.string().min(1),
  moduleId: z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, "module id must contain lowercase dot, dash, or underscore-separated segments"),
  description: z.string().min(1),
  provides: z.array(z.string().min(1)).min(1),
  requires: z.array(z.string().min(1)),
  requiresDaemon: z.array(DaemonIdSchema),
}).strict();

export const NamedCapabilitySchema = z.object({
  capability: z.string().min(1),
  moduleId: z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, "module id must contain lowercase dot, dash, or underscore-separated segments"),
}).strict();

export const CapabilityManifestSchema = z.object({
  protocolVersion: z.literal(DX_PROTOCOL_VERSION),
  modules: z.array(ModuleManifestSchema).optional(),
  declarations: z.array(CapabilityDeclarationSchema).optional(),
  capabilities: z.array(NamedCapabilitySchema).optional(),
}).strict().refine((manifest) =>
  (manifest.modules?.length ?? 0) > 0
  || (manifest.declarations?.length ?? 0) > 0
  || (manifest.capabilities?.length ?? 0) > 0,
"capability manifest must contain at least one module, declaration, or capability",
);

export interface ModuleManifest {
  readonly protocolVersion: DXProtocolVersion;
  readonly id: string;
  readonly version: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly requiresDaemon: readonly DaemonId[];
  readonly configSchema: z.ZodType | Record<string, unknown>;
  readonly entryPoint: string;
}

export type ModuleManifestInput = z.input<typeof ModuleManifestSchema>;
export type ValidatedModuleManifest = z.infer<typeof ModuleManifestSchema>;

export function isCompatible(left: unknown, right: unknown): boolean {
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return false;

  const leftProtocol = (left as { protocolVersion?: unknown }).protocolVersion;
  const rightProtocol = (right as { protocolVersion?: unknown }).protocolVersion;

  return leftProtocol === DX_PROTOCOL_VERSION && rightProtocol === DX_PROTOCOL_VERSION;
}

export function zodSchemaToJsonSchema(schema: unknown): Record<string, unknown> {
  if (isZodSchema(schema)) {
    try {
      const converted = z.toJSONSchema(schema as z.ZodType, {
        target: "draft-2020-12",
        io: "input",
        unrepresentable: "any",
      });
      if (isPlainObject(converted)) {
        return {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          ...converted,
        };
      }
    } catch {
      // Fall through to the JSON Schema passthrough/fallback below.
    }
  }

  if (isPlainObject(schema)) {
    return {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...schema,
    };
  }

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
  };
}

export const ModuleManifestJSONSchema = zodSchemaToJsonSchema(ModuleManifestSchema);
export const EventEnvelopeJSONSchema = zodSchemaToJsonSchema(EventEnvelopeSchema);
export const CapabilityDeclarationJSONSchema = zodSchemaToJsonSchema(CapabilityDeclarationSchema);
export const CapabilityManifestJSONSchema = zodSchemaToJsonSchema(CapabilityManifestSchema);

export const DX_PROTOCOL_JSON_SCHEMAS = Object.freeze({
  protocolVersion: DX_PROTOCOL_VERSION,
  moduleManifest: ModuleManifestJSONSchema,
  eventEnvelope: EventEnvelopeJSONSchema,
  capabilityDeclaration: CapabilityDeclarationJSONSchema,
  capabilityManifest: CapabilityManifestJSONSchema,
});

export const DX_PACKAGE_SURFACE = Object.freeze({
  protocolVersion: DX_PROTOCOL_VERSION,
  packageName: DX_CONTRACTS_PACKAGE_NAME,
  name: DX_CONTRACTS_PACKAGE_NAME,
  packageVersion: DX_CONTRACTS_PACKAGE_VERSION,
  version: DX_CONTRACTS_PACKAGE_VERSION,
});
