/**
 * Moonwitness Terminal Module
 * xterm.js-compatible terminal adapter with native Tauri transport abstraction.
 * Supports resize, input/output streaming, and fail-closed process startup.
 */

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

export interface TerminalOptions {
  cols?: number;
  rows?: number;
  cursorBlink?: boolean;
  convertEol?: boolean;
  scrollback?: number;
  allowTransparency?: boolean;
  theme?: TerminalTheme;
}

export type TerminalInvoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export type TerminalEventEnvelope<T> = {
  payload: T;
};

export type TerminalListen = <T>(
  event: string,
  handler: (event: TerminalEventEnvelope<T> | T) => void,
) => Promise<(() => void) | void>;

export const TERMINAL_COMMANDS = [
  "terminal:start",
  "terminal:write",
  "terminal:resize",
  "terminal:stop",
] as const;

export type TerminalCommandName = (typeof TERMINAL_COMMANDS)[number];

export const TERMINAL_EVENTS = {
  output: "terminal:output",
  exit: "terminal:exit",
  resize: "terminal:resized",
} as const;

export interface TauriTerminalOutputEvent {
  sessionId: string;
  data: string;
}

export interface TauriTerminalExitEvent {
  sessionId: string;
  code: number | null;
  signal: string | null;
}

export interface TauriTerminalResizeEvent {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface TauriTerminalStartRequest {
  sessionId: string;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  cols: number;
  rows: number;
}

export interface TauriTerminalWriteRequest {
  sessionId: string;
  data: string;
}

export interface TauriTerminalResizeRequest {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface TauriTerminalStopRequest {
  sessionId: string;
}

export interface TauriTerminalOptions {
  invoke: TerminalInvoke;
  listen?: TerminalListen;
  sessionId?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
  autoStart?: boolean;
}

export interface TauriTerminalResponse {
  success: boolean;
  sessionId: string;
  message?: string | null;
}

const RESTRICTED_ARGUMENT_PATTERNS = [
  "..",
  "~",
  "$(",
  "`",
  "|",
  ";",
  "&",
  ">",
  "<",
  "${",
] as const;

export function validateTerminalDimensions(dimensions: TerminalDimensions): void {
  if (!Number.isInteger(dimensions.cols) || !Number.isInteger(dimensions.rows)) {
    throw new Error("Terminal dimensions must be integers");
  }
  if (dimensions.cols < 1 || dimensions.rows < 1 || dimensions.cols > 500 || dimensions.rows > 500) {
    throw new Error("Terminal dimensions must be between 1 and 500");
  }
}

export function validateTerminalSessionId(sessionId: string): void {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) {
    throw new Error("Terminal session ID must be alphanumeric with optional dash/underscore");
  }
}

export function validateTerminalStartup(
  command: string,
  args: readonly string[],
  cwd?: string,
  env?: Record<string, string>,
): void {
  if (!command || !command.trim()) {
    throw new Error("Fail-closed: command must be a non-empty string");
  }
  if (command.includes("\0") || command.includes("\x00")) {
    throw new Error("Fail-closed: command must not contain NUL bytes");
  }
  if (args.some((arg) => arg.includes("\0") || arg.includes("\x00"))) {
    throw new Error("Fail-closed: arguments must not contain NUL bytes");
  }
  for (const arg of args) {
    for (const pattern of RESTRICTED_ARGUMENT_PATTERNS) {
      if (arg.includes(pattern)) {
        throw new Error(`Fail-closed: argument contains restricted pattern: ${pattern}`);
      }
    }
  }
  if (cwd !== undefined && (cwd.includes("\0") || cwd.includes("\x00"))) {
    throw new Error("Fail-closed: cwd must not contain NUL bytes");
  }
  if (env) {
    for (const [key, value] of Object.entries(env)) {
      if (!key || key.includes("\0") || key.includes("=") || value.includes("\0")) {
        throw new Error("Fail-closed: environment entries must be valid");
      }
    }
  }
}

export interface TerminalTheme {
  background?: string;
  foreground?: string;
  cursor?: string;
  cursorAccent?: string;
  selection?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

export interface ITerminalTransport {
  write(data: string): Promise<void>;
  resize(dimensions: TerminalDimensions): Promise<void>;
  close(): Promise<void>;
  onData(callback: (data: string) => void): void;
  onExit(callback: (code: number | null, signal: string | null) => void): void;
}

export interface ITerminalHost {
  write(data: string): void;
  resize(dimensions: TerminalDimensions): void;
  dispose(): void;
  onData(callback: (data: string) => void): void;
  onResize(callback: (dimensions: TerminalDimensions) => void): void;
  onExit(callback: (code: number | null, signal: string | null) => void): void;
}

export class Terminal implements ITerminalHost {
  private transport: ITerminalTransport | null = null;
  private dimensions: TerminalDimensions;
  private dataCallbacks: ((data: string) => void)[] = [];
  private resizeCallbacks: ((dimensions: TerminalDimensions) => void)[] = [];
  private exitCallbacks: ((code: number | null, signal: string | null) => void)[] = [];
  private disposed = false;

