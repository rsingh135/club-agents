/**
 * `AcpHandle` (through `AcpAdapter`) against the scripted test-agent running
 * in-process over crossed PassThrough streams: no child process, the
 * `AgentProcessLike` is faked so exits, signals and stdin can be controlled.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';

import {
  agent as acpAgent,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentConnection,
  type AnyMessage,
  type Stream,
} from '@agentclientprotocol/sdk';
import { runAgent, ScriptSchema, type ScriptInput } from '@club-agents/test-agent';
import {
  asKindId,
  type AgentId,
  type AgentKind,
  type HubEventType,
  type PermissionId,
  type TurnId,
} from '@club-agents/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AdapterStartError,
  type AdapterLogLevel,
  type AdapterSink,
  type AgentEventInput,
  type SpawnRequest,
} from '../adapter.js';
import { AcpAdapter } from './acp-adapter.js';
import { tapSessionUpdates, toTurnOutcome, type AcpHandle } from './acp-handle.js';
import type { AgentProcessLike, ProcessExit, SpawnAgentProcessOptions } from './process.js';

// ---------------------------------------------------------------------------
// harness
// ---------------------------------------------------------------------------

const AGENT_ID = 'ag_01ARZ3NDEKTSV4RRFFQ69G5FAV' as AgentId;
const TURN_1 = 'tn_01ARZ3NDEKTSV4RRFFQ69G5FA1' as TurnId;
const TURN_2 = 'tn_01ARZ3NDEKTSV4RRFFQ69G5FA2' as TurnId;

const KIND: AgentKind = {
  id: asKindId('test-agent'),
  name: 'Test agent',
  source: 'builtin',
  launch: { type: 'command', cmd: process.execPath, args: [] },
  installed: true,
};

function toWeb(pass: PassThrough): {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
} {
  return {
    readable: Readable.toWeb(pass) as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(pass) as WritableStream<Uint8Array>,
  };
}

type ConnectAgent = (
  stream: Stream,
  hooks: {
    exit: (code: number) => void;
    log: (message: string) => void;
    /** Write raw bytes to the agent's stdout (lets a test put several messages in one chunk). */
    raw: (text: string) => void;
  },
) => AgentConnection;

interface FakeProcessOptions {
  /** Default `true`: closing stdin makes the "process" exit 0 shortly after. */
  readonly exitOnStdinClose?: boolean;
  /** Default `false`: SIGTERM is ignored (only SIGKILL ends it). */
  readonly ignoreSigterm?: boolean;
}

class FakeProcess implements AgentProcessLike {
  readonly pid = 4242;
  readonly spawnError: Error | null = null;
  readonly stream: Stream;
  readonly exited: Promise<ProcessExit>;
  readonly agentLog: string[] = [];
  readonly signals: NodeJS.Signals[] = [];
  stdinClosed = false;
  /** While `true`, writes to the agent's stdin never complete (a wedged agent that stopped reading). */
  wedged = false;
  private readonly agentConn: AgentConnection;
  private readonly agentToClient = new PassThrough();
  private readonly clientToAgent = new PassThrough();
  private readonly options: FakeProcessOptions;
  private exit: ProcessExit | null = null;
  private resolveExit: (exit: ProcessExit) => void = () => undefined;

  constructor(connect: ConnectAgent, options: FakeProcessOptions = {}) {
    this.options = options;
    this.exited = new Promise<ProcessExit>((resolve) => {
      this.resolveExit = resolve;
    });
    const agentStream = ndJsonStream(
      toWeb(this.agentToClient).writable,
      toWeb(this.clientToAgent).readable,
    );
    const stdin = toWeb(this.clientToAgent).writable.getWriter();
    const wedgeable = new WritableStream<Uint8Array>({
      write: (chunk) => (this.wedged ? new Promise<void>(() => undefined) : stdin.write(chunk)),
      close: () => stdin.close(),
    });
    this.stream = ndJsonStream(wedgeable, toWeb(this.agentToClient).readable);
    this.agentConn = connect(agentStream, {
      exit: (code) => {
        this.die({ exitCode: code, signal: null });
      },
      log: (message) => {
        this.agentLog.push(message);
      },
      raw: (text) => {
        this.agentToClient.write(text);
      },
    });
  }

  get hasExited(): boolean {
    return this.exit !== null;
  }

  /** The agent closes its stdout but keeps running. */
  closeStdout(): void {
    this.agentToClient.end();
  }

  /** The "process" dies: agent side closes, its stdout ends, exit is reported. */
  die(exit: ProcessExit): void {
    if (this.exit !== null) return;
    this.exit = exit;
    this.agentConn.close();
    this.agentToClient.end();
    this.resolveExit(exit);
  }

  recentStderr(lines = 200): string[] {
    return this.agentLog.slice(-lines);
  }

