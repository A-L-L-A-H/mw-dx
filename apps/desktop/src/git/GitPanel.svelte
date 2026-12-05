<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { createGitClient, GitInvokeError, type GitChange, type GitDiffFile } from "../../../../packages/git-ui/src/git.ts";

  type GitStatus = "idle" | "loading" | "ok" | "error";

  interface GitState {
    repositoryPath: string;
    branch: string;
    ahead: number;
    behind: number;
    clean: boolean;
    files: GitChange[];
    staged: GitChange[];
  }

  interface DiffSection {
    label: string;
    files: GitDiffFile[];
  }

  let repositoryPath = "";
  let status: GitStatus = "idle";
  let state: GitState | null = null;
  let message = "";
  let commitError = "";
  let pushError = "";
  let operationError = "";
  let diffError = "";
  let selectedPath = "";
  let diffSections: DiffSection[] = [];
  let diffLoading = false;
  let busy = false;

  const git = createGitClient(invoke);

  function formatError(error: unknown): string {
    if (error instanceof GitInvokeError) {
      return `${error.code}: ${error.message}`;
    }
    if (error instanceof Error) return error.message;
    if (typeof error === "string") {
      try {
        const parsed = JSON.parse(error);
        if (parsed && typeof parsed.message === "string") {
          return `${parsed.code ?? "UNKNOWN"}: ${parsed.message}`;
        }
      } catch {
        // Plain Tauri string errors remain readable.
      }
      return error;
    }
    return "Unknown Git error";
  }

  async function loadStatus() {
    const repo = repositoryPath.trim();
    if (!repo) {
      status = "idle";
      state = null;
      operationError = "Enter an absolute repository path";
      return;
    }

    status = "loading";
    operationError = "";
    try {
      const payload = await git.status(repo);
      state = {
        repositoryPath: payload.repositoryPath,
        branch: payload.branch,
        ahead: payload.ahead,
        behind: payload.behind,
        clean: payload.clean,
        files: payload.changes,
        staged: payload.staged,
      };
      status = "ok";
    } catch (error) {
      status = "error";
      state = null;
      operationError = formatError(error);
    }
  }

  async function showDiff(file: GitChange) {
    const repo = repositoryPath.trim();
    if (!repo || busy) return;
    selectedPath = file.path;
    diffSections = [];
    diffError = "";
    diffLoading = true;
    try {
      const [unstaged, staged] = await Promise.all([
        git.diff({ repositoryPath: repo, path: file.path }),
        git.diff({ repositoryPath: repo, path: file.path, staged: true }),
      ]);
      diffSections = [
        { label: "Unstaged", files: unstaged.files },
        { label: "Staged", files: staged.files },
      ];
    } catch (error) {
      diffError = formatError(error);
    } finally {
      diffLoading = false;
    }
  }

  async function toggleStage(file: GitChange) {
    if (!state || !repositoryPath.trim() || busy) return;
    operationError = "";
    busy = true;
    try {
      if (file.staged) {
        await git.unstage({ repositoryPath: repositoryPath.trim(), paths: [file.path] });
      } else {
        await git.stage({ repositoryPath: repositoryPath.trim(), paths: [file.path] });
      }
      await loadStatus();
    } catch (error) {
      operationError = formatError(error);
    } finally {
      busy = false;
    }
  }

  async function commit() {
    const repo = repositoryPath.trim();
    const text = message.trim();
    if (!repo) {
      commitError = "Enter an absolute repository path";
      return;
    }
    if (!text) {
      commitError = "Enter a commit message";
      return;
    }
    commitError = "";
    if (busy) return;
    busy = true;
    try {
      await git.commit({ repositoryPath: repo, message: text });
      message = "";
      await loadStatus();
    } catch (error) {
      commitError = formatError(error);
    } finally {
      busy = false;
    }
  }

  async function push() {
    const repo = repositoryPath.trim();
    if (!repo) {
      pushError = "Enter an absolute repository path";
      return;
    }
    pushError = "";
    if (busy) return;
    busy = true;
    try {
      await git.push({ repositoryPath: repo, remote: "origin" });
      await loadStatus();
    } catch (error) {
      pushError = formatError(error);
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void loadStatus();
  });
</script>

