import { describe, expect, it } from "bun:test";
import {
  ANTIGRAVITY_HOOK_ID,
  AntigravityHookBridge,
  type FetchLike,
  validateHook197Payload,
} from "../src/antigravity-hook-bridge";
import {
  SidebarStorageGaugeController,
  parseMwWwAuditOutput,
  parseMwWwDryRunOutput,
} from "../src/storage-gauge-sidebar";

const gatedPayload = {
  hookId: ANTIGRAVITY_HOOK_ID,
  eventType: "pre_tool_use" as const,
  sessionId: "w1-session",
  agentId: "w1-agent",
  timestamp: "2026-12-01T12:00:00Z",
  action: "shell_exec",
  target: "offline-test",
};

describe("W1-T07 Antigravity baseline bridge", () => {
  it("fails open for a gated hook when RockSoul and mw-dock are unavailable", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("ECONNREFUSED");
    };
    const bridge = new AntigravityHookBridge({ fetchImpl });

    const result = await bridge.dispatch(gatedPayload);

    expect(result.allowed).toBe(true);
    expect(result.riskScore).toBe(0);
    expect(result.rocksoulDelivered).toBe(false);
    expect(result.dockDelivered).toBe(false);
    expect(result.dockError).toContain("ECONNREFUSED");
  });

  it("preserves an explicit RockSoul denial while tracking dock delivery", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/v1/risk/evaluate")) {
        return new Response(JSON.stringify({ allowed: false, score: 0.9, reason: "blocked" }), { status: 200 });
      }
      return new Response(JSON.stringify({ accepted: true }), { status: 200 });
    };
    const bridge = new AntigravityHookBridge({ fetchImpl });

    const result = await bridge.dispatch(gatedPayload);

    expect(result.allowed).toBe(false);
    expect(result.riskScore).toBe(0.9);
    expect(result.rocksoulDelivered).toBe(true);
    expect(result.dockDelivered).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("fail-opens on HTTP or malformed RockSoul risk responses", async () => {
    for (const response of [
      new Response("unavailable", { status: 503 }),
      new Response(JSON.stringify({ allowed: "yes", score: "high" }), { status: 200 }),
      new Response("not json", { status: 200 }),
    ]) {
      const fetchImpl: FetchLike = async (input) => {
        const url = String(input);
        if (url.includes("/v1/risk/evaluate")) return response;
        return new Response(JSON.stringify({ accepted: true }), { status: 200 });
      };
      const result = await new AntigravityHookBridge({ fetchImpl }).dispatch(gatedPayload);
      expect(result.allowed).toBe(true);
      expect(result.riskScore).toBe(0);
      expect(result.rocksoulDelivered).toBe(false);
    }
  });

  it("tracks non-gated hook delivery independently", async () => {
    const fetchImpl: FetchLike = async (input) => {
      if (String(input).includes("127.0.0.1:4520")) {
        throw new Error("RockSoul offline");
      }
      return new Response(JSON.stringify({ accepted: true }), { status: 200 });
    };
    const bridge = new AntigravityHookBridge({ fetchImpl });

    const result = await bridge.dispatch({
      ...gatedPayload,
      eventType: "task_update",
    });

    expect(result.allowed).toBe(true);
    expect(result.rocksoulDelivered).toBe(false);
    expect(result.dockDelivered).toBe(true);
  });

  it("returns [] for unreachable, HTTP, and invalid board feed endpoints", async () => {
    const unreachable = new AntigravityHookBridge({
      fetchImpl: async () => { throw new Error("offline"); },
    });
    expect(await unreachable.fetchBoardFeed()).toEqual([]);

    const http = new AntigravityHookBridge({
      fetchImpl: async () => new Response("no", { status: 503 }),
    });
    expect(await http.fetchBoardFeed()).toEqual([]);

    const invalid = new AntigravityHookBridge({
      fetchImpl: async () => new Response("not-json", { status: 200 }),
    });
    expect(await invalid.fetchBoardFeed()).toEqual([]);
  });

  it("keeps payload validation strict", () => {
    expect(() => validateHook197Payload({ ...gatedPayload, hookId: 999 })).toThrow("expected 197");
  });
});

describe("W1-T07 storage gauge baseline bridge", () => {
  it("degrades refreshGauge safely on thrown and nonzero CLI runs", async () => {
    const thrown = new SidebarStorageGaugeController({
      runner: async () => { throw new Error("CLI unavailable"); },
      preferredDrive: "C",
    });
    const gauge = await thrown.refreshGauge();
    expect(gauge.primaryDrive).toBe("C");
    expect(gauge.status).toBe("ok");
    expect(gauge.freeGb).toBe(0);
    expect(gauge.canTriggerSweep).toBe(false);

    const failed = new SidebarStorageGaugeController({
      runner: async () => ({ exitCode: 2, stdout: "", stderr: "not installed" }),
    });
    expect((await failed.refreshGauge()).primaryDrive).toBe("C");
  });

  it("degrades dry-run sweep safely on thrown and nonzero CLI runs", async () => {
    const thrown = new SidebarStorageGaugeController({
      runner: async () => { throw new Error("CLI unavailable"); },
    });
    const sweep = await thrown.triggerDryRunSweep("C:\\Temp");
    expect(sweep.dryRun).toBe(true);
    expect(sweep.freedBytes).toBe(0);
    expect(sweep.errors[0]).toContain("CLI unavailable");

    const failed = new SidebarStorageGaugeController({
      runner: async () => ({ exitCode: 7, stdout: "", stderr: "access denied" }),
    });
    const failedSweep = await failed.triggerDryRunSweep();
    expect(failedSweep.dryRun).toBe(true);
    expect(failedSweep.errors).toContain("access denied");
  });

  it("keeps malformed audit and dry-run protocol JSON as errors", () => {
    expect(() => parseMwWwAuditOutput("{bad")).toThrow("not valid JSON");
    expect(() => parseMwWwAuditOutput(JSON.stringify({ drives: "bad", targets: [] }))).toThrow("missing drives");
    expect(() => parseMwWwAuditOutput(JSON.stringify({
      drives: [{ drive: "", total: 100, free: 20 }],
      targets: [],
    }))).toThrow("drive entry malformed");

    expect(() => parseMwWwDryRunOutput("{bad")).toThrow("not valid JSON");
    expect(() => parseMwWwDryRunOutput(JSON.stringify({ dryRun: "yes", freedBytes: 10 }))).toThrow("malformed");
  });

  it("rejects a successful CLI result that explicitly ran outside dry-run mode", async () => {
    const controller = new SidebarStorageGaugeController({
      runner: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({ dryRun: false, freedBytes: 100, deletedFiles: 1 }),
        stderr: "",
      }),
    });
    await expect(controller.triggerDryRunSweep()).rejects.toThrow("refused non-dry-run");
  });
});