  waitExit(ms: number): Promise<ProcessExit | null> {
    if (this.exit !== null) return Promise.resolve(this.exit);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(null);
      }, ms);
      void this.exited.then((exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
    });
  }

  kill(signal: NodeJS.Signals): boolean {
    if (this.exit !== null) return false;
    this.signals.push(signal);
    if (signal === 'SIGKILL' || this.options.ignoreSigterm !== true) {
      this.die({ exitCode: null, signal });
    }
    return true;
  }

  closeStdin(): void {
    if (this.stdinClosed) return;
    this.stdinClosed = true;
    this.clientToAgent.end();
    if (this.options.exitOnStdinClose !== false) {
      setTimeout(() => {
        this.die({ exitCode: 0, signal: null });
      }, 10);
    }
  }

  async terminate(graceMs: number): Promise<ProcessExit> {
    if (this.exit !== null) return this.exit;
    const step = Math.max(20, Math.floor(graceMs / 2));
    this.closeStdin();
    const afterClose = await this.waitExit(step);
    if (afterClose !== null) return afterClose;
    this.kill('SIGTERM');
    const afterTerm = await this.waitExit(step);
    if (afterTerm !== null) return afterTerm;
    this.kill('SIGKILL');
    return this.exited;
  }
}

const scripted =
  (input: ScriptInput): ConnectAgent =>
  (stream, hooks) =>
    runAgent(stream, ScriptSchema.parse(input), {
      exit: hooks.exit,
      log: hooks.log,
      writeRaw: (line) => {
        hooks.log(`raw: ${line}`);
      },
    });

interface Recorder {
  readonly sink: AdapterSink;
  readonly events: AgentEventInput[];
  readonly logs: Array<{ level: AdapterLogLevel; msg: string }>;
  types(): HubEventType[];
  of<T extends AgentEventInput['type']>(type: T): Array<Extract<AgentEventInput, { type: T }>>;
}

function recorder(): Recorder {
  const events: AgentEventInput[] = [];
  const logs: Array<{ level: AdapterLogLevel; msg: string }> = [];
  return {
    events,
    logs,
    sink: {
      emit: (ev) => {
        events.push(ev);
      },
      log: (level, msg) => {
        logs.push({ level, msg });
      },
    },
    types: () => events.map((e) => e.type),
    of: <T extends AgentEventInput['type']>(type: T) =>
      events.filter((e): e is Extract<AgentEventInput, { type: T }> => e.type === type),
  };
}

async function until(predicate: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

interface Harness {
  adapter: AcpAdapter;
  process: FakeProcess;
  rec: Recorder;
  cwd: string;
  spawn(): Promise<AcpHandle>;
  attach(sessionId: string): Promise<AcpHandle>;
}

let cwd: string;
const harnesses: Harness[] = [];

function harness(
  connect: ConnectAgent,
  options: FakeProcessOptions & { cancelEscalationMs?: number; initializeTimeoutMs?: number } = {},
): Harness {
  const process = new FakeProcess(connect, options);
  const rec = recorder();
  const adapter = new AcpAdapter({
    logsDir: null,
    spawnProcess: (_opts: SpawnAgentProcessOptions) => process,
    cancelEscalationMs: options.cancelEscalationMs ?? 300,
    initializeTimeoutMs: options.initializeTimeoutMs ?? 2000,
    sessionTimeoutMs: 2000,
    loadTimeoutMs: 2000,
  });
  const req: SpawnRequest = {
    agentId: AGENT_ID,
    kind: KIND,
    cwd,
    permissionTimeoutMs: null,
    fs: { read: true, write: true },
  };
  const h: Harness = {
    adapter,
    process,
    rec,
    cwd,
    spawn: () => adapter.spawn(req, rec.sink),
    attach: (sessionId) => adapter.attach({ ...req, sessionId }, rec.sink),
  };
  harnesses.push(h);
  return h;
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'club-agents-acp-'));
});

afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    await h.adapter.shutdown();
    h.process.die({ exitCode: 0, signal: null });
  }
  rmSync(cwd, { recursive: true, force: true });
});

const text = (t: string) => ({ type: 'text' as const, text: t });

// ---------------------------------------------------------------------------
// scripts
// ---------------------------------------------------------------------------

const HAPPY: ScriptInput = {
  turns: [
    {
      steps: [
        { type: 'text', text: 'Hello there', chunkSize: 5 },
        { type: 'thought', text: 'thinking' },
        {
          type: 'tool',
          id: 'read-1',
          title: 'Read a.ts',
          kind: 'read',
          name: 'read_file',
          rawInput: { path: 'a.ts' },
          locations: [{ path: 'a.ts', line: 1 }],
          content: [{ type: 'text', text: 'export {}' }],
        },
        { type: 'text', text: 'Done.' },
        {
          type: 'plan',
          entries: [{ content: 'Read', priority: 'high', status: 'completed' }],
        },
        { type: 'usage', used: 10, size: 100 },
        { type: 'end', stopReason: 'end_turn' },
      ],
    },
  ],
};

