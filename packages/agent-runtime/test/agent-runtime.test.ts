import { describe, expect, test } from "bun:test";
import {
  AGENT_RUNTIME_CAPABILITY_DECLARATION,
  AGENT_RUNTIME_EVENTS,
  AGENT_RUNTIME_PROTOCOL_VERSION,
  AgentRuntimeError,
  createAgentRuntime,
  hashString,
  type AgentTask,
  type AgentWave,
  type ApprovalReceipt,
  type LeaseControl,
  type RuntimeLease,
  type SpecVerifier,
  type VerificationResult,
} from "../src/agent-runtime";

const nowMs = 1_700_000_000_000;

type LeaseControlStub = LeaseControl & {
  acquires: number;
  releases: number;
  lastToken: number | undefined;
};

function task(code: string, options: Partial<AgentTask> = {}): AgentTask {
  return {
    code,
    wave: "W3",
    title: `Task ${code}`,
    riskTier: "R0",
    ownerFiles: [`packages/${code}/src/index.ts`],
    dependsOn: [],
    verifyCommands: [`bun test packages/${code}/test`],
    ...options,
  };
}

function wave(tasks: readonly AgentTask[]): AgentWave {
  return { waveId: "W3", tasks };
}

function leaseControl(): LeaseControlStub {
  let token = 0;
  const control: LeaseControlStub = {
    acquires: 0,
    releases: 0,
    lastToken: undefined,
    async acquire(): Promise<RuntimeLease> {
      control.acquires += 1;
      token += 1;
      control.lastToken = token;
      return {
        leaseId: `lease-${token}`,
        repo: "mw-dx",
        branch: "main",
        path: "/work/mw-dx",
        expiresAt: nowMs + 60_000,
        fencingToken: token,
      };
    },
    async release(_leaseId: string, fencingToken: number): Promise<void> {
      control.releases += 1;
      control.lastToken = fencingToken;
    },
  };
  return control;
}

function verifier(results: Readonly<Record<string, VerificationResult>> = {}): SpecVerifier & { calls: string[] } {
  const stub = {
    calls: [] as string[],
    async verify(command: string): Promise<VerificationResult> {
      stub.calls.push(command);
      return results[command] ?? { command, exitCode: 0, output: `ok:${command}` };
    },
  };
  return stub;
}

function approvals(codes: readonly string[]): readonly ApprovalReceipt[] {
  return codes.map((taskCode) => ({
    id: `approval-${taskCode}`,
    approver: "ROCKSOUL",
    approvedAtMs: nowMs - 1_000,
    expiresAtMs: nowMs + 60_000,
    taskCode,
  }));
}

function runtime(options: {
  tasks: readonly AgentTask[];
  verify?: SpecVerifier;
  leases?: LeaseControlStub;
  capabilities?: readonly string[];
  approvalReceipts?: readonly ApprovalReceipt[];
  events?: Array<{ type: string; payload: Record<string, unknown> }>;
}) {
  const leases: LeaseControlStub = options.leases ?? leaseControl();
  const events: Array<{ type: string; payload: Record<string, unknown> }> = options.events ?? [];
  const instance = createAgentRuntime({
    verifier: options.verify ?? verifier(),
    leases,
    policy: {
      capabilities: options.capabilities ?? ["agent.runtime.execute", "agent.risk.R0"],
      approvals: options.approvalReceipts ?? [],
      now: () => nowMs,
    },
    emit: (event) => {
      events.push({ type: event.type, payload: event.payload as Record<string, unknown> });
    },
  });
  return { instance, leases, events };
}

describe("agent runtime contract", () => {
  test("advertises protocol version, events, and capability declaration", () => {
    expect(AGENT_RUNTIME_PROTOCOL_VERSION).toBe("1.0.0");
    expect([...AGENT_RUNTIME_EVENTS]).toEqual([
      "agent.task.started",
      "agent.task.completed",
      "agent.task.failed",
      "agent.wave.completed",
    ]);
    expect(AGENT_RUNTIME_CAPABILITY_DECLARATION.id).toBe("mw-dx.agent-runtime");
    expect([...AGENT_RUNTIME_CAPABILITY_DECLARATION.provides]).toContain("w3.agent.runWave");
    expect([...AGENT_RUNTIME_CAPABILITY_DECLARATION.requires]).toContain("w3.workspace.lease");
  });
});

