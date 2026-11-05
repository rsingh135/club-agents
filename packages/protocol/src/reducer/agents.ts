/** Agent lifecycle, metadata and turn events (everything that moves `Agent.status`). */
import type { AgentId } from '../ids.js';
import { MAX_PLAN_ENTRIES } from '../limits.js';
import type { HubEventOf } from '../schemas/events.js';
import type { Agent, PermissionCancelReason, StopReason, Turn, World } from '../schemas/world.js';
import { completeTurnMessages } from './messages.js';
import { settlePendingPermissions } from './permissions.js';
import { omitKeys, putAgent, putTurn } from './shared.js';
import { cancelLiveToolCalls } from './toolcalls.js';
import { hasEdge, setStatus, transition, triggerOf } from './transitions.js';

const QUEUE_ACCEPTING: ReadonlySet<Agent['status']> = new Set([
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
]);

/**
 * End the current turn, drop queued ones and settle pending permissions —
 * the agent is leaving the `busy`-family statuses for a reason other than
 * `turn.ended`. Keeps the status/currentTurn invariants under any ordering of
 * hub events.
 */
function closeOpenTurns(
  world: World,
  agent: Agent,
  ts: number,
  stopReason: StopReason,
  error: string,
  permissionReason: PermissionCancelReason,
): { world: World; agent: Agent } {
  let next = world;
  if (agent.currentTurnId !== null) {
    const turn = next.turns[agent.currentTurnId];
    if (turn?.endedAt === null) next = putTurn(next, { ...turn, endedAt: ts, stopReason, error });
    next = completeTurnMessages(next, agent.id, agent.currentTurnId, ts);
    next = cancelLiveToolCalls(next, agent, agent.currentTurnId, ts);
  }
  for (const id of agent.queuedPrompts) {
    const turn = next.turns[id];
    if (turn?.endedAt === null) {
      next = putTurn(next, { ...turn, endedAt: ts, stopReason: 'cancelled', error });
    }
  }
  next = settlePendingPermissions(next, agent.id, permissionReason, ts);
  const closed =
    agent.currentTurnId === null && agent.queuedPrompts.length === 0
      ? agent
      : { ...agent, currentTurnId: null, queuedPrompts: [] };
  return { world: next, agent: closed };
}

// ---------------------------------------------------------------------------
// lifecycle
// ---------------------------------------------------------------------------

export function onAgentSpawned(world: World, event: HubEventOf<'agent.spawned'>): World {
  const { kindId, adapter, displayName, appearance, cwd, pid } = event.payload;
  const existing = world.agents[event.agentId];
  const pidField = pid === undefined ? {} : { pid };
  if (existing) {
    // Revive: keep history, reset everything that belonged to the old process.
    if (!hasEdge(existing.status, 'agent.spawned')) return world;
    const { lastError: _e, modes: _m, usage: _u, pid: _p, title: _t, ...kept } = existing;
    return putAgent(world, {
      ...kept,
      kindId,
      adapter,
      displayName,
      appearance,
      cwd,
      sessionId: null,
      status: 'starting',
      statusSince: event.ts,
      currentTurnId: null,
      queuedPrompts: [],
      commands: [],
      configOptions: [],
      plan: [],
      compacting: false,
      restartCount: existing.restartCount + 1,
      ...pidField,
    });
  }
  return putAgent(world, {
    id: event.agentId,
    kindId,
    adapter,
    displayName,
    appearance,
    cwd,
    sessionId: null,
    status: 'starting',
    statusSince: event.ts,
    currentTurnId: null,
    queuedPrompts: [],
    caps: { prompt: false, cancel: false, setMode: false, loadSession: false, resume: false },
    commands: [],
    configOptions: [],
    plan: [],
    compacting: false,
    turnIds: [],
    messageIds: [],
    toolCallIds: [],
    restartCount: 0,
    ...pidField,
  });
}

export function onAgentReady(world: World, event: HubEventOf<'agent.ready'>): World {
  const agent = world.agents[event.agentId];
  if (!agent || !hasEdge(agent.status, 'agent.ready')) return world;
  const { lastError: _e, ...kept } = agent;
  const { sessionId, caps, modes, title } = event.payload;
  return putAgent(world, {
    ...setStatus(kept, transition(agent.status, 'agent.ready'), event.ts),
    sessionId,
    caps,
    ...(modes !== undefined && { modes }),
    ...(title !== undefined && { title }),
  });
}

