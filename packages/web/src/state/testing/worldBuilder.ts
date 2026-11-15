/**
 * Test support: deterministic ids and a tiny event-log applier, so component
 * tests build worlds through the real reducer rather than hand-written JSON.
 */
import {
  emptyWorld,
  reduce,
  sequenceEvent,
  toolCallId,
  type AgentId,
  type AgentKind,
  type HubEvent,
  type HubEventInput,
  type MessageId,
  type PermissionId,
  type ToolCallId,
  type TurnId,
  type World,
} from '@club-agents/protocol';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function fakeUlid(n: number): string {
  let out = '';
  let value = Math.max(0, Math.floor(n));
  do {
    out = CROCKFORD.charAt(value % 32) + out;
    value = Math.floor(value / 32);
  } while (value > 0);
  return out.padStart(26, '0');
}

export const agentId = (n: number): AgentId => `ag_${fakeUlid(n)}` as AgentId;
export const turnId = (n: number): TurnId => `tn_${fakeUlid(n)}` as TurnId;
export const messageId = (n: number): MessageId => `msg_${fakeUlid(n)}` as MessageId;
export const permissionId = (n: number): PermissionId => `pm_${fakeUlid(n)}` as PermissionId;
export const callId = (agent: AgentId, n: number): ToolCallId => toolCallId(agent, `call_${n}`);

export const TEST_KIND: AgentKind = {
  id: 'test-agent' as AgentKind['id'],
  name: 'Test agent',
  version: '0.0.0',
  source: 'builtin',
  launch: { type: 'command', cmd: 'node', args: ['test-agent'] },
  installed: true,
};

export const UNINSTALLED_KIND: AgentKind = {
  id: 'codex-acp' as AgentKind['id'],
  name: 'Codex',
  version: '0.16.0',
  source: 'registry',
  launch: { type: 'npx', package: '@zed-industries/codex-acp', args: [] },
  installed: false,
};

export const T0 = 1_760_000_000_000;

/** Stamp inputs with consecutive seqs/timestamps and reduce them onto `world`. */
export function applyInputs(
  world: World,
  inputs: readonly HubEventInput[],
  startTs = T0 + world.seq * 7,
): { world: World; events: HubEvent[] } {
  const events: HubEvent[] = [];
  let current = world;
  inputs.forEach((input, i) => {
    const event = sequenceEvent(input, current.seq + 1, startTs + i * 7);
    current = reduce(current, event);
    events.push(event);
  });
  return { world: current, events };
}

export function spawnInputs(
  id: AgentId,
  displayName: string,
  options: { kindId?: AgentKind['id']; ready?: boolean; seed?: number } = {},
): HubEventInput[] {
  const inputs: HubEventInput[] = [
    {
      type: 'agent.spawned',
      agentId: id,
      payload: {
        kindId: options.kindId ?? TEST_KIND.id,
        adapter: 'acp',
        displayName,
        appearance: { color: 0x4f8ef7, seed: options.seed ?? 1 },
        cwd: '/tmp/work',
      },
    },
  ];
  if (options.ready !== false) {
    inputs.push({
      type: 'agent.ready',
      agentId: id,
      payload: {
        sessionId: 'sess-1',
        caps: { prompt: true, cancel: true, setMode: true, loadSession: false, resume: false },
      },
    });
  }
  return inputs;
}

/** A world with the test kind and one idle agent `ag_...1` named `displayName`. */
export function worldWithAgent(displayName = 'Waddles'): { world: World; id: AgentId } {
  const id = agentId(1);
  const { world } = applyInputs(emptyWorld(), [
    { type: 'kinds.replaced', payload: { kinds: [TEST_KIND, UNINSTALLED_KIND] } },
    ...spawnInputs(id, displayName),
  ]);
  return { world, id };
}
