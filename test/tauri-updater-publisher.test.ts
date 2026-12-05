import { describe, expect, it } from "bun:test";
import {
  computeDetachedSignatureEnvelope,
  generateTauriLatestJson,
  normalizeReleaseVersion,
  validateArtifactUrl,
} from "../src/tauri-updater-publisher";

const signature = computeDetachedSignatureEnvelope("release-bytes");

const artifact = (platform: "windows-x86_64" | "linux-x86_64" | "darwin-aarch64") => ({
  platform,
  url: "https://updates.example.test/mw-dx.tar.gz",
  signature,
});

describe("W2-T04 updater publisher", () => {
  it("normalizes semantic versions and rejects garbage", () => {
    expect(normalizeReleaseVersion("v1.2.3")).toBe("1.2.3");
    expect(normalizeReleaseVersion("1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(() => normalizeReleaseVersion("nope")).toThrow("Invalid semantic version");
  });

  it("validates artifact URLs as https or loopback only", () => {
    expect(validateArtifactUrl("https://updates.example.test/a")).toBe("https://updates.example.test/a");
    expect(validateArtifactUrl("http://127.0.0.1:9000/a")).toContain("127.0.0.1");
    expect(() => validateArtifactUrl("http://evil.example/a")).toThrow("https");
  });

  it("generates a signed latest.json manifest", () => {
    const manifest = generateTauriLatestJson({
      version: "v1.2.3",
      notes: " signed release ",
      pubDate: "2026-12-05T00:00:00Z",
      artifacts: [artifact("windows-x86_64")],
    });
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.notes).toBe("signed release");
    expect(manifest.platforms["windows-x86_64"].signature).toBe(signature);
  });

  it("rejects unsigned artifacts and malformed pubDate", () => {
    expect(() => generateTauriLatestJson({
      version: "1.0.0",
      notes: "n",
      pubDate: "2026-12-05T00:00:00Z",
      artifacts: [{ ...artifact("windows-x86_64"), signature: "" }],
    })).toThrow("signature");
    expect(() => generateTauriLatestJson({
      version: "1.0.0",
      notes: "n",
      pubDate: "yesterday",
      artifacts: [artifact("windows-x86_64")],
    })).toThrow("pubDate");
  });

  it("rejects duplicate platforms and empty artifact lists", () => {
    expect(() => generateTauriLatestJson({
      version: "1.0.0",
      notes: "n",
      pubDate: "2026-12-05T00:00:00Z",
      artifacts: [artifact("windows-x86_64"), artifact("windows-x86_64")],
    })).toThrow("Duplicate platform");
    expect(() => generateTauriLatestJson({
      version: "1.0.0",
      notes: "n",
      pubDate: "2026-12-05T00:00:00Z",
      artifacts: [],
    })).toThrow("at least one");
  });
});