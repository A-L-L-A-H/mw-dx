/**
 * git-ui: typed TypeScript facade for the Tauri/libgit2 Git command boundary.
 *
 * The package deliberately has no runtime dependency on `@tauri-apps/api`. The
 * host injects an `Invoke` function (normally `invoke` from
 * `@tauri-apps/api/core`) into `createGitClient`, keeping the module testable
 * from Bun and from plain Node without a Tauri runtime. All repository work
 * stays behind the Rust command boundary (`apps/desktop/src-tauri/src/git.rs`).
 */

export type GitFileStatus =
  | "untracked"
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "conflicted"
  | "ignored"
  | "typechange"
  | "unknown";

export type GitChangeType =
  | "untracked"
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "copied"
  | "conflicted"
  | "typechange";

export const GIT_CHANGE_TYPES: readonly GitChangeType[] = [
  "untracked",
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "conflicted",
  "typechange",
] as const;

/** One porcelain-style change entry, mirroring `GitChange::to_json` in Rust. */
export type GitChange = {
  path: string;
  /** Git porcelain two-column code, e.g. `" M"`, `"M "`, `"??"`, `"UU"`. */
  status_code: string;
  /** Aliased copy of `status_code` for consumers using the Rust field name. */
  StatusCode: string;
  status: GitChangeType;
  staged: boolean;
  oldPath?: string;
};

export type GitRepositoryStatus = {
  repositoryPath: string;
  branch: string;
  ahead: number;
  behind: number;
  changes: GitChange[];
  staged: GitChange[];
  unstaged: GitChange[];
  untracked: GitChange[];
  clean: boolean;
};

export type GitDiffHunk = {
  header?: string;
  oldStart: number;
  newStart: number;
  oldLines: number;
  newLines: number;
  lines: string[];
};

export type GitDiffFile = {
  path: string;
  oldPath?: string;
  status: GitChangeType;
  staged: boolean;
  hunks: GitDiffHunk[];
  patch: string;
  isBinary: boolean;
};

export type GitDiff = {
  repositoryPath: string;
  staged: boolean;
  files: GitDiffFile[];
  patch: string;
};

export type GitCommitResult = {
  oid: string;
  id: string;
  message: string;
  summary?: string;
  author?: string;
};

export type GitPushResult = {
  remote: string;
  refspec?: string;
  updated: boolean;
  message?: string;
};

export type GitOperationResult = {
  ok: boolean;
  repositoryPath: string;
  paths: string[];
  message?: string;
};

export type GitErrorCode =
  | "INVALID_ARGUMENT"
  | "REPOSITORY_NOT_FOUND"
  | "NOT_A_REPOSITORY"
  | "NO_HEAD"
  | "NO_COMMIT_MESSAGE"
  | "NOTHING_TO_COMMIT"
  | "PATH_NOT_FOUND"
  | "CONFLICT"
  | "AUTHENTICATION_FAILED"
  | "REMOTE_FAILED"
  | "IO"
  | "INTERNAL"
  | "UNKNOWN";

export const GIT_ERROR_CODES: readonly GitErrorCode[] = [
  "INVALID_ARGUMENT",
  "REPOSITORY_NOT_FOUND",
  "NOT_A_REPOSITORY",
  "NO_HEAD",
  "NO_COMMIT_MESSAGE",
  "NOTHING_TO_COMMIT",
  "PATH_NOT_FOUND",
  "CONFLICT",
  "AUTHENTICATION_FAILED",
  "REMOTE_FAILED",
  "IO",
  "INTERNAL",
  "UNKNOWN",
] as const;

export type GitError = {
  code: GitErrorCode;
  message: string;
  details?: string;
};

export type GitCommandName =
  | "git:status"
  | "git:diff"
  | "git:stage"
  | "git:unstage"
  | "git:commit"
  | "git:push";

export const GIT_COMMANDS: readonly GitCommandName[] = [
  "git:status",
  "git:diff",
  "git:stage",
  "git:unstage",
  "git:commit",
  "git:push",
] as const;

export const GIT_PROTOCOL_VERSION = "1.0.0" as const;

export type GitInvoke = <T>(command: GitCommandName, args?: Record<string, unknown>) => Promise<T>;

export type GitDiffOptions = {
  repositoryPath: string;
  staged?: boolean;
  paths?: readonly string[];
  path?: string;
};

export type GitStageOptions = {
  repositoryPath: string;
  paths: readonly string[];
};

