import { execFile } from "node:child_process";
import * as path from "node:path";
import type { ChildProcess } from "node:child_process";

export const BUDGETS = {
  baseline: { binarySizeMB: 25, coldStartP50ms: 1200, coldStartP95ms: 2000, rssIdleMB: 80 },
  daemon: { binarySizeMB: 45, coldStartP50ms: 2500, coldStartP95ms: 4000, rssIdleMB: 180 },
} as const;

export type BenchmarkMode = keyof typeof BUDGETS;

export function percentile(values: readonly number[], pct: number): number {
  if (values.length === 0) throw new Error("percentile requires at least one value");
  if (!Number.isFinite(pct) || pct < 1 || pct > 100) {
    throw new Error("percentile pct must be finite and within 1..100");
  }
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error("percentile values must be finite numbers");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((pct / 100) * sorted.length) - 1;
  return sorted[index] as number;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error("median requires at least one value");
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error("median values must be finite numbers");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] as number;
  const lower = sorted[middle - 1] as number;
  const upper = sorted[middle] as number;
  if (lower === upper) return lower;
  return lower / 2 + upper / 2;
}

export function resolveBinaryPath(platform: NodeJS.Platform | string, root = process.cwd()): string {
  if (platform === "win32") {
    return path.win32.join(root, "apps", "desktop", "src-tauri", "target", "release", "mw-dx.exe");
  }
  return path.posix.join(root.replaceAll("\\", "/"), "apps", "desktop", "src-tauri", "target", "release", "mw-dx");
}

export function waitForReady(child: ChildProcess, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;

    const settleResolve = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.removeListener("data", onData);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      resolve();
    };

    const settleReject = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.removeListener("data", onData);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      reject(error);
    };

    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      if (buffer.includes("MW_DX_READY") || /(?:^|\r?\n)[\t ]*READY[\t ]*(?=\r?$|\n|$)/m.test(buffer)) {
        settleResolve();
      }
    };

    const onExit = (code: number | null): void => {
      if (code === 0) {
        settleResolve();
        return;
      }
      settleReject(new Error(`benchmark process exited before readiness (code ${String(code)})`));
    };

    const onError = (error: Error): void => settleReject(error);

    const timer = setTimeout(() => {
      settleReject(new Error(`timed out waiting ${timeoutMs} ms for benchmark readiness`));
    }, timeoutMs);

    child.stdout?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
    if (child.exitCode !== null) {
      settleReject(new Error(`benchmark process exited before readiness (code ${String(child.exitCode)})`));
    }
  });
}

