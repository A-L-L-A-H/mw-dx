import {
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
} from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type ViewUpdate,
} from "@codemirror/view";
import {
  defaultHighlightStyle,
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  standardKeymap,
} from "@codemirror/commands";

export type EditorLanguage =
  | "plaintext"
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "json"
  | (string & {});

export interface EditorSelectionRange {
  readonly anchor: number;
  readonly head: number;
  readonly from: number;
  readonly to: number;
  readonly empty: boolean;
}

export interface EditorSelectionState {
  readonly anchor: number;
  readonly head: number;
  readonly from: number;
  readonly to: number;
  readonly empty: boolean;
  readonly main: EditorSelectionRange;
  readonly ranges: readonly EditorSelectionRange[];
  readonly mainIndex: number;
}

export interface EditorTextChange {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
  readonly inserted: string;
}

export interface EditorEventBase {
  readonly timestamp: number;
  readonly source: "mw-dx.editor";
}

export interface EditorTextChangedEvent extends EditorEventBase {
  readonly type: "editor.text.changed";
  readonly payload: {
    readonly text: string;
    readonly previousText: string;
    readonly changes: readonly EditorTextChange[];
  };
}

export interface EditorSelectionChangedEvent extends EditorEventBase {
  readonly type: "editor.selection.changed";
  readonly payload: {
    readonly selection: EditorSelectionState;
  };
}

export interface EditorLanguageChangedEvent extends EditorEventBase {
  readonly type: "editor.language.changed";
  readonly payload: {
    readonly language: EditorLanguage;
    readonly previousLanguage: EditorLanguage;
  };
}

export interface EditorDestroyedEvent extends EditorEventBase {
  readonly type: "editor.destroyed";
  readonly payload: {
    readonly text: string;
  };
}

export type EditorEvent =
  | EditorTextChangedEvent
  | EditorSelectionChangedEvent
  | EditorLanguageChangedEvent
  | EditorDestroyedEvent;

export type EditorTextChangeListener = (event: EditorTextChangedEvent) => void;
export type EditorSelectionChangeListener = (event: EditorSelectionChangedEvent) => void;
export type EditorLanguageChangeListener = (event: EditorLanguageChangedEvent) => void;
export type EditorDestroyedListener = (event: EditorDestroyedEvent) => void;
export type EditorEventListener = (event: EditorEvent) => void;

export interface CoreEventBus {
  publish?<T>(event: T): unknown;
  emit?<T>(event: T): unknown;
  dispatch?(event: unknown): unknown;
  publishEvent?(event: unknown): unknown;
  subscribe?(type: string, listener: (event: unknown) => void): (() => void) | void;
}

export type LanguageLoader = () => Extension | Promise<Extension>;

export interface EditorHostOptions {
  readonly parent?: HTMLElement | DocumentFragment | null | string;
  readonly text?: string;
  readonly initialText?: string;
  readonly language?: EditorLanguage;
  readonly initialLanguage?: EditorLanguage;
  readonly languages?: Readonly<Record<string, LanguageLoader>>;
  readonly eventBus?: CoreEventBus;
  readonly bus?: CoreEventBus;
  readonly extensions?: readonly Extension[];
  readonly readOnly?: boolean;
  readonly lineWrapping?: boolean;
}

export type CreateEditorHostOptions = EditorHostOptions;

