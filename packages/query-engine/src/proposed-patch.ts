/**
 * Immutable proposed-patch value objects.
 *
 * A ProposedPatch is review metadata only. There is intentionally no apply,
 * write, dispatch, or execute method here; the raw editor remains the escape
 * hatch and the human review queue owns any eventual application.
 */

export const PROPOSED_PATCH_PROTOCOL_VERSION = "2025.12" as const;
export const PROPOSED_PATCH_CAPABILITY_ID = "mw-dx.proposed-patch" as const;

export type PatchRiskTier = "R0" | "R1" | "R2" | "R3";
export type PatchKind = "insert" | "replace" | "delete" | "review";
export type PatchSourceKind = "intent" | "corpus" | "nexus";
export type PatchSourceAvailability = "available" | "unavailable";

export interface PatchRange {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}

export interface PatchTarget {
  readonly path: string;
  readonly language?: string;
  readonly contentSha256?: string;
}

export interface PatchHunk {
  readonly kind: PatchKind;
  readonly range: PatchRange;
  readonly replacement?: string;
  readonly note?: string;
}

export interface PatchSourceRecord {
  readonly id: string;
  readonly kind: PatchSourceKind;
  readonly availability: PatchSourceAvailability;
  readonly detail?: string;
}

export interface RawEditorHandoff {
  readonly enabled: boolean;
  readonly reason?: string;
  readonly intent?: string;
  readonly target?: PatchTarget;
}

export interface ProposedPatch {
  readonly schemaVersion: "1.0.0";
  readonly protocolVersion: typeof PROPOSED_PATCH_PROTOCOL_VERSION;
  readonly id: string;
  readonly intent: string;
  readonly target: PatchTarget;
  readonly hunks: readonly PatchHunk[];
  readonly confidence: number;
  readonly riskTier: PatchRiskTier;
  readonly sources: readonly PatchSourceRecord[];
  readonly rawEditorEscapeHatch: RawEditorHandoff;
  readonly appliesChanges: false;
  readonly createdAt: string;
}

export interface ProposedPatchInput {
  readonly intent: string;
  readonly target: PatchTarget;
  readonly hunks: readonly PatchHunk[];
  readonly confidence: number;
  readonly riskTier: PatchRiskTier;
  readonly sources: readonly PatchSourceRecord[];
  readonly rawEditorEscapeHatch: RawEditorHandoff;
}

function createPatchId(input: ProposedPatchInput): string {
  const parts = [
    input.intent,
    input.target.path,
    input.riskTier,
    ...input.hunks.map((hunk) => `${hunk.kind}:${hunk.range.startLine}:${hunk.range.endLine}:${hunk.replacement ?? ""}`),
  ];
  let hash = 2166136261;
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) {
      hash ^= part.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `patch:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function validatePatchRange(range: PatchRange): void {
  const values = [range.startLine, range.startColumn, range.endLine, range.endColumn];
  if (!values.every((value) => Number.isInteger(value) && value >= 1)) {
    throw new TypeError("Patch range coordinates must be positive integers");
  }
  if (range.endLine < range.startLine
    || (range.endLine === range.startLine && range.endColumn < range.startColumn)) {
    throw new TypeError("Patch range end must not precede start");
  }
}

/** Build a frozen proposal. No application side effects are possible. */
export function buildProposedPatch(input: ProposedPatchInput): ProposedPatch {
  if (!input.intent.trim()) throw new TypeError("Patch intent must not be empty");
  if (!input.target.path.trim()) throw new TypeError("Patch target path must not be empty");
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
    throw new TypeError("Patch confidence must be between 0 and 1");
  }
  for (const hunk of input.hunks) validatePatchRange(hunk.range);

  return Object.freeze({
    schemaVersion: "1.0.0",
    protocolVersion: PROPOSED_PATCH_PROTOCOL_VERSION,
    id: createPatchId(input),
    intent: input.intent,
    target: Object.freeze({ ...input.target }),
    hunks: Object.freeze(input.hunks.map((hunk) => Object.freeze({
      ...hunk,
      range: Object.freeze({ ...hunk.range }),
    }))),
    confidence: input.confidence,
    riskTier: input.riskTier,
    sources: Object.freeze(input.sources.map((source) => Object.freeze({ ...source }))),
    rawEditorEscapeHatch: Object.freeze({ ...input.rawEditorEscapeHatch }),
    appliesChanges: false,
    createdAt: new Date(0).toISOString(),
  });
}

export const PROPOSED_PATCH_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: PROPOSED_PATCH_PROTOCOL_VERSION,
  id: PROPOSED_PATCH_CAPABILITY_ID,
  name: "proposed-patch",
  moduleId: "packages/query-engine",
  description: "Immutable patch proposal metadata with explicit raw-editor escape hatch.",
  provides: ["patch.propose", "patch.review"],
  requires: [],
  requiresDaemon: [],
  appliesChanges: false,
});
