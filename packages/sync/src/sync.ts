/**
 * Daemon sync module — the packaged entry point for offline session synchronization.
 *
 * Single source of truth: `src/session-sync.ts` (repo root session-sync engine).
 * This module adapts it for daemon use: atomic snapshot persistence, conflict
 * detection, pending-turn queues, and offline status transitions all come from
 * the shared engine; this file only adds daemon defaults and a state summary
 * so there is exactly one implementation to maintain.
 *
 * Credentials are held in memory only (Authorization header), never persisted.
 */

import { DEFAULT_BASE_URLS } from "../../../src/rocksoul-bridge.ts";
import {
  SessionSyncManager,
  type LocalSessionSnapshot,
  type SessionSyncConfig,
  type SyncStatus,
} from "../../../src/session-sync.ts";

export {
  SessionSyncError,
  SessionSyncManager,
  type CreateRemoteSessionInput,
  type LocalSessionSnapshot,
  type PendingSessionTurn,
  type QueueTurnInput,
  type RemoteSessionRecord,
  type RemoteSessionStatus,
  type SessionRole,
  type SessionSyncConfig,
  type SessionSyncErrorReason,
  type SessionSyncResult,
  type SessionTurnRecord,
  type SyncAllPendingResult,
  type SyncStatus,
} from "../../../src/session-sync.ts";

/** Loopback-only daemon defaults, derived from the bridge's canonical URLs. */
export const DAEMON_SYNC_DEFAULTS = {
  coreUrl: DEFAULT_BASE_URLS.core,
  ridUrl: DEFAULT_BASE_URLS.rid,
  timeoutMs: 5000,
} as const;

export interface SyncStateSummary {
  status: SyncStatus;
  queueDepth: number;
  lastSyncedSeq: number;
  inConflict: boolean;
  offline: boolean;
}

/**
 * Derive the observable sync state of a local snapshot: how deep the pending
 * queue is, how far history has been reconciled, and whether the session is in
 * conflict or offline. The summary never mutates the snapshot.
 */
export function summarizeSyncState(snapshot: LocalSessionSnapshot): SyncStateSummary {
  return {
    status: snapshot.syncStatus,
    queueDepth: snapshot.pendingTurns.length,
    lastSyncedSeq: snapshot.lastSyncedSeq,
    inConflict: snapshot.syncStatus === "conflict",
    offline: snapshot.syncStatus === "offline",
  };
}

/**
 * Create a daemon session-sync engine. Defaults are loopback-safe; pass
 * `fetchImpl` for tests, `snapshotFilePath` for atomic persistence, and
 * `bearerToken` for in-memory-only credentials.
 */
export function createDaemonSync(config: SessionSyncConfig = {}): SessionSyncManager {
  return new SessionSyncManager(config);
}