export function onAgentError(world: World, event: HubEventOf<'agent.error'>): World {
  const agent = world.agents[event.agentId];
  if (!agent || !hasEdge(agent.status, 'agent.error')) return world;
  const closed = closeOpenTurns(
    world,
    agent,
    event.ts,
    'error',
    event.payload.code,
    'agent_exited',
  );
  return putAgent(closed.world, {
    ...setStatus(closed.agent, 'error', event.ts),
    lastError: event.payload,
  });
}

export function onAgentStopRequested(
  world: World,
  event: HubEventOf<'agent.stopRequested'>,
): World {
  const agent = world.agents[event.agentId];
  if (!agent || !hasEdge(agent.status, 'agent.stopRequested')) return world;
  const closed = closeOpenTurns(
    world,
    agent,
    event.ts,
    'cancelled',
    'stop_requested',
    'turn_cancelled',
  );
  return putAgent(closed.world, setStatus(closed.agent, 'stopping', event.ts));
}

export function onAgentExited(world: World, event: HubEventOf<'agent.exited'>): World {
  const agent = world.agents[event.agentId];
  const trigger = triggerOf(event);
  if (!agent || !hasEdge(agent.status, trigger)) return world;
  const stopReason: StopReason = event.payload.intended ? 'cancelled' : 'error';
  const closed = closeOpenTurns(world, agent, event.ts, stopReason, 'agent_exited', 'agent_exited');
  const { pid: _pid, ...kept } = closed.agent;
  return putAgent(closed.world, setStatus(kept, transition(agent.status, trigger), event.ts));
}

export function onAgentDetached(world: World, event: HubEventOf<'agent.detached'>): World {
  const agent = world.agents[event.agentId];
  if (!agent || !hasEdge(agent.status, 'agent.detached')) return world;
  const closed = closeOpenTurns(world, agent, event.ts, 'error', 'hub_restart', 'hub_shutdown');
  const { pid: _pid, ...kept } = closed.agent;
  return putAgent(closed.world, setStatus(kept, 'detached', event.ts));
}

function keysOwnedBy<V extends { readonly id: string; readonly agentId: AgentId }>(
  record: Readonly<Record<string, V>>,
  agentId: AgentId,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const value of Object.values(record)) if (value.agentId === agentId) keys.add(value.id);
  return keys;
}

/** Delete the agent and everything it owns (privacy beats append-only purity). */
export function onAgentRemoved(world: World, event: HubEventOf<'agent.removed'>): World {
  const agent = world.agents[event.agentId];
  if (!agent) return world;
  const id = agent.id;
  return {
    ...world,
    agents: omitKeys(world.agents, new Set([id])),
    turns: omitKeys(world.turns, keysOwnedBy(world.turns, id)),
    messages: omitKeys(world.messages, keysOwnedBy(world.messages, id)),
    toolCalls: omitKeys(world.toolCalls, keysOwnedBy(world.toolCalls, id)),
    permissions: omitKeys(world.permissions, keysOwnedBy(world.permissions, id)),
  };
}

// ---------------------------------------------------------------------------
// metadata (applied whenever the agent exists, regardless of status)
// ---------------------------------------------------------------------------

function patchAgent(world: World, agentId: AgentId, patch: (agent: Agent) => Agent): World {
  const agent = world.agents[agentId];
  if (!agent) return world;
  const next = patch(agent);
  return next === agent ? world : putAgent(world, next);
}

export function onAgentRenamed(world: World, event: HubEventOf<'agent.renamed'>): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    displayName: event.payload.displayName,
  }));
}

export function onAgentModeChanged(world: World, event: HubEventOf<'agent.modeChanged'>): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    modes: {
      currentModeId: event.payload.currentModeId,
      availableModes: event.payload.availableModes ?? agent.modes?.availableModes ?? [],
    },
  }));
}

export function onAgentCommandsReplaced(
  world: World,
  event: HubEventOf<'agent.commandsReplaced'>,
): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    commands: event.payload.commands,
  }));
}

export function onAgentConfigOptionsReplaced(
  world: World,
  event: HubEventOf<'agent.configOptionsReplaced'>,
): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    configOptions: event.payload.configOptions,
  }));
}

export function onAgentInfoUpdated(world: World, event: HubEventOf<'agent.infoUpdated'>): World {
  return patchAgent(world, event.agentId, (agent) => {
    const { title: _t, ...rest } = agent;
    return event.payload.title === null ? rest : { ...rest, title: event.payload.title };
  });
}

export function onAgentPlanReplaced(world: World, event: HubEventOf<'agent.planReplaced'>): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    plan: event.payload.entries.slice(0, MAX_PLAN_ENTRIES),
  }));
}