const ASK: ScriptInput = {
  turns: [
    {
      steps: [
        {
          type: 'tool',
          id: 'edit-1',
          title: 'Edit a.ts',
          kind: 'edit',
          permission: 'ask',
          onAllow: [{ type: 'text', text: 'allowed' }],
          onReject: [{ type: 'text', text: 'rejected' }],
        },
        { type: 'text', text: 'after tool' },
        { type: 'end', stopReason: 'end_turn' },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// tests
// ---------------------------------------------------------------------------

describe('AcpAdapter.spawn', () => {
  it('initialize → session/new → agent.ready with caps, session id and advertised capabilities', async () => {
    const h = harness(scripted(HAPPY));
    const handle = await h.spawn();
    expect(h.rec.types()).toEqual(['agent.ready']);
    const ready = h.rec.of('agent.ready')[0];
    expect(ready?.payload.sessionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(ready?.payload.caps).toEqual({
      prompt: true,
      cancel: true,
      setMode: false,
      loadSession: false,
      resume: false,
    });
    expect(handle.sessionId).toBe(ready?.payload.sessionId);
    expect(handle.caps).toEqual(ready?.payload.caps);
    expect(handle.advertised).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: false },
      authMethods: [],
      agentInfo: { name: 'club-agents-test-agent', version: '0.0.0' },
    });
    expect(h.adapter.liveHandles).toEqual([handle]);
    expect(h.process.agentLog.some((l) => l.startsWith('session/new'))).toBe(true);
  });

  it('rejects with AdapterStartError{spawn_failed} and the stderr tail when the process dies first', async () => {
    const h = harness((stream, hooks) => {
      hooks.log('fatal: cannot find module');
      const conn = acpAgent({ name: 'dead' }).connect(stream);
      setTimeout(() => {
        hooks.exit(7);
      }, 20);
      return conn;
    });
    const error = await h.spawn().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterStartError);
    expect(error).toMatchObject({ code: 'spawn_failed' });
    expect((error as Error).message).toContain('exit code 7');
    expect((error as Error).message).toContain('fatal: cannot find module');
    expect(h.rec.events).toEqual([]);
    expect(h.adapter.liveHandles).toEqual([]);
  });

  it('maps ACP -32000 on session/new to auth_required', async () => {
    const h = harness((stream) =>
      acpAgent({ name: 'needs-login' })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {},
          authMethods: [{ id: 'claude-login', name: 'Log in with Claude', type: 'terminal' }],
        }))
        .onRequest(methods.agent.session.new, () => {
          throw RequestError.authRequired(undefined, 'run `claude login` first');
        })
        .connect(stream),
    );
    const error = await h.spawn().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'auth_required' });
    expect((error as Error).message).toContain('claude login');
    expect(h.process.hasExited).toBe(true);
  });

  it('times out when the agent never answers initialize', async () => {
    const h = harness((stream) => acpAgent({ name: 'mute' }).connect(stream), {
      initializeTimeoutMs: 100,
    });
    await expect(h.spawn()).rejects.toMatchObject({ code: 'spawn_failed' });
    await expect(h.spawn().catch((e: unknown) => (e as Error).message)).resolves.toContain(
      'initialize',
    );
  });
});

