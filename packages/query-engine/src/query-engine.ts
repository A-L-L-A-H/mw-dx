/**
 * Semantic intent → proposed patch query engine.
 *
 * The engine is an optional mode. It never applies patches and never imports
 * the editor or spec-runtime implementations. Corpus and nexus are read-only
 * advisory sources; unavailable sources degrade explicitly and do not block a
 * proposal. The raw editor remains the universal escape hatch.
 */

import {
  PROPOSED_PATCH_CAPABILITY_DECLARATION,
  buildProposedPatch,
  type PatchHunk,
  type PatchKind,
  type PatchRange,
  type PatchRiskTier,
  type PatchSourceRecord,
  type PatchTarget,
  type ProposedPatch,
  type RawEditorHandoff,
} from "./proposed-patch";
import type { DataResult, JsonObject } from "../../data/src/data";

export const QUERY_ENGINE_PROTOCOL_VERSION = "2025.12" as const;
export const QUERY_ENGINE_CAPABILITY_ID = "mw-dx.query-engine" as const;

export type QueryMode = "semantic" | "raw";
export type SemanticOperation = "rename" | "insert" | "delete" | "review";

export interface SemanticIntent {
  readonly text: string;
  readonly operation: SemanticOperation;
  readonly targetPath?: string;
  readonly symbol?: string;
  readonly replacement?: string;
  readonly range?: PatchRange;
  readonly confidence: number;
}

export interface QueryContext {
  readonly path: string;
  readonly content?: string;
  readonly language?: string;
}

export interface QueryOptions {
  readonly mode?: QueryMode;
  readonly corpusId?: string;
  readonly riskTier?: PatchRiskTier;
  readonly signal?: AbortSignal;
}

export interface CorpusReadSource {
  readManifest(corpusId: string): Promise<DataResult<unknown>>;
}

export interface NexusReadSource {
  call<T>(method: string, params?: JsonObject): Promise<DataResult<T>>;
}

export interface QueryEngineSources {
  readonly corpus?: CorpusReadSource;
  readonly nexus?: NexusReadSource;
}

export interface QueryResult {
  readonly ok: boolean;
  readonly patch?: ProposedPatch;
  readonly error?: { readonly code: string; readonly message: string };
}

export const QUERY_ENGINE_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: QUERY_ENGINE_PROTOCOL_VERSION,
  id: QUERY_ENGINE_CAPABILITY_ID,
  name: "semantic-patch-query",
  moduleId: "packages/query-engine",
  description: "Optional semantic intent into reviewable patch proposals; raw editor escape hatch preserved.",
  provides: ["query.intent.parse", "query.patch.propose", "query.editor.raw"],
  requires: [],
  requiresDaemon: [],
  readOnlyDataSources: true,
  appliesPatches: false,
  rawEditorEscapeHatch: true,
});

const READ_ONLY_NEXUS_METHODS = new Set(["nexus:query", "nexus:context", "nexus:search"]);
const PATH_PATTERN = /(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9]+/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseRange(text: string): PatchRange | undefined {
  const lineMatch = text.match(/\blines?\s+(\d+)\s*(?:-|–|to)\s*(\d+)\b/i)
    ?? text.match(/\bL(\d+)\s*(?:-|–|to)\s*L?(\d+)\b/i);
  if (lineMatch) {
    const startLine = Number(lineMatch[1]);
    const endLine = Number(lineMatch[2]);
    if (Number.isInteger(startLine) && Number.isInteger(endLine) && startLine > 0 && endLine >= startLine) {
      return { startLine, startColumn: 1, endLine, endColumn: 1 };
    }
  }
  const singleMatch = text.match(/\bline\s+(\d+)\b/i) ?? text.match(/\bL(\d+)\b/i);
  if (singleMatch) {
    const line = Number(singleMatch[1]);
    if (Number.isInteger(line) && line > 0) {
      return { startLine: line, startColumn: 1, endLine: line, endColumn: 1 };
    }
  }
  return undefined;
}

function parseIntent(text: string): SemanticIntent {
  const trimmed = text.trim();
  const pathMatch = trimmed.match(/`([^`]+)`/)?.[1]
    ?? trimmed.match(PATH_PATTERN)?.[0];
  const targetPath = pathMatch?.trim();
  const range = parseRange(trimmed);
  const rename = trimmed.match(/\brename\s+["'`]?([A-Za-z_$][\w$]*)["'`]?\s+to\s+["'`]?([A-Za-z_$][\w$]*)["'`]?/i);
  if (rename) {
    return {
      text: trimmed,
      operation: "rename",
      targetPath,
      symbol: rename[1],
      replacement: rename[2],
      range,
      confidence: targetPath ? 0.94 : 0.62,
    };
  }
  const insert = trimmed.match(/\b(?:insert|add)\s+(.+?)(?:\s+(?:to|in|into)\s+|at\s+|$)/i);
  if (insert) {
    return {
      text: trimmed,
      operation: "insert",
      targetPath,
      replacement: insert[1]?.trim().replace(/^["'`]|["'`]$/g, ""),
      range,
      confidence: targetPath ? 0.86 : 0.58,
    };
  }
  if (/\b(?:remove|delete)\b/i.test(trimmed)) {
    return {
      text: trimmed,
      operation: "delete",
      targetPath,
      replacement: undefined,
      range,
      confidence: targetPath && range ? 0.82 : 0.55,
    };
  }
  return {
    text: trimmed,
    operation: "review",
    targetPath,
    range,
    confidence: targetPath ? 0.68 : 0.45,
  };
}

function riskTierFor(intent: SemanticIntent, requested: PatchRiskTier | undefined): PatchRiskTier {
  if (requested) return requested;
  if (intent.operation === "review") return "R0";
  if (intent.operation === "delete") return "R2";
  if (intent.operation === "rename") return "R1";
  return "R1";
}

