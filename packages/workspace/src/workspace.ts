/**
 * Ephemeral workspace leases.
 *
 * Every command that can touch a repository must run inside an acquired,
 * unexpired worktree lease and must carry the lease's current fencing token.
 * Releasing or revoking a lease advances its token, so a stale holder can no
 * longer authorize work (a classic fencing-token guard against split brain).
 *
 * This module owns the local lease ledger. The Rocksoul sandbox daemon is the
 * remote authority: it is reached through `WorkspaceLeaseBridge`, which the
 * desktop bridge (`src/rocksoul-bridge.ts`) implements.
 */

export type LeaseId = string & { readonly __brand: "LeaseId" };
export type FencingToken = number & { readonly __brand: "FencingToken" };

export interface WorktreeLeaseRecord {
  readonly leaseId: LeaseId;
  readonly repo: string;
  readonly branch: string;
  readonly path: string;
  readonly expiresAt: number;
  readonly fencingToken: FencingToken;
  revokedAt?: number;
  releasedAt?: number;
}

export interface AcquireLeaseInput {
  readonly repo: string;
  readonly branch: string;
  readonly ttlMs: number;
  readonly now?: number;
}

export interface LeaseExecutionInput {
  readonly leaseId: LeaseId;
  readonly fencingToken: FencingToken;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly now?: number;
}

export interface LeaseExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SandboxLease {
  readonly leaseId: string;
  readonly path: string;
  readonly expiresAt: string;
}

export interface WorkspaceLeaseBridge {
  acquireWorktreeLease(repo: string, branch: string): Promise<SandboxLease>;
  releaseWorktreeLease(leaseId: string): Promise<void>;
  execInSandbox(input: {
    command: string;
    args?: readonly string[];
    cwd?: string;
    timeoutMs?: number;
    leaseId?: string;
    fencingToken?: number;
  }): Promise<LeaseExecutionResult>;
  undoCheckpoint?(leaseId: string): Promise<{ checkpointId: string; label: string }>;
}

export type WorkspaceLeaseErrorReason =
  | "invalid-input"
  | "not-found"
  | "expired"
  | "released"
  | "fencing-conflict"
  | "path-outside-lease"
  | "bridge-error";

export class WorkspaceLeaseError extends Error {
  constructor(
    readonly reason: WorkspaceLeaseErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceLeaseError";
  }
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isLeaseId(value: unknown): value is LeaseId {
  return hasText(value);
}

function isFencingToken(value: unknown): value is FencingToken {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseExpiry(value: string, now: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : now;
}

function normalizeSandboxPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.length === 0 ? "/" : normalized;
}

function isPathInside(path: string, leasePath: string): boolean {
  const candidate = normalizeSandboxPath(path);
  const root = normalizeSandboxPath(leasePath);
  if (root === "/") return candidate.startsWith("/");
  return candidate === root || candidate.startsWith(`${root}/`);
}

/**
 * In-memory ledger of ephemeral worktree leases. One lease per (repo, branch)
 * at a time; acquiring again revokes and releases the previous lease so no two
 * live holders can author the same worktree.
 */
export class WorkspaceLeaseManager {
  private readonly leases = new Map<string, WorktreeLeaseRecord>();
  private readonly byId = new Map<LeaseId, WorktreeLeaseRecord>();
  private tokenCounter = 0;

  constructor(
    private readonly bridge: WorkspaceLeaseBridge,
    private readonly clock: () => number = Date.now,
  ) {}

  private key(repo: string, branch: string): string {
    return `${repo}\u0000${branch}`;
  }

  private assertFresh(lease: WorktreeLeaseRecord, now: number): void {
    if (lease.revokedAt !== undefined) {
      throw new WorkspaceLeaseError("expired", `Lease ${lease.leaseId} has expired`);
    }
    if (lease.releasedAt !== undefined) {
      throw new WorkspaceLeaseError("released", `Lease ${lease.leaseId} has been released`);
    }
    if (now >= lease.expiresAt) {
      this.revoke(lease, now);
      throw new WorkspaceLeaseError("expired", `Lease ${lease.leaseId} has expired`);
    }
  }

  private revoke(lease: WorktreeLeaseRecord, now: number, reason: "expiry" | "release" = "expiry"): void {
    const current = this.byId.get(lease.leaseId);
    if (!current || current.revokedAt !== undefined || current.releasedAt !== undefined) return;
    this.leases.delete(this.key(current.repo, current.branch));
    this.byId.set(current.leaseId, {
      ...current,
      fencingToken: (current.fencingToken + 1) as FencingToken,
      ...(reason === "release" ? { releasedAt: now } : { revokedAt: now }),
    });
  }

  async acquire(input: AcquireLeaseInput): Promise<WorktreeLeaseRecord> {
    if (!hasText(input.repo) || !hasText(input.branch)) {
      throw new WorkspaceLeaseError("invalid-input", "Acquiring a lease requires a repo and branch");
    }
    if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
      throw new WorkspaceLeaseError("invalid-input", "Lease ttlMs must be a positive finite number");
    }
    const now = input.now ?? this.clock();
    if (!Number.isFinite(now)) {
      throw new WorkspaceLeaseError("invalid-input", "Lease clock must be finite");
    }