export function onAgentUsageUpdated(world: World, event: HubEventOf<'agent.usageUpdated'>): World {
  return patchAgent(world, event.agentId, (agent) => ({ ...agent, usage: event.payload }));
}

export function onAgentCompaction(world: World, event: HubEventOf<'agent.compaction'>): World {
  return patchAgent(world, event.agentId, (agent) => ({
    ...agent,
    compacting: event.payload.phase === 'started',
  }));
}

// ---------------------------------------------------------------------------
// turns
// ---------------------------------------------------------------------------

export function onTurnQueued(world: World, event: HubEventOf<'turn.queued'>): World {
  const agent = world.agents[event.agentId];
  if (!agent || !QUEUE_ACCEPTING.has(agent.status)) return world;
  const { turnId } = event.payload;
  if (world.turns[turnId]) return world;
  const turn: Turn = {
    id: turnId,
    agentId: agent.id,
    queuedAt: event.ts,
    startedAt: null,
    endedAt: null,
    stopReason: null,
  };
  return putTurn(
    putAgent(world, {
      ...agent,
      turnIds: [...agent.turnIds, turnId],
      queuedPrompts: [...agent.queuedPrompts, turnId],
    }),
    turn,
  );
}

export function onTurnStarted(world: World, event: HubEventOf<'turn.started'>): World {
  const agent = world.agents[event.agentId];
  if (!agent || !hasEdge(agent.status, 'turn.started')) return world;
  const { turnId } = event.payload;
  const existing = world.turns[turnId];
  // Ended turns are final (see `onTurnEnded`): a stale `turn.started` for one
  // must not make the agent busy on a turn that can never end again.
  if (
    existing &&
    (existing.agentId !== agent.id || existing.startedAt !== null || existing.endedAt !== null)
  ) {
    return world;
  }
  const turn: Turn = existing
    ? { ...existing, startedAt: event.ts }
    : {
        id: turnId,
        agentId: agent.id,
        queuedAt: event.ts,
        startedAt: event.ts,
        endedAt: null,
        stopReason: null,
      };
  const started: Agent = {
    ...setStatus(agent, transition(agent.status, 'turn.started'), event.ts),
    currentTurnId: turnId,
    queuedPrompts: agent.queuedPrompts.filter((id) => id !== turnId),
    turnIds: agent.turnIds.includes(turnId) ? agent.turnIds : [...agent.turnIds, turnId],
  };
  return putTurn(putAgent(world, started), turn);
}

export function onTurnCancelRequested(
  world: World,
  event: HubEventOf<'turn.cancelRequested'>,
): World {
  const agent = world.agents[event.agentId];
  if (agent?.currentTurnId !== event.payload.turnId) return world;
  if (!hasEdge(agent.status, 'turn.cancelRequested')) return world;
  // Agent-scoped on purpose: a pending request can only belong to the turn
  // being cancelled, whatever `turnId` its payload carried.
  const next = settlePendingPermissions(world, agent.id, 'turn_cancelled', event.ts);
  return putAgent(
    next,
    setStatus(agent, transition(agent.status, 'turn.cancelRequested'), event.ts),
  );
}

export function onTurnEnded(world: World, event: HubEventOf<'turn.ended'>): World {
  const agent = world.agents[event.agentId];
  const { turnId, stopReason, error } = event.payload;
  const turn = world.turns[turnId];
  if (!agent || turn?.agentId !== agent.id || turn.endedAt !== null) return world;
  // A turn that never ran cannot have been stopped by the model; it was
  // dropped from the queue, so only `cancelled`/`error` make sense there.
  const stored: StopReason =
    turn.startedAt === null && stopReason !== 'error' ? 'cancelled' : stopReason;
  let next = putTurn(world, {
    ...turn,
    endedAt: event.ts,
    stopReason: stored,
    ...(error !== undefined && { error }),
  });
  if (agent.currentTurnId === turnId) {
    // Agent-scoped: every pending request belongs to the turn that just closed,
    // even one whose payload carried a stale or null `turnId`.
    next = settlePendingPermissions(next, agent.id, 'turn_cancelled', event.ts);
    next = completeTurnMessages(next, agent.id, turnId, event.ts);
    if (stopReason === 'cancelled' || stopReason === 'error') {
      next = cancelLiveToolCalls(next, agent, turnId, event.ts);
    }
    return putAgent(next, {
      ...setStatus(agent, transition(agent.status, 'turn.ended'), event.ts),
      currentTurnId: null,
    });
  }
  if (agent.queuedPrompts.includes(turnId)) {
    return putAgent(next, {
      ...agent,
      queuedPrompts: agent.queuedPrompts.filter((id) => id !== turnId),
    });
  }
  return next;
}
