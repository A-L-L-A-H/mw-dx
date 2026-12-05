import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  activate,
  activateWithVscodeApi,
  BoardFeedProvider,
  deactivate,
  normalizeExtensionBaseUrl,
  type ExtensionBoardItem,
  type ExtensionConfig,
  type ExtensionFetch,
  type ExtensionHostApi,
  type VscodeApiLike,
  type VscodeActivationContext,
  TaskOsTreeProvider,
} from "../src/extension.ts";

interface Harness {
  host: ExtensionHostApi & {
    treeProviders: Map<string, { getChildren(): Promise<unknown[]> }>;
    commands: Map<string, () => Promise<unknown>>;
  };
  config: ExtensionConfig;
}

const tempDirs: string[] = [];

async function makeHarness(fetchImpl?: ExtensionFetch): Promise<Harness> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "mw-vscode-ext-"));
  tempDirs.push(workspaceRoot);
  const host: Harness["host"] = {
    treeProviders: new Map(),
    commands: new Map(),
    registerTreeProvider(viewId, provider) {
      this.treeProviders.set(viewId, provider);
    },
    registerCommand(commandId, handler) {
      this.commands.set(commandId, handler);
    },
  };
  const config: ExtensionConfig = {
    workspaceRoot,
    mwDockUrl: "http://127.0.0.1:4550",
    rocksoulCoreUrl: "http://127.0.0.1:4550",
    fetchImpl,
  };
  return { host, config };
}

