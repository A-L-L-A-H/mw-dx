/**
 * Typed proof review queue built from `review.queue` events.
 *
 * The queue is display-only: it normalizes untrusted event payloads, computes
 * evidence summaries from the supplied Merkle envelope, and requires an
 * explicit caller decision. It never imports agent-runtime internals and never
 * auto-approves R1/R2/R3 decisions.
 */

export const REVIEW_UI_PROTOCOL_VERSION = "1.0.0" as const;
export const REVIEW_QUEUE_CHANNEL = "review.queue" as const;

export const RISK_TIERS = ["R0", "R1", "R2", "R3"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export type ReviewDecision = "pending" | "approved" | "rejected" | "changes_requested";
export type TestOutcome = "pass" | "fail";

export interface ReviewTestResult {
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;
}

export interface ReviewProofEnvelope {
  readonly ok: boolean;
  readonly envelopeHash?: string;
  readonly proofHash?: string;
  readonly parentProofHashes?: readonly string[];
  readonly parentHashes?: readonly string[];
  readonly commandHashes?: readonly string[];
  readonly diffFiles?: readonly string[];
  readonly taskCode?: string;
  readonly verifiedAt?: string;
  readonly [key: string]: unknown;
}

export interface ReviewQueueEvent {
  readonly type: typeof REVIEW_QUEUE_CHANNEL;
  readonly payload: {
    readonly taskId: string;
    readonly diff: string;
    readonly testResults: readonly ReviewTestResult[];
    readonly riskScore: number;
    readonly acceptanceCriteria: readonly string[];
    readonly proofEnvelope: ReviewProofEnvelope;
    readonly riskTier?: RiskTier;
    readonly challenge?: ReviewChallengeMetadata;
    readonly approvalState?: ReviewDecision;
    readonly source?: string;
  };
  readonly timestamp: number;
  readonly source: string;
}

export interface ReviewChallengeMetadata {
  readonly id: string;
  readonly reason: string;
  readonly challenger: string;
  readonly createdAtMs: number;
  readonly resolvedAtMs?: number;
}

export interface ReviewEvidence {
  readonly envelopeHash: string | null;
  readonly parentHashes: readonly string[];
  readonly commandHashes: readonly string[];
  readonly diffFiles: readonly string[];
  readonly taskCode: string | null;
  readonly verifiedAt: string | null;
  readonly envelopeOk: boolean;
}

export interface ReviewItem {
  readonly taskId: string;
  readonly diff: string;
  readonly diffFiles: readonly string[];
  readonly testResults: readonly ReviewTestResult[];
  readonly riskScore: number;
  readonly riskTier: RiskTier;
  readonly challenge: ReviewChallengeMetadata | null;
  readonly proofEnvelope: ReviewProofEnvelope;
  readonly evidence: ReviewEvidence;
  readonly acceptanceCriteria: readonly string[];
  readonly approvalState: ReviewDecision;
  readonly source: string;
  readonly timestamp: number;
}

export interface ReviewQueueSnapshot {
  readonly items: readonly ReviewItem[];
  readonly selectedTaskId: string | null;
}

export class ReviewUiError extends Error {
  constructor(
    readonly code:
      | "MALFORMED_EVENT"
      | "UNKNOWN_TASK"
      | "APPROVAL_REQUIRED"
      | "CHALLENGE_OPEN"
      | "DUPLICATE_TASK",
    message: string,
  ) {
    super(message);
    this.name = "ReviewUiError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ReviewUiError("MALFORMED_EVENT", `${field} must be a non-empty string`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function normalizeRiskTier(value: unknown, riskScore: number): RiskTier {
  if (typeof value === "string" && (RISK_TIERS as readonly string[]).includes(value)) {
    return value as RiskTier;
  }
  // Contract only exposes a numeric score; map it conservatively upward.
  if (riskScore >= 0.75) return "R3";
  if (riskScore >= 0.5) return "R2";
  if (riskScore > 0) return "R1";
  return "R0";
}

function normalizeDecision(value: unknown): ReviewDecision {
  if (
    value === "pending" ||
    value === "approved" ||
    value === "rejected" ||
    value === "changes_requested"
  ) {
    return value;
  }
  return "pending";
}

function normalizeTests(value: unknown): readonly ReviewTestResult[] {
  if (!Array.isArray(value)) throw new ReviewUiError("MALFORMED_EVENT", "testResults must be an array");
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new ReviewUiError("MALFORMED_EVENT", `testResults[${index}] must be an object`);
    return {
      command: requireText(entry.command, `testResults[${index}].command`),
      exitCode: typeof entry.exitCode === "number" && Number.isInteger(entry.exitCode) && entry.exitCode >= 0
        ? entry.exitCode
        : Number.NaN,
      output: typeof entry.output === "string" ? entry.output : "",
    };
  });
}