describe('AcpHandle turns', () => {
  it('happy turn: streams messages, tool call, plan, usage; completes messages; end_turn', async () => {
    const h = harness(scripted(HAPPY));
    const handle = await h.spawn();
    const outcome = await handle.prompt(TURN_1, [text('go')]);
    expect(outcome).toEqual({ stopReason: 'end_turn' });

    const appended = h.rec.of('message.appended');
    const byMessage = new Map<string, { role: string; text: string }>();
    for (const ev of appended) {
      const cur = byMessage.get(ev.payload.messageId) ?? { role: ev.payload.role, text: '' };
      cur.text += ev.payload.text;
      byMessage.set(ev.payload.messageId, cur);
      expect(ev.payload.turnId).toBe(TURN_1);
    }
    expect([...byMessage.values()]).toEqual([
      { role: 'agent', text: 'Hello there' },
      { role: 'thought', text: 'thinking' },
      { role: 'agent', text: 'Done.' },
    ]);
    expect(h.rec.of('message.completed').map((e) => e.payload.messageId)).toEqual([
      ...byMessage.keys(),
    ]);

    const upsert = h.rec.of('toolCall.upserted')[0];
    expect(upsert?.payload).toMatchObject({
      toolCallId: `${AGENT_ID}:read-1`,
      acpId: 'read-1',
      turnId: TURN_1,
      title: 'Read a.ts',
      kind: 'read',
      name: 'read_file',
      status: 'pending',
      rawInput: { path: 'a.ts' },
      locations: [{ path: join(cwd, 'a.ts'), line: 1 }],
    });
    expect(h.rec.of('toolCall.updated').map((e) => e.payload.patch.status)).toEqual([
      'in_progress',
      'completed',
    ]);
    expect(h.rec.of('agent.planReplaced')[0]?.payload.entries).toHaveLength(1);
    expect(h.rec.of('agent.usageUpdated')[0]?.payload).toEqual({ used: 10, size: 100 });
    expect(handle.currentTurnId).toBeNull();

    // A second turn gets its own tag; one in flight at a time.
    const second = handle.prompt(TURN_2, [text('again')]);
    await expect(handle.prompt(TURN_2, [text('x')])).rejects.toThrow('already in flight');
    expect(await second).toEqual({ stopReason: 'end_turn' });
    expect(h.rec.of('message.appended').some((e) => e.payload.turnId === TURN_2)).toBe(true);
  });

  it('permission allow: permission.requested → resolvePermission → resolved → onAllow runs', async () => {
    const h = harness(scripted(ASK));
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('edit')]);
    await until(() => h.rec.of('permission.requested').length === 1, 'permission.requested');
    const requested = h.rec.of('permission.requested')[0];
    expect(requested?.payload).toMatchObject({
      toolCallId: `${AGENT_ID}:edit-1`,
      turnId: TURN_1,
    });
    expect(requested?.payload.options.map((o) => o.kind)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once',
      'reject_always',
    ]);
    // The permission's toolCall info patched the call (exists already via tool_call).
    expect(h.rec.types().slice(0, 3)).toEqual([
      'agent.ready',
      'toolCall.upserted',
      'toolCall.updated',
    ]);
    const permissionId = requested!.payload.permissionId;
    expect(handle.pendingPermissionIds).toEqual([permissionId]);
    expect(
      handle.resolvePermission('pm_01ARZ3NDEKTSV4RRFFQ69G5FAV' as PermissionId, {
        type: 'selected',
        optionId: 'allow_once',
      }),
    ).toBe(false);
    expect(
      handle.resolvePermission(permissionId, { type: 'selected', optionId: 'allow_once' }),
    ).toBe(true);
    expect(
      handle.resolvePermission(permissionId, { type: 'selected', optionId: 'allow_once' }),
    ).toBe(false);
    expect(await turn).toEqual({ stopReason: 'end_turn' });
    expect(h.rec.of('permission.resolved')).toEqual([
      {
        type: 'permission.resolved',
        payload: { permissionId, decision: { type: 'selected', optionId: 'allow_once' } },
      },
    ]);
    const texts = h.rec.of('message.appended').map((e) => e.payload.text);
    expect(texts).toEqual(['allowed', 'after tool']);
    // First patch comes from the permission request's `toolCall` (status pending).
    expect(h.rec.of('toolCall.updated').map((e) => e.payload.patch.status)).toEqual([
      'pending',
      'in_progress',
      'completed',
    ]);
  });

  it('permission reject: tool call fails, onReject runs', async () => {
    const h = harness(scripted(ASK));
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('edit')]);
    await until(() => h.rec.of('permission.requested').length === 1, 'permission.requested');
    const permissionId = h.rec.of('permission.requested')[0]!.payload.permissionId;
    handle.resolvePermission(permissionId, { type: 'selected', optionId: 'reject_once' });
    expect(await turn).toEqual({ stopReason: 'end_turn' });
    expect(h.rec.of('message.appended').map((e) => e.payload.text)).toEqual([
      'rejected',
      'after tool',
    ]);
    const last = h.rec.of('toolCall.updated').at(-1);
    expect(last?.payload.patch).toMatchObject({
      status: 'failed',
      rawOutput: { error: 'permission rejected' },
    });
  });

  it('cancel mid-turn: pending permission cancelled(turn_cancelled), stopReason cancelled, nothing after', async () => {
    const h = harness(scripted(ASK));
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('edit')]);
    await until(() => h.rec.of('permission.requested').length === 1, 'permission.requested');
    const permissionId = h.rec.of('permission.requested')[0]?.payload.permissionId;
    await handle.cancel();
    expect(h.rec.of('permission.resolved')).toEqual([
      {
        type: 'permission.resolved',
        payload: { permissionId, decision: { type: 'cancelled', reason: 'turn_cancelled' } },
      },
    ]);
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(h.rec.of('message.appended')).toEqual([]);
    expect(handle.pendingPermissionIds).toEqual([]);
    // Idle again: a new turn starts (and asks again).
    const next = handle.prompt(TURN_2, [text('edit')]);
    expect(handle.currentTurnId).toBe(TURN_2);
    await until(() => h.rec.of('permission.requested').length === 2, 'second permission');
    await handle.cancel();
    expect(await next).toEqual({ stopReason: 'cancelled' });
  });

  it('cancel while waiting: `cancel` on an idle handle is a no-op', async () => {
    const h = harness(scripted(HAPPY));
    const handle = await h.spawn();
    await handle.cancel();
    expect(h.rec.types()).toEqual(['agent.ready']);
  });

  it('updates the agent sends after session/cancel are still accepted and tagged with the turn', async () => {
    let cancelled = false;
    const h = harness((stream) =>
      acpAgent({ name: 'late' })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {},
          authMethods: [],
        }))
        .onRequest(methods.agent.session.new, () => ({ sessionId: 'S1' }))
        .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
          await until(() => cancelled, 'cancel');
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: text('partial result') },
          });
          await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'tool_call_update', toolCallId: 'late-1', status: 'failed' },
          });
          return { stopReason: 'cancelled' };
        })
        .onNotification(methods.agent.session.cancel, () => {
          cancelled = true;
        })
        .connect(stream),
    );
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('x')]);
    await new Promise((r) => setTimeout(r, 20));
    await handle.cancel();
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(
      h.rec.of('message.appended').map((e) => ({ text: e.payload.text, turnId: e.payload.turnId })),
    ).toEqual([{ text: 'partial result', turnId: TURN_1 }]);
    expect(h.rec.of('toolCall.updated')[0]?.payload).toMatchObject({ turnId: TURN_1 });
    expect(h.rec.types().slice(-3)).toEqual([
      'message.appended',
      'toolCall.updated',
      'message.completed',
    ]);
  });

  it('cancel escalates to stop when the agent ignores session/cancel', async () => {
    const h = harness(
      (stream) =>
        acpAgent({ name: 'stubborn' })
          .onRequest(methods.agent.initialize, () => ({
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {},
            authMethods: [],
          }))
          .onRequest(methods.agent.session.new, () => ({ sessionId: 'S1' }))
          .onRequest(methods.agent.session.prompt, () => new Promise(() => undefined))
          .onNotification(methods.agent.session.cancel, () => undefined)
          .connect(stream),
      { cancelEscalationMs: 100, exitOnStdinClose: false },
    );
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('x')]);
    await new Promise((r) => setTimeout(r, 10));
    await handle.cancel();
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    // Not a clean user stop: an error notice, and the exit is reported as unintended.
    expect(h.rec.of('agent.notice').map((e) => e.payload.level)).toEqual(['error']);
    expect(h.rec.of('agent.notice')[0]?.payload.message).toContain('ignored session/cancel');
    expect(h.rec.of('agent.exited')).toEqual([
      { type: 'agent.exited', payload: { exitCode: null, signal: 'SIGTERM', intended: false } },
    ]);
    expect(
      h.rec.logs.some((l) => l.level === 'warn' && l.msg.includes('ignored session/cancel')),
    ).toBe(true);
  });

  it('a permission request that arrives after session/cancel is answered cancelled at once', async () => {
    const answers: string[] = [];
    const h = harness(
      (stream) =>
        acpAgent({ name: 'late-permission' })
          .onRequest(methods.agent.initialize, () => ({
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {},
            authMethods: [],
          }))
          .onRequest(methods.agent.session.new, () => ({ sessionId: 'S1' }))
          .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
            const signalled = new Promise<void>((resolve) => {
              cancelSeen = resolve;
            });
            await signalled;
            // Conformant agent: asks (raced with the cancel), waits for the answer.
            const answer = await client.request(methods.client.session.requestPermission, {
              sessionId: params.sessionId,
              toolCall: { toolCallId: 'late-1', title: 'Edit', kind: 'edit', status: 'pending' },
              options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
            });
            answers.push(answer.outcome.outcome);
            return { stopReason: 'cancelled' };
          })
          .onNotification(methods.agent.session.cancel, () => {
            cancelSeen();
          })
          .connect(stream),
      { cancelEscalationMs: 1000, exitOnStdinClose: false },
    );
    let cancelSeen: () => void = () => undefined;
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('x')]);
    await new Promise((r) => setTimeout(r, 10));
    const started = Date.now();
    await handle.cancel();
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(800);
    expect(answers).toEqual(['cancelled']);
    expect(h.rec.of('permission.requested')).toEqual([]);
    expect(h.rec.of('agent.exited')).toEqual([]);
  });

  it('maps unknown stopReasons to an error outcome, never to end_turn', () => {
    expect(toTurnOutcome('end_turn')).toEqual({ stopReason: 'end_turn' });
    expect(toTurnOutcome('refusal')).toEqual({ stopReason: 'refusal' });
    expect(toTurnOutcome('error')).toMatchObject({ stopReason: 'error' });
    expect(toTurnOutcome('error').error).toContain('unknown stopReason');
    expect(toTurnOutcome('end_trun')).toMatchObject({
      stopReason: 'error',
      error: 'agent ended the turn with an unknown stopReason: "end_trun"',
    });
    expect(toTurnOutcome(undefined)).toMatchObject({ stopReason: 'error' });
  });

  it('an agent that writes its last update + error response and exits at once: nothing is dropped', async () => {
    const h = harness(
      (stream, hooks) =>
        acpAgent({ name: 'dies' })
          .onRequest(methods.agent.initialize, () => ({
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {},
            authMethods: [],
          }))
          .onRequest(methods.agent.session.new, () => ({ sessionId: 'S1' }))
          .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
            await client.notify(methods.client.session.update, {
              sessionId: params.sessionId,
              update: { sessionUpdate: 'tool_call_update', toolCallId: 'run-1', status: 'failed' },
            });
            setTimeout(() => {
              hooks.exit(1);
            }, 0);
            throw RequestError.internalError(undefined, 'auth expired mid-turn');
          })
          .connect(stream),
      { exitOnStdinClose: false },
    );
    const handle = await h.spawn();
    const outcome = await handle.prompt(TURN_1, [text('x')]);
    expect(outcome.stopReason).toBe('error');
    expect(outcome.error).toContain('auth expired mid-turn');
    expect(h.rec.of('toolCall.updated').map((e) => e.payload.patch.status)).toEqual(['failed']);
    await until(() => h.rec.of('agent.exited').length === 1, 'agent.exited');
  });
});

