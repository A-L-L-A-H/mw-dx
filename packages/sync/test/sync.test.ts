import { describe, expect, test } from "bun:test";

import {
  DAEMON_SYNC_DEFAULTS,
  SessionSyncManager,
  createDaemonSync,
  summarizeSyncState,
} from "../src/sync.ts";
import type { LocalSessionSnapshot, SessionRole } from "../../../src/session-sync.ts";

type FetchCall = { url: string; init: RequestInit };

function makeFetch(route: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const req: RequestInit = init ?? {};
    calls.push({ url, init: req });
    return await route(url, req);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const pathOf = (url: string): string => new URL(url).pathname;

const remoteSession = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Session ${id}`,
  mode: "chat",
  ...extra,
});

const remoteTurn = (seq: number, content = `turn-${seq}`, extra: Record<string, unknown> = {}) => ({
  id: `t-${seq}`,
  sessionId: "s1",
  seq,
  role: "user",
  content,
  createdAt: "2026-12-05T00:00:00.000Z",
  ...extra,
});

describe("daemon sync module (@moonwitness/sync)", () => {
  test("exposes loopback-safe daemon defaults derived from the bridge", () => {
    expect(DAEMON_SYNC_DEFAULTS.coreUrl).toBe("http://127.0.0.1:4520");
    expect(DAEMON_SYNC_DEFAULTS.ridUrl).toBe("http://127.0.0.1:4480");
    expect(DAEMON_SYNC_DEFAULTS.timeoutMs).toBe(5000);
    expect(DAEMON_SYNC_DEFAULTS.coreUrl).not.toMatch(/localhost\.example|0\.0\.0\.0|\[::\]/);
  });

  test("createDaemonSync returns an isolated manager per call", () => {
    const a = createDaemonSync();
    const b = createDaemonSync({ timeoutMs: 100 });
    expect(a).toBeInstanceOf(SessionSyncManager);
    expect(a).not.toBe(b);
    expect(a.listLocalSessions()).toEqual([]);
    expect(b.listLocalSessions()).toEqual([]);
  });

  test("offline -> sync flow: queue while offline, then drain after reconnect", async () => {
    let up = true;
    let seq = 0;
    const { fetchImpl } = makeFetch((url, init) => {
      if (!up) throw new TypeError("connect ECONNREFUSED 127.0.0.1:4520");
      const path = pathOf(url);
      if (path === "/v1/sessions" && init.method === "POST") return json(remoteSession("s1"));
      if (path === "/v1/sessions/s1" && init.method === "GET") {
        return json({ session: remoteSession("s1"), turns: [] });
      }
      if (path === "/v1/sessions/s1" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { role: SessionRole; content: string };
        seq += 1;
        return json({
          turn: {
            id: `t-${seq}`,
            sessionId: "s1",
            seq,
            role: body.role,
            content: body.content,
            createdAt: "2026-12-05T00:00:00.000Z",
          },
        });
      }
      return json({}, 404);
    });

    const sync = createDaemonSync({ fetchImpl });
    await sync.createRemoteSession({ title: "Session s1" });
    sync.queueTurn("s1", { role: "user", content: "draft while offline" });

    up = false;
    const offlineRun = await sync.syncAllPending();
    expect(offlineRun.synced).toEqual([]);
    expect(offlineRun.failed).toHaveLength(1);
    const offlineSnapshot = sync.getLocalSession("s1");
    expect(offlineSnapshot?.syncStatus).toBe("offline");
    expect(offlineSnapshot?.pendingTurns).toHaveLength(1);
    expect(summarizeSyncState(offlineSnapshot as LocalSessionSnapshot)).toEqual({
      status: "offline",
      queueDepth: 1,
      lastSyncedSeq: 0,
      inConflict: false,
      offline: true,
    });

    up = true;
    const onlineRun = await sync.syncAllPending();
    expect(onlineRun.failed).toEqual([]);
    expect(onlineRun.synced).toEqual(["s1"]);
    const syncedSnapshot = sync.getLocalSession("s1");
    expect(syncedSnapshot?.pendingTurns).toHaveLength(0);
    expect(syncedSnapshot?.lastSyncedSeq).toBe(1);
    expect(summarizeSyncState(syncedSnapshot as LocalSessionSnapshot)).toEqual({
      status: "synced",
      queueDepth: 0,
      lastSyncedSeq: 1,
      inConflict: false,
      offline: false,
    });
  });

  test("conflict detection stops pushes and the queue survives until resolution", async () => {
    let tampered = false;
    let pushedSeq = 0;
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (path === "/v1/sessions" && init.method === "POST") return json(remoteSession("s1"));
      if (path === "/v1/sessions/s1" && init.method === "GET") {
        return json({
          session: remoteSession("s1"),
          turns: tampered
            ? [remoteTurn(1, "diverged"), remoteTurn(2, "diverged-2")]
            : [remoteTurn(1), remoteTurn(2)],
        });
      }
      if (path === "/v1/sessions/s1" && init.method === "POST") {
        pushedSeq += 1;
        const body = JSON.parse(String(init.body)) as { role: SessionRole; content: string };
        return json({
          turn: {
            id: `t-${pushedSeq}`,
            sessionId: "s1",
            seq: pushedSeq,
            role: body.role,
            content: body.content,
            createdAt: "2026-12-05T00:00:00.000Z",
          },
        });
      }
      return json({}, 404);
    });

    const sync = createDaemonSync({ fetchImpl });
    await sync.pullSession("s1");
    sync.queueTurn("s1", { role: "user", content: "queued locally" });

    tampered = true;
    await expect(sync.pullSession("s1")).rejects.toThrow(/History conflict/);

    const conflictState = summarizeSyncState(sync.getLocalSession("s1") as LocalSessionSnapshot);
    expect(conflictState.inConflict).toBe(true);
    expect(conflictState.queueDepth).toBe(1);

    await expect(sync.pushPendingTurns("s1")).rejects.toThrow(/conflict/i);
    expect(sync.getLocalSession("s1")?.pendingTurns).toHaveLength(1);
    expect(pushedSeq).toBe(0);
    expect(sync.getLocalSession("s1")?.turns.map((t) => t.content)).toEqual(["turn-1", "turn-2"]);
  });

  test("atomic snapshot round-trip persists queue, turns, and sync status across instances", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const dir = await mkdtemp(join(tmpdir(), "mw-sync-pkg-"));
    try {
      const file = join(dir, "state", "sync.json");
      const { fetchImpl } = makeFetch((url, init) => {
        const path = pathOf(url);
        if (path === "/v1/sessions" && init.method === "POST") return json(remoteSession("s1"));
        if (path === "/v1/sessions/s1" && init.method === "GET") {
          return json({
            session: remoteSession("s1", { status: "running" }),
            turns: [remoteTurn(1), remoteTurn(2, "reply", { role: "assistant" })],
          });
        }
        return json({}, 404);
      });

      const first = createDaemonSync({ fetchImpl, snapshotFilePath: file });
      await first.createRemoteSession({ title: "Session s1" });
      await first.pullSession("s1");
      first.queueTurn("s1", { role: "user", content: "unflushed turn", createdAt: "2026-12-05T00:02:00.000Z" });
      await first.saveSnapshots();

      const envelope = JSON.parse(await readFile(file, "utf8")) as {
        version: number;
        sessions: Array<{ id: string; syncStatus: string }>;
      };
      expect(envelope.version).toBe(1);
      expect(envelope.sessions[0]?.id).toBe("s1");
      expect(envelope.sessions[0]?.syncStatus).toBe("pending");

      const second = createDaemonSync({ fetchImpl, snapshotFilePath: file });
      expect(await second.loadSnapshots()).toBe(1);
      const restored = second.getLocalSession("s1") as LocalSessionSnapshot;
      expect(restored.turns).toHaveLength(2);
      expect(restored.turns[1]?.role).toBe("assistant");
      expect(restored.status).toBe("running");
      expect(summarizeSyncState(restored)).toEqual({
        status: "pending",
        queueDepth: 1,
        lastSyncedSeq: 2,
        inConflict: false,
        offline: false,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("malformed snapshot payloads are rejected as invalid-response", async () => {
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const dir = await mkdtemp(join(tmpdir(), "mw-sync-pkg-bad-"));
    try {
      const file = join(dir, "bad.json");
      await writeFile(file, JSON.stringify({ version: 1, sessions: [{ id: "broken" }] }), "utf8");
      const sync = createDaemonSync({ snapshotFilePath: file });
      await expect(sync.loadSnapshots()).rejects.toThrow(/Malformed session snapshot fields/);

      const corrupt = join(dir, "corrupt.json");
      await writeFile(corrupt, "not json at all", "utf8");
      const corruptSync = createDaemonSync({ snapshotFilePath: corrupt });
      await expect(corruptSync.loadSnapshots()).rejects.toThrow(/invalid JSON/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the daemon entry point refuses to persist credentials", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const dir = await mkdtemp(join(tmpdir(), "mw-sync-pkg-secret-"));
    try {
      const file = join(dir, "snap.json");
      const { fetchImpl, calls } = makeFetch((url, init) =>
        pathOf(url) === "/v1/sessions" && init.method === "POST"
          ? json(remoteSession("s1"))
          : json({}, 404),
      );
      const sync = createDaemonSync({ fetchImpl, snapshotFilePath: file, bearerToken: "in-memory-only-token" });
      await sync.createRemoteSession({ title: "Session s1" });
      await sync.saveSnapshots();

      const headers = calls[0]?.init.headers as Record<string, string> | undefined;
      expect(headers?.authorization).toBe("Bearer in-memory-only-token");

      const written = await readFile(file, "utf8");
      expect(written).not.toContain("in-memory-only-token");
      expect(written).not.toContain("authorization");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