export interface EditorHost {
  readonly view: EditorView | null;
  readonly state: EditorState;
  readonly destroyed: boolean;
  getText(): string;
  setText(text: string): void;
  replaceRange(from: number, to: number, text: string): void;
  insertText(text: string, position?: number): void;
  getSelection(): EditorSelectionState;
  getSelections(): readonly EditorSelectionRange[];
  setSelection(anchor: number, head?: number): void;
  setSelection(range: EditorSelectionRange): void;
  setSelections(ranges: readonly EditorSelectionRange[], mainIndex?: number): void;
  replaceSelection(text: string): void;
  selectAll(): void;
  getCursor(): number;
  setCursor(position: number): void;
  getLanguage(): EditorLanguage;
  setLanguage(language: EditorLanguage): Promise<void>;
  registerLanguage(language: EditorLanguage, loader: LanguageLoader): void;
  unregisterLanguage(language: EditorLanguage): void;
  onTextChange(listener: EditorTextChangeListener): () => void;
  onSelectionChange(listener: EditorSelectionChangeListener): () => void;
  onLanguageChange(listener: EditorLanguageChangeListener): () => void;
  onDestroy(listener: EditorDestroyedListener): () => void;
  on(eventType: string, listener: EditorEventListener): () => void;
  off(eventType: string, listener: EditorEventListener): void;
  subscribe(eventType: string, listener: EditorEventListener): () => void;
  addListener(eventType: string, listener: EditorEventListener): () => void;
  removeListener(eventType: string, listener: EditorEventListener): void;
  destroy(): void;
}

const LANGUAGE_CHANGED = "language.changed" as const;
const TEXT_CHANGED = "text.changed" as const;
const SELECTION_CHANGED = "selection.changed" as const;

function resolveParent(parent?: HTMLElement | DocumentFragment | null | string): HTMLElement | null {
  if (typeof parent === "string") {
    if (typeof document === "undefined") return null;
    return document.querySelector<HTMLElement>(parent);
  }
  if (parent && "nodeType" in parent) return parent as HTMLElement;
  return null;
}

export function normalizeLanguage(language: EditorLanguage): EditorLanguage {
  const normalized = language.trim().toLowerCase();
  if (normalized === "js") return "javascript";
  if (normalized === "ts") return "typescript";
  if (normalized === "text") return "plaintext";
  if (normalized === "plain") return "plaintext";
  return normalized as EditorLanguage;
}

function clampPosition(position: number, length: number): number {
  if (!Number.isFinite(position)) return 0;
  return Math.max(0, Math.min(length, Math.trunc(position)));
}

function toSelectionRange(range: SelectionRange): EditorSelectionRange {
  const anchor = range.anchor;
  const head = range.head;
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  return { anchor, head, from, to, empty: from === to };
}

function toSelectionState(selection: EditorSelection): EditorSelectionState {
  const ranges = selection.ranges.map(toSelectionRange);
  const main = ranges[Math.max(0, selection.mainIndex)] ?? ranges[0] ?? {
    anchor: 0,
    head: 0,
    from: 0,
    to: 0,
    empty: true,
  };
  return {
    anchor: main.anchor,
    head: main.head,
    from: main.from,
    to: main.to,
    empty: main.empty,
    main,
    ranges,
    mainIndex: selection.mainIndex,
  };
}

function publishCoreEvent(bus: CoreEventBus | undefined, event: EditorEvent): void {
  if (!bus) return;

  if (typeof bus.publish === "function") {
    try {
      const publish = bus.publish as unknown as (event: unknown, payload?: unknown) => unknown;
      if (publish.length >= 2) publish(event.type, event.payload);
      else publish(event);
    } catch {
      // A bus can intentionally reject a protocol event. The editor remains usable.
    }
    return;
  }

  if (typeof bus.emit === "function") {
    try {
      bus.emit(event);
    } catch {
      // A bus can intentionally reject a protocol event. The editor remains usable.
    }
    return;
  }

  for (const method of [bus.dispatch, bus.publishEvent] as const) {
    if (typeof method === "function") {
      try {
        method.call(bus, event);
      } catch {
        // Continue only to the next compatible publishing method.
      }
      return;
    }
  }
}

/**
 * Headless-safe CodeMirror 6 host.
 *
 * The host always owns an {@link EditorState}; an {@link EditorView} is only
 * created when a DOM parent is provided (or attached later via {@link attach}).
 * Grammars are never pulled in eagerly: every non-plaintext language is loaded
 * through an explicit dynamic import when (and only when) it is selected.
 */
export class CodeMirrorEditorHost implements EditorHost {
  private viewValue: EditorView | null = null;
  private stateValue: EditorState;
  private destroyedValue = false;
  private languageValue: EditorLanguage;
  private languageExtension: Extension = [];
  private languageLoadToken = 0;
  private readonly bus: CoreEventBus | undefined;
  private readonly languageCompartment = new Compartment();
  private readonly languageLoaders = new Map<string, LanguageLoader>();

