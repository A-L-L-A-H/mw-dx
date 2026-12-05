import { existsSync, readFileSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { BUDGETS, type BenchmarkMode } from "./lib/bench-utils";

export { BUDGETS };

interface BenchmarkJson {
  mode: BenchmarkMode;
  platform: string;
  arch: string;
  binarySizeMB: number;
  coldStartP50ms: number;
  coldStartP95ms: number;
  coldStartRuns: number;
  coldStartFailures: number;
  rssIdleMB: number;
  rssSamples: number[];
  idleMs: number;
  timestamp: string;
  gitCommit: string;
  skipped: boolean;
  valid: boolean;
}

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const arg = process.argv.find((value) => value.startsWith(prefix));
  return arg?.slice(prefix.length);
}

const modeArg = argValue("mode") ?? (process.argv.includes("--baseline") ? "baseline" : process.argv.includes("--daemon") ? "daemon" : undefined);
const fileArg = argValue("file");

function isMode(value: unknown): value is BenchmarkMode {
  return value === "baseline" || value === "daemon";
}

function findBenchmarkFile(mode: BenchmarkMode): string | undefined {
  if (fileArg) return path.resolve(fileArg);
  const benchmarkDir = path.resolve("benchmarks");
  if (!existsSync(benchmarkDir)) return undefined;
  const prefix = `benchmark-${mode}-`;
  const matches = readdirSync(benchmarkDir).filter((name) => name.startsWith(prefix) && name.endsWith(".json")).sort();
  const name = matches.at(-1);
  return name ? path.join(benchmarkDir, name) : undefined;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseJson(text: string): BenchmarkJson {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("benchmark JSON must be an object");
  }
  const record: Record<string, unknown> = value as Record<string, unknown>;

  if (!isMode(record.mode)) throw new Error("benchmark JSON has invalid or missing mode");
  if (typeof record.platform !== "string" || record.platform.length === 0) throw new Error("benchmark JSON has invalid or missing platform");
  if (typeof record.arch !== "string" || record.arch.length === 0) throw new Error("benchmark JSON has invalid or missing arch");

  for (const key of ["binarySizeMB", "coldStartP50ms", "coldStartP95ms", "rssIdleMB"] as const) {
    if (!isPositiveFinite(record[key])) {
      throw new Error(`benchmark JSON has invalid ${key}: expected a positive finite number`);
    }
  }

  if (!isNonNegativeFinite(record.coldStartFailures) || !Number.isInteger(record.coldStartFailures)) {
    throw new Error("benchmark JSON has invalid coldStartFailures: expected a non-negative integer");
  }
  if (typeof record.coldStartRuns !== "number" || !Number.isSafeInteger(record.coldStartRuns) || record.coldStartRuns <= 0) {
    throw new Error("benchmark JSON has invalid coldStartRuns: expected a positive integer");
  }
  if (typeof record.idleMs !== "number" || !Number.isSafeInteger(record.idleMs) || record.idleMs < 0) {
    throw new Error("benchmark JSON has invalid idleMs: expected a non-negative integer");
  }
  if (!Array.isArray(record.rssSamples) || record.rssSamples.length !== 3) {
    throw new Error("benchmark JSON has invalid rssSamples: expected three measured samples");
  }
  if (!record.rssSamples.every(isPositiveFinite)) {
    throw new Error("benchmark JSON has invalid rssSamples: every sample must be a positive finite number");
  }
  if (typeof record.timestamp !== "string" || record.timestamp.length === 0) {
    throw new Error("benchmark JSON has missing timestamp");
  }
  if (typeof record.gitCommit !== "string" || record.gitCommit.length === 0) {
    throw new Error("benchmark JSON has missing gitCommit");
  }
  if (typeof record.skipped !== "boolean") throw new Error("benchmark JSON has missing or invalid skipped");
  if (typeof record.valid !== "boolean") throw new Error("benchmark JSON has missing or invalid valid");

  return {
    mode: record.mode,
    platform: record.platform,
    arch: record.arch,
    binarySizeMB: record.binarySizeMB,
    coldStartP50ms: record.coldStartP50ms,
    coldStartP95ms: record.coldStartP95ms,
    coldStartRuns: record.coldStartRuns,
    coldStartFailures: record.coldStartFailures,
    rssIdleMB: record.rssIdleMB,
    rssSamples: record.rssSamples,
    idleMs: record.idleMs,
    timestamp: record.timestamp,
    gitCommit: record.gitCommit,
    skipped: record.skipped,
    valid: record.valid,
  };
}

