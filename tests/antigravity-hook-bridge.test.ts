import { describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANTIGRAVITY_HOOK_ID,
  AntigravityHookBridge,
  type FetchLike,
  validateHook197Payload,
} from "../src/antigravity-hook-bridge";
import { activate } from "../apps/vscode-extension/src/extension";

describe("Antigravity Hook #197 Bridge & HTTP-only Extension (V5-48)", () => {
  it("rejects unsupported hook ids and non-loopback endpoints under zero-egress default", () => {
    expect(() =>
      validateHook197Payload({
        hookId: 999,
        eventType: "pre_tool_use",
        sessionId: "s1",
        agentId: "ag1",
        timestamp: "2026-11-28T09:00:00Z",
      }),
    ).toThrow("expected 197");

    expect(() => new AntigravityHookBridge({ mwDockUrl: "https://external.example.com" })).toThrow(
      "Zero-egress policy",
    );
  });

  it("bridges pre_tool_use to RockSoul Core risk evaluator and mw-dock audit sink", async () => {
    const calls: string[] = [];
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes(":4520/v1/risk/evaluate")) {
        return new Response(JSON.stringify({ allowed: true, score: 0.12, reason: "safe" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ accepted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const bridge = new AntigravityHookBridge({ fetchImpl: mockFetch });
    const result = await bridge.dispatch({
      hookId: ANTIGRAVITY_HOOK_ID,
      eventType: "pre_tool_use",
      sessionId: "sess-197",
      agentId: "antigravity-desktop",
      timestamp: "2026-11-28T09:15:00Z",
      action: "edit_file",
      target: "mw-dx/src/antigravity-hook-bridge.ts",
      taskCode: "V5-48",
    });

    expect(result.hookId).toBe(197);
    expect(result.allowed).toBe(true);
    expect(result.riskScore).toBe(0.12);
    expect(result.rocksoulDelivered).toBe(true);
    expect(result.dockDelivered).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("degrades gracefully when mw-dock is unreachable while preserving RockSoul verdict", async () => {
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes(":4520/v1/risk/evaluate")) {
        return new Response(JSON.stringify({ allowed: false, score: 0.95, reason: "blocked" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("ECONNREFUSED");
    };

    const bridge = new AntigravityHookBridge({ fetchImpl: mockFetch });
    const result = await bridge.dispatch({
      hookId: ANTIGRAVITY_HOOK_ID,
      eventType: "pre_tool_use",
      sessionId: "sess-197-offline",
      agentId: "antigravity-desktop",
      timestamp: "2026-11-28T09:16:00Z",
      action: "shell_exec",
    });

    expect(result.allowed).toBe(false);
    expect(result.rocksoulDelivered).toBe(true);
    expect(result.dockDelivered).toBe(false);
    expect(result.dockError).toContain("ECONNREFUSED");
  });

  it("activates HTTP-only extension rendering .plan TaskOS tree and Board feed with zero ORM imports", async () => {
    const root = await mkdtemp(join(tmpdir(), "mw-dx-ext-"));
    try {
      const wavesDir = join(root, ".plan", "sovereign-empire-v5", "waves");
      await mkdir(wavesDir, { recursive: true });
      await writeFile(
        join(wavesDir, "W20.json"),
        JSON.stringify({
          wave_id: "W20",
          title: "Wave 20",
          tasks: [{ code: "V5-48", title: "Antigravity Hook #197", lifecycle: { status: "in_progress" } }],
        }),
      );

      const registeredViews: string[] = [];
      const registeredCommands: string[] = [];
      const mockFetch: FetchLike = async () =>
        new Response(
          JSON.stringify({
            items: [{ id: "card-1", title: "Ship V5-48", status: "in_progress", updatedAt: "2026-11-28T09:20:00Z" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );

      const { taskosTree, boardFeed } = activate(
        {
          registerTreeProvider: (id) => registeredViews.push(id),
          registerCommand: (id) => registeredCommands.push(id),
        },
        {
          workspaceRoot: root,
          mwDockUrl: "http://127.0.0.1:3000",
          rocksoulCoreUrl: "http://127.0.0.1:4520",
          fetchImpl: mockFetch,
        },
      );

      const plans = await taskosTree.getChildren();
      const feed = await boardFeed.getChildren();

      expect(registeredViews).toEqual(["moonwitness.taskosTree", "moonwitness.boardFeed"]);
      expect(registeredCommands).toEqual(["moonwitness.refreshTaskosTree", "moonwitness.refreshBoardFeed"]);
      expect(plans[0]?.id).toBe("sovereign-empire-v5");
      expect(plans[0]?.children[0]?.children[0]?.label).toContain("V5-48");
      expect(feed).toHaveLength(1);
      expect(feed[0]?.id).toBe("card-1");

      const bridgeSrc = await readFile(join(process.cwd(), "src", "antigravity-hook-bridge.ts"), "utf8");
      const extSrc = await readFile(join(process.cwd(), "apps", "vscode-extension", "src", "extension.ts"), "utf8");
      const forbidden = /(?:@moonwitness\/orm|\b(?:knex|objection|pg)\b)/;
      expect(forbidden.test(bridgeSrc)).toBe(false);
      expect(forbidden.test(extSrc)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