export type GitCommitOptions = {
  repositoryPath: string;
  message: string;
  authorName?: string;
  authorEmail?: string;
};

export type GitPushOptions = {
  repositoryPath: string;
  remote?: string;
  branch?: string;
  refspec?: string;
  force?: boolean;
};

export type GitClient = {
  readonly invoke: GitInvoke;
  status(repositoryPath: string): Promise<GitRepositoryStatus>;
  diff(options: GitDiffOptions): Promise<GitDiff>;
  stage(options: GitStageOptions | string, morePaths?: readonly string[]): Promise<GitOperationResult>;
  unstage(options: GitStageOptions | string, morePaths?: readonly string[]): Promise<GitOperationResult>;
  commit(options: GitCommitOptions): Promise<GitCommitResult>;
  push(options: GitPushOptions): Promise<GitPushResult>;
};

export class GitInvokeError extends Error {
  readonly code: GitErrorCode;
  readonly details?: string;
  readonly command?: GitCommandName;

  constructor(error: GitError, command?: GitCommandName) {
    super(error.message || "Git command failed");
    this.name = "GitInvokeError";
    this.code = normalizeErrorCode(error.code);
    this.details = error.details;
    this.command = command;
  }

  toJSON(): GitError {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeErrorCode(code: unknown): GitErrorCode {
  if (typeof code === "string") {
    const upper = code.trim().toUpperCase();
    if ((GIT_ERROR_CODES as readonly string[]).includes(upper)) {
      return upper as GitErrorCode;
    }
  }
  return "UNKNOWN";
}

function normalizeGitError(value: unknown): GitError {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{")) {
      try {
        return normalizeGitError(JSON.parse(trimmed));
      } catch {
        // Fall through to a plain string error.
      }
    }
  }
  if (isRecord(value) && typeof value.message === "string") {
    const details = typeof value.details === "string" && value.details.length > 0 ? value.details : undefined;
    return {
      code: normalizeErrorCode(value.code),
      message: value.message,
      ...(details ? { details } : {}),
    };
  }
  if (value instanceof GitInvokeError) {
    return {
      code: value.code,
      message: value.message,
      ...(value.details ? { details: value.details } : {}),
    };
  }
  if (value instanceof Error) {
    const error = value as Error & { code?: unknown; details?: unknown };
    return {
      code: normalizeErrorCode(error.code),
      message: value.message,
      ...(typeof error.details === "string" && error.details.length > 0 ? { details: error.details } : {}),
    };
  }
  return { code: "UNKNOWN", message: typeof value === "string" && value.length > 0 ? value : "Git command failed" };
}

function mustBeNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: `${field} must be a non-empty string` });
  }
  return value;
}

function normalizePathList(value: unknown, field: string): string[] {
  const paths = typeof value === "string" ? [value] : value;
  if (!Array.isArray(paths)) {
    throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: `${field} must be a string or an array of strings` });
  }
  const normalized = paths.map((path, index) => {
    const normalizedPath = mustBeNonEmptyString(path, `${field}[${index}]`);
    if (normalizedPath.includes("\0")) {
      throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: `${field}[${index}] must not contain NUL` });
    }
    const slashNormalized = normalizedPath.replace(/\\/g, "/");
    if (
      slashNormalized.startsWith("/")
      || /^[A-Za-z]:/.test(slashNormalized)
      || slashNormalized.split("/").includes("..")
    ) {
      throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: `${field}[${index}] must be repository-relative` });
    }
    return slashNormalized;
  });
  if (normalized.length === 0) {
    throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: `${field} must not be empty` });
  }
  return normalized;
}

function normalizeChangeType(raw: string, rawCode: unknown): GitChangeType {
  const rawUpper = raw.trim().toUpperCase();
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
  const conflictCodes = ["DD", "AU", "UD", "UA", "DU", "AA", "UU"];
  if (rawUpper.includes("CONFLICT") || code.includes("UU") || code.startsWith("U") || conflictCodes.includes(code)) return "conflicted";
  if (rawUpper.includes("UNTRACK") || rawUpper === "??" || code === "??") return "untracked";
  if (rawUpper.includes("ADD") || rawUpper === "A" || code.startsWith("A")) return "added";
  if (rawUpper.includes("DELETE") || rawUpper === "D" || code.startsWith("D")) return "deleted";
  if (rawUpper.includes("RENAME") || rawUpper === "R" || code.startsWith("R")) return "renamed";
  if (rawUpper.includes("COPY") || rawUpper === "C" || code.startsWith("C")) return "copied";
  if (rawUpper.includes("TYPE") || rawUpper === "T" || code.startsWith("T")) return "typechange";
  return "modified";
}

