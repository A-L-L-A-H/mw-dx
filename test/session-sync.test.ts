import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SessionSyncError,
  SessionSyncManager,
  type SessionRole,
  type SessionSyncConfig,
  type SessionSyncErrorReason,
} from "../src/session-sync.ts";

type FetchCall = { url: string; init: RequestInit };
type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

function makeFetch(route: Route): { fetchImpl: typeof fetch; calls: FetchCall[] } {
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

const session = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Session ${id}`,
  mode: "chat",
  ...extra,
});

const turn = (seq: number, content = `turn-${seq}`, extra: Record<string, unknown> = {}) => ({
  id: `t-${seq}`,
  sessionId: "s1",
  seq,
  role: "user",
  content,
  createdAt: "2026-12-05T00:00:00.000Z",
  ...extra,
});

async function expectSessionError(fn: () => Promise<unknown>): Promise<SessionSyncError> {
  try {
    await fn();
  } catch (caught) {
    if (caught instanceof SessionSyncError) return caught;
    throw caught;
  }
  throw new Error("expected the call to reject with SessionSyncError");
}

describe("session-sync manager", () => {
  test("createRemoteSession normalizes wrapped payloads and uses loopback defaults", async () => {
    const { fetchImpl, calls } = makeFetch((url, init) =>
      pathOf(url) === "/v1/sessions" && init.method === "POST"
        ? json({ session: session("s1", { status: "idle", workDir: "Z:\\repo" }) })
        : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl });
    const snapshot = await manager.createRemoteSession({ title: "Session s1" });

    expect(snapshot.id).toBe("s1");
    expect(snapshot.status).toBe("idle");
    expect(snapshot.workDir).toBe("Z:\\repo");
    expect(snapshot.syncStatus).toBe("synced");
    expect(snapshot.turns).toEqual([]);
    expect(snapshot.pendingTurns).toEqual([]);
    expect(snapshot.lastSyncedSeq).toBe(0);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4520/v1/sessions");

    const bare = makeFetch(() => json(session("s2", { status: "running" })));
    const manager2 = new SessionSyncManager({ fetchImpl: bare.fetchImpl });
    const snapshot2 = await manager2.createRemoteSession({});
    expect(snapshot2.id).toBe("s2");
    expect(snapshot2.status).toBe("running");
  });

  test("createRemoteSession rejects malformed remote session payloads", async () => {
    const { fetchImpl } = makeFetch(() => json({ session: { id: "s1", title: "no mode" } }));
    const manager = new SessionSyncManager({ fetchImpl });
    const err = await expectSessionError(() => manager.createRemoteSession({}));
    expect(err.reason).toBe("invalid-response");
  });

  test("queueTurn validates session existence, role, and content", async () => {
    const { fetchImpl } = makeFetch(() => json({ session: session("s1") }));
    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});

    expect(() => manager.queueTurn("missing", { role: "user", content: "hi" })).toThrow(SessionSyncError);
    expect(() => manager.queueTurn("missing", { role: "user", content: "hi" })).toThrow(/does not exist/);
    expect(() => manager.queueTurn("s1", { role: "narrator" as unknown as SessionRole, content: "hi" })).toThrow(
      /system, user, assistant, or tool/,
    );
    expect(() => manager.queueTurn("s1", { role: "user", content: "" })).toThrow(/non-empty/);
  });

  test("queueTurn assigns ids, transitions to pending, and returns isolated clones", async () => {
    const { fetchImpl } = makeFetch((url, init) =>
      pathOf(url) === "/v1/sessions" && init.method === "POST" ? json({ session: session("s1") }) : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});

    const first = manager.queueTurn("s1", { role: "user", content: "hello" });
    expect(first.syncStatus).toBe("pending");
    expect(first.pendingTurns).toHaveLength(1);
    const auto = first.pendingTurns[0];
    expect(auto?.clientTurnId).not.toBe("");
    expect(typeof auto?.createdAt).toBe("string");

    const second = manager.queueTurn("s1", {
      clientTurnId: "  turn-42  ",
      role: "assistant",
      content: "reply",
      createdAt: "2026-12-05T01:00:00.000Z",
    });
    expect(second.pendingTurns).toHaveLength(2);
    expect(second.pendingTurns[1]?.clientTurnId).toBe("turn-42");
    expect(second.pendingTurns[1]?.createdAt).toBe("2026-12-05T01:00:00.000Z");

    second.pendingTurns.pop();
    expect(manager.getLocalSession("s1")?.pendingTurns).toHaveLength(2);
    expect(manager.listLocalSessions()).toHaveLength(1);
    expect(manager.getLocalSession("nope")).toBeUndefined();
  });

  test("pullSession merges remote turns sorted by seq and counts only new seqs", async () => {
    const { fetchImpl, calls } = makeFetch((url, init) =>
      pathOf(url) === "/v1/sessions/s1" && init.method === "GET"
        ? json({ session: session("s1", { status: "running" }), turns: [turn(2), turn(1)] })
        : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl });

    const first = await manager.pullSession("s1");
    expect(first.pulledCount).toBe(2);
    expect(first.snapshot.turns.map((t) => t.seq)).toEqual([1, 2]);
    expect(first.snapshot.lastSyncedSeq).toBe(2);
    expect(first.snapshot.status).toBe("running");
    expect(first.snapshot.syncStatus).toBe("synced");

    const second = await manager.pullSession("s1");
    expect(second.pulledCount).toBe(0);
    expect(second.snapshot.lastSyncedSeq).toBe(2);
    expect(calls).toHaveLength(2);
  });

  test("pullSession rejects malformed turn payloads as invalid-response", async () => {
    const { fetchImpl } = makeFetch(() =>
      json({ session: session("s1"), turns: [{ id: "broken" }] }),
    );
    const manager = new SessionSyncManager({ fetchImpl });
    const err = await expectSessionError(() => manager.pullSession("s1"));
    expect(err.reason).toBe("invalid-response");
  });

  test("pull keeps locally queued pending turns and reports pending status", async () => {
    const { fetchImpl } = makeFetch((url, init) =>
      pathOf(url) === "/v1/sessions" && init.method === "POST"
        ? json({ session: session("s1") })
        : pathOf(url) === "/v1/sessions/s1" && init.method === "GET"
          ? json({ session: session("s1"), turns: [turn(1), turn(2)] })
          : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});
    manager.queueTurn("s1", { role: "user", content: "typed offline" });

    const { snapshot, pulledCount } = await manager.pullSession("s1");
    expect(pulledCount).toBe(2);
    expect(snapshot.pendingTurns).toHaveLength(1);
    expect(snapshot.pendingTurns[0]?.content).toBe("typed offline");
    expect(snapshot.lastSyncedSeq).toBe(2);
    expect(snapshot.syncStatus).toBe("pending");
  });

  test("divergent remote history is flagged as conflict without overwriting local state or the queue", async () => {
    let remoteTurns: unknown[] = [turn(1, "original-1"), turn(2, "original-2")];
    const { fetchImpl } = makeFetch((url, init) =>
      pathOf(url) === "/v1/sessions/s1" && init.method === "GET"
        ? json({ session: session("s1"), turns: remoteTurns })
        : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl });

    await manager.pullSession("s1");
    expect(manager.getLocalSession("s1")?.lastSyncedSeq).toBe(2);

    remoteTurns = [turn(1, "original-1"), turn(2, "TAMPERED")];
    const err = await expectSessionError(() => manager.pullSession("s1"));
    expect(err.reason).toBe("conflict");
    expect(err.message).toContain("History conflict");

    const local = manager.getLocalSession("s1");
    expect(local?.syncStatus).toBe("conflict");
    expect(local?.turns[1]?.content).toBe("original-2");

    const queued = manager.queueTurn("s1", { role: "user", content: "must survive conflict" });
    expect(queued.syncStatus).toBe("conflict");
    expect(queued.pendingTurns).toHaveLength(1);

    const pushErr = await expectSessionError(() => manager.pushPendingTurns("s1"));
    expect(pushErr.reason).toBe("conflict");
    expect(manager.getLocalSession("s1")?.pendingTurns).toHaveLength(1);
  });

  test("pushPendingTurns drains the queue in order and advances lastSyncedSeq", async () => {
    let seq = 0;
    const posts: Array<Record<string, unknown>> = [];
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (path === "/v1/sessions" && init.method === "POST") return json({ session: session("s1") });
      if (path === "/v1/sessions/s1" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        seq += 1;
        return json({
          turn: {
            id: `t-${seq}`,
            sessionId: "s1",
            seq,
            role: body.role,
            content: body.content,
            createdAt: `2026-12-05T00:00:0${seq}.000Z`,
          },
        });
      }
      return json({}, 404);
    });

    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});
    manager.queueTurn("s1", { role: "user", content: "first" });
    manager.queueTurn("s1", { role: "assistant", content: "second" });

    const { snapshot, pushedCount } = await manager.pushPendingTurns("s1");
    expect(pushedCount).toBe(2);
    expect(snapshot.pendingTurns).toHaveLength(0);
    expect(snapshot.turns.map((t) => t.seq)).toEqual([1, 2]);
    expect(snapshot.lastSyncedSeq).toBe(2);
    expect(snapshot.syncStatus).toBe("synced");

    expect(posts).toHaveLength(2);
    expect(posts[0]?.role).toBe("user");
    expect(posts[1]?.content).toBe("second");
    expect(Object.keys(posts[0] ?? {})).not.toContain("clientTurnId");
    expect(Object.keys(posts[0] ?? {})).not.toContain("createdAt");
  });

  test("push rejects a non-monotonic remote seq as conflict and keeps the turn pending", async () => {
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (path === "/v1/sessions/s1" && init.method === "GET") {
        return json({ session: session("s1"), turns: [turn(5, "existing")] });
      }
      if (path === "/v1/sessions/s1" && init.method === "POST") {
        return json({
          turn: { id: "t-5", sessionId: "s1", seq: 5, role: "user", content: "stale", createdAt: "2026-12-05T00:00:00.000Z" },
        });
      }
      return json({}, 404);
    });

    const manager = new SessionSyncManager({ fetchImpl });
    await manager.pullSession("s1");
    manager.queueTurn("s1", { role: "user", content: "queued" });

    const err = await expectSessionError(() => manager.pushPendingTurns("s1"));
    expect(err.reason).toBe("conflict");
    expect(err.message).toContain("non-monotonic");

    const local = manager.getLocalSession("s1");
    expect(local?.syncStatus).toBe("conflict");
    expect(local?.pendingTurns).toHaveLength(1);
    expect(local?.lastSyncedSeq).toBe(5);
  });

  test("an unreachable response never discards the pending queue", async () => {
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (path === "/v1/sessions" && init.method === "POST") return json({ session: session("s1") });
      throw new TypeError("connect ECONNREFUSED 127.0.0.1:4520");
    });

    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});
    manager.queueTurn("s1", { role: "user", content: "one" });
    manager.queueTurn("s1", { role: "user", content: "two" });

    const err = await expectSessionError(() => manager.pushPendingTurns("s1"));
    expect(err.reason).toBe("unreachable");

    const local = manager.getLocalSession("s1");
    expect(local?.pendingTurns).toHaveLength(2);
    expect(local?.lastSyncedSeq).toBe(0);
    expect(local?.syncStatus).toBe("pending");
  });

  test("syncSession pulls new history then pushes the pending queue", async () => {
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (path === "/v1/sessions" && init.method === "POST") return json({ session: session("s1") });
      if (path === "/v1/sessions/s1" && init.method === "GET") {
        return json({ session: session("s1"), turns: [turn(1)] });
      }
      if (path === "/v1/sessions/s1" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { role: SessionRole; content: string };
        return json({
          turn: {
            id: "t-2",
            sessionId: "s1",
            seq: 2,
            role: body.role,
            content: body.content,
            createdAt: "2026-12-05T00:00:02.000Z",
          },
        });
      }
      return json({}, 404);
    });

    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({});
    manager.queueTurn("s1", { role: "user", content: "queued while offline" });

    const result = await manager.syncSession("s1");
    expect(result.pulledCount).toBe(1);
    expect(result.pushedCount).toBe(1);
    expect(result.session.turns.map((t) => t.seq)).toEqual([1, 2]);
    expect(result.session.pendingTurns).toHaveLength(0);
    expect(result.session.syncStatus).toBe("synced");
    expect(Number.isNaN(Date.parse(result.syncedAt))).toBe(false);
  });

  test("syncAllPending marks sessions offline without losing turns, then drains after reconnect", async () => {
    let up = true;
    let created = 0;
    let seq = 0;
    const { fetchImpl } = makeFetch((url, init) => {
      const path = pathOf(url);
      if (!up) throw new TypeError("connect ECONNREFUSED 127.0.0.1:4520");
      if (path === "/v1/sessions" && init.method === "POST") {
        created += 1;
        return json({ session: session(`s${created}`) });
      }
      const match = /^\/v1\/sessions\/(s\d+)$/.exec(path);
      const sid = match?.[1];
      if (sid === undefined) return json({}, 404);
      if (init.method === "GET") return json({ session: session(sid), turns: [] });
      if (init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { role: SessionRole; content: string };
        seq += 1;
        return json({
          turn: {
            id: `t-${seq}`,
            sessionId: sid,
            seq,
            role: body.role,
            content: body.content,
            createdAt: "2026-12-05T00:00:00.000Z",
          },
        });
      }
      return json({}, 404);
    });

    const manager = new SessionSyncManager({ fetchImpl });
    await manager.createRemoteSession({ title: "A" });
    await manager.createRemoteSession({ title: "B" });
    manager.queueTurn("s1", { role: "user", content: "a" });
    manager.queueTurn("s2", { role: "user", content: "b" });

    up = false;
    const offline = await manager.syncAllPending();
    expect(offline.synced).toEqual([]);
    expect(offline.failed).toHaveLength(2);
    expect(offline.failed[0]?.error).toContain("unreachable");
    expect(manager.getLocalSession("s1")?.syncStatus).toBe("offline");
    expect(manager.getLocalSession("s1")?.pendingTurns).toHaveLength(1);
    expect(manager.getLocalSession("s2")?.syncStatus).toBe("offline");
    expect(manager.getLocalSession("s2")?.pendingTurns).toHaveLength(1);

    up = true;
    const recovered = await manager.syncAllPending();
    expect(recovered.failed).toEqual([]);
    expect([...recovered.synced].sort()).toEqual(["s1", "s2"]);
    expect(manager.getLocalSession("s1")?.syncStatus).toBe("synced");
    expect(manager.getLocalSession("s1")?.pendingTurns).toHaveLength(0);
    expect(manager.getLocalSession("s2")?.syncStatus).toBe("synced");
    expect(manager.getLocalSession("s2")?.pendingTurns).toHaveLength(0);
  });

  test("maps http, payload, and network failures to typed error reasons", async () => {
    const reasonFor = async (route: Route): Promise<SessionSyncErrorReason> => {
      const { fetchImpl } = makeFetch(route);
      const manager = new SessionSyncManager({ fetchImpl });
      const err = await expectSessionError(() => manager.pullSession("s1"));
      return err.reason;
    };

    expect(await reasonFor(() => new Response("{}", { status: 404 }))).toBe("not-found");
    expect(await reasonFor(() => new Response("boom", { status: 503 }))).toBe("http");
    expect(await reasonFor(() => new Response("<html>nope</html>", { status: 200 }))).toBe("invalid-response");
    expect(
      await reasonFor(async () => {
        throw new TypeError("connect ECONNREFUSED 127.0.0.1:4520");
      }),
    ).toBe("unreachable");
  });

  test("listRemoteSessions validates input and sends the bearer token", async () => {
    const { fetchImpl, calls } = makeFetch((url) =>
      pathOf(url) === "/v1/sessions"
        ? json({ sessions: [session("s1"), session("s2", { status: "running" })] })
        : json({}, 404),
    );
    const manager = new SessionSyncManager({ fetchImpl, bearerToken: "unit-test-token" });

    const sessions = await manager.listRemoteSessions(10);
    expect(sessions).toHaveLength(2);
    expect(sessions[1]?.status).toBe("running");
    expect(calls[0]?.url).toContain("limit=10");
    const headers = calls[0]?.init.headers as Record<string, string> | undefined;
    expect(headers?.authorization).toBe("Bearer unit-test-token");

    const validationErr = await expectSessionError(() => manager.listRemoteSessions(0));
    expect(validationErr.reason).toBe("validation");

    const noArray = new SessionSyncManager({ fetchImpl: makeFetch(() => json({ items: [] })).fetchImpl });
    const arrayErr = await expectSessionError(() => noArray.listRemoteSessions());
    expect(arrayErr.reason).toBe("invalid-response");
  });

  test("checkCoreHealth reflects daemon reachability with and without a bridge", async () => {
    const healthy = makeFetch(() => json({ status: "ok" }));
    expect(await new SessionSyncManager({ fetchImpl: healthy.fetchImpl }).checkCoreHealth()).toBe(true);

    const down = makeFetch(() => {
      throw new TypeError("connect ECONNREFUSED 127.0.0.1:4520");
    });
    expect(await new SessionSyncManager({ fetchImpl: down.fetchImpl }).checkCoreHealth()).toBe(false);

    let bridgeCalls = 0;
    const bridge = {
      getFleetSnapshot: async () => {
        bridgeCalls += 1;
        return {
          healthy: true,
          daemons: [{ daemon: "core", url: "http://127.0.0.1:4520", ok: true }],
        };
      },
    } as unknown as NonNullable<SessionSyncConfig["bridge"]>;
    const bridged = new SessionSyncManager({ bridge });
    expect(await bridged.checkCoreHealth()).toBe(true);
    expect(bridgeCalls).toBe(1);
  });
});

describe("atomic snapshot persistence", () => {
  test("saveSnapshots writes a versioned envelope atomically with no temp leftovers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mw-dx-sync-"));
    try {
      const file = join(dir, "nested", "session-snapshots.json");
      const { fetchImpl } = makeFetch((url, init) =>
        pathOf(url) === "/v1/sessions" && init.method === "POST"
          ? json({ session: session("s1") })
          : json({}, 404),
      );
      const manager = new SessionSyncManager({ fetchImpl, snapshotFilePath: file });
      await manager.createRemoteSession({});
      manager.queueTurn("s1", { role: "user", content: "queued offline" });
      await manager.saveSnapshots();

      const written = JSON.parse(await readFile(file, "utf8")) as {
        version: number;
        ridUrl: string;
        savedAt: string;
        sessions: Array<{ id: string; syncStatus: string; pendingTurns: Array<{ content: string }> }>;
      };
      expect(written.version).toBe(1);
      expect(written.ridUrl).toBe("http://127.0.0.1:4480");
      expect(Number.isNaN(Date.parse(written.savedAt))).toBe(false);
      expect(written.sessions).toHaveLength(1);
      expect(written.sessions[0]?.id).toBe("s1");
      expect(written.sessions[0]?.syncStatus).toBe("pending");
      expect(written.sessions[0]?.pendingTurns[0]?.content).toBe("queued offline");

      expect(await readdir(join(dir, "nested"))).toEqual(["session-snapshots.json"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("loadSnapshots round-trips turns and the pending queue across instances", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mw-dx-sync-"));
    try {
      const file = join(dir, "snap.json");
      const { fetchImpl } = makeFetch((url, init) => {
        const path = pathOf(url);
        if (path === "/v1/sessions" && init.method === "POST") return json({ session: session("s1") });
        if (path === "/v1/sessions/s1" && init.method === "GET") {
          return json({
            session: session("s1", { status: "running" }),
            turns: [turn(1, "hello"), turn(2, "world", { role: "assistant" })],
          });
        }
        if (path === "/v1/sessions/s1" && init.method === "POST") {
          const body = JSON.parse(String(init.body)) as { role: SessionRole; content: string };
          return json({
            turn: {
              id: "t-3",
              sessionId: "s1",
              seq: 3,
              role: body.role,
              content: body.content,
              createdAt: "2026-12-05T00:00:03.000Z",
            },
          });
        }
        return json({}, 404);
      });

      const first = new SessionSyncManager({ fetchImpl, snapshotFilePath: file });
      await first.createRemoteSession({});
      await first.pullSession("s1");
      first.queueTurn("s1", { role: "assistant", content: "offline reply", createdAt: "2026-12-05T00:01:00.000Z" });
      await first.saveSnapshots();

      const second = new SessionSyncManager({ fetchImpl, snapshotFilePath: file });
      expect(await second.loadSnapshots()).toBe(1);
      const restored = second.getLocalSession("s1");
      expect(restored?.turns).toHaveLength(2);
      expect(restored?.turns[1]?.role).toBe("assistant");
      expect(restored?.lastSyncedSeq).toBe(2);
      expect(restored?.status).toBe("running");
      expect(restored?.pendingTurns).toHaveLength(1);
      expect(restored?.pendingTurns[0]?.content).toBe("offline reply");
      expect(restored?.syncStatus).toBe("pending");

      const resync = await second.syncSession("s1");
      expect(resync.pulledCount).toBe(0);
      expect(resync.pushedCount).toBe(1);
      expect(resync.session.pendingTurns).toHaveLength(0);
      expect(resync.session.syncStatus).toBe("synced");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("load and save handle missing, corrupt, and unconfigured snapshot paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mw-dx-sync-"));
    try {
      const missing = new SessionSyncManager({ snapshotFilePath: join(dir, "absent.json") });
      expect(await missing.loadSnapshots()).toBe(0);

      const corruptPath = join(dir, "corrupt.json");
      await writeFile(corruptPath, "{ not json", "utf8");
      const corrupt = new SessionSyncManager({ snapshotFilePath: corruptPath });
      const corruptErr = await expectSessionError(() => corrupt.loadSnapshots());
      expect(corruptErr.reason).toBe("invalid-response");

      const badEntryPath = join(dir, "bad-entry.json");
      await writeFile(badEntryPath, JSON.stringify({ version: 1, sessions: [{ id: "x" }] }), "utf8");
      const badEntry = new SessionSyncManager({ snapshotFilePath: badEntryPath });
      const entryErr = await expectSessionError(() => badEntry.loadSnapshots());
      expect(entryErr.reason).toBe("invalid-response");
      expect(entryErr.message).toContain("Malformed session snapshot fields");

      const bare = new SessionSyncManager();
      const saveErr = await expectSessionError(() => bare.saveSnapshots());
      expect(saveErr.reason).toBe("validation");
      const loadErr = await expectSessionError(() => bare.loadSnapshots());
      expect(loadErr.reason).toBe("validation");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
