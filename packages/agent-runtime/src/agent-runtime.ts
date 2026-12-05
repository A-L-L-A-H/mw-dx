/**
 * Risk-gated Plan-TaskOS wave execution.
 *
 * The runtime is a thin orchestrator: it plans tasks from a wave, acquires a
 * worktree lease before any execution, calls a spec verifier exactly once per
 * task, collects proofs, and emits events. Policy R0-R3 is fail-closed; R1+
 * never executes without a human approval receipt. No review UI or editor
 * module is imported.
 */

export const AGENT_RUNTIME_PROTOCOL_VERSION = "1.0.0" as const;

export const RISK_TIERS = ["R0", "R1", "R2", "R3"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export const AGENT_RUNTIME_EVENTS = Object.freeze([
  "agent.task.started",
  "agent.task.completed",
  "agent.task.failed",
  "agent.wave.completed",
] as const);
export type AgentRuntimeEventType = (typeof AGENT_RUNTIME_EVENTS)[number];

export interface AgentTask {
  readonly code: string;
  readonly wave: string;
  readonly title: string;
  readonly riskTier: RiskTier;
  readonly ownerFiles: readonly string[];
  readonly dependsOn: readonly string[];
  readonly verifyCommands: readonly string[];
  readonly specFiles?: readonly string[];
  readonly acceptanceCriteria?: readonly string[];
}

export interface AgentWave {
  readonly waveId: string;
  readonly tasks: readonly AgentTask[];
}

export interface ApprovalReceipt {
  readonly id: string;
  readonly approver: string;
  readonly approvedAtMs: number;
  readonly expiresAtMs: number;
  readonly taskCode: string;
  readonly scope?: string;
}

export interface AgentRuntimePolicy {
  readonly capabilities?: readonly string[];
  readonly approvals?: readonly ApprovalReceipt[];
  readonly now?: () => number;
}

export interface AgentRuntimeEvent {
  readonly type: AgentRuntimeEventType;
  readonly payload: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  readonly timestamp: number;
  readonly source: "mw-dx.agent-runtime";
}

export interface VerificationResult {
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;
  readonly durationMs?: number;
}

export interface SpecVerifier {
  verify(command: string, context: { taskCode: string; waveId: string }): Promise<VerificationResult>;
}

export interface RuntimeLease {
  readonly leaseId: string;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly expiresAt: number;
  readonly fencingToken: number;
}

export interface LeaseControl {
  acquire(input: { repo: string; branch: string; ttlMs: number }): Promise<RuntimeLease>;
  release(leaseId: string, fencingToken: number): Promise<void>;
}

export interface MerkleProofRecord {
  readonly taskCode: string;
  readonly waveId: string;
  readonly parentHashes: readonly string[];
  readonly commandHashes: readonly string[];
  readonly envelopeHash: string;
  readonly verifiedAtMs: number;
}

export interface AgentRuntimeResult {
  readonly waveId: string;
  readonly completed: readonly string[];
  readonly failed: readonly string[];
  readonly skipped: readonly string[];
  readonly events: readonly AgentRuntimeEvent[];
  readonly proofs: readonly MerkleProofRecord[];
}

export type AgentRuntimeFailureReason =
  | "invalid-wave"
  | "unknown-task"
  | "cycle"
  | "policy-denied"
  | "approval-required"
  | "lease-failed"
  | "verification-failed"
  | "verifier-failed";

export class AgentRuntimeError extends Error {
  constructor(
    readonly reason: AgentRuntimeFailureReason,
    message: string,
    readonly taskCode?: string,
  ) {
    super(message);
    this.name = "AgentRuntimeError";
  }
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function riskRank(tier: RiskTier): number {
  const index = RISK_TIERS.indexOf(tier);
  return index < 0 ? -1 : index;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(",")}}`;
}

/** Synchronous FNV-1a; stable across Bun/Node, sufficient for proof envelopes. */
export function hashString(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").repeat(8);
}

function validateWave(wave: AgentWave): void {
  if (!hasText(wave?.waveId)) throw new AgentRuntimeError("invalid-wave", "waveId is required");
  if (!Array.isArray(wave.tasks)) throw new AgentRuntimeError("invalid-wave", "tasks must be an array");
  const seen = new Set<string>();
  for (const task of wave.tasks) {
    if (!hasText(task?.code) || seen.has(task.code)) {
      throw new AgentRuntimeError("invalid-wave", `Task code is missing or duplicated: ${task?.code ?? ""}`);
    }
    seen.add(task.code);
    if (!hasText(task.wave) || task.wave !== wave.waveId) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} has an invalid wave`, task.code);
    }
    if (!hasText(task.title)) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} requires a title`, task.code);
    }
    if (riskRank(task.riskTier) < 0) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} has an invalid risk tier`, task.code);
    }
    if (!Array.isArray(task.ownerFiles) || task.ownerFiles.length === 0 || !task.ownerFiles.every(hasText)) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} requires owner files`, task.code);
    }
    if (!Array.isArray(task.dependsOn) || !task.dependsOn.every(hasText)) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} requires a dependsOn array`, task.code);
    }
    if (!Array.isArray(task.verifyCommands) || task.verifyCommands.length === 0 || !task.verifyCommands.every(hasText)) {
      throw new AgentRuntimeError("invalid-wave", `Task ${task.code} requires verify commands`, task.code);
    }
    for (const dependency of task.dependsOn) {
      if (dependency === task.code) {
        throw new AgentRuntimeError("cycle", `Task ${task.code} cannot depend on itself`, task.code);
      }
      if (!seen.has(dependency) && !wave.tasks.some((candidate) => candidate.code === dependency)) {
        throw new AgentRuntimeError("unknown-task", `Task ${task.code} depends on unknown ${dependency}`, task.code);
      }
    }
  }
}