/** Mirrors `GitChangeType::status_code` in `apps/desktop/src-tauri/src/git.rs`. */
function toStatusCode(status: GitChangeType, staged: boolean): string {
  switch (status) {
    case "untracked":
      return "??";
    case "added":
      return "A ";
    case "modified":
      return staged ? "M " : " M";
    case "deleted":
      return staged ? "D " : " D";
    case "renamed":
      return staged ? "R " : " R";
    case "copied":
      return staged ? "C " : " C";
    case "conflicted":
      return "UU";
    case "typechange":
      return staged ? "T " : " T";
    default:
      return staged ? "M " : " M";
  }
}

function isStagedCode(code: string): boolean {
  const trimmed = code.trim();
  if (
    trimmed.length === 0
    || trimmed === "??"
    || ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(trimmed)
  ) {
    return false;
  }
  return !code.startsWith(" ");
}

function normalizeChange(input: unknown): GitChange {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git change payload" });
  }
  const rawStatus = typeof input.status === "string"
    ? input.status
    : typeof input.status_code === "string"
      ? input.status_code
      : typeof input.StatusCode === "string"
        ? input.StatusCode
        : "";
  const rawCode = typeof input.status_code === "string"
    ? input.status_code
    : typeof input.StatusCode === "string"
      ? input.StatusCode
      : "";
  const status = normalizeChangeType(rawStatus, rawCode);
  const staged = typeof input.staged === "boolean"
    ? input.staged
    : rawCode.length > 0
      ? isStagedCode(rawCode)
      : false;
  const path = mustBeNonEmptyString(input.path ?? input.file ?? input.newPath, "change.path");
  const oldPath = typeof input.oldPath === "string" && input.oldPath.length > 0 ? input.oldPath : undefined;
  const statusCode = rawCode.length > 0 ? rawCode : toStatusCode(status, staged);
  return {
    path,
    status_code: statusCode,
    StatusCode: statusCode,
    status,
    staged,
    ...(oldPath ? { oldPath } : {}),
  };
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function normalizeStatus(input: unknown, repositoryPath: string): GitRepositoryStatus {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git status payload" });
  }
  const hasStatusShape = typeof input.branch === "string"
    || typeof input.clean === "boolean"
    || Array.isArray(input.changes)
    || Array.isArray(input.staged)
    || Array.isArray(input.unstaged)
    || Array.isArray(input.untracked);
  if (!hasStatusShape) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git status payload" });
  }
  const normalizeGroup = (value: unknown): GitChange[] => Array.isArray(value) ? value.map(normalizeChange) : [];
  const staged = normalizeGroup(input.staged);
  const unstaged = normalizeGroup(input.unstaged);
  const untracked = normalizeGroup(input.untracked);
  const changes = Array.isArray(input.changes) ? input.changes.map(normalizeChange) : [];
  const combined = changes.length > 0 ? changes : [...staged, ...unstaged, ...untracked];
  const branch = typeof input.branch === "string" && input.branch.length > 0 ? input.branch : "HEAD";
  const clean = typeof input.clean === "boolean" ? input.clean : combined.length === 0;
  return {
    repositoryPath:
      typeof input.repositoryPath === "string" && input.repositoryPath.length > 0
        ? input.repositoryPath
        : repositoryPath,
    branch,
    ahead: finiteNumber(input.ahead),
    behind: finiteNumber(input.behind),
    changes: combined,
    staged: staged.length > 0 ? staged : combined.filter((change) => change.staged && change.status !== "untracked"),
    unstaged: unstaged.length > 0 ? unstaged : combined.filter((change) => !change.staged && change.status !== "untracked"),
    untracked: untracked.length > 0 ? untracked : combined.filter((change) => change.status === "untracked"),
    clean,
  };
}

