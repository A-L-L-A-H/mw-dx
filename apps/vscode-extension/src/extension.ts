import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, extname, join } from "node:path";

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
  registerTreeProvider(viewId: string, provider: { getChildren(element?: unknown): Promise<unknown[]> }): void;
  registerCommand(commandId: string, handler: () => Promise<unknown>): void;
}

export type ExtensionFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ExtensionConfig {
  workspaceRoot: string;
  mwDockUrl: string;
  rocksoulCoreUrl: string;
  fetchImpl?: ExtensionFetch;
}

export interface VscodeDisposable {
  dispose(): unknown;
}

export interface VscodeActivationContext {
  subscriptions: {
    push(...disposables: VscodeDisposable[]): unknown;
  };
}

export interface VscodeApiLike {
  workspace: {
    workspaceFolders?: Array<{ uri: { fsPath: string } }>;
    getConfiguration(section: string): {
      get<T>(key: string, defaultValue: T): T;
    };
  };
  window: {
    registerTreeDataProvider(viewId: string, provider: {
      getChildren(element?: unknown): Promise<unknown[]>;
      getTreeItem(element: unknown): unknown;
    }): VscodeDisposable;
  };
  commands: {
    registerCommand(commandId: string, handler: () => Promise<unknown>): VscodeDisposable;
  };
  TreeItem: new (label: string, collapsibleState?: number) => {
    label: string;
    description?: string;
    tooltip?: string;
  };
  TreeItemCollapsibleState: {
    None: number;
    Collapsed: number;
  };
}

interface RawWaveFile {
  wave_id?: string;
  title?: string;
  tasks?: Array<{ code?: string; title?: string; lifecycle?: { status?: string } }>;
}

export class TaskOsTreeProvider {
  constructor(private readonly workspaceRoot: string) {}

  async getChildren(element?: TaskOsTreeNode): Promise<TaskOsTreeNode[]> {
    if (element) return element.children;

    const planDir = join(this.workspaceRoot, ".plan");
    let entries;
    try {
      entries = await readdir(planDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const plans: TaskOsTreeNode[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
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
      const waveId = raw.wave_id ?? basename(filePath, extname(filePath));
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

export function normalizeExtensionBaseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "http://127.0.0.1:4550";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "http://127.0.0.1:4550";
    if (url.username || url.password) return "http://127.0.0.1:4550";
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.search = "";
    url.hash = "";
    const normalized = url.toString().replace(/\/+$/, "");
    return normalized || "http://127.0.0.1:4550";
  } catch {
    return "http://127.0.0.1:4550";
  }
}

export class BoardFeedProvider {
  private readonly fetchImpl: ExtensionFetch;
  private readonly mwDockUrl: string;

  constructor(mwDockUrl: string, fetchImpl: ExtensionFetch = fetch) {
    this.mwDockUrl = normalizeExtensionBaseUrl(mwDockUrl);
    this.fetchImpl = fetchImpl;
  }

  async getChildren(): Promise<ExtensionBoardItem[]> {
    try {
      const response = await this.fetchImpl(`${this.mwDockUrl}/api/v1/board/feed`, {
        method: "GET",
        headers: { accept: "application/json" },
      });
      if (!response.ok) return [];
      const payload: unknown = await response.json();
      return extractFeedItems(payload).filter(isExtensionBoardItem);
    } catch {
      return [];
    }
  }
}

export function activate(host: ExtensionHostApi, config: ExtensionConfig): {
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
};
export function activate(context: VscodeActivationContext): Promise<{
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
}>;
export function activate(
  hostOrContext: ExtensionHostApi | VscodeActivationContext,
  config?: ExtensionConfig,
): {
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
} | Promise<{
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
}> {
  if (config && isExtensionHostApi(hostOrContext)) {
    return activateHost(hostOrContext, config);
  }
  return activateVscodeContext(hostOrContext as VscodeActivationContext);
}

function isExtensionHostApi(value: unknown): value is ExtensionHostApi {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.registerTreeProvider === "function" && typeof rec.registerCommand === "function";
}

function activateHost(host: ExtensionHostApi, config: ExtensionConfig): {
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

export function activateWithVscodeApi(
  context: VscodeActivationContext,
  vscode: VscodeApiLike,
): {
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
} {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const configuration = vscode.workspace.getConfiguration("moonwitness");
  const host: ExtensionHostApi = {
    registerTreeProvider(viewId, provider) {
      const disposable = vscode.window.registerTreeDataProvider(viewId, {
        async getChildren(element?: unknown) {
          return provider.getChildren(element);
        },
        getTreeItem(element: unknown) {
          const rec = typeof element === "object" && element !== null
            ? element as Record<string, unknown>
            : {};
          const label = typeof rec.label === "string"
            ? rec.label
            : typeof rec.title === "string"
              ? rec.title
              : String(rec.id ?? "MoonWitness");
          const hasChildren = Array.isArray(rec.children) && rec.children.length > 0;
          const item = new vscode.TreeItem(
            label,
            hasChildren
              ? vscode.TreeItemCollapsibleState.Collapsed
              : vscode.TreeItemCollapsibleState.None,
          );
          if (typeof rec.status === "string") item.description = rec.status;
          if (typeof rec.id === "string") {
            item.tooltip = typeof rec.status === "string"
              ? `${rec.id} — ${rec.status}`
              : String(rec.id);
          }
          return item;
        },
      });
      context.subscriptions.push(disposable);
    },
    registerCommand(commandId, handler) {
      const disposable = vscode.commands.registerCommand(commandId, () => handler());
      context.subscriptions.push(disposable);
    },
  };
  return activateHost(host, {
    workspaceRoot,
    mwDockUrl: configuration.get("mwDockUrl", "http://127.0.0.1:4550"),
    rocksoulCoreUrl: configuration.get("rocksoulCoreUrl", "http://127.0.0.1:4550"),
  });
}

async function activateVscodeContext(context: VscodeActivationContext): Promise<{
  taskosTree: TaskOsTreeProvider;
  boardFeed: BoardFeedProvider;
}> {
  const requireFromExtension = createRequire(import.meta.url);
  const vscode = requireFromExtension("vscode") as VscodeApiLike;
  return activateWithVscodeApi(context, vscode);
}

export function deactivate(): void {
  // No persistent handles to release in HTTP-only mode.
}
