import { describe, expect, test } from "bun:test";
import {
  QUERY_ENGINE_CAPABILITY_DECLARATION,
  QUERY_ENGINE_CAPABILITY_ID,
  QUERY_ENGINE_PROTOCOL_VERSION,
  createOptionalQueryEngine,
  createQueryEngine,
} from "../src/query-engine";
import {
  PROPOSED_PATCH_CAPABILITY_DECLARATION,
  PROPOSED_PATCH_CAPABILITY_ID,
  PROPOSED_PATCH_PROTOCOL_VERSION,
  buildProposedPatch,
  validatePatchRange,
  type PatchRange,
} from "../src/proposed-patch";
import type { CorpusReadSource, NexusReadSource } from "../src/query-engine";

const range: PatchRange = { startLine: 12, startColumn: 1, endLine: 12, endColumn: 40 };

function sampleInput(overrides: Partial<Parameters<typeof buildProposedPatch>[0]> = {}) {
  return {
    intent: "rename foo to bar in `src/a.ts`",
    target: { path: "src/a.ts" },
    hunks: [{ kind: "replace" as const, range, replacement: "bar" }],
    confidence: 0.9,
    riskTier: "R1" as const,
    sources: [{ id: "intent", kind: "intent" as const, availability: "available" as const }],
    rawEditorEscapeHatch: { enabled: false },
    ...overrides,
  };
}

describe("Query engine capability contract", () => {
  test("declares an optional, read-only semantic mode with raw editor escape hatch", () => {
    expect(QUERY_ENGINE_PROTOCOL_VERSION).toBe("2025.12");
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.id).toBe(QUERY_ENGINE_CAPABILITY_ID);
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.readOnlyDataSources).toBe(true);
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.appliesPatches).toBe(false);
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.rawEditorEscapeHatch).toBe(true);
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.requiresDaemon).toEqual([]);
    expect(QUERY_ENGINE_CAPABILITY_DECLARATION.provides).toContain("query.editor.raw");
  });

  test("proposed patch value objects prohibit application", () => {
    expect(PROPOSED_PATCH_PROTOCOL_VERSION).toBe("2025.12");
    expect(PROPOSED_PATCH_CAPABILITY_DECLARATION.id).toBe(PROPOSED_PATCH_CAPABILITY_ID);
    expect(PROPOSED_PATCH_CAPABILITY_DECLARATION.appliesChanges).toBe(false);
    const patch = buildProposedPatch(sampleInput());
    expect(patch.appliesChanges).toBe(false);
    expect("apply" in patch).toBe(false);
    expect("write" in patch).toBe(false);
  });
});

describe("Semantic intent parsing", () => {
  const engine = createQueryEngine();

  test("parses rename with target and line range", () => {
    const intent = engine.parse("rename foo to bar in `src/a.ts` at line 12");
    expect(intent.operation).toBe("rename");
    expect(intent.targetPath).toBe("src/a.ts");
    expect(intent.symbol).toBe("foo");
    expect(intent.replacement).toBe("bar");
    expect(intent.range).toEqual(range);
  });

  test("parses insert, delete, and review intents without assuming a target", () => {
    expect(engine.parse("add a guard clause").operation).toBe("insert");
    expect(engine.parse("delete the dead branch in src/b.ts").operation).toBe("delete");
    expect(engine.parse("review this change").operation).toBe("review");
    expect(engine.parse("review this change").targetPath).toBeUndefined();
  });
});