function normalizeHunk(input: unknown): GitDiffHunk {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git diff hunk payload" });
  }
  const header = typeof input.header === "string" ? input.header : undefined;
  const match = header?.match(/@@\s*-(\d+)(?:,(\d+))?\s*\+(\d+)(?:,(\d+))?\s*@@/);
  const lines = Array.isArray(input.lines) ? input.lines.map((line) => String(line)) : [];
  return {
    ...(header ? { header } : {}),
    oldStart: finiteNumber(input.oldStart ?? (match ? Number(match[1]) : 0)),
    newStart: finiteNumber(input.newStart ?? (match ? Number(match[3]) : 0)),
    oldLines: finiteNumber(input.oldLines ?? (match ? Number(match[2] ?? 1) : 0)),
    newLines: finiteNumber(input.newLines ?? (match ? Number(match[4] ?? 1) : 0)),
    lines,
  };
}

function normalizeDiff(input: unknown, options: GitDiffOptions): GitDiff {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git diff payload" });
  }
  const stagedDefault = options.staged === true;
  const files = (Array.isArray(input.files) ? input.files : []).map((entry): GitDiffFile => {
    if (!isRecord(entry)) {
      throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git diff file payload" });
    }
    const path = mustBeNonEmptyString(entry.path ?? entry.file, "diff.path");
    const oldPath = typeof entry.oldPath === "string" && entry.oldPath.length > 0 ? entry.oldPath : undefined;
    const rawStatus = typeof entry.status === "string" ? entry.status : "modified";
    return {
      path,
      ...(oldPath ? { oldPath } : {}),
      status: normalizeChangeType(rawStatus, entry.status_code),
      staged: typeof entry.staged === "boolean" ? entry.staged : stagedDefault,
      hunks: (Array.isArray(entry.hunks) ? entry.hunks : []).map(normalizeHunk),
      patch: typeof entry.patch === "string" ? entry.patch : "",
      isBinary: typeof entry.isBinary === "boolean" ? entry.isBinary : false,
    };
  });
  const patch = typeof input.patch === "string" ? input.patch : files.map((file) => file.patch).join("");
  return {
    repositoryPath:
      typeof input.repositoryPath === "string" && input.repositoryPath.length > 0
        ? input.repositoryPath
        : options.repositoryPath,
    staged: typeof input.staged === "boolean" ? input.staged : stagedDefault,
    files,
    patch,
  };
}

function normalizeCommit(input: unknown, fallbackMessage: string): GitCommitResult {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git commit payload" });
  }
  const oid = mustBeNonEmptyString(input.oid ?? input.id, "commit.oid");
  const message = typeof input.message === "string" && input.message.length > 0 ? input.message : fallbackMessage;
  return {
    oid,
    id: typeof input.id === "string" && input.id.length > 0 ? input.id : oid,
    message,
    ...(typeof input.summary === "string" ? { summary: input.summary } : {}),
    ...(typeof input.author === "string" ? { author: input.author } : {}),
  };
}

function normalizePush(input: unknown, options: GitPushOptions): GitPushResult {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git push payload" });
  }
  const remote = typeof input.remote === "string" && input.remote.length > 0
    ? input.remote
    : options.remote && options.remote.length > 0
      ? options.remote
      : "origin";
  const refspec = typeof input.refspec === "string" && input.refspec.length > 0
    ? input.refspec
    : options.refspec;
  return {
    remote,
    ...(refspec ? { refspec } : {}),
    updated: typeof input.updated === "boolean" ? input.updated : true,
    ...(typeof input.message === "string" && input.message.length > 0 ? { message: input.message } : {}),
  };
}

function normalizeOperation(input: unknown, repositoryPath: string, paths: readonly string[]): GitOperationResult {
  if (!isRecord(input)) {
    throw new GitInvokeError({ code: "INTERNAL", message: "Malformed Git operation payload" });
  }
  return {
    ok: typeof input.ok === "boolean" ? input.ok : true,
    repositoryPath: typeof input.repositoryPath === "string" && input.repositoryPath.length > 0
      ? input.repositoryPath
      : repositoryPath,
    paths: Array.isArray(input.paths) ? input.paths.map(String) : [...paths],
    ...(typeof input.message === "string" && input.message.length > 0 ? { message: input.message } : {}),
  };
}

async function invokeCommand<T>(invoke: GitInvoke, command: GitCommandName, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new GitInvokeError(normalizeGitError(error), command);
  }
}

