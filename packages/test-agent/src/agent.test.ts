/**
 * Drives `runAgent` in-process over crossed PassThrough streams with the SDK's
 * own `client()`, the way the hub's unit tests will.
 */
import { PassThrough, Readable, Writable } from 'node:stream';

import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ClientCapabilities,
  type ClientConnection,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
  type Stream,
} from '@agentclientprotocol/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PERMISSION_OPTIONS, runAgent, ulid, type RunAgentOptions } from './agent.js';
import { ScriptSchema, type ScriptInput } from './script.js';

interface Harness {
  conn: ClientConnection;
  updates: SessionNotification[];
  permissionRequests: RequestPermissionRequest[];
  /** Resolves the next permission request; default answers `allow_once`. */
  answerPermission: (
    fn: (req: RequestPermissionRequest) => Promise<RequestPermissionResponse>,
  ) => void;
  fsReads: string[];
  fsWrites: Array<{ path: string; content: string }>;
  rawLines: string[];
  exits: number[];
  agentClosed: Promise<void>;
  initialize(caps?: ClientCapabilities): Promise<void>;
  newSession(cwd?: string): Promise<string>;
  prompt(sessionId: string, text: string): Promise<string>;
  cancel(sessionId: string): Promise<void>;
  close(): void;
}

function toWeb(pass: PassThrough): {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
} {
  return {
    readable: Readable.toWeb(pass) as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(pass) as WritableStream<Uint8Array>,
  };
}

const harnesses: Harness[] = [];

function start(scriptInput: ScriptInput, options: RunAgentOptions = {}): Harness {
  const script = ScriptSchema.parse(scriptInput);
  const agentToClient = new PassThrough();
  const clientToAgent = new PassThrough();
  const agentStream: Stream = ndJsonStream(
    toWeb(agentToClient).writable,
    toWeb(clientToAgent).readable,
  );
  const clientStream: Stream = ndJsonStream(
    toWeb(clientToAgent).writable,
    toWeb(agentToClient).readable,
  );

  const rawLines: string[] = [];
  const exits: number[] = [];
  const agentConn = runAgent(agentStream, script, {
    writeRaw: (line) => {
      rawLines.push(line);
    },
    ...options,
    exit:
      options.exit ??
      ((code) => {
        exits.push(code);
        agentConn.close(new Error(`crash ${String(code)}`));
        agentToClient.end();
      }),
  });

  const updates: SessionNotification[] = [];
  const permissionRequests: RequestPermissionRequest[] = [];
  const fsReads: string[] = [];
  const fsWrites: Array<{ path: string; content: string }> = [];
  let permissionAnswer = (_req: RequestPermissionRequest): Promise<RequestPermissionResponse> =>
    Promise.resolve({ outcome: { outcome: 'selected', optionId: 'allow_once' } });

  const conn = client({ name: 'harness' })
    .onNotification(methods.client.session.update, ({ params }) => {
      updates.push(params);
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      permissionRequests.push(params);
      return permissionAnswer(params);
    })
    .onRequest(methods.client.fs.readTextFile, ({ params }) => {
      fsReads.push(params.path);
      if (params.path.includes('forbidden')) {
        throw RequestError.invalidParams(undefined, 'path is outside the sandbox');
      }
      return { content: `contents of ${params.path}` };
    })
    .onRequest(methods.client.fs.writeTextFile, ({ params }) => {
      fsWrites.push({ path: params.path, content: params.content });
      return {};
    })
    .connect(clientStream);

  const harness: Harness = {
    conn,
    updates,
    permissionRequests,
    answerPermission: (fn) => {
      permissionAnswer = fn;
    },
    fsReads,
    fsWrites,
    rawLines,
    exits,
    agentClosed: agentConn.closed,
    async initialize(caps = {}) {
      const res = await conn.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: caps,
      });
      expect(res.protocolVersion).toBe(PROTOCOL_VERSION);
    },
    async newSession(cwd = '/work') {
      const res = await conn.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
      return res.sessionId;
    },
    async prompt(sessionId, text) {
      const res = await conn.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text }],
      });
      return res.stopReason;
    },
    cancel: (sessionId) => conn.agent.notify(methods.agent.session.cancel, { sessionId }),
    close() {
      conn.close();
      agentConn.close();
      agentToClient.destroy();
      clientToAgent.destroy();
    },
  };
  harnesses.push(harness);
  return harness;
}

