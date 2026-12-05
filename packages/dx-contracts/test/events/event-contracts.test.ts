import { describe, expect, test } from "bun:test";
import { CapabilityRegisterEventSchema, CapabilityUnregisterEventSchema, EventEnvelopeSchema, ReviewQueueEventSchema, WorkspaceLeaseEventSchema } from "../../src/events";

describe("typed event contracts", () => {
  test("each event type validates", () => {
    const review = { type: "review.queue" as const, payload: { taskId: "task-1", diff: "diff", testResults: [{ command: "bun test", exitCode: 0, output: "ok" }], riskScore: 0.2, acceptanceCriteria: ["passes"], proofEnvelope: { ok: true } }, timestamp: 1_700_000_000_000, source: "mw-dx.review" };
    const lease = { type: "workspace.lease.acquired" as const, payload: { leaseId: "lease-1", repo: "mw-dx", path: "/repo" }, timestamp: 1_700_000_000_001, source: "mw-dx.workspace" };
    const register = { type: "capability.register" as const, payload: { capability: "core.eventbus", moduleId: "mw-dx.core" }, timestamp: 1_700_000_000_002, source: "mw-dx.core" };
    const unregister = { type: "capability.unregister" as const, payload: { capability: "core.eventbus", moduleId: "mw-dx.core" }, timestamp: 1_700_000_000_003, source: "mw-dx.core" };
    expect(ReviewQueueEventSchema.safeParse(review).success).toBe(true);
    expect(WorkspaceLeaseEventSchema.safeParse(lease).success).toBe(true);
    expect(CapabilityRegisterEventSchema.safeParse(register).success).toBe(true);
    expect(CapabilityUnregisterEventSchema.safeParse(unregister).success).toBe(true);
  });
  test("malformed payload is rejected", () => {
    expect(ReviewQueueEventSchema.safeParse({ type: "review.queue", payload: { taskId: "task-1", diff: "diff", testResults: [], riskScore: 2, acceptanceCriteria: [], proofEnvelope: null }, timestamp: 1, source: "mw-dx.review" }).success).toBe(false);
    expect(WorkspaceLeaseEventSchema.safeParse({ type: "workspace.lease.acquired", payload: { leaseId: "lease-1", repo: "mw-dx" }, timestamp: 1, source: "mw-dx.workspace" }).success).toBe(false);
  });
  test("EventEnvelopeSchema discriminates by event type", () => {
    const envelope = { type: "workspace.lease.released", payload: { leaseId: "lease-2", repo: "mw-dx", path: "/repo" }, timestamp: 1, source: "mw-dx.workspace" };
    expect(EventEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(EventEnvelopeSchema.safeParse({ ...envelope, type: "unknown.event" }).success).toBe(false);
  });
});
