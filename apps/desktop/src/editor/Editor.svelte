<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    createEditorHost,
    type EditorHost,
    type EditorLanguage,
    type EditorSelectionState,
    type EditorTextChangeListener,
    type EditorSelectionChangeListener,
  } from "@moonwitness/editor";

  interface Props {
    text?: string;
    language?: EditorLanguage;
    readOnly?: boolean;
    lineWrapping?: boolean;
    ariaLabel?: string;
    onchange?: (text: string) => void;
    onselectionchange?: (selection: EditorSelectionState) => void;
  }

  let {
    text = "",
    language = "plaintext",
    readOnly = false,
    lineWrapping = true,
    ariaLabel = "Editor",
    onchange,
    onselectionchange,
  }: Props = $props();

  let hostElement: HTMLDivElement | undefined = $state();
  let host: EditorHost | null = null;
  let mountError: string | null = null;

  // Tracks the last value we pushed into / received from the editor so the
  // reactive sync below never fights the user's typing.
  let lastKnownText = text;

  onMount(() => {
    if (!hostElement) return;

    try {
      host = createEditorHost({
        parent: hostElement,
        text,
        language,
        readOnly,
        lineWrapping,
      });
    } catch (error) {
      mountError = error instanceof Error ? error.message : String(error);
      host = null;
      return;
    }

    lastKnownText = host.getText();

    const handleText: EditorTextChangeListener = (event) => {
      lastKnownText = event.payload.text;
      onchange?.(event.payload.text);
    };
    const handleSelection: EditorSelectionChangeListener = (event) => {
      onselectionchange?.(event.payload.selection);
    };

    host.onTextChange(handleText);
    host.onSelectionChange(handleSelection);

    // Grammars are loaded lazily, only when a non-plaintext language is asked for.
    if (language !== "plaintext") {
      void host.setLanguage(language).catch((error: unknown) => {
        mountError = error instanceof Error ? error.message : String(error);
      });
    }

    return () => {
      host?.destroy();
      host = null;
    };
  });

  onDestroy(() => {
    host?.destroy();
    host = null;
  });

  $effect(() => {
    const next = text;
    if (!host || next === lastKnownText) return;
    lastKnownText = next;
    host.setText(next);
  });

  $effect(() => {
    const nextLanguage = language;
    if (!host) return;
    if (nextLanguage === host.getLanguage()) return;
    void host.setLanguage(nextLanguage).catch((error: unknown) => {
      mountError = error instanceof Error ? error.message : String(error);
    });
  });

  export function getText(): string {
    return host?.getText() ?? text;
  }

  export function setText(value: string): void {
    lastKnownText = value;
    host?.setText(value);
  }

  export function focus(): void {
    host?.view?.focus();
  }
</script>

<div class="editor-shell" aria-label={ariaLabel} data-language={language}>
  <div class="editor-host" bind:this={hostElement}></div>
  {#if mountError}
    <p class="editor-error" role="alert">{mountError}</p>
  {/if}
</div>

<style>
  .editor-shell {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: #0f0f1a;
  }

  .editor-host {
    flex: 1;
    min-height: 0;
    overflow: auto;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 0.85rem;
    color: #eaeaea;
  }

  .editor-host :global(.cm-editor) {
    height: 100%;
  }

  .editor-host :global(.cm-editor.cm-focused) {
    outline: none;
  }

  .editor-error {
    margin: 0;
    padding: 0.5rem 0.75rem;
    background: #4a1020;
    color: #ffd5dd;
    font-size: 0.8rem;
  }
</style>