describe("Semantic query proposals", () => {
  test("maps an intent to a frozen, reviewable patch with target and range metadata", async () => {
    const engine = createQueryEngine();
    const result = await engine.query("rename foo to bar in `src/a.ts` at line 12");
    expect(result.ok).toBe(true);
    expect(result.patch).toBeDefined();
    const patch = result.patch!;
    expect(Object.isFrozen(patch)).toBe(true);
    expect(Object.isFrozen(patch.hunks)).toBe(true);
    expect(patch.target.path).toBe("src/a.ts");
    expect(patch.riskTier).toBe("R1");
    expect(patch.hunks[0]?.kind).toBe("replace");
    expect(patch.hunks[0]?.range).toEqual(range);
    expect(patch.sources[0]?.kind).toBe("intent");
    expect(patch.rawEditorEscapeHatch.enabled).toBe(false);
    expect(patch.appliesChanges).toBe(false);
  });

  test("keeps review intents patchless and hands off to raw editor", async () => {
    const engine = createQueryEngine();
    const result = await engine.query("review this change");
    expect(result.ok).toBe(true);
    expect(result.patch?.hunks).toEqual([]);
    expect(result.patch?.riskTier).toBe("R0");
    expect(result.patch?.rawEditorEscapeHatch.enabled).toBe(true);
    expect(result.patch?.rawEditorEscapeHatch.reason).toContain("target file not identified");
  });

  test("raw mode preserves the original intent verbatim and proposes no hunk", async () => {
    const engine = createQueryEngine();
    const rawIntent = "  rename foo to bar in `src/a.ts`  ";
    const result = await engine.query(rawIntent, { mode: "raw" });
    expect(result.ok).toBe(true);
    expect(result.patch?.hunks).toEqual([]);
    expect(result.patch?.confidence).toBe(0);
    expect(result.patch?.rawEditorEscapeHatch.enabled).toBe(true);
    expect(result.patch?.rawEditorEscapeHatch.intent).toBe(rawIntent);
    expect(result.patch?.rawEditorEscapeHatch.target?.path).toBe("src/a.ts");
  });

  test("corpus and nexus are read-only advisory sources; failures degrade explicitly", async () => {
    const corpus: CorpusReadSource = {
      async readManifest() {
        return { ok: false, availability: "unavailable", error: { code: "TIMEOUT", message: "corpus timeout", service: "corpus", retryable: true } };
      },
    };
    const nexus: NexusReadSource = {
      async call<T>() {
        return { ok: true, availability: "available", data: { hints: ["a"] } as T };
      },
    };
    const engine = createQueryEngine({ corpus, nexus });
    const result = await engine.query("rename foo to bar in `src/a.ts`", { corpusId: "research" });
    expect(result.ok).toBe(true);
    const records = result.patch?.sources ?? [];
    expect(records.find((record) => record.id === "corpus:research")).toMatchObject({
      availability: "unavailable",
      detail: "corpus timeout",
    });
    expect(records.find((record) => record.id === "nexus:query")?.availability).toBe("available");
  });

  test("nexus source exceptions do not abort proposals", async () => {
    const nexus: NexusReadSource = {
      async call<T>() {
        throw new Error("nexus down");
      },
    };
    const engine = createQueryEngine({ nexus });
    const result = await engine.query("add a guard in `src/a.ts`");
    expect(result.ok).toBe(true);
    expect(result.patch?.sources.find((source) => source.kind === "nexus")).toMatchObject({
      availability: "unavailable",
      detail: "nexus down",
    });
  });

  test("rejects empty intent, invalid mode, and cancellation", async () => {
    const engine = createQueryEngine();
    expect((await engine.query("   ")).error?.code).toBe("EMPTY_INTENT");
    expect((await engine.query("review x", { mode: "magic" as never })).error?.code).toBe("INVALID_MODE");
    const controller = new AbortController();
    controller.abort();
    expect((await engine.query("review x", { signal: controller.signal })).error?.code).toBe("CANCELLED");
  });

  test("proposal ids are deterministic and risk tier can be requested explicitly", async () => {
    const engine = createQueryEngine();
    const first = await engine.query("rename foo to bar in `src/a.ts`", { riskTier: "R3" });
    const second = await engine.query("rename foo to bar in `src/a.ts`", { riskTier: "R3" });
    expect(first.patch?.id).toBe(second.patch?.id);
    expect(first.patch?.riskTier).toBe("R3");
  });

  test("optional engine always returns an engine without requiring daemons", () => {
    expect(createOptionalQueryEngine()).not.toBeNull();
    expect(createOptionalQueryEngine({ corpus: { async readManifest() { return { ok: false, availability: "unavailable", error: { code: "X", message: "x", service: "corpus", retryable: false } }; } } })).not.toBeNull();
  });
});

describe("Proposed patch validation", () => {
  test("rejects invalid ranges and confidence", () => {
    expect(() => validatePatchRange({ startLine: 0, startColumn: 1, endLine: 1, endColumn: 1 })).toThrow(TypeError);
    expect(() => buildProposedPatch(sampleInput({ confidence: 1.5 }))).toThrow(TypeError);
    expect(() => buildProposedPatch(sampleInput({ target: { path: "   " } }))).toThrow(TypeError);
  });

  test("normalizes hunk and source records into frozen copies", () => {
    const patch = buildProposedPatch(sampleInput());
    expect(Object.isFrozen(patch.hunks[0])).toBe(true);
    expect(Object.isFrozen(patch.hunks[0]?.range)).toBe(true);
    expect(Object.isFrozen(patch.sources)).toBe(true);
    expect(Object.isFrozen(patch.rawEditorEscapeHatch)).toBe(true);
  });
});