function response(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 503,
    headers: { "content-type": "application/json" },
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("packaging manifest", () => {
  test("exposes a VSCE-valid entry point, commands, activation, and configuration", () => {
    const manifestPath = join(import.meta.dir, "..", "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;

    expect(manifest.name).toBe("moonwitness-vscode-antigravity-extension");
    expect(manifest.publisher).toBe("moonwitness");
    expect(manifest.main).toBe("./dist/extension.js");
    expect((manifest.engines as { vscode?: string }).vscode).toBe("^1.95.0");

    const activationEvents = manifest.activationEvents as string[];
    expect(activationEvents).toContain("onCommand:moonwitness.refreshTaskosTree");
    expect(activationEvents).toContain("onCommand:moonwitness.refreshBoardFeed");

    const contributes = manifest.contributes as {
      commands: Array<{ command: string }>;
      configuration: { properties: Record<string, unknown> };
    };
    expect(contributes.commands.map((entry) => entry.command).sort()).toEqual([
      "moonwitness.refreshBoardFeed",
      "moonwitness.refreshTaskosTree",
    ]);
    expect(contributes.configuration.properties["moonwitness.mwDockUrl"]).toBeDefined();
    expect(contributes.configuration.properties["moonwitness.rocksoulCoreUrl"]).toBeDefined();
  });
});

describe("TaskOsTreeProvider", () => {
  test("reads .plan wave JSON into a typed task tree", async () => {
    const { config } = await makeHarness();
    const planDir = join(config.workspaceRoot, ".plan", "demo", "waves");
    await mkdir(planDir, { recursive: true });
    await writeFile(
      join(planDir, "W1.json"),
      JSON.stringify({
        wave_id: "W1",
        title: "Wave 1",
        tasks: [
          { code: "T01", title: "Frontend", lifecycle: { status: "done" } },
          { code: "T02", title: "Backend" },
        ],
      }),
    );

    const tree = await new TaskOsTreeProvider(config.workspaceRoot).getChildren();
    expect(tree).toEqual([
      {
        id: "demo",
        label: "demo",
        status: "active",
        children: [
          {
            id: "W1",
            label: "Wave 1",
            status: "wave",
            waveId: "W1",
            children: [
              { id: "W1/T01", label: "T01: Frontend", status: "done", waveId: "W1", children: [] },
              { id: "W1/T02", label: "T02: Backend", status: "todo", waveId: "W1", children: [] },
            ],
          },
        ],
      },
    ]);
  });

  test("returns an empty tree when .plan is missing", async () => {
    const { config } = await makeHarness();
    expect(await new TaskOsTreeProvider(config.workspaceRoot).getChildren()).toEqual([]);
  });

  test("returns wave children for VS Code tree expansion", async () => {
    const { config } = await makeHarness();
    const provider = new TaskOsTreeProvider(config.workspaceRoot);
    const wave = {
      id: "W1",
      label: "Wave 1",
      status: "wave",
      waveId: "W1",
      children: [{ id: "W1/T1", label: "T1: Task", status: "todo", waveId: "W1", children: [] }],
    };
    expect(await provider.getChildren(wave)).toEqual(wave.children);
  });
});

describe("BoardFeedProvider", () => {
  test("requests the mw-dock feed and filters malformed items", async () => {
    const requested: string[] = [];
    const fetchImpl: ExtensionFetch = async (input) => {
      requested.push(String(input));
      return response({
        items: [
          { id: "a", title: "A", status: "open", updatedAt: "2026-01-01T00:00:00Z" },
          { id: 42, title: "Bad" },
        ],
      });
    };
    const feed = new BoardFeedProvider("http://127.0.0.1:4550/", fetchImpl);

    const items: ExtensionBoardItem[] = await feed.getChildren();
    expect(requested).toEqual(["http://127.0.0.1:4550/api/v1/board/feed"]);
    expect(items).toEqual([{ id: "a", title: "A", status: "open", updatedAt: "2026-01-01T00:00:00Z" }]);
  });

  test("returns no items on a failed HTTP response", async () => {
    const feed = new BoardFeedProvider("http://127.0.0.1:4550", async () => response({ items: [] }, false));
    expect(await feed.getChildren()).toEqual([]);
  });

  test("returns no items when fetch throws and rejects non-HTTP configuration", async () => {
    const feed = new BoardFeedProvider("http://127.0.0.1:4550", async () => {
      throw new Error("offline");
    });
    expect(await feed.getChildren()).toEqual([]);
    expect(normalizeExtensionBaseUrl("not-a-url")).toBe("http://127.0.0.1:4550");
  });
});

describe("activate/deactivate", () => {
  test("registers both views, both refresh commands, and returns typed providers", async () => {
    const { host, config } = await makeHarness(async () => response([]));
    const api = activate(host, config);

    expect([...host.treeProviders.keys()]).toEqual(["moonwitness.taskosTree", "moonwitness.boardFeed"]);
    expect([...host.commands.keys()]).toEqual([
      "moonwitness.refreshTaskosTree",
      "moonwitness.refreshBoardFeed",
    ]);
    expect(host.treeProviders.get("moonwitness.taskosTree")).toBe(api.taskosTree);
    expect(host.treeProviders.get("moonwitness.boardFeed")).toBe(api.boardFeed);
    expect(await api.taskosTree.getChildren()).toEqual([]);
    expect(await api.boardFeed.getChildren()).toEqual([]);
    expect(deactivate()).toBeUndefined();
  });

  test("adapts a VS Code API context and registers subscriptions", () => {
    const subscriptions: Array<{ dispose(): unknown }> = [];
    const context: VscodeActivationContext = {
      subscriptions: {
        push(...items) {
          subscriptions.push(...items);
          return subscriptions.length;
        },
      },
    };
    const values = new Map<string, string>([
      ["mwDockUrl", "http://127.0.0.1:4550"],
      ["rocksoulCoreUrl", "http://127.0.0.1:4550"],
    ]);
    const vscode: VscodeApiLike = {
      workspace: {
        workspaceFolders: [{ uri: { fsPath: "/tmp/workspace" } }],
        getConfiguration() {
          return {
            get<T>(key: string, defaultValue: T): T {
              return (values.get(key) as T | undefined) ?? defaultValue;
            },
          };
        },
      },
      window: {
        registerTreeDataProvider(_viewId, provider) {
          expect(provider.getTreeItem).toBeFunction();
          return { dispose() {} };
        },
      },
      commands: {
        registerCommand(_commandId, _handler) {
          return { dispose() {} };
        },
      },
      TreeItem: class {
        label: string;
        description?: string;
        tooltip?: string;
        constructor(label: string) {
          this.label = label;
        }
      },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    };

    const api = activateWithVscodeApi(context, vscode);
    expect(api.taskosTree).toBeDefined();
    expect(api.boardFeed).toBeDefined();
    expect(subscriptions).toHaveLength(4);
  });
});
