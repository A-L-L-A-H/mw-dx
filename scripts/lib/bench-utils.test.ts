import { describe, expect, test } from "bun:test";
import { median, percentile, resolveBinaryPath } from "./bench-utils";

describe("benchmark utilities", () => {
  test("nearest-rank p50", () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
  });

  test("nearest-rank p95", () => {
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5);
  });

  test("median for odd values", () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  test("median for even values", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  test("median avoids overflow for extreme finite values", () => {
    const max = Number.MAX_VALUE;
    expect(median([max, max])).toBe(max);
  });

  test("invalid percentile pct throws", () => {
    expect(() => percentile([1, 2, 3], 0)).toThrow();
    expect(() => percentile([1, 2, 3], Number.NaN)).toThrow();
    expect(() => percentile([1, 2, 3], 101)).toThrow();
  });

  test("infinite percentile pct throws", () => {
    expect(() => percentile([1, 2, 3], Number.POSITIVE_INFINITY)).toThrow();
  });

  test("empty percentile throws", () => {
    expect(() => percentile([], 50)).toThrow();
  });

  test("invalid percentile values throw", () => {
    expect(() => percentile([1, Number.NaN, 3], 50)).toThrow();
    expect(() => percentile([1, Number.POSITIVE_INFINITY, 3], 95)).toThrow();
  });

  test("empty median throws", () => {
    expect(() => median([])).toThrow();
  });

  test("invalid median values throw", () => {
    expect(() => median([1, Number.NaN, 3])).toThrow();
    expect(() => median([1, Number.NEGATIVE_INFINITY, 3])).toThrow();
  });

  test("resolve Windows binary", () => {
    expect(resolveBinaryPath("win32", "C:\\repo")).toBe("C:\\repo\\apps\\desktop\\src-tauri\\target\\release\\mw-dx.exe");
  });

  test("resolve Linux binary", () => {
    expect(resolveBinaryPath("linux", "/repo").endsWith("/mw-dx")).toBe(true);
  });

  test("resolve macOS binary", () => {
    expect(resolveBinaryPath("darwin", "/repo").endsWith("/mw-dx")).toBe(true);
  });
});
