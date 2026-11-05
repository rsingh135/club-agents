/**
 * Contract test against the real `@agentclientprotocol/claude-agent-acp`
 * (Claude Code over ACP). Opt-in: `CLUB_AGENTS_CONTRACT=claude-code pnpm
 * --filter @club-agents/hub test:contract`. Needs `npx`, network and a
 * logged-in `claude`; it spends a few cents of Claude usage.
 *
 * Checks: initialize capabilities parse (snapshotted so drift shows up in
 * PRs), `session/new`, a text-only prompt → `agent_message_chunk` + `end_turn`,
 * a file-creating prompt → `tool_call` of kind `edit` AND a permission request
 * that we reject with `reject_once` (the file must not appear).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asKindId, newId, type AgentKind } from '@club-agents/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AcpAdapter } from '../src/agents/acp/acp-adapter.js';
import type { AcpHandle } from '../src/agents/acp/acp-handle.js';
import type { AdapterLogLevel, AdapterSink, AgentEventInput } from '../src/agents/adapter.js';

const CONTRACT = (process.env['CLUB_AGENTS_CONTRACT'] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s.length > 0);

const CLAUDE_CODE: AgentKind = {
  id: asKindId('claude-code'),
  name: 'Claude Code',
  source: 'builtin',
  launch: { type: 'npx', package: '@agentclientprotocol/claude-agent-acp', args: [] },
  installed: true,
};

const PROMPT_TIMEOUT_MS = 180_000;

interface Recorder {
  readonly sink: AdapterSink;
  readonly events: AgentEventInput[];
  readonly logs: Array<{ level: AdapterLogLevel; msg: string }>;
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
    of: <T extends AgentEventInput['type']>(type: T) =>
      events.filter((e): e is Extract<AgentEventInput, { type: T }> => e.type === type),
  };
}

async function until(predicate: () => boolean, what: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(!CONTRACT.includes('claude-code'))(
  'contract: claude-code (claude-agent-acp)',
  () => {
    let cwd: string;
    let adapter: AcpAdapter;
    let handle: AcpHandle;
    let rec: Recorder;

    beforeAll(async () => {
      cwd = mkdtempSync(join(tmpdir(), 'club-agents-contract-'));
      adapter = new AcpAdapter({ logsDir: join(cwd, '.logs'), initializeTimeoutMs: 120_000 });
      rec = recorder();
      handle = await adapter.spawn(
        {
          agentId: newId('ag'),
          kind: CLAUDE_CODE,
          cwd,
          permissionTimeoutMs: null,
          fs: { read: true, write: true },
        },
        rec.sink,
      );
    }, 180_000);

    afterAll(async () => {
      await adapter.shutdown();
      rmSync(cwd, { recursive: true, force: true });
    });

    it('initialize: capabilities parse and are snapshotted; session/new → agent.ready', () => {
      const ready = rec.of('agent.ready')[0];
      expect(ready?.payload.sessionId).toBeTruthy();
      expect(ready?.payload.caps).toMatchObject({ prompt: true, cancel: true });
      const advertised = handle.advertised;
      expect(advertised?.protocolVersion).toBe(1);
      // agentInfo carries the adapter version; everything else must stay stable.
      const { agentInfo, ...stable } = advertised ?? {};
      expect(agentInfo !== null && typeof agentInfo === 'object' && 'name' in agentInfo).toBe(true);
      expect(stable).toMatchSnapshot('claude-agent-acp advertised capabilities');
    });

    it(
      'prompt "PONG" → ≥1 agent message chunk and end_turn',
      async () => {
        const before = rec.events.length;
        const outcome = await handle.prompt(newId('tn'), [
          { type: 'text', text: 'Reply with exactly the word PONG and nothing else' },
        ]);
        expect(outcome.stopReason).toBe('end_turn');
        const chunks = rec.events
          .slice(before)
          .filter((e) => e.type === 'message.appended' && e.payload.role === 'agent');
        expect(chunks.length).toBeGreaterThanOrEqual(1);
        const text = chunks
          .map((e) => (e.type === 'message.appended' ? e.payload.text : ''))
          .join('');
        expect(text.toUpperCase()).toContain('PONG');
      },
      PROMPT_TIMEOUT_MS,
    );

    it(
      'prompt to create a file → tool_call kind edit AND a permission request, rejected with reject_once',
      async () => {
        const before = rec.events.length;
        const turn = handle.prompt(newId('tn'), [
          { type: 'text', text: 'Create a file named hello.txt containing hi' },
        ]);
        await until(
          () => rec.events.slice(before).some((e) => e.type === 'permission.requested'),
          'permission.requested',
          PROMPT_TIMEOUT_MS,
        );
        const requested = rec.events.slice(before).find((e) => e.type === 'permission.requested');
        expect(requested?.type).toBe('permission.requested');
        if (requested?.type !== 'permission.requested') return;
        const reject =
          requested.payload.options.find((o) => o.kind === 'reject_once') ??
          requested.payload.options.find((o) => o.kind.startsWith('reject'));
        expect(reject).toBeDefined();
        expect(
          handle.resolvePermission(requested.payload.permissionId, {
            type: 'selected',
            optionId: reject?.optionId ?? '',
          }),
        ).toBe(true);
        const outcome = await turn;
        expect(['end_turn', 'refusal', 'cancelled']).toContain(outcome.stopReason);

        const since = rec.events.slice(before);
        const kinds = since
          .filter(
            (e): e is Extract<AgentEventInput, { type: 'toolCall.upserted' }> =>
              e.type === 'toolCall.upserted',
          )
          .map((e) => e.payload.kind);
        expect(kinds).toContain('edit');
        expect(since.some((e) => e.type === 'permission.resolved')).toBe(true);
        expect(existsSync(join(cwd, 'hello.txt'))).toBe(false);
      },
      PROMPT_TIMEOUT_MS,
    );
  },
);
