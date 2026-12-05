import { z } from "zod";

export const TestResultSchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int().min(0),
  output: z.string(),
});

export const ProofEnvelopeSchema = z.object({
  ok: z.boolean(),
}).passthrough();

export const ReviewQueuePayloadSchema = z.object({
  taskId: z.string().min(1),
  diff: z.string(),
  testResults: z.array(TestResultSchema),
  riskScore: z.number().min(0).max(1),
  acceptanceCriteria: z.array(z.string()),
  proofEnvelope: ProofEnvelopeSchema,
});

export const WorkspaceLeasePayloadSchema = z.object({
  leaseId: z.string().min(1),
  repo: z.string().min(1),
  path: z.string().min(1),
});

export const CapabilityPayloadSchema = z.object({
  capability: z.string().min(1),
  moduleId: z.string().min(1),
});

export const ReviewQueueEventSchema = z.object({
  type: z.literal("review.queue"),
  payload: ReviewQueuePayloadSchema,
  timestamp: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export const WorkspaceLeaseAcquiredEventSchema = z.object({
  type: z.literal("workspace.lease.acquired"),
  payload: WorkspaceLeasePayloadSchema,
  timestamp: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export const WorkspaceLeaseReleasedEventSchema = z.object({
  type: z.literal("workspace.lease.released"),
  payload: WorkspaceLeasePayloadSchema,
  timestamp: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export const WorkspaceLeaseEventSchema = z.discriminatedUnion("type", [
  WorkspaceLeaseAcquiredEventSchema,
  WorkspaceLeaseReleasedEventSchema,
]);

export const CapabilityRegisterEventSchema = z.object({
  type: z.literal("capability.register"),
  payload: CapabilityPayloadSchema,
  timestamp: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export const CapabilityUnregisterEventSchema = z.object({
  type: z.literal("capability.unregister"),
  payload: CapabilityPayloadSchema,
  timestamp: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export const EventEnvelopeSchema = z.discriminatedUnion("type", [
  ReviewQueueEventSchema,
  WorkspaceLeaseAcquiredEventSchema,
  WorkspaceLeaseReleasedEventSchema,
  CapabilityRegisterEventSchema,
  CapabilityUnregisterEventSchema,
]);

export type TestResult = z.infer<typeof TestResultSchema>;
export type ProofEnvelope = z.infer<typeof ProofEnvelopeSchema>;
export type ReviewQueuePayload = z.infer<typeof ReviewQueuePayloadSchema>;
export type WorkspaceLeasePayload = z.infer<typeof WorkspaceLeasePayloadSchema>;
export type CapabilityPayload = z.infer<typeof CapabilityPayloadSchema>;
export type ReviewQueueEvent = z.infer<typeof ReviewQueueEventSchema>;
export type WorkspaceLeaseAcquiredEvent = z.infer<typeof WorkspaceLeaseAcquiredEventSchema>;
export type WorkspaceLeaseReleasedEvent = z.infer<typeof WorkspaceLeaseReleasedEventSchema>;
export type WorkspaceLeaseEvent = z.infer<typeof WorkspaceLeaseEventSchema>;
export type CapabilityRegisterEvent = z.infer<typeof CapabilityRegisterEventSchema>;
export type CapabilityUnregisterEvent = z.infer<typeof CapabilityUnregisterEventSchema>;
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
