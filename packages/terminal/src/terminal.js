/**
 * Moonwitness Terminal Module
 * xterm.js-compatible terminal adapter with native Tauri transport abstraction.
 * Supports resize, input/output streaming, and fail-closed process startup.
 */
export const TERMINAL_COMMANDS = [
    "terminal:start",
    "terminal:write",
    "terminal:resize",
    "terminal:stop",
];
export const TERMINAL_EVENTS = {
    output: "terminal:output",
    exit: "terminal:exit",
    resize: "terminal:resized",
};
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
];
export function validateTerminalDimensions(dimensions) {
    if (!Number.isInteger(dimensions.cols) || !Number.isInteger(dimensions.rows)) {
        throw new Error("Terminal dimensions must be integers");
    }
    if (dimensions.cols < 1 || dimensions.rows < 1 || dimensions.cols > 500 || dimensions.rows > 500) {
        throw new Error("Terminal dimensions must be between 1 and 500");
    }
}
export function validateTerminalSessionId(sessionId) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) {
        throw new Error("Terminal session ID must be alphanumeric with optional dash/underscore");
    }
}
export function validateTerminalStartup(command, args, cwd, env) {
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
export class Terminal {
    transport = null;
    dimensions;
    dataCallbacks = [];
    resizeCallbacks = [];
    exitCallbacks = [];
    disposed = false;
    constructor(options = {}) {
        const dimensions = {
            cols: options.cols ?? 80,
            rows: options.rows ?? 24,
        };
        validateTerminalDimensions(dimensions);
        this.dimensions = dimensions;
    }
    attachTransport(transport) {
        if (this.transport) {
            throw new Error("Terminal already has a transport attached");
        }
        this.transport = transport;
        transport.onData((data) => this.emitData(data));
        transport.onExit((code, signal) => this.emitExit(code, signal));
    }
    write(data) {
        if (this.disposed)
            return;
        if (this.transport) {
            this.transport.write(data).catch(() => { });
        }
    }
    resize(dimensions) {
        if (this.disposed)
            return;
        validateTerminalDimensions(dimensions);
        this.dimensions = { ...dimensions };
        this.emitResize(this.dimensions);
        if (this.transport) {
            this.transport.resize(this.dimensions).catch(() => { });
        }
    }
    getDimensions() {
        return { ...this.dimensions };
    }
    onData(callback) {
        this.dataCallbacks.push(callback);
    }
    onResize(callback) {
        this.resizeCallbacks.push(callback);
    }
    onExit(callback) {
        this.exitCallbacks.push(callback);
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.dataCallbacks = [];
        this.resizeCallbacks = [];
        this.exitCallbacks = [];
        if (this.transport) {
            this.transport.close().catch(() => { });
            this.transport = null;
        }
    }
    emitData(data) {
        for (const cb of this.dataCallbacks) {
            try {
                cb(data);
            }
            catch { }
        }
    }
    emitResize(dimensions) {
        for (const cb of this.resizeCallbacks) {
            try {
                cb(dimensions);
            }
            catch { }
        }
    }
    emitExit(code, signal) {
        for (const cb of this.exitCallbacks) {
            try {
                cb(code, signal);
            }
            catch { }
        }
    }
}
export function createTerminal(options) {
    return new Terminal(options);
}
export class MockTerminalTransport {
    dataCallback = null;
    exitCallback = null;
    closed = false;
    async write(data) {
        if (this.closed)
            throw new Error("Transport closed");
        if (this.dataCallback)
            this.dataCallback(data);
    }
    async resize(_dimensions) {
        if (this.closed)
            throw new Error("Transport closed");
    }
    async close() {
        this.closed = true;
    }
    onData(callback) {
        this.dataCallback = callback;
    }
    onExit(callback) {
        this.exitCallback = callback;
    }
    simulateData(data) {
        if (this.dataCallback)
            this.dataCallback(data);
    }
    simulateExit(code = 0, signal = null) {
        if (this.exitCallback)
            this.exitCallback(code, signal);
    }
}
export class ProcessTerminalTransport {
    command;
    args;
    options;
    process = null;
    dataCallback = null;
    exitCallback = null;
    constructor(command, args, options = {}) {
        this.command = command;
        this.args = args;
        this.options = options;
        validateTerminalStartup(this.command, this.args, this.options.cwd, this.options.env);
    }
    async write(data) {
        if (!this.process)
            throw new Error("Process not started");
        await this.process.stdin.write(data);
    }
    async resize(dimensions) {
        validateTerminalDimensions(dimensions);
        if (!this.process)
            throw new Error("Process not started");
    }
    async close() {
        if (this.process) {
            this.process.kill("SIGTERM");
            this.process = null;
        }
    }
    onData(callback) {
        this.dataCallback = callback;
    }
    onExit(callback) {
        this.exitCallback = callback;
    }
    async spawn() {
        const { spawn } = await import("node:child_process");
        const child = spawn(this.command, this.args, {
            cwd: this.options.cwd,
            env: { ...process.env, ...this.options.env },
            stdio: ["pipe", "pipe", "pipe"],
        });
        this.process = {
            stdin: { write: (data) => child.stdin.write(data) },
            stdout: { on: (event, cb) => child.stdout?.on(event, cb) },
            stderr: { on: (event, cb) => child.stderr?.on(event, cb) },
            on: (event, cb) => child.on(event, cb),
            kill: (signal) => child.kill(signal),
        };
        this.process.stdout.on("data", (data) => {
            if (this.dataCallback)
                this.dataCallback(data.toString("utf8"));
        });
        this.process.stderr.on("data", (data) => {
            if (this.dataCallback)
                this.dataCallback(data.toString("utf8"));
        });
        this.process.on("exit", (code, signal) => {
            if (this.exitCallback)
                this.exitCallback(code, signal);
        });
    }
}
function createSessionId() {
    const cryptoRef = globalThis.crypto;
    if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
        return `terminal-${cryptoRef.randomUUID()}`;
    }
    return `terminal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
function eventPayload(value) {
    if (value && typeof value === "object" && "payload" in value) {
        return value.payload;
    }
    return value;
}
function isOutputEvent(value) {
    return (value !== null &&
        typeof value === "object" &&
        typeof value.sessionId === "string" &&
        typeof value.data === "string");
}
function isExitEvent(value) {
    return (value !== null &&
        typeof value === "object" &&
        typeof value.sessionId === "string" &&
        ("code" in value || "signal" in value));
}
/**
 * Tauri command transport. The desktop host injects `invoke` and `listen`;
 * this module never imports `@tauri-apps/api`, keeping Bun tests runtime-free.
 */
export class TauriTerminalTransport {
    options;
    sessionId;
    dimensions;
    started = false;
    closed = false;
    startPromise = null;
    unlisteners = [];
    dataCallback = null;
    exitCallback = null;
    constructor(options) {
        this.options = options;
        if (!options || typeof options.invoke !== "function") {
            throw new Error("Fail-closed: invoke function is required");
        }
        const sessionId = options.sessionId ?? createSessionId();
        validateTerminalSessionId(sessionId);
        validateTerminalStartup(options.command ?? "", options.args ?? [], options.cwd, options.env);
        const dimensions = {
            cols: options.cols ?? 80,
            rows: options.rows ?? 24,
        };
        validateTerminalDimensions(dimensions);
        this.sessionId = sessionId;
        this.dimensions = dimensions;
    }
    async start() {
        if (this.closed)
            throw new Error("Transport closed");
        if (this.startPromise)
            return this.startPromise;
        this.startPromise = this.startOnce().catch((error) => {
            this.startPromise = null;
            throw error;
        });
        return this.startPromise;
    }
    async write(data) {
        if (this.closed)
            throw new Error("Transport closed");
        if (!this.started)
            throw new Error("Terminal session not started");
        const response = await this.options.invoke("terminal:write", {
            request: { sessionId: this.sessionId, data },
        });
        this.assertResponse(response, "write");
    }
    async resize(dimensions) {
        validateTerminalDimensions(dimensions);
        if (this.closed)
            throw new Error("Transport closed");
        if (!this.started)
            throw new Error("Terminal session not started");
        const response = await this.options.invoke("terminal:resize", {
            request: {
                sessionId: this.sessionId,
                cols: dimensions.cols,
                rows: dimensions.rows,
            },
        });
        this.assertResponse(response, "resize");
        this.dimensions = { ...dimensions };
    }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        for (const unlisten of this.unlisteners.splice(0)) {
            try {
                unlisten();
            }
            catch { }
        }
        if (!this.started)
            return;
        this.started = false;
        try {
            const response = await this.options.invoke("terminal:stop", {
                request: { sessionId: this.sessionId },
            });
            this.assertResponse(response, "stop");
        }
        catch {
            // Stop is best-effort after listener teardown; the native side reaps exits.
        }
    }
    onData(callback) {
        this.dataCallback = callback;
    }
    onExit(callback) {
        this.exitCallback = callback;
    }
    getDimensions() {
        return { ...this.dimensions };
    }
    async startOnce() {
        await this.installListeners();
        const request = {
            sessionId: this.sessionId,
            command: this.options.command ?? "",
            args: this.options.args ?? [],
            ...(this.options.cwd ? { cwd: this.options.cwd } : {}),
            ...(this.options.env ? { env: this.options.env } : {}),
            cols: this.dimensions.cols,
            rows: this.dimensions.rows,
        };
        const response = await this.options.invoke("terminal:start", {
            request,
        });
        this.assertResponse(response, "start");
        this.started = true;
    }
    async installListeners() {
        if (typeof this.options.listen !== "function")
            return;
        const outputUnlisten = await this.options.listen(TERMINAL_EVENTS.output, (event) => {
            const payload = eventPayload(event);
            if (!isOutputEvent(payload) || payload.sessionId !== this.sessionId || this.closed)
                return;
            if (this.dataCallback)
                this.dataCallback(payload.data);
        });
        if (typeof outputUnlisten === "function")
            this.unlisteners.push(outputUnlisten);
        const exitUnlisten = await this.options.listen(TERMINAL_EVENTS.exit, (event) => {
            const payload = eventPayload(event);
            if (!isExitEvent(payload) || payload.sessionId !== this.sessionId || this.closed)
                return;
            if (this.exitCallback) {
                const code = typeof payload.code === "number" ? payload.code : null;
                const signal = typeof payload.signal === "string" ? payload.signal : null;
                this.exitCallback(code, signal);
            }
        });
        if (typeof exitUnlisten === "function")
            this.unlisteners.push(exitUnlisten);
    }
    assertResponse(response, operation) {
        if (!response || response.success !== true || response.sessionId !== this.sessionId) {
            throw new Error(response?.message || `Terminal ${operation} failed`);
        }
    }
}
export async function createTauriTerminalTransport(options, autoStart = options.autoStart ?? true) {
    const transport = new TauriTerminalTransport(options);
    if (autoStart)
        await transport.start();
    return transport;
}
export async function attachTauriTerminal(terminal, options) {
    const transport = new TauriTerminalTransport(options);
    terminal.attachTransport(transport);
    await transport.start();
    return transport;
}
export default createTerminal;
