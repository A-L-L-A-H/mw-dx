import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import {
  BUDGETS,
  median,
  percentile,
  resolveBinaryPath,
  measureProcessTreeRssMB,
  waitForReady,
  type BenchmarkMode,
} from "./lib/bench-utils";

export { BUDGETS };

interface CliArgs {
  mode: BenchmarkMode;
  runs: number;
  binary?: string;
  out: string;
  idleMs: number;
  diagnosticOnly: boolean;
}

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
  const equalsPrefix = `--${name}=`;
  const equalsArg = process.argv.find((value) => value.startsWith(equalsPrefix));
  if (equalsArg) return equalsArg.slice(equalsPrefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function parseIntegerOption(name: string, defaultValue: number, minimum: number): number {
  const raw = argValue(name);
  if (raw === undefined) return defaultValue;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`--${name} must be ${minimum > 0 ? "a positive" : "a non-negative"} integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`--${name} must be ${minimum > 0 ? "a positive" : "a non-negative"} integer`);
  }
  return value;
}

function parseArgs(): CliArgs {
  const modeText = argValue("mode") ?? "baseline";
  if (modeText !== "baseline" && modeText !== "daemon") {
    throw new Error(`invalid --mode=${modeText}; expected baseline or daemon`);
  }
  if (process.argv.some((arg) => arg === "--allow-missing" || arg.startsWith("--allow-missing="))) {
    throw new Error("--allow-missing is forbidden; missing benchmark binaries fail closed");
  }
  return {
    mode: modeText,
    runs: parseIntegerOption("runs", 50, 1),
    binary: argValue("binary"),
    out: argValue("out") ?? "benchmarks",
    idleMs: parseIntegerOption("idle-ms", 300000, 0),
    diagnosticOnly: process.argv.includes("--diagnostic-missing"),
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function killAndWait(child: ChildProcess, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once("exit", finish);
    try {
      if (!child.killed && child.exitCode === null) child.kill();
      else finish();
    } catch {
      finish();
    }
  });
}

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
  } catch {
    return "unknown";
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const platform = process.platform;
  const binary = args.binary ? path.resolve(args.binary) : resolveBinaryPath(platform, process.cwd());

  if (!existsSync(binary)) {
    const outDir = path.resolve(args.out);
    mkdirSync(outDir, { recursive: true });
    rmSync(path.join(outDir, `benchmark-${args.mode}-${platform}.json`), { force: true });
    console.error(`Benchmark binary not found: ${binary}`);
    if (args.diagnosticOnly) {
      const diagnosticGranted = process.env.MW_DX_ALLOW_MISSING_DIAGNOSTIC === "1";
      const releaseGated = process.env.MW_DX_RELEASE_BUILD === "1" || Boolean(process.env.RELEASE) || Boolean(process.env.CI) || Boolean(process.env.GITHUB_ACTIONS);
      if (diagnosticGranted && !releaseGated) {
        console.error("DIAGNOSTIC ONLY: no benchmark artifact was written; the binary is missing.");
      } else {
        console.error("Diagnostic missing-binary mode requires MW_DX_ALLOW_MISSING_DIAGNOSTIC=1 outside CI/release environments.");
      }
    }
    process.exit(1);
  }

  const binarySizeMB = round2(statSync(binary).size / 1024 / 1024);
  const coldStartTimes: number[] = [];
  let coldStartFailures = 0;

  for (let run = 1; run <= args.runs; run++) {
    const child = spawn(binary, ["--benchmark-mode"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const t0 = performance.now();
    try {
      await waitForReady(child, 15_000);
      coldStartTimes.push(performance.now() - t0);
    } catch (error) {
      coldStartFailures++;
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`Cold start run ${run}/${args.runs} failed: ${detail}`);
    } finally {
      await killAndWait(child);
      if (run < args.runs) await sleep(200);
    }
  }

  const coldStartP50ms = coldStartTimes.length > 0 ? round2(median(coldStartTimes)) : 0;
  const coldStartP95ms = coldStartTimes.length > 0 ? round2(percentile(coldStartTimes, 95)) : 0;

  let rssIdleMB = 0;
  const rssSamples: number[] = [];
  let rssValid = true;
  const idleChild = spawn(binary, [], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  try {
    await sleep(1000);
    if (idleChild.exitCode !== null || idleChild.pid === undefined) {
      throw new Error(`idle benchmark process exited before measurement (code ${String(idleChild.exitCode)})`);
    }
    await sleep(args.idleMs);
    for (let sample = 0; sample < 3; sample++) {
      if (sample > 0) await sleep(1000);
      rssSamples.push(await measureProcessTreeRssMB(idleChild.pid ?? 0));
    }
    rssIdleMB = rssSamples.length > 0 ? round2(median(rssSamples)) : 0;
    if (rssSamples.length !== 3 || rssSamples.some((sample) => !Number.isFinite(sample) || sample <= 0)) rssValid = false;
  } catch (error) {
    rssValid = false;
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`Idle RSS measurement failed: ${detail}`);
  } finally {
    await killAndWait(idleChild);
  }

  const valid = coldStartFailures === 0
    && coldStartTimes.length === args.runs
    && coldStartP50ms > 0
    && coldStartP95ms > 0
    && rssValid
    && rssIdleMB > 0
    && rssSamples.length === 3
    && rssSamples.every((sample) => Number.isFinite(sample) && sample > 0);
  const outDir = path.resolve(args.out);
  mkdirSync(outDir, { recursive: true });
  const output = path.join(outDir, `benchmark-${args.mode}-${platform}.json`);
  if (!valid) {
    rmSync(output, { force: true });
    console.error(`Benchmark ${args.mode} produced invalid measurements; no benchmark artifact was written: ${output}`);
    process.exit(1);
  }

  const result: BenchmarkJson = {
    mode: args.mode,
    platform,
    arch: process.arch,
    binarySizeMB,
    coldStartP50ms,
    coldStartP95ms,
    coldStartRuns: args.runs,
    coldStartFailures,
    rssIdleMB,
    rssSamples,
    idleMs: args.idleMs,
    timestamp: new Date().toISOString(),
    gitCommit: gitCommit(),
    skipped: false,
    valid,
  };
  writeFileSync(output, JSON.stringify(result, null, 2) + "\n", "utf8");

  console.log(`Benchmark ${args.mode} (${platform}/${process.arch})`);
  console.log(`  binarySizeMB=${binarySizeMB}`);
  console.log(`  coldStartP50ms=${coldStartP50ms}`);
  console.log(`  coldStartP95ms=${coldStartP95ms}`);
  console.log(`  coldStartFailures=${coldStartFailures}/${args.runs}`);
  console.log(`  rssIdleMB=${rssIdleMB}`);
  console.log(`  rssSamples=${JSON.stringify(rssSamples)}`);
  console.log(`  valid=${valid}`);
  console.log(`Wrote ${output}`);
  if (!valid) process.exit(1);
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`Benchmark failed: ${detail}`);
  process.exit(1);
});
