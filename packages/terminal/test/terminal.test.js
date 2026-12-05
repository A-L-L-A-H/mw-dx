/**
 * Moonwitness Terminal Module Tests
 */
import { test, expect, describe, beforeEach, afterEach } from 'bun:test';
import { Terminal, MockTerminalTransport, ProcessTerminalTransport, TauriTerminalTransport, attachTauriTerminal, createTauriTerminalTransport, validateTerminalDimensions, validateTerminalSessionId, validateTerminalStartup, TERMINAL_COMMANDS, TERMINAL_EVENTS, createTerminal, } from '../src/terminal';
describe('validation helpers', () => {
    test('validateTerminalDimensions accepts 1..=500 integers only', () => {
        expect(() => validateTerminalDimensions({ cols: 1, rows: 1 })).not.toThrow();
        expect(() => validateTerminalDimensions({ cols: 500, rows: 500 })).not.toThrow();
        expect(() => validateTerminalDimensions({ cols: 0, rows: 24 })).toThrow('Terminal dimensions must be between 1 and 500');
        expect(() => validateTerminalDimensions({ cols: 80.5, rows: 24 })).toThrow('Terminal dimensions must be integers');
    });
    test('validateTerminalSessionId rejects unsafe IDs', () => {
        expect(() => validateTerminalSessionId('terminal_1-A')).not.toThrow();
        expect(() => validateTerminalSessionId('bad id')).toThrow();
        expect(() => validateTerminalSessionId('../escape')).toThrow();
        expect(() => validateTerminalSessionId('a'.repeat(65))).toThrow();
    });
    test('validateTerminalStartup validates cwd and env', () => {
        expect(() => validateTerminalStartup('cmd', ['arg'], '/tmp', { TERM: 'xterm' })).not.toThrow();
        expect(() => validateTerminalStartup('cmd', [], '/tmp\0')).toThrow('Fail-closed: cwd must not contain NUL bytes');
        expect(() => validateTerminalStartup('cmd', [], undefined, { 'BAD=KEY': 'x' })).toThrow('Fail-closed: environment entries must be valid');
        expect(() => validateTerminalStartup('cmd', ['${HOME}'])).toThrow('Fail-closed: argument contains restricted pattern: ${');
    });
});
describe('Terminal', () => {
    let terminal;
    beforeEach(() => {
        terminal = new Terminal({ cols: 80, rows: 24 });
    });
    afterEach(() => {
        terminal.dispose();
    });
    describe('construction', () => {
        test('creates terminal with default dimensions', () => {
            const t = new Terminal();
            expect(t.getDimensions()).toEqual({ cols: 80, rows: 24 });
            t.dispose();
        });
        test('creates terminal with custom dimensions', () => {
            const t = new Terminal({ cols: 120, rows: 40 });
            expect(t.getDimensions()).toEqual({ cols: 120, rows: 40 });
            t.dispose();
        });
        test('createTerminal factory works', () => {
            const t = createTerminal({ cols: 100, rows: 30 });
            expect(t.getDimensions()).toEqual({ cols: 100, rows: 30 });
            t.dispose();
        });
    });
    describe('transport attachment', () => {
        test('attaches mock transport', () => {
            const transport = new MockTerminalTransport();
            terminal.attachTransport(transport);
            expect(() => terminal.attachTransport(new MockTerminalTransport())).toThrow();
        });
        test('rejects double attachment', () => {
            terminal.attachTransport(new MockTerminalTransport());
            expect(() => terminal.attachTransport(new MockTerminalTransport())).toThrow('Terminal already has a transport attached');
        });
    });
    describe('write', () => {
        test('writes data through transport', async () => {
            const transport = new MockTerminalTransport();
            const received = [];
            terminal.onData((d) => received.push(d));
            terminal.attachTransport(transport);
            terminal.write('hello');
            terminal.write(' world');
            await new Promise((r) => setTimeout(r, 10));
            expect(received.join('')).toBe('hello world');
        });
        test('write after dispose is no-op', () => {
            const transport = new MockTerminalTransport();
            terminal.attachTransport(transport);
            terminal.dispose();
            expect(() => terminal.write('x')).not.toThrow();
        });
    });
    describe('resize', () => {
        test('updates dimensions and notifies callbacks', () => {
            const dims = [];
            terminal.onResize((d) => dims.push(d));
            terminal.resize({ cols: 100, rows: 30 });
            expect(terminal.getDimensions()).toEqual({ cols: 100, rows: 30 });
            expect(dims).toHaveLength(1);
            expect(dims[0]).toEqual({ cols: 100, rows: 30 });
        });
        test('resizes transport if attached', async () => {
            const transport = new MockTerminalTransport();
            let resized = false;
            const originalResize = transport.resize.bind(transport);
            transport.resize = async (d) => {
                resized = true;
                expect(d).toEqual({ cols: 120, rows: 50 });
                await originalResize(d);
            };
            terminal.attachTransport(transport);
            terminal.resize({ cols: 120, rows: 50 });
            await new Promise((r) => setTimeout(r, 10));
            expect(resized).toBe(true);
        });
    });
    describe('callbacks', () => {
        test('onData receives data from transport', () => {
            const transport = new MockTerminalTransport();
            const received = [];
            terminal.onData((d) => received.push(d));
            terminal.attachTransport(transport);
            transport.simulateData('test data');
            expect(received).toEqual(['test data']);
        });
        test('onExit receives exit from transport', () => {
            const transport = new MockTerminalTransport();
            let exitCode = null;
            let exitSignal = null;
            terminal.onExit((code, signal) => {
                exitCode = code;
                exitSignal = signal;
            });
            terminal.attachTransport(transport);
            transport.simulateExit(0, null);
            expect(exitCode).toBe(0);
            expect(exitSignal).toBeNull();
        });
        test('multiple callbacks all fire', () => {
            const transport = new MockTerminalTransport();
            const a = [];
            const b = [];
            terminal.onData((d) => a.push(d));
            terminal.onData((d) => b.push(d));
            terminal.attachTransport(transport);
            transport.simulateData('x');
            expect(a).toEqual(['x']);
            expect(b).toEqual(['x']);
        });
    });
    describe('dispose', () => {
        test('disposes cleanly', () => {
            const transport = new MockTerminalTransport();
            terminal.attachTransport(transport);
            terminal.dispose();
            expect(terminal.getDimensions()).toEqual({ cols: 80, rows: 24 });
        });
        test('double dispose is safe', () => {
            terminal.dispose();
            terminal.dispose();
        });
        test('callbacks cleared on dispose', () => {
            const transport = new MockTerminalTransport();
            let called = false;
            terminal.onData(() => {
                called = true;
            });
            terminal.attachTransport(transport);
            terminal.dispose();
            transport.simulateData('x');
            expect(called).toBe(false);
        });
    });
});
describe('MockTerminalTransport', () => {
    test('write and simulateData work', async () => {
        const transport = new MockTerminalTransport();
        const received = [];
        transport.onData((d) => received.push(d));
        await transport.write('abc');
        transport.simulateData('def');
        expect(received).toEqual(['abc', 'def']);
    });
    test('close prevents further writes', async () => {
        const transport = new MockTerminalTransport();
        await transport.close();
        await expect(transport.write('x')).rejects.toThrow('Transport closed');
    });
    test('resize after close throws', async () => {
        const transport = new MockTerminalTransport();
        await transport.close();
        await expect(transport.resize({ cols: 10, rows: 10 })).rejects.toThrow('Transport closed');
    });
    test('simulateExit triggers callback', () => {
        const transport = new MockTerminalTransport();
        let code = null;
        let signal = null;
        transport.onExit((c, s) => {
            code = c;
            signal = s;
        });
        transport.simulateExit(1, 'SIGTERM');
        expect(code).toBe(1);
        expect(signal).toBe('SIGTERM');
    });
});
describe('ProcessTerminalTransport fail-closed startup', () => {
    test('rejects empty command', () => {
        expect(() => new ProcessTerminalTransport('', ['arg'])).toThrow('Fail-closed: command must be a non-empty string');
    });
    test('rejects whitespace-only command', () => {
        expect(() => new ProcessTerminalTransport('   ', ['arg'])).toThrow('Fail-closed: command must be a non-empty string');
    });
    test('rejects NUL bytes in args', () => {
        expect(() => new ProcessTerminalTransport('cmd', ['arg\0'])).toThrow('Fail-closed: arguments must not contain NUL bytes');
    });
    test('rejects path traversal patterns', () => {
        expect(() => new ProcessTerminalTransport('cmd', ['../etc/passwd'])).toThrow('Fail-closed: argument contains restricted pattern');
    });
    test('rejects shell metacharacters', () => {
        expect(() => new ProcessTerminalTransport('cmd', ['$(rm -rf /)'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['`id`'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['foo; bar'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['foo | bar'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['foo & bar'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['foo > bar'])).toThrow('Fail-closed: argument contains restricted pattern');
        expect(() => new ProcessTerminalTransport('cmd', ['foo < bar'])).toThrow('Fail-closed: argument contains restricted pattern');
    });
    test('accepts safe command and args', () => {
        expect(() => new ProcessTerminalTransport('cmd', ['arg1', 'arg2'])).not.toThrow();
    });
    test('accepts paths without traversal', () => {
        expect(() => new ProcessTerminalTransport('cmd', ['/home/user/file', 'relative/path'])).not.toThrow();
    });
});
describe('TauriTerminalTransport', () => {
    let calls;
    let handlers;
    let unlistenCount;
    let invoke;
    let listen;
    let transport;
    let terminal;
    beforeEach(() => {
        calls = [];
        handlers = new Map();
        unlistenCount = 0;
        invoke = async (command, args) => {
            calls.push({ command, args });
            if (command === 'terminal:start' || command === 'terminal:write' || command === 'terminal:resize' || command === 'terminal:stop') {
                const request = args?.request;
                return { success: true, sessionId: request.sessionId ?? '', message: command };
            }
            throw new Error(`unexpected command: ${command}`);
        };
        listen = async (event, handler) => {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
            return () => {
                unlistenCount += 1;
            };
        };
        transport = null;
        terminal = null;
    });
    afterEach(async () => {
        if (transport)
            await transport.close();
        if (terminal)
            terminal.dispose();
    });
    test('uses exact Tauri command names and camelCase request payload', async () => {
        transport = new TauriTerminalTransport({
            invoke,
            sessionId: 'session-1',
            command: 'cmd',
            args: ['arg1'],
            cols: 100,
            rows: 30,
        });
        await transport.start();
        await transport.write('hello');
        await transport.resize({ cols: 120, rows: 40 });
        expect(calls.map((call) => call.command)).toEqual([
            'terminal:start',
            'terminal:write',
            'terminal:resize',
        ]);
        expect(calls[0]?.args?.request).toEqual({
            sessionId: 'session-1',
            command: 'cmd',
            args: ['arg1'],
            cols: 100,
            rows: 30,
        });
        expect(calls[1]?.args?.request).toEqual({ sessionId: 'session-1', data: 'hello' });
        expect(calls[2]?.args?.request).toEqual({ sessionId: 'session-1', cols: 120, rows: 40 });
        expect(transport.getDimensions()).toEqual({ cols: 120, rows: 40 });
    });
    test('streams output events and exit events to callbacks', async () => {
        const output = [];
        const exits = [];
        transport = new TauriTerminalTransport({
            invoke,
            listen,
            sessionId: 'session-2',
            command: 'cmd',
            args: [],
        });
        transport.onData((data) => output.push(data));
        transport.onExit((code, signal) => exits.push([code, signal]));
        await transport.start();
        const outputEvent = { sessionId: 'session-2', data: 'chunk' };
        const exitEvent = { sessionId: 'session-2', code: 7, signal: null };
        handlers.get(TERMINAL_EVENTS.output)?.[0]?.({ payload: outputEvent });
        handlers.get(TERMINAL_EVENTS.exit)?.[0]?.({ payload: exitEvent });
        handlers.get(TERMINAL_EVENTS.output)?.[0]?.({ payload: { ...outputEvent, sessionId: 'other' } });
        expect(output).toEqual(['chunk']);
        expect(exits).toEqual([[7, null]]);
    });
    test('close stops session and unlistens exactly once', async () => {
        transport = new TauriTerminalTransport({
            invoke,
            listen,
            sessionId: 'session-3',
            command: 'cmd',
            args: [],
        });
        await transport.start();
        await transport.close();
        await transport.close();
        expect(calls.at(-1)?.command).toBe('terminal:stop');
        expect(calls.at(-1)?.args?.request).toEqual({ sessionId: 'session-3' });
        expect(unlistenCount).toBe(2);
    });
    test('fails closed before invoking for invalid startup', () => {
        expect(() => new TauriTerminalTransport({
            invoke,
            sessionId: '../escape',
            command: 'cmd',
            args: [],
        })).toThrow('Terminal session ID must be alphanumeric');
        expect(() => new TauriTerminalTransport({
            invoke,
            command: '',
            args: [],
        })).toThrow('Fail-closed: command must be a non-empty string');
        expect(() => new TauriTerminalTransport({
            invoke,
            command: 'cmd',
            args: ['foo | bar'],
        })).toThrow('Fail-closed: argument contains restricted pattern');
        expect(calls).toHaveLength(0);
    });
    test('createTauriTerminalTransport supports explicit no-autostart', async () => {
        transport = await createTauriTerminalTransport({
            invoke,
            sessionId: 'session-4',
            command: 'cmd',
            args: [],
        }, false);
        expect(calls).toHaveLength(0);
        await transport.start();
        expect(calls[0]?.command).toBe('terminal:start');
    });
    test('attachTauriTerminal wires native transport into xterm host', async () => {
        terminal = new Terminal({ cols: 80, rows: 24 });
        transport = await attachTauriTerminal(terminal, {
            invoke,
            listen,
            sessionId: 'session-5',
            command: 'cmd',
            args: [],
        });
        terminal.write('typed');
        terminal.resize({ cols: 90, rows: 25 });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(calls.map((call) => call.command)).toEqual([
            'terminal:start',
            'terminal:write',
            'terminal:resize',
        ]);
    });
});
describe('contract constants and interface compliance', () => {
    test('exposes exact Tauri command and event names', () => {
        expect(TERMINAL_COMMANDS).toEqual([
            'terminal:start',
            'terminal:write',
            'terminal:resize',
            'terminal:stop',
        ]);
        expect(TERMINAL_EVENTS).toEqual({
            output: 'terminal:output',
            exit: 'terminal:exit',
            resize: 'terminal:resized',
        });
    });
    test('Terminal implements ITerminalHost', () => {
        const t = new Terminal();
        expect(typeof t.write).toBe('function');
        expect(typeof t.resize).toBe('function');
        expect(typeof t.dispose).toBe('function');
        expect(typeof t.onData).toBe('function');
        expect(typeof t.onResize).toBe('function');
        expect(typeof t.onExit).toBe('function');
        t.dispose();
    });
    test('MockTerminalTransport implements ITerminalTransport', () => {
        const t = new MockTerminalTransport();
        expect(typeof t.write).toBe('function');
        expect(typeof t.resize).toBe('function');
        expect(typeof t.close).toBe('function');
        expect(typeof t.onData).toBe('function');
        expect(typeof t.onExit).toBe('function');
    });
    test('ProcessTerminalTransport implements ITerminalTransport', () => {
        const t = new ProcessTerminalTransport('echo', ['hello']);
        expect(typeof t.write).toBe('function');
        expect(typeof t.resize).toBe('function');
        expect(typeof t.close).toBe('function');
        expect(typeof t.onData).toBe('function');
        expect(typeof t.onExit).toBe('function');
    });
});
