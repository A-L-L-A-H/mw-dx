import { beforeEach, describe, expect, test } from "bun:test";

import {
  WorkspaceLeaseError,
  createWorkspaceLeaseManager,
  type LeaseExecutionResult,
  type LeaseId,
  type SandboxLease,
  type WorkspaceLeaseBridge,
} from "../src/workspace.ts";

const NOW = Date.parse("2030-01-01T00:00:00Z");
const FUTURE = new Date(NOW + 60_000).toISOString();

interface Call {
  readonly method: "acquire" | "release" | "exec" | "undo";
  readonly args: Record<string, unknown>;
}

function createBridge(overrides: Partial<WorkspaceLeaseBridge> = {}) {
  const calls: Call[] = [];
  let leaseSeq = 0;
  const bridge: WorkspaceLeaseBridge = {
    async acquireWorktreeLease(repo, branch) {
      leaseSeq += 1;
      calls.push({ method: "acquire", args: { repo, branch } });
      return { leaseId: `lease-${leaseSeq}`, path: `C:/wt/${repo}-${leaseSeq}`, expiresAt: FUTURE } satisfies SandboxLease;
    },
    async releaseWorktreeLease(leaseId) {
      calls.push({ method: "release", args: { leaseId } });
    },
    async execInSandbox(input) {
      calls.push({ method: "exec", args: { ...input } });
      return { exitCode: 0, stdout: "ok", stderr: "" } satisfies LeaseExecutionResult;
    },
    async undoCheckpoint(leaseId) {
      calls.push({ method: "undo", args: { leaseId } });
      return { checkpointId: "cp-1", label: "undo" };
    },
    ...overrides,
  };
  return { bridge, calls };
}