  private readonly textListeners = new Set<EditorTextChangeListener>();
  private readonly selectionListeners = new Set<EditorSelectionChangeListener>();
  private readonly languageListeners = new Set<EditorLanguageChangeListener>();
  private readonly destroyListeners = new Set<EditorDestroyedListener>();
  private readonly genericListeners = new Map<string, Set<EditorEventListener>>();

  constructor(options: EditorHostOptions = {}) {
    this.bus = options.eventBus ?? options.bus;

    const initialText = options.text ?? options.initialText ?? "";
    this.languageValue = normalizeLanguage(options.language ?? options.initialLanguage ?? "plaintext");

    this.registerLanguage("plaintext", () => []);

    for (const [language, loader] of Object.entries(options.languages ?? {})) {
      this.registerLanguage(language, loader);
    }

    const baseExtensions: readonly Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      keymap.of([...standardKeymap, ...historyKeymap, indentWithTab]),
      keymap.of(defaultKeymap),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      ...(options.lineWrapping ? [EditorView.lineWrapping] : []),
      ...(options.readOnly ? [EditorState.readOnly.of(true)] : []),
      EditorView.updateListener.of((update) => {
        this.handleViewUpdate(update);
      }),
      this.languageCompartment.of(this.languageExtension),
      ...(options.extensions ?? []),
    ];

    this.stateValue = EditorState.create({ doc: initialText, extensions: baseExtensions });

