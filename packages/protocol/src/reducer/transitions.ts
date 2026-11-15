/**
 * Agent status machine, encoded as data. `transition` is total: a pair with
 * no edge returns the input status, and the reducer treats the event as not
 * applicable to the status (ignored, or data-only).
 */
import type { HubEvent, HubEventType } from '../schemas/events.js';
import type { Agent, AgentStatus } from '../schemas/world.js';

/** Event types, with `agent.exited` split by its `intended` flag. */
export type TransitionTrigger =
  Exclude<HubEventType, 'agent.exited'> | 'agent.exited:intended' | 'agent.exited:unintended';

type Edges = Readonly<Partial<Record<AgentStatus, AgentStatus>>>;

const LIVE: readonly AgentStatus[] = [
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
  'stopping',
];

const allTo = (from: readonly AgentStatus[], to: AgentStatus): Edges =>
  Object.fromEntries(from.map((status) => [status, to]));

/**
 * `TRANSITIONS[trigger][from] = to`. Guards that depend on world state (the
 * turn being the current one, no permission still pending, ...) live in the
 * reducer; this table only lists the admissible edges.
 */
export const TRANSITIONS: Readonly<Partial<Record<TransitionTrigger, Edges>>> = {
  // revive
  'agent.spawned': allTo(['stopped', 'crashed', 'error', 'detached'], 'starting'),
  'agent.ready': allTo(['starting', 'detached'], 'idle'),
  'agent.error': allTo([...LIVE, 'detached'], 'error'),
  'turn.started': { idle: 'busy' },
  'permission.requested': { busy: 'awaiting_permission' },
  // only when no other permission is still pending
  'permission.resolved': { awaiting_permission: 'busy' },
  'turn.cancelRequested': { busy: 'cancelling', awaiting_permission: 'cancelling' },
  // only for the current turn
  'turn.ended': { busy: 'idle', awaiting_permission: 'idle', cancelling: 'idle' },
  'agent.stopRequested': allTo(
    ['starting', 'idle', 'busy', 'awaiting_permission', 'cancelling', 'error', 'detached'],
    'stopping',
  ),
  'agent.exited:intended': allTo([...LIVE, 'error', 'detached'], 'stopped'),
  'agent.exited:unintended': allTo([...LIVE, 'error'], 'crashed'),
  'agent.detached': allTo([...LIVE, 'error'], 'detached'),
};

/** Total: returns `status` unchanged when the table has no edge. */
export function transition(status: AgentStatus, trigger: TransitionTrigger): AgentStatus {
  return TRANSITIONS[trigger]?.[status] ?? status;
}

export function hasEdge(status: AgentStatus, trigger: TransitionTrigger): boolean {
  return TRANSITIONS[trigger]?.[status] !== undefined;
}

export function triggerOf(event: HubEvent): TransitionTrigger {
  if (event.type === 'agent.exited') {
    return event.payload.intended ? 'agent.exited:intended' : 'agent.exited:unintended';
  }
  return event.type;
}

/** Returns the same object when the status is unchanged. */
export function setStatus(agent: Agent, status: AgentStatus, ts: number): Agent {
  return agent.status === status ? agent : { ...agent, status, statusSince: ts };
}