function topologicalOrder(wave: AgentWave): readonly AgentTask[] {
  const remaining = new Map(wave.tasks.map((task) => [task.code, task]));
  const ordered: AgentTask[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((task) => task.dependsOn.every((dependency) => ordered.some((done) => done.code === dependency)))
      .sort((left, right) => left.code.localeCompare(right.code));
    const next = ready[0];
    if (!next) throw new AgentRuntimeError("cycle", "Wave dependency graph contains a cycle");
    ordered.push(next);
    remaining.delete(next.code);
  }
  return ordered;
}

function checkPolicy(
  task: AgentTask,
  policy: AgentRuntimePolicy,
  nowMs: number,
): { allowed: boolean; reason: AgentRuntimeFailureReason; message: string } {
  const capabilities = new Set(policy.capabilities ?? []);
  if (!capabilities.has("agent.runtime.execute")) {
    return {
      allowed: false,
      reason: "policy-denied",
      message: `Task ${task.code} denied: missing capability agent.runtime.execute`,
    };
  }
  if (!capabilities.has(`agent.risk.${task.riskTier}`)) {
    return {
      allowed: false,
      reason: "policy-denied",
      message: `Task ${task.code} denied: missing capability agent.risk.${task.riskTier}`,
    };
  }
  if (riskRank(task.riskTier) === 0) return { allowed: true, reason: "policy-denied", message: "" };

  const receipt = (policy.approvals ?? []).find((candidate) => candidate?.taskCode === task.code);
  if (!receipt) {
    return {
      allowed: false,
      reason: "approval-required",
      message: `Task ${task.code} (${task.riskTier}) requires a human approval receipt`,
    };
  }
  if (!hasText(receipt.id) || !hasText(receipt.approver)) {
    return { allowed: false, reason: "approval-required", message: `Task ${task.code} has a malformed approval receipt` };
  }
  if (!Number.isFinite(receipt.approvedAtMs) || !Number.isFinite(receipt.expiresAtMs) || receipt.approvedAtMs > nowMs || receipt.expiresAtMs <= nowMs) {
    return { allowed: false, reason: "approval-required", message: `Task ${task.code} approval receipt is expired or not yet valid` };
  }
  return { allowed: true, reason: "approval-required", message: "" };
}

export interface AgentRuntimeOptions {
  readonly verifier: SpecVerifier;
  readonly leases: LeaseControl;
  readonly policy: AgentRuntimePolicy;
  readonly emit?: (event: AgentRuntimeEvent) => void | Promise<void>;
  readonly repo?: string;
  readonly branch?: string;
  readonly leaseTtlMs?: number;
}

export class AgentRuntime {
  constructor(private readonly options: AgentRuntimeOptions) {}