describe('AcpHandle exit paths', () => {
  it('process exit mid-turn → agent.exited{intended:false}, turn error agent_exited, permission settled', async () => {
    const h = harness(scripted(ASK), { exitOnStdinClose: false });
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('edit')]);
    await until(() => h.rec.of('permission.requested').length === 1, 'permission.requested');
    h.process.die({ exitCode: 137, signal: null });
    expect(await turn).toEqual({ stopReason: 'error', error: 'agent_exited' });
    const permissionId = h.rec.of('permission.requested')[0]?.payload.permissionId;
    expect(h.rec.types().slice(-2)).toEqual(['permission.resolved', 'agent.exited']);
    expect(h.rec.of('permission.resolved')[0]?.payload).toEqual({
      permissionId,
      decision: { type: 'cancelled', reason: 'agent_exited' },
    });
    expect(h.rec.of('agent.exited')).toEqual([
      { type: 'agent.exited', payload: { exitCode: 137, signal: null, intended: false } },
    ]);
    expect(h.adapter.liveHandles).toEqual([]);
    await expect(handle.prompt(TURN_2, [text('x')])).rejects.toThrow('exited');
    // Stop after a crash is a no-op that resolves.
    await handle.stop({ graceMs: 100 });
    expect(h.rec.of('agent.exited')).toHaveLength(1);
  });

  it('scripted crash step: open message completed, exit code reported once', async () => {
    const h = harness(
      scripted({
        turns: [
          {
            steps: [
              { type: 'text', text: 'about to crash' },
              { type: 'tool', id: 'boom', title: 'Boom', kind: 'execute' },
              { type: 'crash', exitCode: 3 },
            ],
          },
        ],
      }),
      { exitOnStdinClose: false },
    );
    const handle = await h.spawn();
    expect(await handle.prompt(TURN_1, [text('x')])).toEqual({
      stopReason: 'error',
      error: 'agent_exited',
    });
    expect(h.rec.of('agent.exited')).toEqual([
      { type: 'agent.exited', payload: { exitCode: 3, signal: null, intended: false } },
    ]);
    expect(h.rec.of('message.completed')).toHaveLength(1);
  });

  it('stop while idle: session/cancel not sent, stdin closed, agent.exited{intended:true}', async () => {
    const h = harness(scripted(HAPPY));
    const handle = await h.spawn();
    await handle.stop({ graceMs: 500 });
    expect(h.process.stdinClosed).toBe(true);
    expect(h.process.signals).toEqual([]);
    expect(h.rec.types()).toEqual(['agent.ready', 'agent.exited']);
    expect(h.rec.of('agent.exited')[0]?.payload).toEqual({
      exitCode: 0,
      signal: null,
      intended: true,
    });
    expect(h.process.agentLog.some((l) => l.startsWith('session/cancel'))).toBe(false);
    // Idempotent.
    await handle.stop({ graceMs: 500 });
    expect(h.rec.of('agent.exited')).toHaveLength(1);
  });

  it('stop does not hang behind a stuck stdin write; the process is still terminated', async () => {
    const h = harness(scripted({ turns: [{ steps: [{ type: 'wait', ms: 60_000 }] }] }));
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('x')]);
    await new Promise((r) => setTimeout(r, 20));
    h.process.wedged = true;
    // A write that never completes now sits at the head of the SDK's write queue.
    void handle.agent
      .notify(methods.agent.session.cancel, { sessionId: handle.sessionId })
      .catch(() => undefined);
    const started = Date.now();
    await handle.stop({ graceMs: 400 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(h.process.hasExited).toBe(true);
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(h.rec.of('agent.exited')[0]?.payload.intended).toBe(true);
  });

  it('stop mid-turn: cancels, escalates SIGTERM → SIGKILL within grace, turn resolves cancelled', async () => {
    const h = harness(scripted({ turns: [{ steps: [{ type: 'wait', ms: 60_000 }] }] }), {
      exitOnStdinClose: false,
      ignoreSigterm: true,
    });
    const handle = await h.spawn();
    const turn = handle.prompt(TURN_1, [text('x')]);
    await new Promise((r) => setTimeout(r, 20));
    const started = Date.now();
    await handle.stop({ graceMs: 200 });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(h.process.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(h.rec.of('agent.exited')[0]?.payload).toEqual({
      exitCode: null,
      signal: 'SIGKILL',
      intended: true,
    });
  });

  it('ACP stream closing while the process lives is treated as a crash', async () => {
    const h = harness(
      (stream) =>
        acpAgent({ name: 'eof' })
          .onRequest(methods.agent.initialize, () => ({
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {},
            authMethods: [],
          }))
          .onRequest(methods.agent.session.new, () => ({ sessionId: 'S1' }))
          .connect(stream),
      { exitOnStdinClose: false },
    );
    await h.spawn();
    h.process.closeStdout();
    await until(() => h.rec.of('agent.exited').length === 1, 'agent.exited');
    expect(h.rec.of('agent.exited')[0]?.payload.intended).toBe(false);
    expect(h.process.signals).toContain('SIGTERM');
  });
});