function normalizeChallenge(value: unknown): ReviewChallengeMetadata | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new ReviewUiError("MALFORMED_EVENT", "challenge must be an object");
  return {
    id: requireText(value.id, "challenge.id"),
    reason: requireText(value.reason, "challenge.reason"),
    challenger: requireText(value.challenger, "challenge.challenger"),
    createdAtMs: typeof value.createdAtMs === "number" && Number.isFinite(value.createdAtMs) ? value.createdAtMs : Number.NaN,
    resolvedAtMs: typeof value.resolvedAtMs === "number" && Number.isFinite(value.resolvedAtMs) ? value.resolvedAtMs : undefined,
  };
}

function hashList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

function normalizeEnvelope(value: unknown): ReviewProofEnvelope {
  if (!isRecord(value)) throw new ReviewUiError("MALFORMED_EVENT", "proofEnvelope must be an object");
  if (typeof value.ok !== "boolean") throw new ReviewUiError("MALFORMED_EVENT", "proofEnvelope.ok must be a boolean");
  return { ...value, ok: value.ok };
}

function extractEvidence(envelope: ReviewProofEnvelope): ReviewEvidence {
  return {
    envelopeHash: optionalText(envelope.envelopeHash ?? envelope.proofHash),
    parentHashes: hashList(envelope.parentProofHashes ?? envelope.parentHashes),
    commandHashes: hashList(envelope.commandHashes),
    diffFiles: hashList(envelope.diffFiles),
    taskCode: optionalText(envelope.taskCode),
    verifiedAt: optionalText(envelope.verifiedAt),
    envelopeOk: envelope.ok,
  };
}

export function normalizeReviewEvent(event: ReviewQueueEvent): ReviewItem {
  if (!isRecord(event) || event.type !== REVIEW_QUEUE_CHANNEL) {
    throw new ReviewUiError("MALFORMED_EVENT", "event.type must be review.queue");
  }
  if (!isRecord(event.payload)) throw new ReviewUiError("MALFORMED_EVENT", "event.payload must be an object");
  const payload = event.payload;
  const taskId = requireText(payload.taskId, "payload.taskId");
  const diff = typeof payload.diff === "string" ? payload.diff : "";
  const riskScore = typeof payload.riskScore === "number" && Number.isFinite(payload.riskScore)
    ? Math.min(1, Math.max(0, payload.riskScore))
    : 1;
  const acceptanceCriteria = Array.isArray(payload.acceptanceCriteria)
    ? payload.acceptanceCriteria.filter((entry): entry is string => typeof entry === "string")
    : [];
  const proofEnvelope = normalizeEnvelope(payload.proofEnvelope);
  const evidence = extractEvidence(proofEnvelope);
  const diffFiles = evidence.diffFiles.length > 0 ? evidence.diffFiles : parseDiffPaths(diff);
  return {
    taskId,
    diff,
    diffFiles,
    testResults: normalizeTests(payload.testResults),
    riskScore,
    riskTier: normalizeRiskTier(payload.riskTier, riskScore),
    challenge: normalizeChallenge(payload.challenge),
    proofEnvelope,
    evidence,
    acceptanceCriteria,
    approvalState: normalizeDecision(payload.approvalState),
    source: requireText(event.source, "event.source"),
    timestamp: typeof event.timestamp === "number" && Number.isInteger(event.timestamp) && event.timestamp >= 0
      ? event.timestamp
      : 0,
  };
}