  async runWave(wave: AgentWave): Promise<AgentRuntimeResult> {
    validateWave(wave);
    const ordered = topologicalOrder(wave);
    const now = this.options.policy.now ?? (() => Date.now());
    const events: AgentRuntimeEvent[] = [];
    const proofs: MerkleProofRecord[] = [];
    const completed: string[] = [];
    const failed: string[] = [];
    const skipped: string[] = [];
    let lease: RuntimeLease | undefined;

    const emit = async (type: AgentRuntimeEventType, taskCode: string, details: AgentRuntimeEvent["payload"] = {}): Promise<void> => {
      const event: AgentRuntimeEvent = {
        type,
        payload: { taskCode, waveId: wave.waveId, ...details },
        timestamp: now(),
        source: "mw-dx.agent-runtime",
      };
      events.push(event);
      if (this.options.emit) await this.options.emit(event);
    };

    try {
      lease = await this.options.leases.acquire({
        repo: this.options.repo ?? "mw-dx",
        branch: this.options.branch ?? "main",
        ttlMs: this.options.leaseTtlMs ?? 10 * 60 * 1000,
      });
      if (!hasText(lease?.leaseId) || !Number.isSafeInteger(lease.fencingToken)) {
        throw new AgentRuntimeError("lease-failed", "Lease control returned a malformed lease");
      }

      for (const task of ordered) {
        const decision = checkPolicy(task, this.options.policy, now());
        if (!decision.allowed) {
          skipped.push(task.code);
          failed.push(task.code);
          await emit("agent.task.failed", task.code, { reason: decision.reason, message: decision.message });
          continue;
        }

        await emit("agent.task.started", task.code, { riskTier: task.riskTier, leaseId: lease.leaseId, fencingToken: lease.fencingToken });

        const commandResults: VerificationResult[] = [];
        try {
          for (const command of task.verifyCommands) {
            const result = await this.options.verifier.verify(command, { taskCode: task.code, waveId: wave.waveId });
            commandResults.push(result);
            if (result.exitCode !== 0) {
              throw new AgentRuntimeError("verification-failed", `Verification failed: ${command} (exit ${result.exitCode})`, task.code);
            }
          }
        } catch (cause) {
          const reason = cause instanceof AgentRuntimeError ? cause.reason : "verifier-failed";
          const message = cause instanceof Error ? cause.message : String(cause);
          failed.push(task.code);
          await emit("agent.task.failed", task.code, { reason, message });
          continue;
        }

        const commandHashes = commandResults.map((result) => hashString(`${result.command}\u0000${result.exitCode}\u0000${result.output}`));
        const parentHashes = proofs.slice(-2).map((proof) => proof.envelopeHash);
        const envelopeHash = hashString(stableStringify({ taskCode: task.code, waveId: wave.waveId, commandHashes, parentHashes }));
        const proof: MerkleProofRecord = {
          taskCode: task.code,
          waveId: wave.waveId,
          parentHashes,
          commandHashes,
          envelopeHash,
          verifiedAtMs: now(),
        };
        proofs.push(proof);
        completed.push(task.code);
        await emit("agent.task.completed", task.code, { proofHash: proof.envelopeHash, commandCount: commandResults.length });
      }

      await emit("agent.wave.completed", wave.waveId, { completed: [...completed], failed: [...failed] });
      return {
        waveId: wave.waveId,
        completed,
        failed,
        skipped,
        events,
        proofs,
      };
    } finally {
      if (lease) {
        await this.options.leases.release(lease.leaseId, lease.fencingToken).catch(() => undefined);
      }
    }
  }
}

export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  return new AgentRuntime(options);
}

export const AGENT_RUNTIME_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: AGENT_RUNTIME_PROTOCOL_VERSION,
  id: "mw-dx.agent-runtime",
  name: "agent-runtime",
  moduleId: "mw-dx.w3",
  description: "Risk-gated wave execution with once-only verification, worktree leases, events, and Merkle proof collection.",
  provides: Object.freeze(["w3.agent.runWave", "w3.agent.verifyOnce"]),
  requires: Object.freeze(["w2.policy.evaluate", "w3.workspace.lease", "w2.event.emit"]),
  requiresDaemon: Object.freeze([]),
});