describe('AcpAdapter.attach (session/load)', () => {
  const LOAD: ScriptInput = {
    capabilities: { loadSession: true },
    onLoad: [
      {
        type: 'update',
        update: { sessionUpdate: 'user_message_chunk', content: text('earlier prompt') },
      },
      { type: 'text', text: 'earlier reply' },
      {
        type: 'update',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'restored-1',
          title: 'Read README.md',
          kind: 'read',
          status: 'completed',
        },
      },
    ],
    turns: [{ steps: [{ type: 'text', text: 'Back after reload.' }] }],
  };

  it('drops every replayed update, then agent.ready with the given session id and loadSession cap', async () => {
    const h = harness(scripted(LOAD));
    const handle = await h.attach('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(h.rec.types()).toEqual(['agent.ready']);
    expect(h.rec.of('agent.ready')[0]?.payload).toMatchObject({
      sessionId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      caps: { loadSession: true },
    });
    expect(h.rec.logs.some((l) => l.msg.includes('replayed history dropped'))).toBe(true);
    expect(handle.isReplaying).toBe(false);
    expect(await handle.prompt(TURN_1, [text('hi')])).toEqual({ stopReason: 'end_turn' });
    expect(
      h.rec
        .of('message.appended')
        .map((e) => e.payload.text)
        .join(''),
    ).toBe('Back after reload.');
  });

  it('replay ends where the session/load response sits in the stream: updates right after it are live', async () => {
    const h = harness((stream, hooks) => {
      const writer = stream.writable.getWriter();
      const send = (message: AnyMessage): void => {
        void writer.write(message).catch(() => undefined);
      };
      void (async () => {
        for await (const message of stream.readable) {
          if (!('method' in message) || !('id' in message)) continue;
          if (message.method === 'initialize') {
            send({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: PROTOCOL_VERSION,
                agentCapabilities: { loadSession: true },
                authMethods: [],
              },
            });
          } else if (message.method === 'session/load') {
            const update = (u: Record<string, unknown>): string =>
              JSON.stringify({
                jsonrpc: '2.0',
                method: 'session/update',
                params: { sessionId: 'S1', update: u },
              });
            // History, the load response and a live update, all in ONE stdout chunk.
            hooks.raw(
              [
                update({ sessionUpdate: 'agent_message_chunk', content: text('old history') }),
                JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }),
                update({
                  sessionUpdate: 'available_commands_update',
                  availableCommands: [{ name: 'review', description: 'Review the diff' }],
                }),
                '',
              ].join('\n'),
            );
          }
        }
      })().catch(() => undefined);
      // Raw JSON-RPC agent: only `close` is used by the fake process.
      return {
        close: () => {
          void writer.close().catch(() => undefined);
        },
      } as unknown as AgentConnection;
    });
    await h.attach('S1');
    await until(() => h.rec.types().length >= 2, 'the live update');
    expect(h.rec.types()).toEqual(['agent.ready', 'agent.commandsReplaced']);
    expect(h.rec.of('agent.commandsReplaced')[0]?.payload.commands.map((c) => c.name)).toEqual([
      'review',
    ]);
  });

  it('the tap reports non-update messages in stream order, interleaved with updates', async () => {
    const seen: string[] = [];
    const messages: AnyMessage[] = [
      { jsonrpc: '2.0', method: 'session/update', params: { n: 1 } },
      { jsonrpc: '2.0', id: 7, result: {} },
      { jsonrpc: '2.0', method: 'session/update', params: { n: 2 } },
    ];
    const tapped = tapSessionUpdates(
      {
        readable: new ReadableStream<AnyMessage>({
          start(controller) {
            for (const m of messages) controller.enqueue(m);
            controller.close();
          },
        }),
        writable: new WritableStream<AnyMessage>(),
      },
      (params) => seen.push(`update ${JSON.stringify(params)}`),
      (message) => seen.push(`other ${'id' in message ? String(message.id) : '?'}`),
    );
    const forwarded: AnyMessage[] = [];
    for await (const m of tapped.readable) forwarded.push(m);
    expect(seen).toEqual(['update {"n":1}', 'other 7', 'update {"n":2}']);
    expect(forwarded).toEqual([messages[1]]);
  });

  it('fails with resume_failed when the agent does not advertise loadSession', async () => {
    const h = harness(scripted(HAPPY));
    const error = await h.attach('S0').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'resume_failed' });
    expect((error as Error).message).toContain('session/load');
    expect(h.process.hasExited).toBe(true);
  });
});

