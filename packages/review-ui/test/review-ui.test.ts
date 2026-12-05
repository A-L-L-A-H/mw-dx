import { describe, expect, test } from "bun:test";

import {
  REVIEW_QUEUE_CHANNEL,
  REVIEW_UI_CAPABILITY_DECLARATION,
  REVIEW_UI_PROTOCOL_VERSION,
  ReviewUiError,
  createMemoryReviewQueue,
  createReviewQueue,
  isTestPassing,
  normalizeReviewEvent,
  parseDiffPaths,
  type ReviewQueueEvent,
} from "../src/review-ui";

function event(overrides: Partial<ReviewQueueEvent["payload"]> = {}): ReviewQueueEvent {
  return {
    type: REVIEW_QUEUE_CHANNEL,
    timestamp: 1_700_000_000_000,
    source: "mw-dx.agent-runtime",
    payload: {
      taskId: "W4-T01",
      diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      testResults: [{ command: "bun test packages/review-ui/test/review-ui.test.ts", exitCode: 0, output: "7 pass" }],
      riskScore: 0.66,
      acceptanceCriteria: ["typed queue", "no auto-approve"],
      proofEnvelope: {
        ok: true,
        envelopeHash: "abc123",
        parentProofHashes: ["parent-a", "parent-b"],
        commandHashes: ["cmd-a"],
        diffFiles: ["a.ts"],
        taskCode: "W4-T01",
        verifiedAt: "2026-12-05T00:00:00.000Z",
      },
      riskTier: "R2",
      challenge: { id: "CH-1", reason: "verify diff", challenger: "human", createdAtMs: 1, resolvedAtMs: 2 },
      ...overrides,
    },
  };
}

describe("review UI typed proof queue", () => {
  test("exports a stable protocol and display-only capability", () => {
    expect(REVIEW_UI_PROTOCOL_VERSION).toBe("1.0.0");
    expect(REVIEW_QUEUE_CHANNEL).toBe("review.queue");
    expect(REVIEW_UI_CAPABILITY_DECLARATION.baselineSafe).toBe(true);
    expect(REVIEW_UI_CAPABILITY_DECLARATION.requiresDaemon).toEqual([]);
    expect(REVIEW_UI_CAPABILITY_DECLARATION.provides).toContain("w4.review.queue");
  });

  test("normalizes event payload and Merkle evidence", () => {
    const item = normalizeReviewEvent(event());
    expect(item.taskId).toBe("W4-T01");
    expect(item.riskTier).toBe("R2");
    expect(item.evidence.envelopeHash).toBe("abc123");
    expect(item.evidence.parentHashes).toEqual(["parent-a", "parent-b"]);
    expect(item.evidence.commandHashes).toEqual(["cmd-a"]);
    expect(item.evidence.diffFiles).toEqual(["a.ts"]);
    expect(item.diffFiles).toEqual(["a.ts"]);
    expect(item.acceptanceCriteria).toEqual(["typed queue", "no auto-approve"]);
    expect(item.challenge?.challenger).toBe("human");
    expect(item.approvalState).toBe("pending");
  });

  test("derives diff paths and test outcomes without touching the filesystem", () => {
    expect(parseDiffPaths("--- a/x.ts\n+++ b/x.ts\n--- a/y.ts\n+++ b/y.ts\n")).toEqual(["x.ts", "y.ts"]);
    const item = normalizeReviewEvent(
      event({
        diff: "+++ b/z.ts\n",
        proofEnvelope: { ok: true, envelopeHash: "abc123" },
      }),
    );
    expect(item.diffFiles).toEqual(["z.ts"]);
    expect(item.testResults.map(isTestPassing)).toEqual([true]);
  });

  test("maps numeric risk conservatively when no tier is supplied", () => {
    expect(normalizeReviewEvent(event({ riskScore: 0, riskTier: undefined })).riskTier).toBe("R0");
    expect(normalizeReviewEvent(event({ riskScore: 0.2, riskTier: undefined })).riskTier).toBe("R1");
    expect(normalizeReviewEvent(event({ riskScore: 0.9, riskTier: undefined })).riskTier).toBe("R3");
  });

  test("rejects malformed events and duplicate task ids", () => {
    expect(() => normalizeReviewEvent({ ...event(), type: "not.review" } as never)).toThrow(ReviewUiError);
    const queue = createMemoryReviewQueue();
    queue.ingest(event());
    expect(() => queue.ingest(event())).toThrow("already queued");
  });

  test("notifies subscribers and selects tasks", () => {
    const queue = createMemoryReviewQueue();
    const snapshots: number[] = [];
    const unsubscribe = queue.subscribe((snapshot) => snapshots.push(snapshot.items.length));
    queue.ingest(event());
    queue.ingest(event({ taskId: "W4-T02" }));
    queue.select("W4-T01");
    expect(snapshots).toEqual([0, 1, 2, 2]);
    expect(queue.snapshot().selectedTaskId).toBe("W4-T01");
    expect(() => queue.select("missing")).toThrow("Unknown review task");
    unsubscribe();
    queue.select(null);
    expect(snapshots).toEqual([0, 1, 2, 2]);
  });

  test("requires explicit human decision and never auto-approves R1+", () => {
    const queue = createMemoryReviewQueue();
    queue.ingest(event({ riskTier: "R2" }));
    expect(() => queue.decide({ taskId: "W4-T01", decision: "approved", approver: "agent" })).toThrow("automated approver");
    expect(queue.snapshot().items[0]?.approvalState).toBe("pending");
    const decided = queue.decide({ taskId: "W4-T01", decision: "approved", approver: "rocksoul" });
    expect(decided.items[0]?.approvalState).toBe("approved");
  });

  test("blocks decisions while a challenge is open", () => {
    const queue = createMemoryReviewQueue();
    queue.ingest(event({ challenge: { id: "CH-2", reason: "verify", challenger: "human", createdAtMs: 1 } }));
    expect(() => queue.decide({ taskId: "W4-T01", decision: "approved", approver: "rocksoul" })).toThrow("open challenge");
  });

  test("allows a review event stream to be observed once", () => {
    const observed: string[] = [];
    const queue = createReviewQueue({ onEvent: (incoming) => observed.push(incoming.payload.taskId) });
    queue.ingest(event({ taskId: "A" }));
    queue.ingest(event({ taskId: "B" }));
    expect(observed).toEqual(["A", "B"]);
  });
});
