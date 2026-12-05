import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DAEMON_ENDPOINTS,
  DAEMON_CAPABILITY_DECLARATIONS,
  discoverDaemonHealth,
  isLoopbackEndpoint,
  probeDaemonHealth,
  resolveDaemonConfig,
  normalizeDaemonEndpoint,
} from "../src/daemon-config";

const json = (payload: unknown, status = 200): Response => Response.json(payload, { status });

describe("daemon configuration", () => {
  test("falls back to loopback endpoints", () => {
    const config = resolveDaemonConfig({}, {});
    expect(config.endpoints.gateway).toBe("http://127.0.0.1:4510");
    expect(config.endpoints.core).toBe("http://127.0.0.1:4520");
    expect(config.allowRemoteEndpoints).toBe(false);
  });

  test("recognizes loopback endpoints", () => {
    expect(isLoopbackEndpoint("http://127.0.0.1:4520")).toBe(true);
    expect(isLoopbackEndpoint("http://localhost:4520")).toBe(true);
    expect(isLoopbackEndpoint("http://[::1]:4520")).toBe(true);
    expect(isLoopbackEndpoint("https://example.com")).toBe(false);
  });

  test("applies endpoints and baseUrls overrides", () => {
    const config = resolveDaemonConfig({
      baseUrls: { core: "http://127.0.0.1:16020", "mw-dock": "http://127.0.0.1:17070" },
    }, {});
    expect(config.endpoints.core).toBe("http://127.0.0.1:16020");
    expect(config.endpoints["mw-dock"]).toBe("http://127.0.0.1:17070");

    const preferred = resolveDaemonConfig({
      endpoints: { core: "http://127.0.0.1:16021" },
      baseUrls: { core: "http://127.0.0.1:16020" },
    }, {});
    expect(preferred.endpoints.core).toBe("http://127.0.0.1:16021");
  });

  test("applies explicit environment overrides", () => {
    const config = resolveDaemonConfig({}, {
      MW_DAEMON_CORE_URL: "http://127.0.0.1:16200",
      MW_DAEMON_HEALTH_PATH: "ready",
      MW_DAEMON_TIMEOUT_MS: "750",
    });
    expect(config.endpoints.core).toBe("http://127.0.0.1:16200");
    expect(config.healthPath).toBe("/ready");
    expect(config.timeoutMs).toBe(750);
  });

  test("rejects implicit remote endpoints and allows explicit opt-in", () => {
    expect(() => resolveDaemonConfig({ endpoints: { core: "https://daemon.example.test" } }, {}))
      .toThrow("Remote daemon endpoint rejected");

    const config = resolveDaemonConfig({
      endpoints: { core: "https://daemon.example.test" },
      allowRemoteEndpoints: true,
    }, {});
    expect(config.allowRemoteEndpoints).toBe(true);
  });

  test("environment can expose explicit remote opt-in", () => {
    const config = resolveDaemonConfig({
      endpoints: { core: "https://daemon.example.test" },
    }, { MW_ALLOW_REMOTE_DAEMON_ENDPOINTS: "true" });
    expect(config.allowRemoteEndpoints).toBe(true);
  });

  test("discovers health and reports unavailable daemons", async () => {
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("4520/health")) return json({ ok: true });
      return json({}, 503);
    }) as unknown as typeof fetch;

    const config = resolveDaemonConfig({
      endpoints: { gateway: "http://127.0.0.1:4510", core: "http://127.0.0.1:4520" },
      timeoutMs: 100,
      fetchImpl,
    }, {});
    const snapshot = await discoverDaemonHealth(config);
    expect(snapshot.daemons.length).toBeGreaterThan(0);
    expect(snapshot.daemons.find((entry) => entry.daemon === "core")?.ok).toBe(true);
  });

  test("probe reports errors instead of throwing", async () => {
    const result = await probeDaemonHealth("core", "http://127.0.0.1:1", {
      fetchImpl: (async () => { throw new Error("connection refused"); }) as unknown as typeof fetch,
      timeoutMs: 50,
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(null);
    expect(result.error).toContain("connection refused");
  });

  test("raw discovery never probes implicit remote endpoints", async () => {
    let called = false;
    const snapshot = await discoverDaemonHealth(
      { core: "https://daemon.example.test" },
      { fetchImpl: (async () => { called = true; return json({ ok: true }); }) as unknown as typeof fetch },
    );
    expect(called).toBe(false);
    expect(snapshot.healthy).toBe(false);
    expect(snapshot.daemons[0]?.error).toContain("Remote daemon endpoint rejected");
  });

  test("fallback defaults remain loopback", () => {
    expect(Object.values(DEFAULT_DAEMON_ENDPOINTS).every(isLoopbackEndpoint)).toBe(true);
  });

  test("declares daemon capabilities explicitly", () => {
    expect(DAEMON_CAPABILITY_DECLARATIONS.length).toBeGreaterThan(0);
    expect(DAEMON_CAPABILITY_DECLARATIONS[0]).toMatchObject({
      protocolVersion: "2025.12",
      moduleId: "mw-dx.core",
    });
    expect(DAEMON_CAPABILITY_DECLARATIONS.some((entry) => entry.requiresDaemon.includes("mw-rocksoul"))).toBe(true);
  });

  // Regression tests for W2-T01 endpoint security fixes
  test("blocks HTTP redirects with redirect:error", async () => {
    let initPassed: RequestInit | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      initPassed = init;
      // Simulate fetch throwing on redirect (as real fetch does with redirect: "error")
      throw new TypeError("Failed to execute 'fetch': redirect mode is 'error'");
    }) as unknown as typeof fetch;

    const result = await probeDaemonHealth("core", "http://127.0.0.1:4520", {
      fetchImpl,
      timeoutMs: 100,
    });
    // redirect: 'error' must be passed to fetch
    expect(initPassed?.redirect).toBe("error");
    // probe must catch redirect error and report failure
    expect(result.ok).toBe(false);
    expect(result.error).toContain("redirect");
  });

  test("recognizes IPv4-mapped loopback hosts (::ffff:127.0.0.1)", () => {
    expect(isLoopbackEndpoint("http://[::ffff:127.0.0.1]:4520")).toBe(true);
    expect(isLoopbackEndpoint("http://::ffff:127.0.0.1:4520")).toBe(true);
  });

  test("normalizes malformed raw IPv4-mapped loopback URLs", () => {
    expect(normalizeDaemonEndpoint("http://::ffff:127.0.0.1:4520/api/v1?foo=bar#section"))
      .toBe("http://[::ffff:7f00:1]:4520/api/v1");
  });

  test("creates health URL preserving endpoint path but stripping endpoint query/hash", async () => {
    let requestedUrl = "";
    const result = await probeDaemonHealth("core", "http://127.0.0.1:4520/api/v1?foo=bar#section", {
      healthPath: "/health",
      timeoutMs: 100,
      fetchImpl: (async (input: RequestInfo | URL) => {
        requestedUrl = String(input);
        return json({ ok: true });
      }) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(requestedUrl).toBe("http://127.0.0.1:4520/api/v1/health");
  });

  test("throws for explicitly empty endpoint overrides", () => {
    expect(() => resolveDaemonConfig({ endpoints: { core: "" } }, {})).toThrow("Daemon endpoint must not be empty");
    expect(() => resolveDaemonConfig({ endpoints: { core: "   " } }, {})).toThrow("Daemon endpoint must not be empty");
  });
});
