import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorSelection } from "@codemirror/state";

import {
  CodeMirrorEditorHost,
  EDITOR_EVENT_TYPES,
  clampEditorPosition,
  createEditor,
  createEditorHost,
  createSelectionState,
  isBuiltinLanguage,
  normalizeLanguage,
  type EditorEvent,
  type EditorLanguageChangedEvent,
  type EditorSelectionChangedEvent,
  type EditorTextChangedEvent,
} from "../src/editor.ts";

describe("@moonwitness/editor host (headless)", () => {
  test("creates a host with initial text and no DOM view", () => {
    const host = new CodeMirrorEditorHost({ text: "hello" });
    expect(host.getText()).toBe("hello");
    expect(host.view).toBeNull();
    expect(host.destroyed).toBe(false);
    expect(host.state).toBeInstanceOf(EditorState);
    host.destroy();
  });

  test("createEditorHost accepts an options object and an alias", () => {
    const a = createEditorHost({ text: "abc" });
    const b = createEditor({ text: "abc" });
    expect(a.getText()).toBe("abc");
    expect(b.getText()).toBe("abc");
    a.destroy();
    b.destroy();
  });

  test("initialText / initialLanguage aliases are honoured", () => {
    const host = new CodeMirrorEditorHost({ initialText: "alias", initialLanguage: "ts" });
    expect(host.getText()).toBe("alias");
    expect(host.getLanguage()).toBe("typescript");
    host.destroy();
  });

  test("setText replaces the document and emits text.changed", () => {
    const host = new CodeMirrorEditorHost({ text: "old" });
    const events: EditorTextChangedEvent[] = [];
    host.onTextChange((event) => events.push(event));

    host.setText("new text");

    expect(host.getText()).toBe("new text");
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe(EDITOR_EVENT_TYPES.textChanged);
    expect(event.source).toBe("mw-dx.editor");
    expect(event.payload.text).toBe("new text");
    expect(event.payload.previousText).toBe("old");
    expect(event.payload.changes[0]).toEqual({
      fromA: 0,
      toA: 3,
      fromB: 0,
      toB: 8,
      inserted: "new text",
    });
    host.destroy();
  });

  test("setText with identical content is a no-op", () => {
    const host = new CodeMirrorEditorHost({ text: "same" });
    let calls = 0;
    host.onTextChange(() => {
      calls += 1;
    });
    host.setText("same");
    expect(calls).toBe(0);
    expect(host.getText()).toBe("same");
    host.destroy();
  });

  test("replaceRange clamps and inserts", () => {
    const host = new CodeMirrorEditorHost({ text: "abcdef" });
    const events: EditorTextChangedEvent[] = [];
    host.onTextChange((event) => events.push(event));

    host.replaceRange(2, 4, "ZZ");
    expect(host.getText()).toBe("abZZef");
    expect(events).toHaveLength(1);
    expect(events[0]!.payload.changes[0]!.inserted).toBe("ZZ");

    // Out-of-range indices are clamped, never thrown.
    host.replaceRange(100, 200, "!");
    expect(host.getText()).toBe("abZZef!");
    host.destroy();
  });

  test("insertText inserts at the cursor by default", () => {
    const host = new CodeMirrorEditorHost({ text: "ac" });
    host.setCursor(1);
    host.insertText("b");
    expect(host.getText()).toBe("abc");
    expect(host.getCursor()).toBe(2);

    host.insertText(">", 0);
    expect(host.getText()).toBe(">abc");
    host.destroy();
  });

  test("selection state is reported with main range and ranges", () => {
    const host = new CodeMirrorEditorHost({ text: "0123456789" });
    host.setSelection(3, 7);

    const selection = host.getSelection();
    expect(selection.anchor).toBe(3);
    expect(selection.head).toBe(7);
    expect(selection.from).toBe(3);
    expect(selection.to).toBe(7);
    expect(selection.empty).toBe(false);
    expect(selection.main).toEqual({ anchor: 3, head: 7, from: 3, to: 7, empty: false });
    expect(selection.ranges).toHaveLength(1);
    expect(host.getSelections()).toHaveLength(1);
    host.destroy();
  });

  test("setSelection accepts a range object and clamps positions", () => {
    const host = new CodeMirrorEditorHost({ text: "0123456789" });
    host.setSelection({ anchor: 999, head: -5, from: 0, to: 0, empty: true });
    const selection = host.getSelection();
    expect(selection.anchor).toBe(10);
    expect(selection.head).toBe(0);
    expect(selection.from).toBe(0);
    expect(selection.to).toBe(10);
    host.destroy();
  });

  test("setSelections supports multiple ranges and a main index", () => {
    const host = new CodeMirrorEditorHost({ text: "0123456789" });
    host.setSelections([
      { anchor: 0, head: 2, from: 0, to: 2, empty: false },
      { anchor: 5, head: 6, from: 5, to: 6, empty: false },
    ], 1);

    const selection = host.getSelection();
    expect(selection.ranges).toHaveLength(2);
    expect(selection.mainIndex).toBe(1);
    expect(selection.from).toBe(5);
    expect(selection.to).toBe(6);
    host.destroy();
  });

  test("setSelections with an empty list collapses the selection", () => {
    const host = new CodeMirrorEditorHost({ text: "abc" });
    host.setSelection(1, 2);
    host.setSelections([]);
    expect(host.getSelection().empty).toBe(true);
    expect(host.getCursor()).toBe(0);
    host.destroy();
  });

  test("replaceSelection replaces a non-empty selection and inserts at an empty one", () => {
    const host = new CodeMirrorEditorHost({ text: "hello world" });
    host.setSelection(0, 5);
    host.replaceSelection("goodbye");
    expect(host.getText()).toBe("goodbye world");

    host.setCursor(host.getText().length);
    host.replaceSelection("!");
    expect(host.getText()).toBe("goodbye world!");
    host.destroy();
  });

  test("selectAll selects the whole document", () => {
    const host = new CodeMirrorEditorHost({ text: "abcdef" });
    host.selectAll();
    const selection = host.getSelection();
    expect(selection.from).toBe(0);
    expect(selection.to).toBe(6);
    host.destroy();
  });

  test("selection changes emit events with unsubscribe support", () => {
    const host = new CodeMirrorEditorHost({ text: "abcdef" });
    const events: EditorSelectionChangedEvent[] = [];
    const off = host.onSelectionChange((event) => events.push(event));

    host.setSelection(1);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe(EDITOR_EVENT_TYPES.selectionChanged);
    expect(events[0]!.payload.selection.head).toBe(1);

    off();
    host.setSelection(2);
    expect(events).toHaveLength(1);

    const generic: EditorEvent[] = [];
    host.on("selection.changed", (event) => generic.push(event));
    host.on("selectionChange", (event) => generic.push(event));
    host.setSelection(3);
    expect(generic).toHaveLength(2);
    host.destroy();
  });

  test("generic event aliases fire for text changes", () => {
    const host = new CodeMirrorEditorHost({ text: "a" });
    const seen: string[] = [];
    host.on("editor.text.changed", () => seen.push("full"));
    host.on("text.changed", () => seen.push("short"));
    host.on("change", () => seen.push("change"));

    host.setText("b");
    expect(seen).toEqual(["full", "short", "change"]);

    host.removeListener("change", () => {});
    host.destroy();
  });

  test("language changes emit events and normalise aliases", async () => {
    const host = new CodeMirrorEditorHost({ text: "x", language: "plaintext" });
    const events: EditorLanguageChangedEvent[] = [];
    host.onLanguageChange((event) => events.push(event));

    await host.setLanguage("javascript");
    expect(host.getLanguage()).toBe("javascript");
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe(EDITOR_EVENT_TYPES.languageChanged);
    expect(events[0]!.payload.previousLanguage).toBe("plaintext");
    expect(events[0]!.payload.language).toBe("javascript");

    // Same language again: no duplicate event.
    await host.setLanguage("js");
    expect(events).toHaveLength(1);
    host.destroy();
  });

  test("custom lazy languages are loaded on demand and can be unregistered", async () => {
    let loads = 0;
    const host = new CodeMirrorEditorHost({ text: "", languages: {} });
    expect(loads).toBe(0);

    host.registerLanguage("mylang", () => {
      loads += 1;
      return [];
    });
    expect(loads).toBe(0);
    expect(host.hasLanguage("mylang")).toBe(true);

    await host.setLanguage("mylang");
    expect(loads).toBe(1);
    expect(host.getLanguage()).toBe("mylang");

    host.unregisterLanguage("mylang");
    expect(host.hasLanguage("mylang")).toBe(false);
    await expect(host.setLanguage("mylang")).rejects.toThrow(/not registered/);
    host.destroy();
  });

  test("unknown language throws instead of silently loading a grammar", async () => {
    const host = new CodeMirrorEditorHost({ text: "" });
    await expect(host.setLanguage("cobol")).rejects.toThrow(/not registered/);
    expect(host.getLanguage()).toBe("plaintext");
    host.destroy();
  });

  test("built-in languages are lazy: no grammar load happens at construction", () => {
    const host = new CodeMirrorEditorHost({ text: "const a = 1;", language: "plaintext" });
    expect(isBuiltinLanguage("typescript")).toBe(true);
    expect(isBuiltinLanguage("plaintext")).toBe(true);
    expect(isBuiltinLanguage("cobol")).toBe(false);
    expect(host.hasLanguage("typescript")).toBe(true);
    // Plaintext stays grammar-free.
    expect(host.getLanguage()).toBe("plaintext");
    host.destroy();
  });

  test("language set on a destroyed host resolves without mutating state", async () => {
    const host = new CodeMirrorEditorHost({ text: "x" });
    host.destroy();
    await host.setLanguage("javascript");
    expect(host.getLanguage()).toBe("plaintext");
  });

  test("bus publishing prefers publish() and tolerates throwing buses", () => {
    const published: unknown[] = [];
    const host = new CodeMirrorEditorHost({
      text: "a",
      eventBus: {
        publish: (event) => {
          published.push(event);
        },
      },
    });
    host.setText("b");
    expect(published).toHaveLength(1);
    expect((published[0] as EditorTextChangedEvent).payload.text).toBe("b");
    host.destroy();
  });

  test("bus falls back to emit/dispatch when publish is missing", () => {
    const emitted: unknown[] = [];
    const host = new CodeMirrorEditorHost({
      text: "a",
      bus: {
        emit: (event) => {
          emitted.push(event);
        },
      },
    });
    host.setText("b");
    expect(emitted).toHaveLength(1);
    host.destroy();
  });

  test("a throwing bus never breaks the editor", () => {
    const host = new CodeMirrorEditorHost({
      text: "a",
      eventBus: {
        publish: () => {
          throw new Error("bus down");
        },
      },
    });
    expect(() => host.setText("b")).not.toThrow();
    expect(host.getText()).toBe("b");
    host.destroy();
  });

  test("destroy emits destroyed once, clears listeners, and blocks further edits", () => {
    const host = new CodeMirrorEditorHost({ text: "content" });
    const destroyed: string[] = [];
    host.onDestroy((event) => destroyed.push(event.payload.text));

    host.destroy();
    host.destroy();

    expect(destroyed).toEqual(["content"]);
    expect(host.destroyed).toBe(true);
    expect(host.view).toBeNull();
    expect(host.getText()).toBe("content");

    host.setText("ignored");
    expect(host.getText()).toBe("content");
  });

  test("attach() returns null outside a DOM (headless safe)", () => {
    const host = new CodeMirrorEditorHost({ text: "x" });
    expect(host.attach("#missing")).toBeNull();
    expect(host.view).toBeNull();
    host.destroy();
  });

  test("read-only and wrapping options are accepted without a DOM", () => {
    const host = new CodeMirrorEditorHost({ text: "x", readOnly: true, lineWrapping: true });
    expect(host.getText()).toBe("x");
    host.destroy();
  });

  test("external extensions are honoured", () => {
    const host = new CodeMirrorEditorHost({
      text: "x",
      extensions: [EditorState.tabSize.of(4)],
    });
    expect(host.state.tabSize).toBe(4);
    host.destroy();
  });
});

