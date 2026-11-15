/**
 * Test support: deterministic ids and a model-driven event-log generator.
 *
 * `buildScenario(choices)` turns an array of small integers into a plausible
 * hub event log by picking, at every step, one of the actions that make sense
 * for the current world (plus a few deliberately out-of-order ones to exercise
 * totality). fast-check shrinks the integer array, so failures shrink to short
 * logs. Not shipped: excluded from the build by tsconfig.build.json.
 */
import {
  toolCallId,
  type AgentId,
  type MessageId,
  type PermissionId,
  type ToolCallId,
  type TurnId,
} from '../ids.js';
import { WORLD_BOUNDS, type WorldBounds } from '../limits.js';
import { reduce } from '../reducer/reduce.js';
import { sequenceEvent, type HubEvent, type HubEventInput } from '../schemas/events.js';
import type { Agent, AgentKind, World } from '../schemas/world.js';
import { emptyWorld } from '../world.js';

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

export const fakeAgentId = (n: number): AgentId => `ag_${fakeUlid(n)}` as AgentId;
export const fakeTurnId = (n: number): TurnId => `tn_${fakeUlid(n)}` as TurnId;
export const fakeMessageId = (n: number): MessageId => `msg_${fakeUlid(n)}` as MessageId;
export const fakePermissionId = (n: number): PermissionId => `pm_${fakeUlid(n)}` as PermissionId;
export const fakeToolCallId = (agent: AgentId, n: number): ToolCallId =>
  toolCallId(agent, `call_${n}`);

export const TEST_KIND: AgentKind = {
  id: 'test-agent' as AgentKind['id'],
  name: 'Test agent',
  version: '0.0.0',
  source: 'builtin',
  launch: { type: 'command', cmd: 'node', args: ['test-agent'] },
  installed: true,
};

export const T0 = 1_760_000_000_000;

/** Stamp and apply a list of inputs onto `world`, returning events and worlds after each. */
export function stamp(
  world: World,
  inputs: readonly HubEventInput[],
  startTs = T0,
): { events: HubEvent[]; worlds: World[] } {
  const events: HubEvent[] = [];
  const worlds: World[] = [];
  let current = world;
  inputs.forEach((input, i) => {
    const event = sequenceEvent(input, current.seq + 1, startTs + i * 7);
    current = reduce(current, event);
    events.push(event);
    worlds.push(current);
  });
  return { events, worlds };
}

export interface ScenarioOptions {
  readonly maxAgents?: number;
  readonly bounds?: WorldBounds;
}

