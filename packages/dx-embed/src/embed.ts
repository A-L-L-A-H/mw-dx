/**
 * @moonwitness/dx-embed — host-independent embed API.
 *
 * Reverse embed path: other products (web dashboards, VS Code, mobile shells)
 * mount mw-dx surfaces (editor, living spec, review queue) without importing
 * Tauri, Bun, or any native runtime.
 *
 * Design rules enforced here:
 * - No native/desktop dependency of any kind. The host supplies a `Document`
 *   like object for the web adapter; everything else is plain TypeScript.
 * - The module facing API never exposes direct filesystem mutation primitives.
 *   Filesystem/process/secret capabilities are stripped from the granted set
 *   and rejected when a module demands them.
 * - Mount and teardown are typed, idempotent and fail closed.
 */

export const DX_EMBED_PACKAGE_NAME = "@moonwitness/dx-embed" as const;
export const DX_EMBED_PACKAGE_VERSION = "0.1.0" as const;

/** Kept in lockstep with @moonwitness/dx-contracts protocol version. */
export const DX_EMBED_PROTOCOL_VERSION = "2025.12" as const;
export type DxEmbedProtocolVersion = typeof DX_EMBED_PROTOCOL_VERSION;

export const EMBED_SURFACE_KINDS = ["editor", "living-spec", "review-queue"] as const;
export type EmbedSurfaceKind = (typeof EMBED_SURFACE_KINDS)[number];

/**
 * Capabilities that must never reach an embedded module. The embed host is a
 * rendering surface, not a privileged runtime.
 */
export const FORBIDDEN_EMBED_CAPABILITIES = [
  "fs.read",
  "fs.write",
  "fs.delete",
  "fs.mkdir",
  "fs.rename",
  "process.spawn",
  "process.exec",
  "secrets.read",
  "secrets.write",
  "network.raw",
] as const;
export type ForbiddenEmbedCapability = (typeof FORBIDDEN_EMBED_CAPABILITIES)[number];

const FORBIDDEN_CAPABILITY_PREFIXES = ["fs.", "process.", "secrets."] as const;

export type EmbedErrorCode =
  | "invalid-host"
  | "invalid-module"
  | "protocol-mismatch"
  | "unknown-surface"
  | "module-not-registered"
  | "already-mounted"
  | "capability-missing"
  | "forbidden-capability"
  | "invalid-state"
  | "mount-failed"
  | "update-unsupported"
  | "not-mounted";

export class EmbedError extends Error {
  readonly code: EmbedErrorCode;
  readonly surface?: EmbedSurfaceKind;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    options: {
      code?: EmbedErrorCode;
      surface?: EmbedSurfaceKind;
      details?: Readonly<Record<string, unknown>>;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "EmbedError";
    this.code = options.code ?? "mount-failed";
    if (options.surface !== undefined) this.surface = options.surface;
    if (options.details !== undefined) this.details = Object.freeze({ ...options.details });
  }
}

/* ------------------------------------------------------------------ *
 * Surface state contracts
 * ------------------------------------------------------------------ */

export interface EditorSurfaceState {
  readonly language?: string;
  readonly initialText?: string;
  readonly readOnly?: boolean;
}

export interface LivingSpecSurfaceState {
  readonly taskUrn?: string;
  readonly revision?: string;
}

export interface ReviewQueueSurfaceState {
  readonly taskUrn?: string;
  readonly status?: string;
}

export interface EmbedSurfaceStates {
  editor: EditorSurfaceState;
  "living-spec": LivingSpecSurfaceState;
  "review-queue": ReviewQueueSurfaceState;
}

interface SurfaceStateRule {
  readonly keys: readonly string[];
  readonly types: Readonly<Record<string, "string" | "boolean">>;
}