    const parent = resolveParent(options.parent);
    if (parent) {
      this.attach(parent);
    }
  }

  /** Mount the host into a DOM parent. No-op (returns null) outside a DOM. */
  attach(parent: HTMLElement | DocumentFragment | string): EditorView | null {
    if (this.destroyedValue) return null;
    const target = resolveParent(parent);
    if (!target) return null;
    if (this.viewValue) return this.viewValue;

    this.viewValue = new EditorView({
      state: this.stateValue,
      parent: target,
    });
    this.stateValue = this.viewValue.state;
    return this.viewValue;
  }

  /** Unmount the view while keeping the document and listeners alive. */
  detach(): void {
    const view = this.viewValue;
    if (!view) return;
    this.stateValue = view.state;
    this.viewValue = null;
    view.destroy();
  }

  get view(): EditorView | null {
    return this.viewValue;
  }

  get state(): EditorState {
    return this.viewValue?.state ?? this.stateValue;
  }

  get destroyed(): boolean {
    return this.destroyedValue;
  }

  private handleViewUpdate(update: ViewUpdate): void {
    if (this.destroyedValue) return;
    this.stateValue = update.state;

    if (update.docChanged) {
      const previousText = update.startState.doc.toString();
      const text = update.state.doc.toString();
      const changes: EditorTextChange[] = [];
      update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        changes.push({
          fromA,
          toA,
          fromB,
          toB,
          inserted: update.state.doc.sliceString(fromB, toB),
        });
      });
      this.emitTextEvent({
        type: "editor.text.changed",
        timestamp: Date.now(),
        source: "mw-dx.editor",
        payload: { text, previousText, changes },
      });
    }

    if (update.selectionSet) {
      this.emitSelectionEvent({
        type: "editor.selection.changed",
        timestamp: Date.now(),
        source: "mw-dx.editor",
        payload: { selection: toSelectionState(update.state.selection) },
      });
    }
  }

  getText(): string {
    return this.state.doc.toString();
  }

  setText(text: string): void {
    if (this.destroyedValue) return;
    const previousText = this.getText();
    if (previousText === text) return;

    if (this.viewValue) {
      this.viewValue.dispatch({
        changes: { from: 0, to: previousText.length, insert: text },
        userEvent: "mw-dx.editor.setText",
      });
      return;
    }

    const transaction = this.stateValue.update({
      changes: { from: 0, to: previousText.length, insert: text },
      userEvent: "mw-dx.editor.setText",
    });
    this.stateValue = transaction.state;

    this.emitTextEvent({
      type: "editor.text.changed",
      timestamp: Date.now(),
      source: "mw-dx.editor",
      payload: {
        text,
        previousText,
        changes: [{
          fromA: 0,
          toA: previousText.length,
          fromB: 0,
          toB: text.length,
          inserted: text,
        }],
      },
    });
  }

  replaceRange(from: number, to: number, text: string): void {
    if (this.destroyedValue) return;
    const length = this.getText().length;
    const start = clampPosition(Math.min(from, to), length);
    const end = clampPosition(Math.max(from, to), length);

    if (this.viewValue) {
      this.viewValue.dispatch({ changes: { from: start, to: end, insert: text } });
      return;
    }

    const transaction = this.stateValue.update({ changes: { from: start, to: end, insert: text } });
    this.stateValue = transaction.state;
    this.emitHeadlessTextChange(
      transaction.startState.doc.toString(),
      transaction.state.doc.toString(),
      start,
      end,
      text,
    );

    // In headless mode, move cursor to end of inserted text when inserting (start === end)
    if (start === end && text.length > 0) {
      const newCursor = start + text.length;
      const selectionTransaction = this.stateValue.update({ selection: { anchor: newCursor, head: newCursor } });
      this.stateValue = selectionTransaction.state;
    }
  }

  private emitHeadlessTextChange(previousText: string, text: string, fromA: number, toA: number, inserted: string): void {
    this.emitTextEvent({
      type: "editor.text.changed",
      timestamp: Date.now(),
      source: "mw-dx.editor",
      payload: {
        text,
        previousText,
        changes: [{
          fromA,
          toA,
          fromB: fromA,
          toB: fromA + inserted.length,
          inserted,
        }],
      },
    });
  }

  insertText(text: string, position?: number): void {
    if (this.destroyedValue) return;
    const length = this.getText().length;
    const pos = clampPosition(position ?? this.getCursor(), length);
    this.replaceRange(pos, pos, text);
  }

  getSelection(): EditorSelectionState {
    return toSelectionState(this.state.selection);
  }

  getSelections(): readonly EditorSelectionRange[] {
    return this.getSelection().ranges;
  }

  setSelection(anchorOrRange: number | EditorSelectionRange, head?: number): void {
    if (this.destroyedValue) return;
    const length = this.getText().length;
    let anchor: number;
    let headPosition: number;

    if (typeof anchorOrRange === "number") {
      anchor = clampPosition(anchorOrRange, length);
      headPosition = clampPosition(head ?? anchor, length);
    } else {
      anchor = clampPosition(anchorOrRange.anchor, length);
      headPosition = clampPosition(anchorOrRange.head, length);
    }

    if (this.viewValue) {
      this.viewValue.dispatch({ selection: { anchor, head: headPosition } });
      return;
    }

    const transaction = this.stateValue.update({ selection: { anchor, head: headPosition } });
    this.stateValue = transaction.state;
    this.emitSelectionEvent({
      type: "editor.selection.changed",
      timestamp: Date.now(),
      source: "mw-dx.editor",
      payload: { selection: toSelectionState(transaction.state.selection) },
    });
  }

  setSelections(ranges: readonly EditorSelectionRange[], mainIndex = ranges.length - 1): void {
    if (this.destroyedValue) return;
    const length = this.getText().length;
    if (ranges.length === 0) {
      this.setSelection(0, 0);
      return;
    }

    const cmRanges = ranges.map((range) => EditorSelection.range(
      clampPosition(range.anchor, length),
      clampPosition(range.head, length),
    ));
    const safeMain = Math.max(0, Math.min(ranges.length - 1, mainIndex));
    const selection = EditorSelection.create(cmRanges, safeMain);

    if (this.viewValue) {
      this.viewValue.dispatch({ selection });
      return;
    }

    const transaction = this.stateValue.update({ selection });
    this.stateValue = transaction.state;
    this.emitSelectionEvent({
      type: "editor.selection.changed",
      timestamp: Date.now(),
      source: "mw-dx.editor",
      payload: { selection: toSelectionState(transaction.state.selection) },
    });
  }

  replaceSelection(text: string): void {
    if (this.destroyedValue) return;
    const selection = this.getSelection();
    if (selection.empty) {
      this.insertText(text, selection.anchor);
      return;
    }
    this.replaceRange(selection.from, selection.to, text);
  }

  selectAll(): void {
    this.setSelection(0, this.getText().length);
  }

  getCursor(): number {
    return this.getSelection().head;
  }

  setCursor(position: number): void {
    this.setSelection(position, position);
  }

  getLanguage(): EditorLanguage {
    return this.languageValue;
  }

  /** True when a loader is registered for the language (built-ins are lazy, not preloaded). */
  hasLanguage(language: EditorLanguage): boolean {
    return this.languageLoaders.has(normalizeLanguage(language))
      || isBuiltinLanguage(normalizeLanguage(language));
  }

  registerLanguage(language: EditorLanguage, loader: LanguageLoader): void {
    this.languageLoaders.set(normalizeLanguage(language), loader);
  }

  unregisterLanguage(language: EditorLanguage): void {
    this.languageLoaders.delete(normalizeLanguage(language));
  }

  private resolveLoader(language: EditorLanguage): LanguageLoader | undefined {
    const registered = this.languageLoaders.get(language);
    if (registered) return registered;
    const builtin = BUILTIN_LANGUAGE_LOADERS[language];
    return builtin;
  }

  async setLanguage(language: EditorLanguage): Promise<void> {
    if (this.destroyedValue) return;
    const nextLanguage = normalizeLanguage(language);
    const previousLanguage = this.languageValue;

    const loader = this.resolveLoader(nextLanguage);
    if (!loader) {
      throw new Error(`Editor language is not registered: ${nextLanguage}`);
    }

    const token = ++this.languageLoadToken;
    const extension = await loader();

    // The host may have been destroyed or the language changed again while the
    // grammar was loading: drop the stale result instead of clobbering state.
    if (this.destroyedValue || token !== this.languageLoadToken) return;

    this.languageExtension = extension;
    const effect = this.languageCompartment.reconfigure(extension);

    if (this.viewValue) {
      this.viewValue.dispatch({ effects: effect });
      this.stateValue = this.viewValue.state;
    } else {
      this.stateValue = this.stateValue.update({ effects: effect }).state;
    }

    this.languageValue = nextLanguage;

    if (previousLanguage !== nextLanguage) {
      this.emitLanguageEvent({
        type: "editor.language.changed",
        timestamp: Date.now(),
        source: "mw-dx.editor",
        payload: { language: nextLanguage, previousLanguage },
      });
    }
  }

  onTextChange(listener: EditorTextChangeListener): () => void {
    this.textListeners.add(listener);
    return () => {
      this.textListeners.delete(listener);
    };
  }

  onSelectionChange(listener: EditorSelectionChangeListener): () => void {
    this.selectionListeners.add(listener);
    return () => {
      this.selectionListeners.delete(listener);
    };
  }

  onLanguageChange(listener: EditorLanguageChangeListener): () => void {
    this.languageListeners.add(listener);
    return () => {
      this.languageListeners.delete(listener);
    };
  }

  onDestroy(listener: EditorDestroyedListener): () => void {
    this.destroyListeners.add(listener);
    return () => {
      this.destroyListeners.delete(listener);
    };
  }

  on(eventType: string, listener: EditorEventListener): () => void {
    let listeners = this.genericListeners.get(eventType);
    if (!listeners) {
      listeners = new Set<EditorEventListener>();
      this.genericListeners.set(eventType, listeners);
    }
    listeners.add(listener);
    return () => {
      this.off(eventType, listener);
    };
  }

  off(eventType: string, listener: EditorEventListener): void {
    const listeners = this.genericListeners.get(eventType);
    listeners?.delete(listener);
  }

  subscribe(eventType: string, listener: EditorEventListener): () => void {
    return this.on(eventType, listener);
  }

  addListener(eventType: string, listener: EditorEventListener): () => void {
    return this.on(eventType, listener);
  }

  removeListener(eventType: string, listener: EditorEventListener): void {
    this.off(eventType, listener);
  }

  private emitTextEvent(event: EditorTextChangedEvent): void {
    for (const listener of [...this.textListeners]) listener(event);
    this.emitGeneric(event.type, event);
    this.emitGeneric(TEXT_CHANGED, event);
    this.emitGeneric("change", event);
    publishCoreEvent(this.bus, event);
  }

  private emitSelectionEvent(event: EditorSelectionChangedEvent): void {
    for (const listener of [...this.selectionListeners]) listener(event);
    this.emitGeneric(event.type, event);
    this.emitGeneric(SELECTION_CHANGED, event);
    this.emitGeneric("selectionChange", event);
    publishCoreEvent(this.bus, event);
  }

  private emitLanguageEvent(event: EditorLanguageChangedEvent): void {
    for (const listener of [...this.languageListeners]) listener(event);
    this.emitGeneric(event.type, event);
    this.emitGeneric(LANGUAGE_CHANGED, event);
    this.emitGeneric("languageChange", event);
    publishCoreEvent(this.bus, event);
  }

  private emitGeneric(eventType: string, event: EditorEvent): void {
    const listeners = this.genericListeners.get(eventType);
    if (!listeners) return;
    for (const listener of [...listeners]) listener(event);
  }

  destroy(): void {
    if (this.destroyedValue) return;
    const text = this.getText();
    this.destroyedValue = true;
    this.languageLoadToken += 1;

    this.viewValue?.destroy();
    this.viewValue = null;

    const event: EditorDestroyedEvent = {
      type: "editor.destroyed",
      timestamp: Date.now(),
      source: "mw-dx.editor",
      payload: { text },
    };

    for (const listener of [...this.destroyListeners]) listener(event);
    this.emitGeneric(event.type, event);
    this.emitGeneric("destroy", event);
    this.emitGeneric("churn", event);
    publishCoreEvent(this.bus, event);

    this.textListeners.clear();
    this.selectionListeners.clear();
    this.languageListeners.clear();
    this.destroyListeners.clear();
    this.genericListeners.clear();
  }
}