const STOP_REASONS = ['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'error'] as const;
const TOOL_KINDS = ['read', 'edit', 'execute', 'search', 'think', 'fetch', 'other'] as const;
const TOOL_STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const;
const WORDS = ['hello', 'world ', 'penguin', ' igloo\n', 'ok.', ' and then', '🐧', ''];

const pick = <T>(items: readonly T[], choice: number): T => {
  const item = items[choice % items.length];
  if (item === undefined) throw new Error('pick: empty list');
  return item;
};

/**
 * Build an event log from `choices`. Each choice selects one applicable action
 * (mod the number of candidates) and, for parameterised actions, its variant.
 */
export function buildScenario(
  choices: readonly number[],
  options: ScenarioOptions = {},
): HubEvent[] {
  const maxAgents = options.maxAgents ?? 3;
  const bounds = options.bounds ?? WORLD_BOUNDS;
  let world = emptyWorld();
  let nextAgent = 1;
  let nextTurn = 1;
  let nextMessage = 1;
  let nextPermission = 1;
  let nextCall = 1;
  const events: HubEvent[] = [];

  const openMessages = (agent: Agent): MessageId[] =>
    agent.messageIds.filter((id) => {
      const message = world.messages[id];
      return message !== undefined && !message.complete && message.turnId === agent.currentTurnId;
    });
  const liveToolCalls = (agent: Agent): ToolCallId[] =>
    agent.toolCallIds.filter((id) => {
      const toolCall = world.toolCalls[id];
      return toolCall?.status === 'pending' || toolCall?.status === 'in_progress';
    });
  const pendingPermissions = (agent: Agent): PermissionId[] =>
    Object.values(world.permissions)
      .filter((permission) => permission.agentId === agent.id && permission.state === 'pending')
      .map((permission) => permission.id);

  for (const [index, choice] of choices.entries()) {
    const variant = Math.floor(choice / 97);
    const candidates: Array<() => HubEventInput> = [];
    const agents = Object.values(world.agents);

    if (agents.length < maxAgents) {
      candidates.push(() => {
        const id = fakeAgentId(nextAgent);
        nextAgent += 1;
        return {
          type: 'agent.spawned',
          agentId: id,
          payload: {
            kindId: TEST_KIND.id,
            adapter: 'acp',
            displayName: `Penguin ${nextAgent - 1}`,
            appearance: { color: (nextAgent * 0x3f51b5) & 0xffffff, seed: nextAgent },
            cwd: '/tmp/work',
            ...(variant % 2 === 0 ? { pid: 1000 + nextAgent } : {}),
          },
        };
      });
    }
    candidates.push(() => ({ type: 'kinds.replaced', payload: { kinds: [TEST_KIND] } }));
    if (variant % 5 === 0) {
      candidates.push(() => ({
        type: 'hub.started',
        payload: { hubId: 'hub-test', protocolVersion: 1 },
      }));
      candidates.push(() => ({ type: 'hub.stopping', payload: {} }));
    }

    for (const agent of agents) {
      const a = agent.id;
      const ev = (input: Omit<HubEventInput, 'agentId'> & { type: string }): HubEventInput =>
        ({ ...input, agentId: a }) as HubEventInput;
      const status = agent.status;
      const live =
        status !== 'stopped' && status !== 'crashed' && status !== 'error' && status !== 'detached';

      // --- lifecycle ---------------------------------------------------------
      if (status === 'starting' || status === 'detached') {
        candidates.push(() =>
          ev({
            type: 'agent.ready',
            payload: {
              sessionId: `sess-${a.slice(-4)}`,
              caps: {
                prompt: true,
                cancel: true,
                setMode: variant % 2 === 0,
                loadSession: false,
                resume: false,
              },
              ...(variant % 3 === 0
                ? { modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }] } }
                : {}),
            },
          }),
        );
      }
      // Deaths are rare so turns get deep; a stopping agent must still be able to exit.
      if ((live || status === 'detached') && variant % 6 === 0) {
        candidates.push(() =>
          ev({ type: 'agent.error', payload: { code: 'boom', message: 'it broke' } }),
        );
      }
      if (live && (variant % 6 === 1 || status === 'stopping')) {
        candidates.push(() =>
          ev({
            type: 'agent.exited',
            payload: { exitCode: variant % 2, signal: null, intended: variant % 3 !== 0 },
          }),
        );
      }
      if (live && variant % 6 === 2)
        candidates.push(() => ev({ type: 'agent.detached', payload: {} }));
      if (live && status !== 'stopping' && variant % 6 === 3) {
        candidates.push(() => ev({ type: 'agent.stopRequested', payload: {} }));
      }
      if (!live) {
        candidates.push(() =>
          ev({
            type: 'agent.spawned',
            payload: {
              kindId: TEST_KIND.id,
              adapter: 'acp',
              displayName: agent.displayName,
              appearance: agent.appearance,
              cwd: agent.cwd,
              pid: 2000 + index,
            },
          }),
        );
        candidates.push(() => ev({ type: 'agent.removed', payload: {} }));
        if (variant % 2 === 0)
          candidates.push(() => ev({ type: 'agent.stopRequested', payload: {} }));
      }

      // --- metadata (any status) ------------------------------------------------
      if (variant % 3 === 0) {
        candidates.push(() =>
          ev({ type: 'agent.renamed', payload: { displayName: `Renamed ${index}` } }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.modeChanged',
            payload: { currentModeId: variant % 2 ? 'code' : 'ask' },
          }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.planReplaced',
            payload: {
              entries: [
                { content: 'step 1', priority: 'high', status: 'completed' },
                {
                  content: 'step 2',
                  priority: 'low',
                  status: variant % 2 ? 'in_progress' : 'pending',
                },
              ],
            },
          }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.usageUpdated',
            payload: { used: (variant * 1000) % 200_000, size: 200_000 },
          }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.commandsReplaced',
            payload: { commands: [{ name: 'help', description: 'Help' }] },
          }),
        );
        candidates.push(() =>
          ev({ type: 'agent.configOptionsReplaced', payload: { configOptions: [] } }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.infoUpdated',
            payload: { title: variant % 2 ? 'Fixing tests' : null },
          }),
        );
        candidates.push(() =>
          ev({
            type: 'agent.compaction',
            payload: { phase: variant % 2 ? 'started' : 'completed' },
          }),
        );
        candidates.push(() =>
          ev({ type: 'agent.notice', payload: { level: 'info', message: 'fyi' } }),
        );
      }

      // --- turns -------------------------------------------------------------------
      if (live && status !== 'stopping' && variant % 4 === 0) {
        candidates.push(() => {
          const id = fakeTurnId(nextTurn);
          nextTurn += 1;
          return ev({
            type: 'turn.queued',
            payload: { turnId: id, blocks: [{ type: 'text', text: 'do it' }] },
          });
        });
      }
      if (status === 'idle' || variant % 7 === 0) {
        candidates.push(() => {
          const queued = agent.queuedPrompts[0];
          if (queued !== undefined && variant % 2 === 0)
            return ev({ type: 'turn.started', payload: { turnId: queued } });
          const id = fakeTurnId(nextTurn);
          nextTurn += 1;
          return ev({ type: 'turn.started', payload: { turnId: id } });
        });
      }
      const current = agent.currentTurnId;
      if (current !== null) {
        if (variant % 5 === 0) {
          candidates.push(() => ev({ type: 'turn.cancelRequested', payload: { turnId: current } }));
        }
        candidates.push(() =>
          ev({
            type: 'turn.ended',
            payload:
              status === 'cancelling' || variant % 4 === 0
                ? { turnId: current, stopReason: 'cancelled' }
                : {
                    turnId: current,
                    stopReason: pick(STOP_REASONS, variant),
                    ...(variant % 5 === 0 ? { error: 'E' } : {}),
                  },
          }),
        );

        // --- messages ------------------------------------------------------------
        const open = openMessages(agent);
        candidates.push(() => {
          const existing = open[variant % Math.max(1, open.length)];
          const id =
            existing !== undefined && variant % 3 !== 0 ? existing : fakeMessageId(nextMessage);
          if (id !== existing) nextMessage += 1;
          const role = variant % 4 === 0 ? 'thought' : variant % 9 === 0 ? 'user' : 'agent';
          return ev({
            type: 'message.appended',
            payload: { messageId: id, turnId: current, role, text: pick(WORDS, variant) },
          });
        });
        candidates.push(() => {
          const id = fakeMessageId(nextMessage);
          nextMessage += 1;
          return ev({
            type: 'message.blockAdded',
            payload: {
              messageId: id,
              turnId: current,
              role: 'agent',
              block: { type: 'image', mimeType: 'image/png', data: 'AA==' },
            },
          });
        });
        if (open.length > 0) {
          candidates.push(() =>
            ev({ type: 'message.completed', payload: { messageId: pick(open, variant) } }),
          );
        }

        // --- tool calls -----------------------------------------------------------
        candidates.push(() => {
          const id = fakeToolCallId(a, nextCall);
          nextCall += 1;
          return ev({
            type: 'toolCall.upserted',
            payload: {
              toolCallId: id,
              turnId: current,
              acpId: `call_${nextCall - 1}`,
              title: 'Read file',
              kind: pick(TOOL_KINDS, variant),
              status: variant % 2 ? 'pending' : 'in_progress',
              locations: variant % 2 ? [{ path: '/tmp/work/a.ts', line: 3 }] : [],
              content: [],
              rawInput: { path: '/tmp/work/a.ts' },
              truncated: { rawInput: false, rawOutput: false },
            },
          });
        });
        const liveCalls = liveToolCalls(agent);
        candidates.push(() => {
          const known = liveCalls[variant % Math.max(1, liveCalls.length)];
          const id = known ?? fakeToolCallId(a, 9000 + index);
          return ev({
            type: 'toolCall.updated',
            payload: {
              toolCallId: id,
              patch: {
                status: pick(TOOL_STATUSES, variant),
                ...(variant % 2 === 0
                  ? { content: [{ type: 'content', content: { type: 'text', text: 'done' } }] }
                  : {}),
                ...(variant % 3 === 0 ? { rawOutput: 'ok', truncated: { rawOutput: true } } : {}),
              },
            },
          });
        });
        if (liveCalls.length > 0) {
          candidates.push(() =>
            ev({
              type: 'toolCall.cancelledByClient',
              payload: { toolCallId: pick(liveCalls, variant) },
            }),
          );
        }

        // --- permissions --------------------------------------------------------
        candidates.push(() => {
          const id = fakePermissionId(nextPermission);
          nextPermission += 1;
          const target =
            liveCalls[variant % Math.max(1, liveCalls.length)] ?? fakeToolCallId(a, 8000 + index);
          return ev({
            type: 'permission.requested',
            payload: {
              permissionId: id,
              toolCallId: target,
              turnId: current,
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
              ],
            },
          });
        });
      }
      const pending = pendingPermissions(agent);
      if (pending.length > 0) {
        candidates.push(() =>
          ev({
            type: 'permission.resolved',
            payload: {
              permissionId: pick(pending, variant),
              decision:
                variant % 3 === 0
                  ? { type: 'cancelled', reason: 'user' }
                  : { type: 'selected', optionId: variant % 2 ? 'allow' : 'reject' },
            },
          }),
        );
      }

      // --- deliberately out-of-order (must be ignored, never throw) -----------------
      if (variant % 11 === 0) {
        candidates.push(() =>
          ev({
            type: 'turn.ended',
            payload: { turnId: fakeTurnId(7000 + index), stopReason: 'end_turn' },
          }),
        );
        candidates.push(() =>
          ev({
            type: 'permission.resolved',
            payload: {
              permissionId: fakePermissionId(7000 + index),
              decision: { type: 'cancelled', reason: 'timeout' },
            },
          }),
        );
        candidates.push(() =>
          ev({ type: 'message.completed', payload: { messageId: fakeMessageId(7000 + index) } }),
        );
        candidates.push(() =>
          ev({
            type: 'permission.requested',
            payload: {
              permissionId: fakePermissionId(nextPermission + 500 + index),
              toolCallId: fakeToolCallId(a, 8500 + index),
              turnId: null,
              options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
            },
          }),
        );
      }
    }

    // Events addressed to an agent that never existed.
    if (variant % 13 === 0) {
      candidates.push(() => ({
        type: 'message.appended',
        agentId: fakeAgentId(999),
        payload: { messageId: fakeMessageId(999), turnId: null, role: 'agent', text: 'ghost' },
      }));
    }

    const input = pick(candidates, choice)();
    const event = sequenceEvent(input, world.seq + 1, T0 + index * 7);
    world = reduce(world, event, { bounds });
    events.push(event);
  }
  return events;
}