  constructor(options: TerminalOptions = {}) {
    const dimensions = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
    };
    validateTerminalDimensions(dimensions);
    this.dimensions = dimensions;
  }

  attachTransport(transport: ITerminalTransport): void {
    if (this.transport) {
      throw new Error("Terminal already has a transport attached");
    }
    this.transport = transport;
    transport.onData((data) => this.emitData(data));
    transport.onExit((code, signal) => this.emitExit(code, signal));
  }

  write(data: string): void {
    if (this.disposed) return;
    if (this.transport) {
      this.transport.write(data).catch(() => {});
    }
  }

  resize(dimensions: TerminalDimensions): void {
    if (this.disposed) return;
    validateTerminalDimensions(dimensions);
    this.dimensions = { ...dimensions };
    this.emitResize(this.dimensions);
    if (this.transport) {
      this.transport.resize(this.dimensions).catch(() => {});
    }
  }

  getDimensions(): TerminalDimensions {
    return { ...this.dimensions };
  }

  onData(callback: (data: string) => void): void {
    this.dataCallbacks.push(callback);
  }

  onResize(callback: (dimensions: TerminalDimensions) => void): void {
    this.resizeCallbacks.push(callback);
  }

  onExit(callback: (code: number | null, signal: string | null) => void): void {
    this.exitCallbacks.push(callback);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dataCallbacks = [];
    this.resizeCallbacks = [];
    this.exitCallbacks = [];
    if (this.transport) {
      this.transport.close().catch(() => {});
      this.transport = null;
    }
  }

  private emitData(data: string): void {
    for (const cb of this.dataCallbacks) {
      try {
        cb(data);
      } catch {}
    }
  }

  private emitResize(dimensions: TerminalDimensions): void {
    for (const cb of this.resizeCallbacks) {
      try {
        cb(dimensions);
      } catch {}
    }
  }

  private emitExit(code: number | null, signal: string | null): void {
    for (const cb of this.exitCallbacks) {
      try {
        cb(code, signal);
      } catch {}
    }
  }
}

export function createTerminal(options?: TerminalOptions): Terminal {
  return new Terminal(options);
}

export class MockTerminalTransport implements ITerminalTransport {
  private dataCallback: ((data: string) => void) | null = null;
  private exitCallback: ((code: number | null, signal: string | null) => void) | null = null;
  private closed = false;

  async write(data: string): Promise<void> {
    if (this.closed) throw new Error("Transport closed");
    if (this.dataCallback) this.dataCallback(data);
  }

  async resize(_dimensions: TerminalDimensions): Promise<void> {
    if (this.closed) throw new Error("Transport closed");
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  onData(callback: (data: string) => void): void {
    this.dataCallback = callback;
  }

  onExit(callback: (code: number | null, signal: string | null) => void): void {
    this.exitCallback = callback;
  }

  simulateData(data: string): void {
    if (this.dataCallback) this.dataCallback(data);
  }

  simulateExit(code: number | null = 0, signal: string | null = null): void {
    if (this.exitCallback) this.exitCallback(code, signal);
  }
}

export class ProcessTerminalTransport implements ITerminalTransport {
  private process: {
    stdin: { write: (data: string) => boolean | Promise<boolean> };
    stdout: { on: (event: string, cb: (data: Buffer) => void) => void };
    stderr: { on: (event: string, cb: (data: Buffer) => void) => void };
    on: (event: string, cb: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
    kill: (signal?: NodeJS.Signals | string) => void;
  } | null = null;
  private dataCallback: ((data: string) => void) | null = null;
  private exitCallback: ((code: number | null, signal: string | null) => void) | null = null;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly options: { cwd?: string; env?: Record<string, string> } = {}
  ) {
    validateTerminalStartup(this.command, this.args, this.options.cwd, this.options.env);
  }