describe("editor helpers", () => {
  test("normalizeLanguage maps aliases", () => {
    expect(normalizeLanguage("JS")).toBe("javascript");
    expect(normalizeLanguage(" ts ")).toBe("typescript");
    expect(normalizeLanguage("text")).toBe("plaintext");
    expect(normalizeLanguage("plain")).toBe("plaintext");
    expect(normalizeLanguage("JSON")).toBe("json");
  });

  test("clampEditorPosition never escapes document bounds", () => {
    expect(clampEditorPosition(-4, 10)).toBe(0);
    expect(clampEditorPosition(4.7, 10)).toBe(4);
    expect(clampEditorPosition(40, 10)).toBe(10);
    expect(clampEditorPosition(Number.NaN, 10)).toBe(0);
  });

  test("createSelectionState mirrors CodeMirror selections", () => {
    const state = EditorState.create({
      doc: "abcdef",
      selection: EditorSelection.single(2, 4),
    });
    const selection = createSelectionState(state.selection);
    expect(selection.from).toBe(2);
    expect(selection.to).toBe(4);
    expect(selection.empty).toBe(false);
    expect(selection.mainIndex).toBe(0);
  });

  test("EDITOR_EVENT_TYPES is stable", () => {
    expect(EDITOR_EVENT_TYPES).toEqual({
      textChanged: "editor.text.changed",
      selectionChanged: "editor.selection.changed",
      languageChanged: "editor.language.changed",
      destroyed: "editor.destroyed",
    });
  });

  test("source never imports monaco or a language-server runtime", async () => {
    const source = await Bun.file(new URL("../src/editor.ts", import.meta.url)).text();
    expect(source).not.toMatch(/monaco/i);
    expect(source).not.toMatch(/vscode-languageserver|typescript-language-server/);
  });
});