function hunksFor(intent: SemanticIntent): readonly PatchHunk[] {
  if (intent.operation === "review") return [];
  const range = intent.range ?? { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 };
  if (intent.operation === "rename") {
    return [{
      kind: "replace",
      range,
      replacement: intent.replacement,
      note: intent.symbol ? `Rename ${intent.symbol} to ${intent.replacement ?? ""}` : "Rename symbol",
    }];
  }
  if (intent.operation === "insert") {
    return [{
      kind: "insert",
      range: { ...range, endLine: range.startLine, endColumn: range.startColumn },
      replacement: intent.replacement,
      note: "Insert advisory text",
    }];
  }
  return [{ kind: "delete", range, note: "Delete advisory range" }];
}

function sourceRecord(
  id: string,
  kind: PatchSourceRecord["kind"],
  result: DataResult<unknown> | { ok: boolean; detail: string },
): PatchSourceRecord {
  if ("detail" in result) {
    return { id, kind, availability: result.ok ? "available" : "unavailable", detail: result.detail };
  }
  return {
    id,
    kind,
    availability: result.ok ? "available" : "unavailable",
    detail: result.ok ? "read-only source returned data" : result.error?.message ?? "source unavailable",
  };
}

async function collectSources(
  intent: SemanticIntent,
  options: QueryOptions,
  sources: QueryEngineSources,
): Promise<readonly PatchSourceRecord[]> {
  const records: PatchSourceRecord[] = [{
    id: "intent",
    kind: "intent",
    availability: "available",
    detail: `${intent.operation} confidence=${intent.confidence.toFixed(2)}`,
  }];

  if (options.corpusId && sources.corpus) {
    try {
      const result = await sources.corpus.readManifest(options.corpusId);
      records.push(sourceRecord(`corpus:${options.corpusId}`, "corpus", result));
    } catch (error) {
      records.push({
        id: `corpus:${options.corpusId}`,
        kind: "corpus",
        availability: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (sources.nexus) {
    // Read-only allowlist: no mutating method can be reached through this engine.
    const method = "nexus:query";
    if (!READ_ONLY_NEXUS_METHODS.has(method)) {
      records.push({ id: method, kind: "nexus", availability: "unavailable", detail: "method not allowed" });
    } else {
      try {
        const result = await sources.nexus.call<unknown>(method, {
          intent: intent.text,
          path: intent.targetPath ?? null,
          corpusId: options.corpusId ?? null,
        });
        records.push(sourceRecord(method, "nexus", result));
      } catch (error) {
        records.push({
          id: method,
          kind: "nexus",
          availability: "unavailable",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return Object.freeze(records);
}

function escapeHatchFor(
  intent: SemanticIntent,
  mode: QueryMode,
  hunks: readonly PatchHunk[],
  rawIntent: string,
): RawEditorHandoff {
  const reasons: string[] = [];
  if (mode === "raw") reasons.push("raw editor mode requested");
  if (!intent.targetPath) reasons.push("target file not identified");
  if (!hunks.length) reasons.push("no concrete hunk proposed");
  if (intent.confidence < 0.7) reasons.push("confidence below proposal threshold");
  return {
    enabled: reasons.length > 0 || mode === "raw",
    reason: reasons.length ? reasons.join("; ") : undefined,
    intent: mode === "raw" ? rawIntent : undefined,
    target: mode === "raw" && intent.targetPath ? { path: intent.targetPath } : undefined,
  };
}

export interface SemanticQueryEngine {
  readonly protocolVersion: typeof QUERY_ENGINE_PROTOCOL_VERSION;
  query(intent: string, options?: QueryOptions): Promise<QueryResult>;
  parse(intent: string): SemanticIntent;
}

/**
 * Create a semantic query engine. Patch proposals never mutate files; callers
 * must hand them to the editor/review queue explicitly.
 */
export function createQueryEngine(sources: QueryEngineSources = {}): SemanticQueryEngine {
  return {
    protocolVersion: QUERY_ENGINE_PROTOCOL_VERSION,
    parse: parseIntent,
    async query(intentText: string, options: QueryOptions = {}): Promise<QueryResult> {
      const intent = parseIntent(intentText);
      if (!intent.text) {
        return { ok: false, error: { code: "EMPTY_INTENT", message: "intent must not be empty" } };
      }
      const mode = options.mode ?? "semantic";
      if (mode !== "semantic" && mode !== "raw") {
        return { ok: false, error: { code: "INVALID_MODE", message: `unsupported query mode: ${mode}` } };
      }
      if (options.signal?.aborted) {
        return { ok: false, error: { code: "CANCELLED", message: "query cancelled" } };
      }

      const records = await collectSources(intent, options, sources);
      const hunks = mode === "raw" ? [] : hunksFor(intent);
      const target: PatchTarget = intent.targetPath
        ? { path: intent.targetPath }
        : { path: "unresolved://semantic-intent" };
      const riskTier = riskTierFor(intent, options.riskTier);
      const rawEditorEscapeHatch = escapeHatchFor(intent, mode, hunks);
      const patch = buildProposedPatch({
        intent: intent.text,
        target,
        hunks,
        confidence: mode === "raw" ? 0 : intent.confidence,
        riskTier,
        sources: records,
        rawEditorEscapeHatch,
      });
      return { ok: true, patch };
    },
  };
}

export function createOptionalQueryEngine(sources: QueryEngineSources = {}): SemanticQueryEngine | null {
  return sources.corpus || sources.nexus ? createQueryEngine(sources) : createQueryEngine();
}

export { PROPOSED_PATCH_CAPABILITY_DECLARATION } from "./proposed-patch";