function main(): void {
  const forbiddenBypass = process.argv.find((arg) => arg === "--allow-skipped" || arg.startsWith("--allow-skipped="));
  if (forbiddenBypass) {
    console.error("--allow-skipped is forbidden; skipped benchmarks fail closed.");
    process.exit(1);
  }

  if (!isMode(modeArg)) {
    console.error("Missing mode. Use --baseline, --daemon, or --mode=baseline|daemon.");
    process.exit(1);
  }
  const mode: BenchmarkMode = modeArg;
  const file = findBenchmarkFile(mode);
  if (!file) {
    console.error(`Benchmark file missing for ${mode}.`);
    process.exit(1);
  }
  if (!existsSync(file)) {
    console.error(`Benchmark file missing: ${file}`);
    process.exit(1);
  }

  let benchmark: BenchmarkJson;
  try {
    benchmark = parseJson(readFileSync(file, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`Failed to read benchmark ${file}: ${detail}`);
    process.exit(1);
  }

  if (benchmark.mode !== mode) {
    console.error(`Benchmark mode mismatch: requested ${mode}, found ${benchmark.mode}`);
    process.exit(1);
  }
  if (benchmark.skipped) {
    console.error(`VALIDITY FAILURE (${mode}): benchmark was skipped: ${file}`);
    process.exit(1);
  }
  if (!benchmark.valid) {
    console.error(`VALIDITY FAILURE (${mode}): valid=false: ${file}`);
    process.exit(1);
  }
  if (benchmark.platform !== process.platform) {
    console.error(`Benchmark platform mismatch: requested ${process.platform}, found ${benchmark.platform}`);
    process.exit(1);
  }
  if (benchmark.arch !== process.arch) {
    console.error(`Benchmark arch mismatch: requested ${process.arch}, found ${benchmark.arch}`);
    process.exit(1);
  }
  if (benchmark.coldStartFailures !== 0) {
    console.error(`VALIDITY FAILURE (${mode}): coldStartFailures=${benchmark.coldStartFailures}`);
    process.exit(1);
  }

  const budget = BUDGETS[mode];
  const violations: string[] = [];
  if (benchmark.binarySizeMB > budget.binarySizeMB) violations.push(`binarySizeMB: ${benchmark.binarySizeMB} > ${budget.binarySizeMB} MB`);
  if (benchmark.coldStartP50ms > budget.coldStartP50ms) violations.push(`coldStartP50ms: ${benchmark.coldStartP50ms} > ${budget.coldStartP50ms} ms`);
  if (benchmark.coldStartP95ms > budget.coldStartP95ms) violations.push(`coldStartP95ms: ${benchmark.coldStartP95ms} > ${budget.coldStartP95ms} ms`);
  if (benchmark.rssIdleMB > budget.rssIdleMB) violations.push(`rssIdleMB: ${benchmark.rssIdleMB} > ${budget.rssIdleMB} MB`);

  if (violations.length > 0) {
    console.error(`BUDGET VIOLATIONS (${mode}):`);
    for (const violation of violations) console.error(violation);
    process.exit(1);
  }

  console.log(`OK ${mode} budgets met: binary=${benchmark.binarySizeMB} MB, coldStartP50=${benchmark.coldStartP50ms} ms, coldStartP95=${benchmark.coldStartP95ms} ms, rssIdle=${benchmark.rssIdleMB} MB`);
  process.exit(0);
}

main();
