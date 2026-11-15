/**
 * End-to-end: spawns `src/bin.ts` as a child process and talks ACP over its
 * stdio with the hand-rolled lenient JSON-RPC client (no SDK, no hub).
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { StdioRpcClient } from './__fixtures__/stdio-rpc-client.js';

const clients: StdioRpcClient[] = [];

function spawnAgent(script: string): StdioRpcClient {
  const c = StdioRpcClient.spawn(script);
  clients.push(c);
  return c;
}

afterEach(async () => {
  for (const c of clients.splice(0)) {
    c.close();
    const exit = await Promise.race([c.exited, new Promise((r) => setTimeout(r, 2000, 'timeout'))]);
    if (exit === 'timeout') c.kill();
  }
});

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

async function handshake(c: StdioRpcClient, fs = { readTextFile: true, writeTextFile: true }) {
  const init = await c.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs, terminal: false },
    clientInfo: { name: 'bin-test', version: '0' },
  });
  const session = await c.request('session/new', { cwd: '/work', mcpServers: [] });
  if (!isRecord(session) || typeof session['sessionId'] !== 'string') {
    throw new Error(`unexpected session/new response ${JSON.stringify(session)}`);
  }
  return { init, sessionId: session['sessionId'] };
}

const summary = (c: StdioRpcClient): string[] =>
  c.updates().map((u) => {
    const kind = String(u['sessionUpdate']);
    return kind.startsWith('tool_call')
      ? `${kind}:${String(u['toolCallId'])}:${String(u['status'])}`
      : kind;
  });

const agentText = (c: StdioRpcClient): string =>
  c
    .updates()
    .filter((u) => u['sessionUpdate'] === 'agent_message_chunk')
    .map((u) => (isRecord(u['content']) ? String(u['content']['text']) : ''))
    .join('');

describe('club-agents-test-agent bin', { timeout: 20_000 }, () => {
  it('rejects unknown flags with exit code 2 and prints usage', async () => {
    const c = StdioRpcClient.spawn('demo', ['--bogus']);
    const { code } = await c.exited;
    expect(code).toBe(2);
    expect(c.stderr.join('\n')).toContain('Usage: club-agents-test-agent');
  });

  it('exits 0 when stdin closes', async () => {
    const c = spawnAgent('demo');
    await c.request('initialize', { protocolVersion: 1 });
    c.close();
    expect((await c.exited).code).toBe(0);
  });

  it('demo: initialize, session/new, full update sequence with permission allow, end_turn', async () => {
    const c = spawnAgent('demo');
    const { init, sessionId } = await handshake(c);
    expect(init).toEqual({
      protocolVersion: 1,
      agentCapabilities: { loadSession: false },
      authMethods: [],
      agentInfo: { name: 'club-agents-test-agent', version: '0.0.0' },
    });
    expect(sessionId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);

    const turn = c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'add a greeting' }],
    });

    const permission = await c.nextRequest('session/request_permission', 10_000);
    expect(permission.params).toMatchObject({
      sessionId,
      toolCall: { toolCallId: 'edit-1', kind: 'edit', status: 'pending' },
    });
    expect(
      isRecord(permission.params) && Array.isArray(permission.params['options'])
        ? permission.params['options'].map((o: unknown) => (isRecord(o) ? o['kind'] : o))
        : [],
    ).toEqual(['allow_once', 'allow_always', 'reject_once', 'reject_always']);
    // Nothing after the edit's tool_call has been sent while the permission is pending.
    expect(summary(c).at(-1)).toBe('tool_call:edit-1:pending');
    permission.respond({ outcome: { outcome: 'selected', optionId: 'allow_once' } });

    expect(await turn).toEqual({ stopReason: 'end_turn' });

    const s = summary(c);
    expect(s.filter((k) => k.startsWith('tool_call'))).toEqual([
      'tool_call:read-1:pending',
      'tool_call_update:read-1:in_progress',
      'tool_call_update:read-1:completed',
      'tool_call:edit-1:pending',
      'tool_call_update:edit-1:in_progress',
      'tool_call_update:edit-1:completed',
      'tool_call:exec-1:pending',
      'tool_call_update:exec-1:in_progress',
      'tool_call_update:exec-1:completed',
    ]);
    expect(s.filter((k) => !k.startsWith('tool_call') && !k.endsWith('_chunk'))).toEqual([
      'plan',
      'usage_update',
    ]);
    expect(s.indexOf('agent_thought_chunk')).toBeGreaterThan(s.indexOf('agent_message_chunk'));
    expect(s.indexOf('plan')).toBeGreaterThan(s.indexOf('tool_call_update:exec-1:completed'));
    expect(agentText(c)).toBe(
      'Sure! Let me have a look at the codebase first.Thanks, applying the edit.Done. The greeting now says hello, world and the tests pass.',
    );
    const editDone = c
      .updates()
      .find((u) => u['toolCallId'] === 'edit-1' && u['status'] === 'completed');
    expect(editDone?.['content']).toEqual([
      {
        type: 'diff',
        path: '/work/src/index.ts',
        oldText: "export const hello = () => 'hello';\n",
        newText: "export const hello = () => 'hello, world';\n",
      },
    ]);
    expect(c.updates().every((u) => u['sessionUpdate'] !== undefined)).toBe(true);
    expect(
      c.notifications.every((n) => isRecord(n.params) && n.params['sessionId'] === sessionId),
    ).toBe(true);
    expect(c.garbage).toEqual([]);
  });

  it('demo: rejecting the permission runs onReject and ends the turn early', async () => {
    const c = spawnAgent('demo');
    const { sessionId } = await handshake(c);
    const turn = c.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
    const permission = await c.nextRequest('session/request_permission', 10_000);
    permission.respond({ outcome: { outcome: 'selected', optionId: 'reject_always' } });
    expect(await turn).toEqual({ stopReason: 'end_turn' });
    expect(summary(c).filter((k) => k.startsWith('tool_call'))).toEqual([
      'tool_call:read-1:pending',
      'tool_call_update:read-1:in_progress',
      'tool_call_update:read-1:completed',
      'tool_call:edit-1:pending',
    ]);
    expect(agentText(c)).toContain('leaving the file untouched');
    expect(summary(c)).not.toContain('plan');
  });

  it('demo: `ping` turn is selected by regex', async () => {
    const c = spawnAgent('demo');
    const { sessionId } = await handshake(c);
    const res = await c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'ping' }],
    });
    expect(res).toEqual({ stopReason: 'end_turn' });
    expect(agentText(c)).toBe('PONG');
  });

  it('cancel: session/cancel during a wait answers the prompt with cancelled and sends nothing more', async () => {
    const c = spawnAgent('cancel');
    const { sessionId } = await handshake(c);
    const turn = c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'slow' }],
    });
    await c.waitForNotification(
      (n) => n.method === 'session/update' && agentText(c) === 'Working on a long task',
    );
    c.notify('session/cancel', { sessionId });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    const count = c.notifications.length;
    await new Promise((r) => setTimeout(r, 150));
    expect(c.notifications.length).toBe(count);
    expect(agentText(c)).toBe('Working on a long task');
  });

  it('cancel: with a pending permission request, answering it cancelled yields stopReason cancelled', async () => {
    const c = spawnAgent('cancel');
    const { sessionId } = await handshake(c);
    const turn = c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'needs permission' }],
    });
    const permission = await c.nextRequest('session/request_permission');
    c.notify('session/cancel', { sessionId });
    permission.respond({ outcome: { outcome: 'cancelled' } });
    expect(await turn).toEqual({ stopReason: 'cancelled' });
    expect(summary(c).filter((k) => k.startsWith('tool_call'))).toEqual([
      'tool_call:exec-ask:pending',
    ]);
    expect(agentText(c)).toBe('I need to run a command.');
  });

  it('crash: the process exits with the scripted code mid-turn after flushing updates', async () => {
    const c = spawnAgent('crash');
    const { sessionId } = await handshake(c);
    const turn = c.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] });
    const { code } = await c.exited;
    expect(code).toBe(3);
    await expect(turn).rejects.toThrow(/agent exited/);
    expect(agentText(c)).toBe('About to crash...');
    expect(summary(c)).toContain('tool_call:boom:pending');
  });

  it('garbage: non-JSON lines are tolerated by a lenient reader and the turn still completes', async () => {
    const c = spawnAgent('garbage');
    const { sessionId } = await handshake(c);
    const res = await c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'x' }],
    });
    expect(res).toEqual({ stopReason: 'end_turn' });
    expect(c.garbage).toEqual(['this is not json {', '   \t<<<not json either>>>']);
    expect(agentText(c)).toBe('before garbageafter garbage');
  });

  it('load: advertises loadSession and replays onLoad for the given sessionId', async () => {
    const c = spawnAgent('load');
    const init = await c.request('initialize', { protocolVersion: 1 });
    expect(init).toMatchObject({ agentCapabilities: { loadSession: true } });
    const res = await c.request('session/load', {
      sessionId: 'RESTORED0000000000000000AB',
      cwd: '/work',
      mcpServers: [],
    });
    expect(res).toEqual({});
    const dedupedChunks = summary(c).filter((k, i, all) => k !== all[i - 1]);
    expect(dedupedChunks).toEqual([
      'user_message_chunk',
      'agent_message_chunk',
      'tool_call:restored-1:completed',
    ]);
    expect(
      c.notifications.every(
        (n) => isRecord(n.params) && n.params['sessionId'] === 'RESTORED0000000000000000AB',
      ),
    ).toBe(true);
    const turn = await c.request('session/prompt', {
      sessionId: 'RESTORED0000000000000000AB',
      prompt: [{ type: 'text', text: 'hello again' }],
    });
    expect(turn).toEqual({ stopReason: 'end_turn' });
    expect(agentText(c)).toBe('earlier reply from the restored sessionBack after reload.');
  });

  it('fs steps call back into the client; a -32602 sandbox error is echoed, not fatal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'test-agent-'));
    const file = join(dir, 'fs.json');
    await writeFile(
      file,
      JSON.stringify({
        turns: [
          {
            steps: [
              { type: 'fsRead', path: 'a.txt', echo: true },
              { type: 'fsWrite', path: 'b.txt', content: 'B', echo: true },
              { type: 'fsRead', path: '../escape.txt', echo: true },
              { type: 'end', stopReason: 'end_turn' },
            ],
          },
        ],
      }),
    );
    const c = spawnAgent(file);
    const { sessionId } = await handshake(c);
    const turn = c.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] });

    const read1 = await c.nextRequest('fs/read_text_file');
    expect(read1.params).toEqual({ sessionId, path: '/work/a.txt', line: null, limit: null });
    read1.respond({ content: 'A' });
    const write = await c.nextRequest('fs/write_text_file');
    expect(write.params).toEqual({ sessionId, path: '/work/b.txt', content: 'B' });
    write.respond({});
    const read2 = await c.nextRequest('fs/read_text_file');
    expect(read2.params).toMatchObject({ path: '/escape.txt' });
    read2.respondError(-32602, 'path escapes session cwd');

    expect(await turn).toEqual({ stopReason: 'end_turn' });
    expect(agentText(c)).toBe(
      'A[wrote /work/b.txt][fs/read_text_file error: path escapes session cwd]',
    );
  });

  it('fs steps are skipped when the client does not advertise fs capabilities', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'test-agent-'));
    const file = join(dir, 'fs.json');
    await writeFile(
      file,
      JSON.stringify({
        turns: [
          {
            steps: [
              { type: 'fsRead', path: 'a.txt', echo: true },
              { type: 'text', text: 'ok' },
            ],
          },
        ],
      }),
    );
    const c = spawnAgent(file);
    const { sessionId } = await handshake(c, { readTextFile: false, writeTextFile: false });
    const res = await c.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'x' }],
    });
    expect(res).toEqual({ stopReason: 'end_turn' });
    expect(agentText(c)).toBe('ok');
    expect(c.stderr.some((l) => l.includes('fsRead skipped'))).toBe(true);
  });

  it('answers requests before initialize with -32600 and unknown sessions with -32002', async () => {
    const c = spawnAgent('demo');
    await expect(c.request('session/new', { cwd: '/w', mcpServers: [] })).rejects.toMatchObject({
      code: -32600,
    });
    await c.request('initialize', { protocolVersion: 1 });
    await expect(
      c.request('session/prompt', { sessionId: 'nope', prompt: [{ type: 'text', text: 'x' }] }),
    ).rejects.toMatchObject({ code: -32002 });
  });
});