describe("workspace ephemeral leases", () => {
  let clock: number;
  let now: () => number;

  beforeEach(() => {
    clock = NOW;
    now = () => clock;
  });

  test("acquire requires explicit repo, branch and positive ttl", async () => {
    const { bridge } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    await expect(manager.acquire({ repo: "", branch: "b", ttlMs: 1 })).rejects.toMatchObject({ reason: "invalid-input" });
    await expect(manager.acquire({ repo: "r", branch: " ", ttlMs: 1 })).rejects.toMatchObject({ reason: "invalid-input" });
    await expect(manager.acquire({ repo: "r", branch: "b", ttlMs: 0 })).rejects.toMatchObject({ reason: "invalid-input" });
  });

  test("acquire returns identity, worktree path, expiry and fencing token", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "repo", branch: "feature", ttlMs: 60_000 });
    expect(lease.leaseId).toBe("lease-1");
    expect(lease.path).toBe("C:/wt/repo-1");
    expect(lease.expiresAt).toBe(NOW + 60_000);
    expect(lease.fencingToken).toBe(1);
    expect(calls[0]).toEqual({ method: "acquire", args: { repo: "repo", branch: "feature" } });
  });

  test("expiry is capped by local ttl even when the daemon reports later", async () => {
    const { bridge } = createBridge({
      async acquireWorktreeLease() {
        return { leaseId: "later", path: "/wt/later", expiresAt: new Date(NOW + 3_600_000).toISOString() };
      },
    });
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 5_000 });
    expect(lease.expiresAt).toBe(NOW + 5_000);
  });

  test("re-acquiring the same repo/branch revokes and releases the previous lease", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const first = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });
    const second = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });

    expect(second.leaseId).toBe("lease-2");
    expect(second.fencingToken).toBe(2);
    expect(() => manager.validate(first.leaseId, first.fencingToken, now)).toThrow(WorkspaceLeaseError);
    expect(calls.filter((c) => c.method === "release").map((c) => c.args.leaseId)).toEqual(["lease-1"]);
  });

  test("expired lease is revoked and cannot be validated or executed", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 1_000 });
    clock = NOW + 1_001;

    expect(() => manager.validate(lease.leaseId, lease.fencingToken, clock)).toThrow(/expired/);
    await expect(manager.exec({
      leaseId: lease.leaseId,
      fencingToken: lease.fencingToken,
      command: "echo",
      now: clock,
    })).rejects.toMatchObject({ reason: "expired" });
    expect(calls.some((c) => c.method === "exec")).toBe(false);
  });

  test("release requires the current fencing token and advances it", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });

    await expect(manager.release(lease.leaseId, 999 as never, now)).rejects.toMatchObject({ reason: "fencing-conflict" });
    await manager.release(lease.leaseId, lease.fencingToken, now);
    expect(calls.filter((c) => c.method === "release")).toHaveLength(1);
    expect(() => manager.validate(lease.leaseId, lease.fencingToken, now)).toThrow(/released/);
  });

  test("stale tokens cannot execute after release", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });
    await manager.release(lease.leaseId, lease.fencingToken, now);

    await expect(manager.exec({
      leaseId: lease.leaseId,
      fencingToken: lease.fencingToken,
      command: "rm -rf",
    })).rejects.toMatchObject({ reason: "released" });
    expect(calls.some((c) => c.method === "exec")).toBe(false);
  });

  test("exec forwards lease identity and token to the sandbox and rejects non-lease cwd", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });

    const result = await manager.exec({
      leaseId: lease.leaseId,
      fencingToken: lease.fencingToken,
      command: "bun",
      args: ["test"],
      cwd: `${lease.path}/src`,
      timeoutMs: 1_000,
    });
    expect(result).toEqual({ exitCode: 0, stdout: "ok", stderr: "" });
    expect(calls.at(-1)).toEqual({
      method: "exec",
      args: {
        command: "bun",
        args: ["test"],
        cwd: `${lease.path}/src`,
        timeoutMs: 1_000,
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
      },
    });

    await expect(manager.exec({
      leaseId: lease.leaseId,
      fencingToken: lease.fencingToken,
      command: "bun",
      cwd: "C:/outside/repo",
    })).rejects.toMatchObject({ reason: "path-outside-lease" });
    expect(calls.filter((c) => c.method === "exec")).toHaveLength(1);
  });

  test("undo checkpoint uses the fenced lease", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });
    expect(await manager.undo(lease.leaseId, lease.fencingToken)).toEqual({ checkpointId: "cp-1", label: "undo" });
    expect(calls.at(-1)).toEqual({ method: "undo", args: { leaseId: lease.leaseId } });
    await expect(manager.release(lease.leaseId, 999 as never)).rejects.toMatchObject({ reason: "fencing-conflict" });
  });

  test("no command can run outside a lease", async () => {
    const { bridge, calls } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    await expect(manager.execOutsideLease("git push")).rejects.toMatchObject({ reason: "invalid-input" });
    await expect(manager.exec({ leaseId: "missing" as LeaseId, fencingToken: 1 as never, command: "git push" })).rejects.toMatchObject({ reason: "not-found" });
    expect(calls).toHaveLength(0);
  });

  test("bridge failures are wrapped as bridge-error", async () => {
    const { bridge } = createBridge({
      async acquireWorktreeLease() {
        throw new Error("sandbox down");
      },
      async execInSandbox() {
        throw new Error("exec rejected");
      },
    });
    const manager = createWorkspaceLeaseManager(bridge, now);
    await expect(manager.acquire({ repo: "r", branch: "b", ttlMs: 1_000 })).rejects.toMatchObject({ reason: "bridge-error" });

    const healthy = createBridge();
    const healthyManager = createWorkspaceLeaseManager(healthy.bridge, now);
    const lease = await healthyManager.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });
    const failing = createWorkspaceLeaseManager({
      ...healthy.bridge,
      async acquireWorktreeLease() {
        return { leaseId: "lease-1", path: "C:/wt/r-1", expiresAt: FUTURE };
      },
      async execInSandbox() {
        throw new Error("exec rejected");
      },
    }, now);
    const failingLease = await failing.acquire({ repo: "r", branch: "b", ttlMs: 60_000 });
    await expect(failing.exec({ leaseId: failingLease.leaseId, fencingToken: failingLease.fencingToken, command: "x" })).rejects.toMatchObject({ reason: "bridge-error" });
  });

  test("pruneExpired removes all stale leases", async () => {
    const { bridge } = createBridge();
    const manager = createWorkspaceLeaseManager(bridge, now);
    const lease = await manager.acquire({ repo: "r", branch: "b", ttlMs: 1_000 });
    manager.pruneExpired(NOW + 1_000);
    expect(() => manager.validate(lease.leaseId, lease.fencingToken, NOW + 1_000)).toThrow(/expired/);
  });
});