afterEach(() => {
  for (const h of harnesses.splice(0)) h.close();
});

const kinds = (h: Harness): string[] =>
  h.updates.map((u) => {
    const up = u.update;
    if (up.sessionUpdate === 'tool_call' || up.sessionUpdate === 'tool_call_update') {
      return `${up.sessionUpdate}:${up.toolCallId}:${up.status ?? '-'}`;
    }
    return up.sessionUpdate;
  });

const agentText = (h: Harness): string =>
  h.updates
    .map((u) => u.update)
    .filter((up) => up.sessionUpdate === 'agent_message_chunk')
    .map((up) => (up.content.type === 'text' ? up.content.text : ''))
    .join('');

describe('ulid', () => {
  it('is 26 Crockford base32 chars and sorts by time', () => {
    const a = ulid(1_000);
    const b = ulid(2_000);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a.slice(0, 10) < b.slice(0, 10)).toBe(true);
    expect(ulid()).not.toBe(ulid());
  });
});

describe('runAgent', () => {
  it('initialize advertises the script capabilities and session/new returns a ULID', async () => {
    const h = start({ capabilities: { loadSession: true }, turns: [{ steps: [] }] });
    const res = await h.conn.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(res).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      authMethods: [],
      agentInfo: { name: 'club-agents-test-agent', version: '0.0.0' },
    });
    const sessionId = await h.newSession();
    expect(sessionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await h.newSession()).not.toBe(sessionId);
  });

  it('rejects prompts for unknown sessions with -32002', async () => {
    const h = start({ turns: [{ steps: [] }] });
    await h.initialize();
    await expect(h.prompt('nope', 'hi')).rejects.toMatchObject({ code: -32002 });
  });

  it('runs text, thought, tools, plan, usage and ends with the scripted stopReason', async () => {
    const h = start({
      turns: [
        {
          match: '^ping',
          steps: [
            { type: 'text', text: 'PONG' },
            { type: 'end', stopReason: 'end_turn' },
          ],
        },
        {
          steps: [
            { type: 'text', text: 'Hello world!', chunkSize: 5, messageId: 'm1' },
            { type: 'thought', text: 'hmm', chunkSize: 1 },
            {
              type: 'tool',
              id: 'r1',
              title: 'Read a.ts',
              kind: 'read',
              locations: [{ path: 'a.ts', line: 3 }],
              content: [{ type: 'text', text: 'file body' }],
              rawOutput: { bytes: 9 },
            },
            { type: 'tool', title: 'fails', kind: 'execute', status: 'failed' },
            { type: 'plan', entries: [{ content: 'step one' }] },
            { type: 'usage', used: 10, size: 100 },
            { type: 'end', stopReason: 'max_tokens' },
            { type: 'text', text: 'never sent' },
          ],
        },
      ],
    });
    await h.initialize();
    const sid = await h.newSession('/work');

    expect(await h.prompt(sid, 'ping!')).toBe('end_turn');
    expect(agentText(h)).toBe('PONG');
    h.updates.length = 0;

    expect(await h.prompt(sid, 'do things')).toBe('max_tokens');
    expect(kinds(h)).toEqual([
      'agent_message_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'agent_thought_chunk',
      'agent_thought_chunk',
      'agent_thought_chunk',
      'tool_call:r1:pending',
      'tool_call_update:r1:in_progress',
      'tool_call_update:r1:completed',
      'tool_call:call_1:pending',
      'tool_call_update:call_1:in_progress',
      'tool_call_update:call_1:failed',
      'plan',
      'usage_update',
    ]);
    expect(agentText(h)).toBe('Hello world!');
    expect(h.updates.every((u) => u.sessionId === sid)).toBe(true);
    const first = h.updates[0]!.update;
    expect(first.sessionUpdate === 'agent_message_chunk' && first.messageId).toBe('m1');
    const toolCall = h.updates[6]!.update;
    expect(toolCall).toMatchObject({
      sessionUpdate: 'tool_call',
      kind: 'read',
      locations: [{ path: '/work/a.ts', line: 3 }],
    });
    expect(h.updates[8]!.update).toMatchObject({
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'file body' } }],
      rawOutput: { bytes: 9 },
    });
    expect(h.updates[12]!.update).toMatchObject({
      sessionUpdate: 'plan',
      entries: [{ content: 'step one', priority: 'medium', status: 'pending' }],
    });
    expect(h.updates[13]!.update).toMatchObject({
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
    });
  });

  it('a turn that runs out of steps ends with end_turn', async () => {
    const h = start({ turns: [{ steps: [{ type: 'text', text: 'ok' }] }] });
    await h.initialize();
    expect(await h.prompt(await h.newSession(), 'x')).toBe('end_turn');
  });

  it('keeps scripted tool call ids unique within a session when a turn repeats', async () => {
    const h = start({
      turns: [{ steps: [{ type: 'tool', id: 'read-1', title: 'Read', kind: 'read' }] }],
    });
    await h.initialize();
    const sessionId = await h.newSession();
    await h.prompt(sessionId, 'one');
    await h.prompt(sessionId, 'two');
    await h.prompt(sessionId, 'three');
    const ids = h.updates.flatMap((u) =>
      u.update.sessionUpdate === 'tool_call' ? [u.update.toolCallId] : [],
    );
    expect(ids).toEqual(['read-1', 'read-1~2', 'read-1~3']);
  });

  describe('permission: ask', () => {
    const script: ScriptInput = {
      turns: [
        {
          steps: [
            {
              type: 'tool',
              id: 'e1',
              title: 'Edit',
              kind: 'edit',
              permission: 'ask',
              rawInput: { path: 'x.ts' },
              content: [{ type: 'diff', path: 'x.ts', oldText: 'a', newText: 'b' }],
              onAllow: [{ type: 'text', text: 'allowed' }],
              onReject: [{ type: 'text', text: 'rejected' }],
            },
            { type: 'text', text: ' after' },
          ],
        },
      ],
    };

    it('offers the four standard options and completes on allow_*', async () => {
      const h = start(script);
      await h.initialize();
      const sid = await h.newSession('/repo');
      h.answerPermission((req) => {
        expect(req.options).toEqual(PERMISSION_OPTIONS);
        expect(req.toolCall).toMatchObject({
          toolCallId: 'e1',
          title: 'Edit',
          kind: 'edit',
          status: 'pending',
        });
        return Promise.resolve({ outcome: { outcome: 'selected', optionId: 'allow_always' } });
      });
      expect(await h.prompt(sid, 'go')).toBe('end_turn');
      expect(h.permissionRequests).toHaveLength(1);
      expect(kinds(h)).toEqual([
        'tool_call:e1:pending',
        'agent_message_chunk',
        'tool_call_update:e1:in_progress',
        'tool_call_update:e1:completed',
        'agent_message_chunk',
      ]);
      expect(agentText(h)).toBe('allowed after');
      expect(h.updates[3]!.update).toMatchObject({
        content: [{ type: 'diff', path: '/repo/x.ts', oldText: 'a', newText: 'b' }],
      });
    });

    it('marks the tool failed on reject_* and continues the turn', async () => {
      const h = start(script);
      await h.initialize();
      const sid = await h.newSession();
      h.answerPermission(() =>
        Promise.resolve({ outcome: { outcome: 'selected', optionId: 'reject_once' } }),
      );
      expect(await h.prompt(sid, 'go')).toBe('end_turn');
      expect(kinds(h)).toEqual([
        'tool_call:e1:pending',
        'agent_message_chunk',
        'tool_call_update:e1:failed',
        'agent_message_chunk',
      ]);
      expect(agentText(h)).toBe('rejected after');
    });

    it('an end step inside onReject stops the turn immediately', async () => {
      const h = start({
        turns: [
          {
            steps: [
              {
                type: 'tool',
                title: 'Edit',
                permission: 'ask',
                onReject: [{ type: 'end', stopReason: 'refusal' }],
              },
              { type: 'text', text: 'never' },
            ],
          },
        ],
      });
      await h.initialize();
      h.answerPermission(() =>
        Promise.resolve({ outcome: { outcome: 'selected', optionId: 'reject_always' } }),
      );
      expect(await h.prompt(await h.newSession(), 'go')).toBe('refusal');
      expect(kinds(h)).toEqual(['tool_call:call_1:pending']);
    });

    it('a cancelled permission outcome ends the turn as cancelled', async () => {
      const h = start(script);
      await h.initialize();
      h.answerPermission(() => Promise.resolve({ outcome: { outcome: 'cancelled' } }));
      expect(await h.prompt(await h.newSession(), 'go')).toBe('cancelled');
      expect(kinds(h)).toEqual(['tool_call:e1:pending']);
    });
  });

  describe('session/cancel', () => {
    it('aborts a wait, sends nothing further and answers cancelled', async () => {
      const h = start({
        turns: [
          {
            steps: [
              { type: 'text', text: 'start' },
              { type: 'wait', ms: 30_000 },
              { type: 'text', text: 'never' },
            ],
          },
        ],
      });
      await h.initialize();
      const sid = await h.newSession();
      const turn = h.prompt(sid, 'slow');
      await vi.waitFor(() => {
        expect(agentText(h)).toBe('start');
      });
      await h.cancel(sid);
      expect(await turn).toBe('cancelled');
      expect(agentText(h)).toBe('start');
      // The session is usable again afterwards.
      const again = h.prompt(sid, 'slow');
      await vi.waitFor(() => {
        expect(h.updates).toHaveLength(2);
      });
      await h.cancel(sid);
      expect(await again).toBe('cancelled');
    });

    it('aborts a text stream between chunks', async () => {
      const h = start({
        turns: [{ steps: [{ type: 'text', text: 'abcdefghij', chunkSize: 1, delayMs: 20 }] }],
      });
      await h.initialize();
      const sid = await h.newSession();
      const turn = h.prompt(sid, 'x');
      await vi.waitFor(() => {
        expect(h.updates.length).toBeGreaterThanOrEqual(2);
      });
      await h.cancel(sid);
      expect(await turn).toBe('cancelled');
      expect(agentText(h).length).toBeLessThan(10);
    });

    it('with a pending permission request: the client answers cancelled, prompt ends cancelled', async () => {
      const h = start({
        turns: [
          {
            steps: [
              { type: 'tool', id: 'p', title: 'Dangerous', kind: 'execute', permission: 'ask' },
              { type: 'text', text: 'never' },
            ],
          },
        ],
      });
      await h.initialize();
      const sid = await h.newSession();
      let settle: ((r: RequestPermissionResponse) => void) | undefined;
      h.answerPermission(
        () =>
          new Promise<RequestPermissionResponse>((resolve) => {
            settle = resolve;
          }),
      );
      const turn = h.prompt(sid, 'x');
      await vi.waitFor(() => {
        expect(h.permissionRequests).toHaveLength(1);
      });
      await h.cancel(sid);
      // Mirrors what an ACP client does on cancel: settle the pending permission as cancelled.
      settle?.({ outcome: { outcome: 'cancelled' } });
      expect(await turn).toBe('cancelled');
      expect(kinds(h)).toEqual(['tool_call:p:pending']);
    });

    it('does not wait forever for a client that never answers the permission after cancel', async () => {
      const h = start({
        turns: [{ steps: [{ type: 'tool', title: 'x', permission: 'ask' }] }],
      });
      await h.initialize();
      const sid = await h.newSession();
      h.answerPermission(() => new Promise<RequestPermissionResponse>(() => undefined));
      const turn = h.prompt(sid, 'x');
      await vi.waitFor(() => {
        expect(h.permissionRequests).toHaveLength(1);
      });
      await h.cancel(sid);
      expect(await turn).toBe('cancelled');
    });

    it('rejects a second concurrent prompt on the same session', async () => {
      const h = start({ turns: [{ steps: [{ type: 'wait', ms: 10_000 }] }] });
      await h.initialize();
      const sid = await h.newSession();
      const first = h.prompt(sid, 'a');
      await expect(h.prompt(sid, 'b')).rejects.toMatchObject({ code: -32600 });
      await h.cancel(sid);
      expect(await first).toBe('cancelled');
    });
  });

  describe('client fs', () => {
    const script: ScriptInput = {
      turns: [
        {
          steps: [
            { type: 'fsRead', path: 'notes.md', echo: true },
            { type: 'fsWrite', path: '/abs/out.txt', content: 'hello', echo: true },
            { type: 'end', stopReason: 'end_turn' },
          ],
        },
      ],
    };

    it('calls fs/read_text_file and fs/write_text_file when advertised, paths resolved to cwd', async () => {
      const h = start(script);
      await h.initialize({ fs: { readTextFile: true, writeTextFile: true } });
      const sid = await h.newSession('/proj');
      expect(await h.prompt(sid, 'go')).toBe('end_turn');
      expect(h.fsReads).toEqual(['/proj/notes.md']);
      expect(h.fsWrites).toEqual([{ path: '/abs/out.txt', content: 'hello' }]);
      expect(agentText(h)).toBe('contents of /proj/notes.md[wrote /abs/out.txt]');
    });

    it('skips fs steps when the client did not advertise the capability', async () => {
      const log = vi.fn<(m: string) => void>();
      const h = start(script, { log });
      await h.initialize({ fs: { readTextFile: false, writeTextFile: false } });
      expect(await h.prompt(await h.newSession(), 'go')).toBe('end_turn');
      expect(h.fsReads).toEqual([]);
      expect(h.fsWrites).toEqual([]);
      expect(h.updates).toEqual([]);
      expect(log.mock.calls.flat().filter((m) => m.includes('skipped'))).toHaveLength(2);
    });

    it('surfaces fs errors as echoed text without failing the turn', async () => {
      const h = start({
        turns: [{ steps: [{ type: 'fsRead', path: 'forbidden.txt', echo: true }] }],
      });
      await h.initialize({ fs: { readTextFile: true, writeTextFile: false } });
      expect(await h.prompt(await h.newSession('/proj'), 'go')).toBe('end_turn');
      expect(h.fsReads).toEqual(['/proj/forbidden.txt']);
      expect(agentText(h)).toMatch(/^\[fs\/read_text_file error: .*outside the sandbox/);
    });
  });

  it('raw update steps are forwarded verbatim with sessionId injected', async () => {
    const h = start({
      turns: [
        {
          steps: [
            {
              type: 'update',
              update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
            },
          ],
        },
      ],
    });
    await h.initialize();
    const sid = await h.newSession();
    await h.prompt(sid, 'x');
    expect(h.updates).toEqual([
      { sessionId: sid, update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } },
    ]);
  });

  it('garbage steps go through writeRaw', async () => {
    const h = start({
      turns: [{ steps: [{ type: 'garbage' }, { type: 'garbage', line: 'xyz' }] }],
    });
    await h.initialize();
    await h.prompt(await h.newSession(), 'x');
    expect(h.rawLines).toEqual(['this is not json {', 'xyz']);
  });

  it('crash calls exit and the prompt never completes normally', async () => {
    const h = start({
      turns: [
        {
          steps: [
            { type: 'text', text: 'bye' },
            { type: 'crash', exitCode: 7 },
          ],
        },
      ],
    });
    await h.initialize();
    const sid = await h.newSession();
    await expect(h.prompt(sid, 'x')).rejects.toThrow();
    expect(h.exits).toEqual([7]);
    expect(agentText(h)).toBe('bye');
    await h.agentClosed;
  });

  describe('session/load', () => {
    it('is not offered when loadSession is false', async () => {
      const h = start({ turns: [{ steps: [] }] });
      await h.initialize();
      await expect(
        h.conn.agent.request(methods.agent.session.load, {
          sessionId: 'S',
          cwd: '/w',
          mcpServers: [],
        }),
      ).rejects.toMatchObject({ code: -32601 });
    });

    it('replays onLoad as updates for the loaded session, then the session accepts prompts', async () => {
      const h = start({
        capabilities: { loadSession: true },
        onLoad: [
          {
            type: 'update',
            update: {
              sessionUpdate: 'user_message_chunk',
              content: { type: 'text', text: 'old prompt' },
            },
          },
          { type: 'text', text: 'old reply' },
        ],
        turns: [{ steps: [{ type: 'text', text: 'new reply' }] }],
      });
      await h.initialize();
      const restored = ulid();
      const res = await h.conn.agent.request(methods.agent.session.load, {
        sessionId: restored,
        cwd: '/restored',
        mcpServers: [],
      });
      expect(res).toEqual({});
      expect(h.updates.map((u) => u.sessionId)).toEqual([restored, restored]);
      expect(kinds(h)).toEqual(['user_message_chunk', 'agent_message_chunk']);
      expect(await h.prompt(restored, 'hi')).toBe('end_turn');
      expect(agentText(h)).toBe('old replynew reply');
    });
  });
});