  async write(data: string): Promise<void> {
    if (!this.process) throw new Error("Process not started");
    await this.process.stdin.write(data);
  }

  async resize(dimensions: TerminalDimensions): Promise<void> {
    validateTerminalDimensions(dimensions);
    if (!this.process) throw new Error("Process not started");
  }

  async close(): Promise<void> {
    if (this.process) {
      this.process.kill("SIGTERM");
      this.process = null;
    }
  }

  onData(callback: (data: string) => void): void {
    this.dataCallback = callback;
  }

  onExit(callback: (code: number | null, signal: string | null) => void): void {
    this.exitCallback = callback;
  }

  async spawn(): Promise<void> {
    const { spawn } = await import("node:child_process");
    const child = spawn(this.command, this.args, {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = {
      stdin: { write: (data: string) => child.stdin.write(data) },
      stdout: { on: (event: string, cb: (data: Buffer) => void) => child.stdout?.on(event, cb) },
      stderr: { on: (event: string, cb: (data: Buffer) => void) => child.stderr?.on(event, cb) },
      on: (
        event: string,
        cb: (code: number | null, signal: NodeJS.Signals | null) => void,
      ) => child.on(event, cb),
      kill: (signal?: NodeJS.Signals | string) => child.kill(signal as NodeJS.Signals),
    };

    this.process.stdout.on("data", (data: Buffer) => {
      if (this.dataCallback) this.dataCallback(data.toString("utf8"));
    });
    this.process.stderr.on("data", (data: Buffer) => {
      if (this.dataCallback) this.dataCallback(data.toString("utf8"));
    });
    this.process.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.exitCallback) this.exitCallback(code, signal);
    });
  }
}

function createSessionId(): string {
  const cryptoRef = globalThis.crypto as Crypto | undefined;
  if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
    return `terminal-${cryptoRef.randomUUID()}`;
  }
  return `terminal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function eventPayload<T>(value: TerminalEventEnvelope<T> | T): T {
  if (value && typeof value === "object" && "payload" in value) {
    return (value as TerminalEventEnvelope<T>).payload;
  }
  return value as T;
}

function isOutputEvent(value: unknown): value is TauriTerminalOutputEvent {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as TauriTerminalOutputEvent).sessionId === "string" &&
    typeof (value as TauriTerminalOutputEvent).data === "string"
  );
}

function isExitEvent(value: unknown): value is TauriTerminalExitEvent {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as TauriTerminalExitEvent).sessionId === "string" &&
    ("code" in value || "signal" in value)
  );
}

/**
 * Tauri command transport. The desktop host injects `invoke` and `listen`;
 * this module never imports `@tauri-apps/api`, keeping Bun tests runtime-free.
 */
export class TauriTerminalTransport implements ITerminalTransport {
  readonly sessionId: string;
  private dimensions: TerminalDimensions;
  private started = false;
  private closed = false;
  private startPromise: Promise<void> | null = null;
  private unlisteners: (() => void)[] = [];
  private dataCallback: ((data: string) => void) | null = null;
  private exitCallback: ((code: number | null, signal: string | null) => void) | null = null;

  constructor(private readonly options: TauriTerminalOptions) {
    if (!options || typeof options.invoke !== "function") {
      throw new Error("Fail-closed: invoke function is required");
    }
    const sessionId = options.sessionId ?? createSessionId();
    validateTerminalSessionId(sessionId);
    validateTerminalStartup(
      options.command ?? "",
      options.args ?? [],
      options.cwd,
      options.env,
    );
    const dimensions = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
    };
    validateTerminalDimensions(dimensions);
    this.sessionId = sessionId;
    this.dimensions = dimensions;
  }

  async start(): Promise<void> {
    if (this.closed) throw new Error("Transport closed");
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startOnce().catch((error) => {
      this.startPromise = null;
      throw error;
    });
    return this.startPromise;
  }

  async write(data: string): Promise<void> {
    if (this.closed) throw new Error("Transport closed");
    if (!this.started) throw new Error("Terminal session not started");
    const response = await this.options.invoke<TauriTerminalResponse>("terminal:write", {
      request: { sessionId: this.sessionId, data } satisfies TauriTerminalWriteRequest,
    });
    this.assertResponse(response, "write");
  }

  async resize(dimensions: TerminalDimensions): Promise<void> {
    validateTerminalDimensions(dimensions);
    if (this.closed) throw new Error("Transport closed");
    if (!this.started) throw new Error("Terminal session not started");
    const response = await this.options.invoke<TauriTerminalResponse>("terminal:resize", {
      request: {
        sessionId: this.sessionId,
        cols: dimensions.cols,
        rows: dimensions.rows,
      } satisfies TauriTerminalResizeRequest,
    });
    this.assertResponse(response, "resize");
    this.dimensions = { ...dimensions };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const unlisten of this.unlisteners.splice(0)) {
      try {
        unlisten();
      } catch {}
    }
    if (!this.started) return;
    this.started = false;
    try {
      const response = await this.options.invoke<TauriTerminalResponse>("terminal:stop", {
        request: { sessionId: this.sessionId } satisfies TauriTerminalStopRequest,
      });
      this.assertResponse(response, "stop");
    } catch {
      // Stop is best-effort after listener teardown; the native side reaps exits.
    }
  }

  onData(callback: (data: string) => void): void {
    this.dataCallback = callback;
  }

  onExit(callback: (code: number | null, signal: string | null) => void): void {
    this.exitCallback = callback;
  }

  getDimensions(): TerminalDimensions {
    return { ...this.dimensions };
  }

  private async startOnce(): Promise<void> {
    await this.installListeners();
    const request: TauriTerminalStartRequest = {
      sessionId: this.sessionId,
      command: this.options.command ?? "",
      args: this.options.args ?? [],
      ...(this.options.cwd ? { cwd: this.options.cwd } : {}),
      ...(this.options.env ? { env: this.options.env } : {}),
      cols: this.dimensions.cols,
      rows: this.dimensions.rows,
    };
    const response = await this.options.invoke<TauriTerminalResponse>("terminal:start", {
      request,
    });
    this.assertResponse(response, "start");
    this.started = true;
  }

  private async installListeners(): Promise<void> {
    if (typeof this.options.listen !== "function") return;
    const outputUnlisten = await this.options.listen<unknown>(TERMINAL_EVENTS.output, (event) => {
      const payload = eventPayload<unknown>(event);
      if (!isOutputEvent(payload) || payload.sessionId !== this.sessionId || this.closed) return;
      if (this.dataCallback) this.dataCallback(payload.data);
    });
    if (typeof outputUnlisten === "function") this.unlisteners.push(outputUnlisten);

    const exitUnlisten = await this.options.listen<unknown>(TERMINAL_EVENTS.exit, (event) => {
      const payload = eventPayload<unknown>(event);
      if (!isExitEvent(payload) || payload.sessionId !== this.sessionId || this.closed) return;
      if (this.exitCallback) {
        const code = typeof payload.code === "number" ? payload.code : null;
        const signal = typeof payload.signal === "string" ? payload.signal : null;
        this.exitCallback(code, signal);
      }
    });
    if (typeof exitUnlisten === "function") this.unlisteners.push(exitUnlisten);
  }

  private assertResponse(response: TauriTerminalResponse | null | undefined, operation: string): void {
    if (!response || response.success !== true || response.sessionId !== this.sessionId) {
      throw new Error(response?.message || `Terminal ${operation} failed`);
    }
  }
}

export async function createTauriTerminalTransport(
  options: TauriTerminalOptions,
  autoStart: boolean = options.autoStart ?? true,
): Promise<TauriTerminalTransport> {
  const transport = new TauriTerminalTransport(options);
  if (autoStart) await transport.start();
  return transport;
}

export async function attachTauriTerminal(
  terminal: Terminal,
  options: TauriTerminalOptions,
): Promise<TauriTerminalTransport> {
  const transport = new TauriTerminalTransport(options);
  terminal.attachTransport(transport);
  await transport.start();
  return transport;
}

export default createTerminal;