describe('AcpHandle client-side services', () => {
  it('unknown session/update variants become agent.notice (bypassing the SDK router)', async () => {
    const h = harness(
      scripted({
        turns: [
          {
            steps: [
              { type: 'update', update: { sessionUpdate: 'teleport', to: 'mars' } },
              { type: 'update', update: { sessionUpdate: 'tool_call', title: 'no id' } },
              { type: 'text', text: 'ok' },
            ],
          },
        ],
      }),
    );
    const handle = await h.spawn();
    expect(await handle.prompt(TURN_1, [text('x')])).toEqual({ stopReason: 'end_turn' });
    expect(h.rec.of('agent.notice').map((e) => e.payload)).toEqual([
      {
        level: 'info',
        message: 'Unsupported session update: teleport',
        data: { sessionUpdate: 'teleport' },
      },
      {
        level: 'warning',
        message: 'Malformed tool_call update ignored',
        data: { sessionUpdate: 'tool_call' },
      },
    ]);
    expect(h.rec.of('message.appended').map((e) => e.payload.text)).toEqual(['ok']);
  });

  it('serves fs/read_text_file and fs/write_text_file inside cwd, rejects escapes with -32602', async () => {
    writeFileSync(join(cwd, 'notes.txt'), 'first\nsecond\n');
    const h = harness(
      scripted({
        turns: [
          {
            steps: [
              { type: 'fsRead', path: 'notes.txt', line: 2, echo: true },
              { type: 'fsWrite', path: 'out/result.txt', content: 'written by agent', echo: true },
              { type: 'fsRead', path: '/etc/hosts', echo: true },
            ],
          },
        ],
      }),
    );
    const handle = await h.spawn();
    await handle.prompt(TURN_1, [text('x')]);
    const echoed = h.rec.of('message.appended').map((e) => e.payload.text);
    expect(echoed[0]).toBe('second\n');
    expect(echoed[1]).toBe(`[wrote ${join(cwd, 'out', 'result.txt')}]`);
    expect(echoed[2]).toContain('fs/read_text_file error');
    expect(echoed[2]).toContain('outside the session directory');
    expect(readFileSync(join(cwd, 'out', 'result.txt'), 'utf8')).toBe('written by agent');
  });

  it('setMode asks the agent and emits agent.modeChanged', async () => {
    const modes: string[] = [];
    const h = harness((stream) =>
      acpAgent({ name: 'modes' })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {},
          authMethods: [],
        }))
        .onRequest(methods.agent.session.new, () => ({
          sessionId: 'S1',
          modes: {
            currentModeId: 'ask',
            availableModes: [
              { id: 'ask', name: 'Ask' },
              { id: 'yolo', name: 'YOLO' },
            ],
          },
        }))
        .onRequest(methods.agent.session.setMode, ({ params }) => {
          modes.push(params.modeId);
          return {};
        })
        .connect(stream),
    );
    const handle = await h.spawn();
    expect(handle.caps.setMode).toBe(true);
    expect(h.rec.of('agent.ready')[0]?.payload.modes).toEqual({
      currentModeId: 'ask',
      availableModes: [
        { id: 'ask', name: 'Ask' },
        { id: 'yolo', name: 'YOLO' },
      ],
    });
    await handle.setMode('yolo');
    expect(modes).toEqual(['yolo']);
    expect(h.rec.of('agent.modeChanged')).toEqual([
      { type: 'agent.modeChanged', payload: { currentModeId: 'yolo' } },
    ]);
  });

  it('shutdown stops every live handle', async () => {
    const h = harness(scripted(HAPPY));
    await h.spawn();
    await h.adapter.shutdown();
    expect(h.rec.of('agent.exited')).toHaveLength(1);
    expect(h.adapter.liveHandles).toEqual([]);
  });
});