const SURFACE_STATE_RULES: Readonly<Record<EmbedSurfaceKind, SurfaceStateRule>> = {
  editor: {
    keys: ["language", "initialText", "readOnly"],
    types: { language: "string", initialText: "string", readOnly: "boolean" },
  },
  "living-spec": {
    keys: ["taskUrn", "revision"],
    types: { taskUrn: "string", revision: "string" },
  },
  "review-queue": {
    keys: ["taskUrn", "status"],
    types: { taskUrn: "string", status: "string" },
  },
};

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

export interface EmbedEventMap {
  "embed.surface.mounted": { readonly surfaceId: string; readonly surface: EmbedSurfaceKind };
  "embed.surface.unmounted": { readonly surfaceId: string; readonly surface: EmbedSurfaceKind };
  "embed.surface.error": {
    readonly surfaceId: string;
    readonly surface: EmbedSurfaceKind;
    readonly code: EmbedErrorCode;
    readonly message: string;
  };
  "review.queue.updated": { readonly taskUrn: string; readonly status: string };
  "spec.updated": { readonly taskUrn: string; readonly revision: string };
}

export type EmbedEventType = keyof EmbedEventMap;

export interface EmbedEventBus {
  publish<T extends EmbedEventType>(type: T, payload: EmbedEventMap[T]): void;
  subscribe<T extends EmbedEventType>(type: T, handler: (payload: EmbedEventMap[T]) => void): () => void;
}

export function createEmbedEventBus(): EmbedEventBus {
  const handlers = new Map<EmbedEventType, Set<(payload: unknown) => void>>();

  return {
    publish(type, payload) {
      const listeners = handlers.get(type);
      if (!listeners) return;
      for (const listener of [...listeners]) {
        try {
          (listener as (value: EmbedEventMap[typeof type]) => void)(payload);
        } catch {
          // A broken listener must never break the host or another listener.
        }
      }
    },
    subscribe(type, handler) {
      const listeners = handlers.get(type) ?? new Set<(payload: unknown) => void>();
      handlers.set(type, listeners);
      const wrapped = handler as (payload: unknown) => void;
      listeners.add(wrapped);
      return () => {
        listeners.delete(wrapped);
      };
    },
  };
}

/* ------------------------------------------------------------------ *
 * Capabilities
 * ------------------------------------------------------------------ */

export function isForbiddenEmbedCapability(capability: string): boolean {
  if ((FORBIDDEN_EMBED_CAPABILITIES as readonly string[]).includes(capability)) return true;
  return FORBIDDEN_CAPABILITY_PREFIXES.some((prefix) => capability.startsWith(prefix));
}