    const key = this.key(input.repo, input.branch);
    const previous = this.leases.get(key);
    if (previous) {
      this.revoke(previous, now);
      await this.bridge.releaseWorktreeLease(previous.leaseId).catch(() => undefined);
    }

    let sandboxLease: SandboxLease;
    try {
      sandboxLease = await this.bridge.acquireWorktreeLease(input.repo, input.branch);
    } catch (cause) {
      throw new WorkspaceLeaseError("bridge-error", `Failed to acquire worktree lease: ${errorMessage(cause)}`);
    }
    if (!isLeaseId(sandboxLease.leaseId) || !hasText(sandboxLease.path) || !hasText(sandboxLease.expiresAt)) {
      throw new WorkspaceLeaseError("bridge-error", "Sandbox returned a malformed worktree lease");
    }

    const lease: WorktreeLeaseRecord = {
      leaseId: sandboxLease.leaseId as LeaseId,
      repo: input.repo,
      branch: input.branch,
      path: sandboxLease.path,
      expiresAt: Math.min(parseExpiry(sandboxLease.expiresAt, now), now + input.ttlMs),
      fencingToken: (++this.tokenCounter) as FencingToken,
    };
    this.leases.set(key, lease);
    this.byId.set(lease.leaseId, lease);
    return lease;
  }

  get(leaseId: LeaseId): WorktreeLeaseRecord | undefined {
    const lease = this.byId.get(leaseId);
    if (!lease) return undefined;
    if (lease.releasedAt === undefined && lease.revokedAt === undefined && (lease.expiresAt <= this.clock() || !this.leases.has(this.key(lease.repo, lease.branch)))) {
      this.revoke(lease, this.clock());
    }
    return this.byId.get(leaseId);
  }

  validate(leaseId: LeaseId, fencingToken: FencingToken, now = this.clock()): WorktreeLeaseRecord {
    if (!isLeaseId(leaseId) || !isFencingToken(fencingToken)) {
      throw new WorkspaceLeaseError("invalid-input", "Lease validation requires a lease id and positive integer fencing token");
    }
    const lease = this.byId.get(leaseId);
    if (!lease) throw new WorkspaceLeaseError("not-found", `Unknown lease ${leaseId}`);
    this.assertFresh(lease, now);
    if (lease.fencingToken !== fencingToken) {
      throw new WorkspaceLeaseError("fencing-conflict", `Fencing token mismatch for lease ${leaseId}`);
    }
    return lease;
  }

  async release(leaseId: LeaseId, fencingToken: FencingToken, now = this.clock()): Promise<void> {
    const lease = this.validate(leaseId, fencingToken, now);
    try {
      await this.bridge.releaseWorktreeLease(lease.leaseId);
    } catch (cause) {
      throw new WorkspaceLeaseError("bridge-error", `Failed to release lease ${leaseId}: ${errorMessage(cause)}`);
    }
    this.revoke(lease, now, "release");
  }

  async exec(input: LeaseExecutionInput): Promise<LeaseExecutionResult> {
    const now = input.now ?? this.clock();
    const lease = this.validate(input.leaseId, input.fencingToken, now);
    if (!hasText(input.command)) {
      throw new WorkspaceLeaseError("invalid-input", "A sandbox command is required");
    }
    if (input.cwd !== undefined && input.cwd !== "" && !isPathInside(input.cwd, lease.path)) {
      throw new WorkspaceLeaseError("path-outside-lease", `cwd ${input.cwd} is outside lease ${input.leaseId}`);
    }
    if (input.timeoutMs !== undefined && (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0)) {
      throw new WorkspaceLeaseError("invalid-input", "Sandbox timeoutMs must be a positive finite number");
    }
    try {
      return await this.bridge.execInSandbox({
        command: input.command,
        ...(input.args !== undefined ? { args: [...input.args] } : {}),
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
      });
    } catch (cause) {
      if (cause instanceof WorkspaceLeaseError) throw cause;
      throw new WorkspaceLeaseError("bridge-error", `Sandbox execution failed: ${errorMessage(cause)}`);
    }
  }

  async undo(leaseId: LeaseId, fencingToken: FencingToken, now = this.clock()): Promise<{ checkpointId: string; label: string }> {
    const lease = this.validate(leaseId, fencingToken, now);
    if (!this.bridge.undoCheckpoint) {
      throw new WorkspaceLeaseError("bridge-error", "Sandbox bridge does not support checkpoint undo");
    }
    try {
      return await this.bridge.undoCheckpoint(lease.leaseId);
    } catch (cause) {
      throw new WorkspaceLeaseError("bridge-error", `Checkpoint undo failed: ${errorMessage(cause)}`);
    }
  }

  /** Fail-closed convenience: run a command without supplying lease credentials. */
  async execOutsideLease(command: string): Promise<never> {
    throw new WorkspaceLeaseError("invalid-input", `Refusing to execute ${command} outside an acquired lease`);
  }

  pruneExpired(now = this.clock()): void {
    for (const lease of [...this.byId.values()]) {
      if (lease.releasedAt === undefined && lease.revokedAt === undefined && lease.expiresAt <= now) this.revoke(lease, now);
    }
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createWorkspaceLeaseManager(
  bridge: WorkspaceLeaseBridge,
  clock: () => number = Date.now,
): WorkspaceLeaseManager {
  return new WorkspaceLeaseManager(bridge, clock);
}