describe("wave execution", () => {
  test("executes tasks in dependency order with one lease", async () => {
    const verify = verifier();
    const tasks = [task("C", { dependsOn: ["B"] }), task("A"), task("B", { dependsOn: ["A"] })];
    const { instance, leases } = runtime({ tasks, verify });

    const result = await instance.runWave(wave(tasks));

    expect(result.completed).toEqual(["A", "B", "C"]);
    expect(result.failed).toEqual([]);
    expect(verify.calls).toEqual([
      "bun test packages/A/test",
      "bun test packages/B/test",
      "bun test packages/C/test",
    ]);
    expect(leases.acquires).toBe(1);
    expect(leases.releases).toBe(1);
  });

  test("collects Merkle proofs chained through parent hashes", async () => {
    const tasks = [task("A"), task("B"), task("C")];
    const { instance } = runtime({ tasks });

    const result = await instance.runWave(wave(tasks));

    expect(result.proofs).toHaveLength(3);
    const first = result.proofs[0];
    const second = result.proofs[1];
    const third = result.proofs[2];
    expect(first?.parentHashes).toEqual([]);
    expect(second?.parentHashes).toEqual(first ? [first.envelopeHash] : []);
    expect(third?.parentHashes.slice(-1)).toEqual(second ? [second.envelopeHash] : []);
    expect(new Set(result.proofs.map((proof) => proof.envelopeHash)).size).toBe(3);
    for (const proof of result.proofs) expect(proof.envelopeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("emits started/completed/wave events with real timestamps", async () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const { instance } = runtime({ tasks: [task("A")], events });

    const result = await instance.runWave(wave([task("A")]));

    expect(result.events.map((event) => event.type)).toEqual([
      "agent.task.started",
      "agent.task.completed",
      "agent.wave.completed",
    ]);
    expect(events).toHaveLength(3);
    expect(result.events.every((event) => event.timestamp === nowMs && event.source === "mw-dx.agent-runtime")).toBe(true);
    expect(result.events[0]?.payload.leaseId).toBe("lease-1");
    expect(result.events[0]?.payload.fencingToken).toBe(1);
  });

  test("releases lease even when a verifier throws", async () => {
    const failing: SpecVerifier = {
      async verify() {
        throw new Error("verifier exploded");
      },
    };
    const { instance, leases } = runtime({ tasks: [task("A")], verify: failing });

    const result = await instance.runWave(wave([task("A")]));

    expect(result.failed).toEqual(["A"]);
    expect(result.completed).toEqual([]);
    expect(leases.releases).toBe(1);
    const failure = result.events.find((event) => event.type === "agent.task.failed");
    expect(failure?.payload.reason).toBe("verifier-failed");
  });
});

describe("fail-closed policy", () => {
  test("denies R1-R3 without a human approval receipt", async () => {
    const verify = verifier();
    const tasks = [
      task("R1", { riskTier: "R1" }),
      task("R2", { riskTier: "R2" }),
      task("R3", { riskTier: "R3" }),
    ];
    const { instance } = runtime({
      tasks,
      verify,
      capabilities: ["agent.runtime.execute", "agent.risk.R1", "agent.risk.R2", "agent.risk.R3"],
    });

    const result = await instance.runWave(wave(tasks));

    expect(verify.calls).toEqual([]);
    expect(result.failed).toEqual(["R1", "R2", "R3"]);
    expect(result.skipped).toEqual(["R1", "R2", "R3"]);
    expect(result.events.filter((event) => event.type === "agent.task.failed")).toHaveLength(3);
  });

  test("allows R1 with a valid, scoped approval receipt", async () => {
    const verify = verifier();
    const tasks = [task("R1", { riskTier: "R1" })];
    const { instance } = runtime({
      tasks,
      verify,
      capabilities: ["agent.runtime.execute", "agent.risk.R1"],
      approvalReceipts: approvals(["R1"]),
    });

    const result = await instance.runWave(wave(tasks));

    expect(result.completed).toEqual(["R1"]);
    expect(verify.calls).toHaveLength(1);
  });

  test("rejects expired and malformed approval receipts", async () => {
    const receipts: ApprovalReceipt[] = [
      {
        id: "expired",
        approver: "ROCKSOUL",
        approvedAtMs: nowMs - 120_000,
        expiresAtMs: nowMs - 1,
        taskCode: "R1",
      },
      {
        id: "missing-approver",
        approver: "",
        approvedAtMs: nowMs - 1_000,
        expiresAtMs: nowMs + 60_000,
        taskCode: "R2",
      },
    ];
    const verify = verifier();
    const tasks = [task("R1", { riskTier: "R1" }), task("R2", { riskTier: "R2" })];
    const { instance } = runtime({
      tasks,
      verify,
      capabilities: ["agent.runtime.execute", "agent.risk.R1", "agent.risk.R2"],
      approvalReceipts: receipts,
    });

    const result = await instance.runWave(wave(tasks));

    expect(verify.calls).toEqual([]);
    expect(result.skipped).toEqual(["R1", "R2"]);
  });

  test("denies all tiers when runtime capability is absent", async () => {
    const verify = verifier();
    const { instance } = runtime({ tasks: [task("A")], verify, capabilities: [] });

    const result = await instance.runWave(wave([task("A")]));

    expect(result.failed).toEqual(["A"]);
    expect(verify.calls).toEqual([]);
    const failure = result.events.find((event) => event.type === "agent.task.failed");
    expect(failure?.payload.reason).toBe("policy-denied");
  });
});

describe("verification discipline", () => {
  test("calls spec verification exactly once per task", async () => {
    const verify = verifier();
    const tasks = [task("A"), task("B")];
    const { instance } = runtime({ tasks, verify });

    await instance.runWave(wave(tasks));

    expect(verify.calls).toEqual([
      "bun test packages/A/test",
      "bun test packages/B/test",
    ]);
    expect(new Set(verify.calls).size).toBe(2);
  });

  test("stops a task on first nonzero verify command", async () => {
    const verify = verifier({
      "bun test packages/A/test": { command: "bun test packages/A/test", exitCode: 1, output: "red" },
    });
    const tasks = [task("A", { verifyCommands: ["bun test packages/A/test", "bun run typecheck"] })];
    const { instance, leases } = runtime({ tasks, verify });

    const result = await instance.runWave(wave(tasks));

    expect(verify.calls).toEqual(["bun test packages/A/test"]);
    expect(result.failed).toEqual(["A"]);
    expect(result.proofs).toEqual([]);
    expect(leases.releases).toBe(1);
  });
});

describe("input validation", () => {
  test("rejects self-dependency before acquiring a lease", async () => {
    const tasks = [task("A", { dependsOn: ["A"] })];
    const { instance, leases } = runtime({ tasks });

    await expect(instance.runWave(wave(tasks))).rejects.toThrow(AgentRuntimeError);
    expect(leases.acquires).toBe(0);
  });

  test("hashString is stable and nonzero", () => {
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(hashString("abc")).not.toBe(hashString("abd"));
    expect(hashString("")).toMatch(/^[0-9a-f]{64}$/);
  });
});
