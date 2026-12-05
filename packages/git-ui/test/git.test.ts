import { describe, expect, test } from "bun:test";

import {
  GIT_COMMANDS,
  GIT_PROTOCOL_VERSION,
  GitInvokeError,
  createGitClient,
  createMemoryGitClient,
} from "../src/git";

describe("Git UI typed client", () => {
  test("exports a stable protocol and command list", () => {
    expect(GIT_PROTOCOL_VERSION).toBe("1.0.0");
    expect(GIT_COMMANDS).toEqual([
      "git:status",
      "git:diff",
      "git:stage",
      "git:unstage",
      "git:commit",
      "git:push",
    ]);
  });

  test("normalizes status payloads and groups", async () => {
    const client = createGitClient(async (command, args) => {
      expect(command).toBe("git:status");
      expect(args).toEqual({ repositoryPath: "/repo" });
      return {
        repositoryPath: "/repo",
        branch: "main",
        ahead: 2,
        behind: 1,
        changes: [
          { path: "staged.ts", status_code: "M ", status: "modified", staged: true },
          { path: "dirty.ts", StatusCode: " M", status: "modified", staged: false },
          { path: "new.md", status_code: "??", status: "untracked", staged: false },
        ],
      };
    });

    const status = await client.status("/repo");
    expect(status.clean).toBe(false);
    expect(status.branch).toBe("main");
    expect(status.ahead).toBe(2);
    expect(status.behind).toBe(1);
    expect(status.changes).toHaveLength(3);
    expect(status.staged.map((change) => change.path)).toEqual(["staged.ts"]);
    expect(status.unstaged.map((change) => change.path)).toEqual(["dirty.ts"]);
    expect(status.untracked.map((change) => change.path)).toEqual(["new.md"]);
  });

  test("requests staged and unstaged diffs with typed normalization", async () => {
    const calls: string[] = [];
    const client = createGitClient(async (command, args) => {
      calls.push(command);
      if (command === "git:diff") {
        const staged = args.staged === true;
        return {
          repositoryPath: args.repositoryPath,
          staged,
          files: [
            {
              path: "src/git.ts",
              status: "modified",
              staged,
              hunks: [{ header: "@@ -1,2 +1,3 @@", lines: ["+new", " old"] }],
              patch: "@@ -1,2 +1,3 @@\n+new\n old",
              isBinary: false,
            },
          ],
        };
      }
      throw new Error("unexpected command");
    });

    const diff = await client.diff({ repositoryPath: "/repo", staged: true, path: "src/git.ts" });
    expect(diff.staged).toBe(true);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]!.hunks[0]!.oldStart).toBe(1);
    expect(diff.files[0]!.hunks[0]!.newStart).toBe(1);
    expect(diff.files[0]!.hunks[0]!.newLines).toBe(3);
    expect(diff.patch).toContain("+new");
    expect(calls).toEqual(["git:diff"]);
  });

  test("stage and unstage overloads send repository-relative paths", async () => {
    const client = createMemoryGitClient();

    await client.stage("/repo", ["src/a.ts", "src/b.ts"]);
    await client.unstage({ repositoryPath: "/repo", paths: ["src/a.ts"] });

    expect(client.calls.map((call) => call.command)).toEqual(["git:stage", "git:unstage"]);
    expect(client.calls[0]!.args).toEqual({ repositoryPath: "/repo", paths: ["src/a.ts", "src/b.ts"] });
    expect(client.calls[1]!.args).toEqual({ repositoryPath: "/repo", paths: ["src/a.ts"] });
  });

  test("commit and push send explicit typed options", async () => {
    const client = createGitClient(async (command, args) => {
      if (command === "git:commit") {
        return { oid: "abc123", id: "abc123", message: args.message, author: "User" };
      }
      if (command === "git:push") {
        return { remote: args.remote, refspec: args.refspec, updated: true };
      }
      throw new Error("unexpected command");
    });

    const commit = await client.commit({ repositoryPath: "/repo", message: "feat: git" });
    expect(commit.oid).toBe("abc123");
    expect(commit.message).toBe("feat: git");

    const push = await client.push({ repositoryPath: "/repo", remote: "origin", branch: "main", force: true });
    expect(push.remote).toBe("origin");
    expect(push.updated).toBe(true);
  });

  test("rejects malformed client arguments and payloads", async () => {
    const client = createGitClient(async () => ({ not: "a status payload" }));
    await expect(client.status("")).rejects.toBeInstanceOf(GitInvokeError);
    await expect(client.status("/repo")).rejects.toMatchObject({ code: "INTERNAL" });

    await expect(client.stage("/repo", [])).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(client.commit({ repositoryPath: "/repo", message: "" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  test("normalizes structured invoke errors", async () => {
    const client = createGitClient(async () => {
      throw { code: "NOT_A_REPOSITORY", message: "not a repository", details: "test details" };
    });

    await expect(client.status("/repo")).rejects.toMatchObject({
      code: "NOT_A_REPOSITORY",
      message: "not a repository",
      details: "test details",
      command: "git:status",
    });
  });
});
