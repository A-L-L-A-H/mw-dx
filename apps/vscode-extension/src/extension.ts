import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface TaskOsTreeNode {
  id: string;
  label: string;
  status: string;
  waveId?: string;
  children: TaskOsTreeNode[];
}

export interface ExtensionBoardItem {
  id: string;
  title: string;
  status: string;
  updatedAt: string;
}

export interface ExtensionHostApi {
  registerTreeProvider(viewId: string, provider: { getChildren(): Promise<unknown[]> }): void;
  registerCommand(commandId: string, handler: () => Promise<unknown>): void;
}

export type ExtensionFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ExtensionConfig {
  workspaceRoot: string;
  mwDockUrl: string;
  rocksoulCoreUrl: string;
  fetchImpl?: ExtensionFetch;
}

interface RawWaveFile {
  wave_id?: string;
  title?: string;
  tasks?: Array<{ code?: string; title?: string; lifecycle?: { status?: string } }>;
}

export class TaskOsTreeProvider {
  constructor(private readonly workspaceRoot: string) {}

  async getChildren(): Promise<TaskOsTreeNode[]> {
    const planDir = join(this.workspaceRoot, ".plan");
    let entries;
    try {
      entries = await readdir(planDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const plans: TaskOsTreeNode[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const waves = await this.readWaves(join(planDir, entry.name, "waves"));
      if (waves.length > 0) {
        plans.push({ id: entry.name, label: entry.name, status: "active", children: waves });
      }
    }
    return plans;
  }

  private async readWaves(wavesDir: string): Promise<TaskOsTreeNode[]> {
    let files;
    try {
      files = await readdir(wavesDir);
    } catch {
      return [];
    }
    const nodes: TaskOsTreeNode[] = [];
    for (const file of files.filter((f) => f.endsWith(".json")).sort()) {
      const parsed = await this.readWaveFile(join(wavesDir, file));
      if (parsed) nodes.push(parsed);
    }
    return nodes;
  }

  private async readWaveFile(filePath: string): Promise<TaskOsTreeNode | null> {
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8")) as RawWaveFile;
      const waveId = raw.wave_id ?? filePath;
      const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
      const children: TaskOsTreeNode[] = tasks.map((task, idx) => ({
        id: `${waveId}/${task.code ?? idx}`,
        label: `${task.code ?? "TASK"}: ${task.title ?? "Untitled"}`,
        status: task.lifecycle?.status ?? "todo",
        waveId,
        children: [],
      }));
      return { id: waveId, label: raw.title ?? waveId, status: "wave", waveId, children };
    } catch {
      return null;
    }
  }
}

function isExtensionBoardItem(item: unknown): item is ExtensionBoardItem {
  if (typeof item !== "object" || item === null) return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    typeof rec.title === "string" &&
    typeof rec.status === "string" &&
    typeof rec.updatedAt === "string"
  );
}

function extractFeedItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (typeof payload === "object" && payload !== null) {
    const items = (payload as { items?: unknown }).items;
    if (Array.isArray(items)) return items;
  }
  return [];
}

export class BoardFeedProvider {
  private readonly fetchImpl: ExtensionFetch;

  constructor(private readonly mwDockUrl: string, fetchImpl: ExtensionFetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async getChildren(): Promise<ExtensionBoardItem[]> {
    const response = await this.fetchImpl(`${this.mwDockUrl}/api/v1/board/feed`, {
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return [];
    const payload: unknown = await response.json();
    return extractFeedItems(payload).filter(isExtensionBoardItem);
  }
}

export function activate(host: ExtensionHostApi, config: ExtensionConfig): {
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
} {
  const taskosTree = new TaskOsTreeProvider(config.workspaceRoot);
  const boardFeed = new BoardFeedProvider(config.mwDockUrl, config.fetchImpl ?? fetch);
  host.registerTreeProvider("moonwitness.taskosTree", taskosTree);
  host.registerTreeProvider("moonwitness.boardFeed", boardFeed);
  host.registerCommand("moonwitness.refreshTaskosTree", () => taskosTree.getChildren());
  host.registerCommand("moonwitness.refreshBoardFeed", () => boardFeed.getChildren());
  return { taskosTree, boardFeed };
}

export function deactivate(): void {
  // No persistent handles to release in HTTP-only mode.
}