function normalizeStageInput(options: GitStageOptions | string, morePaths?: readonly string[]): GitStageOptions {
  if (typeof options === "string") {
    return {
      repositoryPath: mustBeNonEmptyString(options, "repositoryPath"),
      paths: normalizePathList(morePaths ?? [], "paths"),
    };
  }
  if (!isRecord(options)) {
    throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: "stage options must be an object or repository path" });
  }
  const combined = morePaths ? [...normalizePathList(options.paths, "paths"), ...normalizePathList(morePaths, "paths")] : normalizePathList(options.paths, "paths");
  return {
    repositoryPath: mustBeNonEmptyString(options.repositoryPath, "repositoryPath"),
    paths: combined,
  };
}

export function createGitClient(invoke: GitInvoke): GitClient {
  if (typeof invoke !== "function") {
    throw new GitInvokeError({ code: "INVALID_ARGUMENT", message: "invoke must be a function" });
  }
  return {
    invoke,
    async status(repositoryPath) {
      const repo = mustBeNonEmptyString(repositoryPath, "repositoryPath");
      const raw = await invokeCommand<unknown>(invoke, "git:status", { repositoryPath: repo });
      return normalizeStatus(raw, repo);
    },
    async diff(options) {
      const repositoryPath = mustBeNonEmptyString(options?.repositoryPath, "repositoryPath");
      const paths = options.paths
        ? normalizePathList(options.paths, "paths")
        : options.path
          ? normalizePathList(options.path, "path")
          : [];
      const raw = await invokeCommand<unknown>(invoke, "git:diff", {
        repositoryPath,
        staged: options.staged === true,
        ...(paths.length > 0 ? { paths } : {}),
      });
      return normalizeDiff(raw, { ...options, repositoryPath });
    },
    async stage(options, morePaths) {
      const input = normalizeStageInput(options, morePaths);
      const raw = await invokeCommand<unknown>(invoke, "git:stage", { ...input });
      return normalizeOperation(raw, input.repositoryPath, input.paths);
    },
    async unstage(options, morePaths) {
      const input = normalizeStageInput(options, morePaths);
      const raw = await invokeCommand<unknown>(invoke, "git:unstage", { ...input });
      return normalizeOperation(raw, input.repositoryPath, input.paths);
    },
    async commit(options) {
      const repositoryPath = mustBeNonEmptyString(options?.repositoryPath, "repositoryPath");
      const message = mustBeNonEmptyString(options.message, "message");
      const raw = await invokeCommand<unknown>(invoke, "git:commit", {
        repositoryPath,
        message,
        ...(options.authorName ? { authorName: options.authorName } : {}),
        ...(options.authorEmail ? { authorEmail: options.authorEmail } : {}),
      });
      return normalizeCommit(raw, message);
    },
    async push(options) {
      const repositoryPath = mustBeNonEmptyString(options?.repositoryPath, "repositoryPath");
      const remote = typeof options.remote === "string" && options.remote.trim().length > 0 ? options.remote : "origin";
      const raw = await invokeCommand<unknown>(invoke, "git:push", {
        repositoryPath,
        remote,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(options.refspec ? { refspec: options.refspec } : {}),
        ...(options.force === true ? { force: true } : {}),
      });
      return normalizePush(raw, { ...options, repositoryPath, remote });
    },
  };
}

/** Test-friendly in-memory client: records commands without touching a repository. */
export function createMemoryGitClient(
  overrides: Partial<GitClient> = {},
): GitClient & { calls: Array<{ command: GitCommandName; args: Record<string, unknown> }> } {
  const calls: Array<{ command: GitCommandName; args: Record<string, unknown> }> = [];
  const memoryInvoke: GitInvoke = async <T>(
    command: GitCommandName,
    args: Record<string, unknown> = {},
  ): Promise<T> => {
    calls.push({ command, args });
    let payload: unknown;
    if (command === "git:status") {
      payload = { branch: "main", ahead: 0, behind: 0, changes: [], staged: [], unstaged: [], untracked: [], clean: true };
    } else if (command === "git:diff") {
      payload = { patch: "", files: [] };
    } else if (command === "git:stage" || command === "git:unstage") {
      payload = { ok: true, repositoryPath: String(args.repositoryPath ?? ""), paths: args.paths ?? [] };
    } else if (command === "git:commit") {
      payload = { oid: "0000000000000000000000000000000000000000", message: String(args.message ?? "") };
    } else {
      payload = { remote: String(args.remote ?? "origin"), updated: true };
    }
    return payload as T;
  };
  const client = createGitClient(memoryInvoke);
  return Object.assign(client, { calls }, overrides);
}

export default createGitClient;