/** Drops every filesystem/process/secret capability from a granted set. */
export function sanitizeEmbedCapabilities(capabilities: Iterable<string>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const capability of capabilities) {
    if (typeof capability !== "string") continue;
    const trimmed = capability.trim();
    if (trimmed.length === 0) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (isForbiddenEmbedCapability(trimmed)) continue;
    result.push(trimmed);
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Host adapter
 * ------------------------------------------------------------------ */

export interface EmbedViewRequest {
  readonly surface: EmbedSurfaceKind;
  readonly surfaceId: string;
  readonly title?: string;
}

export interface EmbedView {
  readonly id: string;
  readonly surface: EmbedSurfaceKind;
  setTitle(title: string): void;
  setContent(content: string): void;
  dispose(): void;
}

export interface EmbedHostAdapter {
  readonly id: string;
  readonly protocolVersion: string;
  readonly capabilities: readonly string[];
  createView(request: EmbedViewRequest): EmbedView;
  onError?(error: EmbedError): void;
}

/* Minimal structural DOM types so the package stays runtime agnostic. */
export interface EmbedElementLike {
  textContent?: string | null;
  parentNode?: EmbedElementLike | null;
  setAttribute?(name: string, value: string): void;
  appendChild?(child: EmbedElementLike): void;
  removeChild?(child: EmbedElementLike): void;
  remove?(): void;
}

export interface EmbedDocumentLike {
  createElement(tagName: string): EmbedElementLike;
  readonly body?: EmbedElementLike | null;
}

export interface WebEmbedHostOptions {
  readonly id?: string;
  readonly protocolVersion?: string;
  readonly capabilities?: readonly string[];
  readonly document: EmbedDocumentLike;
  readonly container?: EmbedElementLike | null;
  readonly tagName?: string;
}

/** Web host adapter: creates one element per mounted surface. */
export function createWebHostAdapter(options: WebEmbedHostOptions): EmbedHostAdapter {
  const doc = options.document;
  if (!doc || typeof doc.createElement !== "function") {
    throw new EmbedError("web host adapter requires a document with createElement()", {
      code: "invalid-host",
    });
  }

  const id = options.id ?? "web";
  const protocolVersion = options.protocolVersion ?? DX_EMBED_PROTOCOL_VERSION;
  const capabilities = sanitizeEmbedCapabilities(options.capabilities ?? []);
  const tagName = options.tagName ?? "div";
  const container = options.container ?? doc.body ?? null;

  return {
    id,
    protocolVersion,
    capabilities,
    createView(request) {
      const element = doc.createElement(tagName);
      element.setAttribute?.("data-mw-dx-surface", request.surface);
      element.setAttribute?.("data-mw-dx-surface-id", request.surfaceId);
      if (request.title !== undefined) element.setAttribute?.("data-mw-dx-title", request.title);
      container?.appendChild?.(element);

      let disposed = false;
      return {
        id: request.surfaceId,
        surface: request.surface,
        setTitle(title) {
          if (disposed) return;
          element.setAttribute?.("data-mw-dx-title", title);
        },
        setContent(content) {
          if (disposed) return;
          element.textContent = content;
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          element.textContent = "";
          const parent = element.parentNode ?? container;
          parent?.removeChild?.(element);
          element.remove?.();
        },
      };
    },
  };
}

export interface HeadlessEmbedView extends EmbedView {
  readonly title: string;
  readonly content: string;
  readonly disposed: boolean;
}

export interface HeadlessHostAdapter extends EmbedHostAdapter {
  readonly views: readonly HeadlessEmbedView[];
}

export interface HeadlessHostOptions {
  readonly id?: string;
  readonly protocolVersion?: string;
  readonly capabilities?: readonly string[];
}

/** Headless host adapter: no DOM, no native runtime. */
export function createHeadlessHostAdapter(options: HeadlessHostOptions = {}): HeadlessHostAdapter {
  const views: HeadlessEmbedView[] = [];

  return {
    id: options.id ?? "headless",
    protocolVersion: options.protocolVersion ?? DX_EMBED_PROTOCOL_VERSION,
    capabilities: sanitizeEmbedCapabilities(options.capabilities ?? []),
    get views() {
      return Object.freeze([...views]);
    },
    createView(request) {
      let title = request.title ?? "";
      let content = "";
      let disposed = false;
      const view: HeadlessEmbedView = {
        id: request.surfaceId,
        surface: request.surface,
        get title() {
          return title;
        },
        get content() {
          return content;
        },
        get disposed() {
          return disposed;
        },
        setTitle(next) {
          if (!disposed) title = next;
        },
        setContent(next) {
          if (!disposed) content = next;
        },
        dispose() {
          disposed = true;
        },
      };
      views.push(view);
      return view;
    },
  };
}

/* ------------------------------------------------------------------ *
 * Module + mount contracts
 * ------------------------------------------------------------------ */

export interface EmbedMountContext<TSurface extends EmbedSurfaceKind = EmbedSurfaceKind> {
  readonly surface: TSurface;
  readonly surfaceId: string;
  readonly title?: string;
  readonly state: Readonly<EmbedSurfaceStates[TSurface]>;
  readonly view: EmbedView;
  /** Capabilities granted to this module; filesystem/process/secret are removed. */
  readonly capabilities: readonly string[];
  readonly events: EmbedEventBus;
  readonly config: Readonly<Record<string, unknown>>;
  /** Aborted when the surface is torn down. */
  readonly signal: AbortSignal;
}

export interface EmbedMountHandle {
  update?(payload: unknown): void;
  dispose(): void;
}

export interface EmbedModuleDefinition<TSurface extends EmbedSurfaceKind = EmbedSurfaceKind> {
  readonly id: string;
  readonly protocolVersion: string;
  readonly surface: TSurface;
  readonly requiredCapabilities?: readonly string[];
  mount(context: EmbedMountContext<TSurface>): EmbedMountHandle | Promise<EmbedMountHandle>;
}

export function defineEmbedModule<TSurface extends EmbedSurfaceKind>(
  definition: EmbedModuleDefinition<TSurface>,
): EmbedModuleDefinition<TSurface> {
  return definition;
}

export interface EmbedMountOptions<TSurface extends EmbedSurfaceKind = EmbedSurfaceKind> {
  readonly surfaceId?: string;
  readonly title?: string;
  readonly state?: EmbedSurfaceStates[TSurface];
  /** Extra capabilities granted for this mount only. */
  readonly capabilities?: readonly string[];
}

export type EmbedTeardownReason = "manual" | "host-dispose";

export interface EmbedMountedSurface<TSurface extends EmbedSurfaceKind = EmbedSurfaceKind> {
  readonly id: string;
  readonly surface: TSurface;
  readonly view: EmbedView;
  update(payload: unknown): void;
  /** Idempotent: calling it twice is a no-op. */
  unmount(): void;
}

export interface EmbedHostOptions {
  readonly adapter: EmbedHostAdapter;
  readonly capabilities?: readonly string[];
  readonly config?: Readonly<Record<string, unknown>>;
  readonly events?: EmbedEventBus;
}

interface MountedRecord {
  readonly surfaceId: string;
  readonly surface: EmbedSurfaceKind;
  readonly view: EmbedView;
  readonly handle: EmbedMountHandle;
  readonly controller: AbortController;
  readonly moduleId: string;
}

const MODULE_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizeSurfaceState(
  surface: EmbedSurfaceKind,
  state: unknown,
): Readonly<Record<string, unknown>> {
  if (state === undefined || state === null) return Object.freeze({});
  if (!isPlainRecord(state)) {
    throw new EmbedError("surface state must be a plain object", { code: "invalid-state", surface });
  }
  const rule = SURFACE_STATE_RULES[surface];
  const normalized: Record<string, unknown> = {};
  for (const key of rule.keys) {
    const value = state[key];
    if (value === undefined) continue;
    const expected = rule.types[key] ?? "string";
    if (typeof value !== expected) {
      throw new EmbedError(`invalid surface state field "${key}"`, {
        code: "invalid-state",
        surface,
        details: { field: key, expected },
      });
    }
    normalized[key] = value;
  }
  return Object.freeze(normalized);
}

function normalizeModule<TSurface extends EmbedSurfaceKind>(
  definition: EmbedModuleDefinition<TSurface>,
): EmbedModuleDefinition<EmbedSurfaceKind> {
  if (!definition || typeof definition.mount !== "function") {
    throw new EmbedError("embed module must provide a mount() function", { code: "invalid-module" });
  }
  if (typeof definition.id !== "string" || !MODULE_ID_PATTERN.test(definition.id)) {
    throw new EmbedError("embed module id must use lowercase dot/dash/underscore segments", {
      code: "invalid-module",
    });
  }
  if (definition.protocolVersion !== DX_EMBED_PROTOCOL_VERSION) {
    throw new EmbedError(
      `embed module protocol mismatch: expected ${DX_EMBED_PROTOCOL_VERSION}, got ${String(
        definition.protocolVersion,
      )}`,
      { code: "protocol-mismatch" },
    );
  }
  if (!(EMBED_SURFACE_KINDS as readonly string[]).includes(definition.surface)) {
    throw new EmbedError(`unknown embed surface "${String(definition.surface)}"`, {
      code: "unknown-surface",
    });
  }
  const required = definition.requiredCapabilities ?? [];
  if (!Array.isArray(required) || required.some((capability) => typeof capability !== "string")) {
    throw new EmbedError("requiredCapabilities must be a list of strings", { code: "invalid-module" });
  }
  for (const capability of required) {
    if (isForbiddenEmbedCapability(capability)) {
      throw new EmbedError(`embed module requires forbidden capability "${capability}"`, {
        code: "forbidden-capability",
        surface: definition.surface,
        details: { capability },
      });
    }
  }

  return {
    id: definition.id,
    protocolVersion: definition.protocolVersion,
    surface: definition.surface,
    requiredCapabilities: [...required],
    mount: (context) =>
      definition.mount(context as unknown as EmbedMountContext<TSurface>) as
        | EmbedMountHandle
        | Promise<EmbedMountHandle>,
  };
}

/**
 * The embed host: owns module registration, capability grants, mount and
 * teardown. It knows nothing about Tauri, the filesystem or any daemon.
 */
export class EmbedHost {
  private readonly adapter: EmbedHostAdapter;
  private readonly events: EmbedEventBus;
  private readonly config: Readonly<Record<string, unknown>>;
  private readonly grantedCapabilities: ReadonlySet<string>;
  private readonly modules = new Map<EmbedSurfaceKind, EmbedModuleDefinition<EmbedSurfaceKind>>();
  private readonly mounted = new Map<string, MountedRecord>();
  private counter = 0;
  private disposed = false;

  constructor(options: EmbedHostOptions) {
    if (!options || !options.adapter || typeof options.adapter.createView !== "function") {
      throw new EmbedError("embed host requires an adapter with createView()", {
        code: "invalid-host",
      });
    }
    if (options.adapter.protocolVersion !== DX_EMBED_PROTOCOL_VERSION) {
      throw new EmbedError(
        `embed host adapter protocol mismatch: expected ${DX_EMBED_PROTOCOL_VERSION}, got ${String(
          options.adapter.protocolVersion,
        )}`,
        { code: "protocol-mismatch" },
      );
    }
    this.adapter = options.adapter;
    this.events = options.events ?? createEmbedEventBus();
    this.config = Object.freeze({ ...(options.config ?? {}) });
    this.grantedCapabilities = new Set(
      sanitizeEmbedCapabilities([
        ...(options.adapter.capabilities ?? []),
        ...(options.capabilities ?? []),
      ]),
    );
  }

  get capabilities(): readonly string[] {
    return Object.freeze([...this.grantedCapabilities]);
  }

  get mountedSurfaces(): readonly string[] {
    return Object.freeze([...this.mounted.keys()]);
  }

  register<TSurface extends EmbedSurfaceKind>(definition: EmbedModuleDefinition<TSurface>): void {
    const module = normalizeModule(definition);
    this.modules.set(module.surface, module);
  }

  isRegistered(surface: EmbedSurfaceKind): boolean {
    return this.modules.has(surface);
  }

  async mount<TSurface extends EmbedSurfaceKind>(
    surface: TSurface,
    options: EmbedMountOptions<TSurface> = {} as EmbedMountOptions<TSurface>,
  ): Promise<EmbedMountedSurface<TSurface>> {
    if (this.disposed) {
      throw new EmbedError("embed host has been disposed", { code: "mount-failed", surface });
    }
    const module = this.modules.get(surface);
    if (!module) {
      throw new EmbedError(`no embed module registered for surface "${surface}"`, {
        code: "module-not-registered",
        surface,
      });
    }

    const surfaceId =
      options.surfaceId ?? `${surface}-${(this.counter += 1).toString(36)}`;
    if (typeof surfaceId !== "string" || surfaceId.trim().length === 0) {
      throw new EmbedError("surfaceId must be a non-empty string", {
        code: "mount-failed",
        surface,
      });
    }
    if (this.mounted.has(surfaceId)) {
      throw new EmbedError(`surface "${surfaceId}" is already mounted`, {
        code: "already-mounted",
        surface,
      });
    }

    const state = normalizeSurfaceState(surface, options.state);
    const granted = sanitizeEmbedCapabilities([
      ...this.grantedCapabilities,
      ...(options.capabilities ?? []),
    ]);

    for (const capability of module.requiredCapabilities ?? []) {
      if (!granted.includes(capability)) {
        throw new EmbedError(`missing capability "${capability}" for surface "${surface}"`, {
          code: "capability-missing",
          surface,
          details: { capability },
        });
      }
    }

    let view: EmbedView;
    try {
      view = this.adapter.createView({ surface, surfaceId, title: options.title });
    } catch (error) {
      throw new EmbedError("host adapter failed to create a surface view", {
        code: "mount-failed",
        surface,
        cause: error,
      });
    }

    const controller = new AbortController();
    const context: EmbedMountContext<TSurface> = {
      surface,
      surfaceId,
      title: options.title,
      state: state as Readonly<EmbedSurfaceStates[TSurface]>,
      view,
      capabilities: Object.freeze([...granted]),
      events: this.events,
      config: this.config,
      signal: controller.signal,
    };

    let handle: EmbedMountHandle;
    try {
      handle = await module.mount(context);
    } catch (error) {
      controller.abort();
      safeDisposeView(view);
      throw new EmbedError(`embed module "${module.id}" failed to mount`, {
        code: "mount-failed",
        surface,
        cause: error,
      });
    }

    if (!handle || typeof handle.dispose !== "function") {
      controller.abort();
      safeDisposeView(view);
      throw new EmbedError(`embed module "${module.id}" returned an invalid mount handle`, {
        code: "mount-failed",
        surface,
      });
    }

    this.mounted.set(surfaceId, {
      surfaceId,
      surface,
      view,
      handle,
      controller,
      moduleId: module.id,
    });
    this.events.publish("embed.surface.mounted", { surfaceId, surface });

    return {
      id: surfaceId,
      surface,
      view,
      update: (payload: unknown) => {
        const record = this.mounted.get(surfaceId);
        if (!record) {
          throw new EmbedError(`surface "${surfaceId}" is not mounted`, {
            code: "not-mounted",
            surface,
          });
        }
        if (typeof record.handle.update !== "function") {
          throw new EmbedError(`embed module "${record.moduleId}" does not support update()`, {
            code: "update-unsupported",
            surface,
          });
        }
        record.handle.update(payload);
      },
      unmount: () => {
        this.teardown(surfaceId, "manual");
      },
    };
  }

  /** Explicit teardown. Throws when the surface is unknown. */
  unmount(surfaceId: string): void {
    if (!this.teardown(surfaceId, "manual")) {
      throw new EmbedError(`surface "${surfaceId}" is not mounted`, { code: "not-mounted" });
    }
  }

  /** Tears down every mounted surface, newest first. */
  dispose(): void {
    this.disposed = true;
    for (const surfaceId of [...this.mounted.keys()].reverse()) {
      this.teardown(surfaceId, "host-dispose");
    }
  }

  private teardown(surfaceId: string, reason: EmbedTeardownReason): boolean {
    const record = this.mounted.get(surfaceId);
    if (!record) return false;
    this.mounted.delete(surfaceId);
    record.controller.abort();
    try {
      record.handle.dispose();
    } catch (error) {
      this.adapter.onError?.(
        new EmbedError("embed module dispose() threw during teardown", {
          code: "mount-failed",
          surface: record.surface,
          cause: error,
        }),
      );
    }
    safeDisposeView(record.view);
    this.events.publish("embed.surface.unmounted", {
      surfaceId: record.surfaceId,
      surface: record.surface,
    });
    void reason;
    return true;
  }
}

function safeDisposeView(view: EmbedView): void {
  try {
    view.dispose();
  } catch {
    // Teardown must always complete.
  }
}

export function createEmbedHost(options: EmbedHostOptions): EmbedHost {
  return new EmbedHost(options);
}