/**
 * Built-in grammars. Each entry is a function so the underlying
 * `@codemirror/lang-*` package is imported only on first use.
 */
const BUILTIN_LANGUAGE_LOADERS: Readonly<Record<string, LanguageLoader>> = {
  javascript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript();
  },
  typescript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ typescript: true });
  },
  jsx: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: true });
  },
  tsx: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: true, typescript: true });
  },
  json: async () => {
    const { json } = await import("@codemirror/lang-json");
    return json();
  },
};

export function isBuiltinLanguage(language: EditorLanguage): boolean {
  const normalized = normalizeLanguage(language);
  return normalized === "plaintext" || Object.prototype.hasOwnProperty.call(BUILTIN_LANGUAGE_LOADERS, normalized);
}

export type Editor = EditorHost;

export function createEditorHost(
  parentOrOptions: HTMLElement | DocumentFragment | null | string | EditorHostOptions = {},
  maybeOptions: EditorHostOptions = {},
): EditorHost {
  if (
    typeof parentOrOptions === "object"
    && parentOrOptions !== null
    && !("nodeType" in parentOrOptions)
  ) {
    return new CodeMirrorEditorHost(parentOrOptions as EditorHostOptions);
  }

  return new CodeMirrorEditorHost({
    ...maybeOptions,
    parent: parentOrOptions as HTMLElement | DocumentFragment | null | string,
  });
}

export const createEditor = createEditorHost;
export const mountEditor = createEditorHost;

export function createSelectionState(selection: EditorSelection): EditorSelectionState {
  return toSelectionState(selection);
}

export function clampEditorPosition(position: number, length: number): number {
  return clampPosition(position, length);
}

export const EDITOR_EVENT_TYPES = {
  textChanged: "editor.text.changed",
  selectionChanged: "editor.selection.changed",
  languageChanged: "editor.language.changed",
  destroyed: "editor.destroyed",
} as const;

export default CodeMirrorEditorHost;