<section aria-label="Git panel">
  <header class="git-header">
    <h2>Git</h2>
    <div class="path-row">
      <label for="git-repository-path">Repository</label>
      <input
        id="git-repository-path"
        type="text"
        bind:value={repositoryPath}
        placeholder="/absolute/path/to/repo"
        aria-label="Repository path"
      />
      <button type="button" onclick={loadStatus} disabled={status === "loading" || !repositoryPath.trim()}>
        Status
      </button>
    </div>
  </header>

  {#if status === "loading"}
    <p class="hint">Loading status…</p>
  {:else if status === "error" && state === null}
    <p class="error">{operationError}</p>
  {:else if state}
    <div class="branch-row">
      <strong>Branch:</strong> {state.branch}
      {#if state.ahead > 0}<span class="ahead">↑{state.ahead}</span>{/if}
      {#if state.behind > 0}<span class="behind">↓{state.behind}</span>{/if}
      {#if state.clean}<span class="clean">clean</span>{:else}<span class="dirty">changes</span>{/if}
    </div>

    <ul class="file-list" aria-label="Repository changes">
      {#each state.files as file}
        <li class="file-row">
          <span class="badge" aria-label={`Status ${file.status}`}>{file.status_code}</span>
          <span class="path" title={file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path}>{file.path}</span>
          <button
            type="button"
            aria-label={file.staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
            onclick={() => toggleStage(file)}
          >
            {file.staged ? "Unstage" : "Stage"}
          </button>
          <button
            type="button"
            aria-label={`Show diff for ${file.path}`}
            onclick={() => showDiff(file)}
          >
            Diff
          </button>
        </li>
      {:else}
        <li class="empty">No changes</li>
      {/each}
    </ul>

    {#if operationError}<p class="error" role="alert">{operationError}</p>{/if}

    {#if diffLoading || diffSections.length > 0 || diffError}
      <div class="diff-section">
        <h4>Diff for {selectedPath}</h4>
        {#if diffLoading}
          <p class="hint">Loading diff…</p>
        {:else if diffError}
          <p class="error">{diffError}</p>
        {:else}
          {#each diffSections as section}
            {#if section.files.length > 0}
              <div class="diff-block">
                <h5>{section.label}</h5>
                {#each section.files as diffFile}
                  <pre class="diff-patch"><code>{diffFile.patch}</code></pre>
                {/each}
              </div>
            {/if}
          {/each}
        {/if}
      </div>
    {/if}

    <div class="commit">
      <label for="git-commit-message">Commit message</label>
      <textarea id="git-commit-message" bind:value={message} placeholder="feat: describe change"></textarea>
      {#if commitError}<p class="error" role="alert">{commitError}</p>{/if}
      <div class="actions">
  <button type="button" onclick={commit} disabled={busy || !message.trim() || !repositoryPath.trim() || status === "loading"}>Commit</button>
        <button type="button" onclick={push} disabled={busy || !repositoryPath.trim() || status === "loading"}>Push origin</button>
      </div>
      {#if pushError}<p class="error" role="alert">{pushError}</p>{/if}
    </div>
  {/if}
</section>

<style>
  .git-header { display: flex; flex-direction: column; gap: 0.5rem; margin-bottom: 1rem; }
  .git-header h2 { margin: 0; font-size: 1rem; letter-spacing: 0.05em; }
  .path-row { display: flex; gap: 0.5rem; align-items: center; }
  .path-row label { font-size: 0.78rem; }
  .path-row input { flex: 1; min-width: 0; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .branch-row { display: flex; gap: 0.5rem; align-items: baseline; margin-bottom: 0.75rem; font-size: 0.85rem; }
  .badge { min-width: 2rem; text-align: center; font-size: 0.7rem; padding: 0.1rem 0.35rem; border-radius: 0.25rem; background: #1a1a2e; }
  .ahead { color: #4ade80; }
  .behind { color: #f87171; }
  .clean { color: #a5b4fc; }
  .dirty { color: #fbbf24; }
  .file-list { list-style: none; padding: 0; margin: 0 0 1rem 0; border: 1px solid #0f3460; border-radius: 0.4rem; }
  .file-row { display: flex; gap: 0.5rem; align-items: center; padding: 0.5rem 0.75rem; border-bottom: 1px solid #0f3460; font-size: 0.85rem; }
  .file-row:last-child { border-bottom: none; }
  .empty { padding: 0.75rem; color: #888; font-size: 0.85rem; }
  .path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; }
  .commit { display: flex; flex-direction: column; gap: 0.5rem; border-top: 1px solid #0f3460; padding-top: 1rem; }
  .commit textarea { width: 100%; min-height: 80px; box-sizing: border-box; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .actions { display: flex; gap: 0.5rem; }
  button { border: 1px solid #0f3460; border-radius: 0.35rem; background: #1a1a2e; color: #eaeaea; padding: 0.35rem 0.65rem; cursor: pointer; font-size: 0.85rem; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .error { color: #f87171; font-size: 0.8rem; margin: 0.5rem 0; }
  .hint { color: #888; font-size: 0.85rem; }
</style>