/** Extract changed paths from unified-diff headers without touching the filesystem. */
export function parseDiffPaths(diff: string): readonly string[] {
  const paths = new Set<string>();
  for (const line of diff.split(/\r?\n/)) {
    const match = /^\+\+\+ b\/(.+)$/.exec(line);
    if (match?.[1]) paths.add(match[1]);
  }
  return [...paths];
}

export function testOutcomes(item: ReviewItem): readonly ReviewTestResult[] {
  return item.testResults;
}

export function isTestPassing(result: ReviewTestResult): boolean {
  return result.exitCode === 0;
}

export interface CreateReviewQueueOptions {
  readonly now?: () => number;
  readonly onEvent?: (event: ReviewQueueEvent) => void;
}

export interface ReviewQueue {
  readonly subscribe: (listener: (snapshot: ReviewQueueSnapshot) => void) => () => void;
  readonly ingest: (event: ReviewQueueEvent) => ReviewQueueSnapshot;
  readonly select: (taskId: string | null) => ReviewQueueSnapshot;
  readonly decide: (input: {
    taskId: string;
    decision: Exclude<ReviewDecision, "pending">;
    approver: string;
  }) => ReviewQueueSnapshot;
  readonly snapshot: () => ReviewQueueSnapshot;
}

export function createReviewQueue(options: CreateReviewQueueOptions = {}): ReviewQueue {
  const listeners = new Set<(snapshot: ReviewQueueSnapshot) => void>();
  const items = new Map<string, ReviewItem>();
  let selectedTaskId: string | null = null;

  const current = (): ReviewQueueSnapshot => ({
    items: [...items.values()],
    selectedTaskId,
  });

  const publish = (): ReviewQueueSnapshot => {
    const snapshot = current();
    for (const listener of listeners) listener(snapshot);
    return snapshot;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      listener(current());
      return () => listeners.delete(listener);
    },
    ingest(event) {
      const item = normalizeReviewEvent(event);
      if (items.has(item.taskId)) {
        throw new ReviewUiError("DUPLICATE_TASK", `Task ${item.taskId} is already queued`);
      }
      if (options.onEvent) options.onEvent(event);
      items.set(item.taskId, item);
      if (selectedTaskId === null) selectedTaskId = item.taskId;
      return publish();
    },
    select(taskId) {
      if (taskId !== null && !items.has(taskId)) {
        throw new ReviewUiError("UNKNOWN_TASK", `Unknown review task ${taskId}`);
      }
      selectedTaskId = taskId;
      return publish();
    },
    decide(input) {
      const item = items.get(input.taskId);
      if (!item) throw new ReviewUiError("UNKNOWN_TASK", `Unknown review task ${input.taskId}`);
      if (!input.approver.trim()) throw new ReviewUiError("APPROVAL_REQUIRED", "a human approver is required");
      if (item.riskTier !== "R0" && /^(agent|assistant|ai)([:\s]|$)/i.test(input.approver.trim())) {
        throw new ReviewUiError("APPROVAL_REQUIRED", `${item.taskId} is ${item.riskTier}; an automated approver is not accepted`);
      }
      if (item.challenge && item.challenge.resolvedAtMs === undefined) {
        throw new ReviewUiError("CHALLENGE_OPEN", `${item.taskId} has an open challenge`);
      }
      items.set(input.taskId, { ...item, approvalState: input.decision });
      selectedTaskId = input.taskId;
      return publish();
    },
    snapshot: current,
  };
}

export function createMemoryReviewQueue(): ReviewQueue {
  return createReviewQueue({ now: () => 0 });
}

export const REVIEW_UI_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: REVIEW_UI_PROTOCOL_VERSION,
  id: "mw-dx.review-ui",
  name: "review-ui",
  moduleId: "mw-dx.w4",
  description: "Typed display-only proof review queue with explicit human decisions and no auto-approval.",
  provides: Object.freeze(["w4.review.queue", "w4.review.evidence"]),
  requires: Object.freeze(["w2.event.emit"]),
  requiresDaemon: Object.freeze([]),
  baselineSafe: true,
});
