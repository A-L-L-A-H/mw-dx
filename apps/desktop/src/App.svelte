<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";

  type DesktopMode = "baseline" | "daemon";

  let mode: DesktopMode = "baseline";
  let terminalOpen = false;
  const editorContent = "// mw-dx editor (CodeMirror 6 will mount here)";

  onMount(async () => {
    try {
      const features = await invoke<string[]>("tauri:features");
      mode = features.includes("daemon-enhanced") ? "daemon" : "baseline";
    } catch {
      mode = "baseline";
    }
  });

  function toggleTerminal() {
    terminalOpen = !terminalOpen;
  }
</script>

<header class="bar">
  <strong>mw-dx</strong>
  <span class="badge" aria-label="Desktop mode">{mode}</span>
  <button type="button" aria-expanded={terminalOpen} onclick={toggleTerminal}>Terminal</button>
</header>

<main class="grid">
  <section class="editor-pane" aria-label="Editor">
    <div class="editor-placeholder">{editorContent}</div>
  </section>
  <aside class="side-panel" aria-label="Side panel">
    <div class="placeholder">Side panel (future: git, search, agent, visualizers)</div>
  </aside>
</main>

{#if terminalOpen}
  <footer class="terminal-drawer" aria-label="Terminal">
    <div class="terminal-placeholder">xterm.js will mount here</div>
  </footer>
{/if}

<style>
  .bar {
    height: 48px;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 1rem;
    background: #16213e;
    border-bottom: 1px solid #0f3460;
  }

  .badge {
    font-size: 0.7rem;
    padding: 0.1rem 0.4rem;
    border-radius: 0.3rem;
    background: #e94560;
    color: white;
  }

  button {
    margin-left: auto;
    border: 1px solid #0f3460;
    border-radius: 0.35rem;
    background: #1a1a2e;
    color: #eaeaea;
    padding: 0.35rem 0.65rem;
    cursor: pointer;
  }

  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 280px;
    height: calc(100vh - 48px);
    overflow: hidden;
  }

  .editor-pane {
    min-width: 0;
    padding: 1rem;
    overflow: auto;
  }

  .editor-placeholder {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    white-space: pre-wrap;
    color: #888;
  }

  .side-panel {
    border-left: 1px solid #0f3460;
    padding: 1rem;
    overflow: auto;
    background: #16213e;
  }

  .placeholder {
    color: #777;
    font-size: 0.85rem;
  }

  .terminal-drawer {
    position: fixed;
    right: 0;
    bottom: 0;
    left: 0;
    height: 30vh;
    min-height: 150px;
    background: #0f0f1a;
    border-top: 1px solid #0f3460;
    padding: 0.5rem;
  }

  .terminal-placeholder {
    color: #4ade80;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 0.8rem;
  }

  @media (max-width: 800px) {
    .grid {
      grid-template-columns: 1fr;
    }

    .side-panel {
      display: none;
    }
  }
</style>