function execText(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

async function tasklistMbForPid(pid: number): Promise<number> {
  if (process.platform !== "win32") return 0;
  try {
    const stdout = await execText("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
    let totalKB = 0;
    for (const line of stdout.split(/\r?\n/)) {
      const fields = line.match(/"([^"]*)"/g)?.map((value) => value.slice(1, -1)) ?? [];
      if (fields.length < 5) continue;
      const rowPid = Number(fields[1]);
      if (rowPid !== pid) continue;
      const mem = (fields[4] ?? "0").replace(/,/g, "").replace(/\s*K/i, "");
      const kb = Number(mem);
      if (Number.isFinite(kb)) totalKB += kb;
    }
    return totalKB / 1024;
  } catch {
    return 0;
  }
}

interface WmiProcess {
  ProcessId: number;
  ParentProcessId: number;
  WorkingSetSize: number;
}

async function getWindowsProcessTree(): Promise<WmiProcess[]> {
  try {
    const text = await execText("wmic", ["process", "get", "ProcessId,ParentProcessId,WorkingSetSize", "/FORMAT:CSV"]);
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const headerIndex = lines.findIndex((line) => line.toLowerCase().includes("processid") && line.toLowerCase().includes("parentprocessid"));
    if (headerIndex >= 0) {
      const header = lines[headerIndex]?.split(",").map((value) => value.replaceAll('"', '').trim().toLowerCase()) ?? [];
      const pidIndex = header.indexOf("processid");
      const parentIndex = header.indexOf("parentprocessid");
      const wsIndex = header.indexOf("workingsetsize");
      if (pidIndex >= 0 && parentIndex >= 0 && wsIndex >= 0) {
        const processes: WmiProcess[] = [];
        for (const line of lines.slice(headerIndex + 1)) {
          const values = line.split(",").map((value) => value.replaceAll('"', '').trim());
          const ProcessId = Number(values[pidIndex]);
          const ParentProcessId = Number(values[parentIndex]);
          const WorkingSetSize = Number(values[wsIndex]);
          if (Number.isFinite(ProcessId) && Number.isFinite(ParentProcessId) && Number.isFinite(WorkingSetSize)) {
            processes.push({ ProcessId, ParentProcessId, WorkingSetSize });
          }
        }
        if (processes.length > 0) return processes;
      }
    }
  } catch {
    // Fall through to CIM.
  }

  try {
    const script = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize)\" }";
    const text = await execText("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
    const processes: WmiProcess[] = [];
    for (const line of text.split(/\r?\n/)) {
      const values = line.split(",").map((value) => value.trim());
      if (values.length !== 3) continue;
      const ProcessId = Number(values[0]);
      const ParentProcessId = Number(values[1]);
      const WorkingSetSize = Number(values[2]);
      if (Number.isFinite(ProcessId) && Number.isFinite(ParentProcessId) && Number.isFinite(WorkingSetSize)) {
        processes.push({ ProcessId, ParentProcessId, WorkingSetSize });
      }
    }
    return processes;
  } catch {
    return [];
  }
}

async function windowsRssMb(pid: number): Promise<number> {
  const rootMB = await tasklistMbForPid(pid);
  const all = await getWindowsProcessTree();
  const included = new Set<number>([pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const process of all) {
      if (included.has(process.ParentProcessId) && !included.has(process.ProcessId)) {
        included.add(process.ProcessId);
        changed = true;
      }
    }
  }
  let descendantsBytes = 0;
  for (const process of all) {
    if (included.has(process.ProcessId) && process.ProcessId !== pid) descendantsBytes += process.WorkingSetSize;
  }
  return rootMB + descendantsBytes / 1024 / 1024;
}

async function unixRssMb(pid: number): Promise<number> {
  let totalKB = 0;
  try {
    const text = await execText("ps", ["-o", "rss=", "-p", String(pid)]);
    totalKB += text.split(/\s+/).map(Number).filter((value) => Number.isFinite(value)).reduce((sum, value) => sum + value, 0);
  } catch {
    return 0;
  }

  let processes: Array<{ pid: number; ppid: number }> = [];
  try {
    const text = await execText("ps", ["-o", "pid=,ppid="]);
    processes = text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((values) => values.length >= 2)
      .map((values) => ({ pid: Number(values[0]), ppid: Number(values[1]) }))
      .filter((process) => Number.isFinite(process.pid) && Number.isFinite(process.ppid));
  } catch {
    return totalKB / 1024;
  }

  const included = new Set<number>([pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const process of processes) {
      if (included.has(process.ppid) && !included.has(process.pid)) {
        included.add(process.pid);
        changed = true;
      }
    }
  }

  for (const process of processes) {
    if (!included.has(process.pid) || process.pid === pid) continue;
    try {
      const text = await execText("ps", ["-o", "rss=", "-p", String(process.pid)]);
      totalKB += text.split(/\s+/).map(Number).filter((value) => Number.isFinite(value)).reduce((sum, value) => sum + value, 0);
    } catch {
      // Process exited while measuring.
    }
  }
  return totalKB / 1024;
}

export async function measureProcessTreeRssMB(pid: number): Promise<number> {
  const mb = process.platform === "win32" ? await windowsRssMb(pid) : await unixRssMb(pid);
  return Math.round(mb * 100) / 100;
}
