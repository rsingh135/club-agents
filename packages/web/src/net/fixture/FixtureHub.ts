/**
 * In-browser fake hub for `?fixture=1`. Feeds the canned script through the
 * same batcher the socket uses and answers commands with plausible event
 * sequences (spawn, prompt with a tool call + permission, cancel, stop, ...).
 * Development aid only; not loaded in production builds unless asked for.
 */
import {
  newId,
  sequenceEvent,
  toolCallId,
  type AgentId,
  type AgentStatus,
  type HubCommand,
  type HubCommandResult,
  type HubEventInput,
  type MessageId,
  type PermissionId,
  type ToolKind,
  type TurnId,
} from '@club-agents/protocol';

import { createEventBatcher, type EventBatcher } from '../../state/batching.js';
import { commandKeyOf } from '../../state/selectors.js';
import type { AppStore } from '../../state/store.js';
import { CommandError, type CommandSender } from '../CommandClient.js';
import { createFixtureScript, type FixtureScript } from './fixtureWorld.js';

export interface FixtureHubOptions {
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
  readonly now?: () => number;
  /** Simulated round-trip for commands. */
  readonly latencyMs?: number;
  readonly script?: FixtureScript;
}

interface Script {
  cancelled: boolean;
  waitingOn: PermissionId | null;
  resume: (() => void) | null;
}

/** Mirrors the hub: prompts are accepted (queued) in all of these. */
const PROMPTABLE: ReadonlySet<AgentStatus> = new Set([
  'starting',
  'idle',
  'busy',
  'awaiting_permission',
  'cancelling',
]);

const COLORS = [0x4f8ef7, 0xf7a84f, 0x7bd389, 0xc77dff, 0xff7b7b, 0x5fd3d3];

export class FixtureHub implements CommandSender {
  private readonly store: AppStore;
  private readonly batcher: EventBatcher;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly now: () => number;
  private readonly latencyMs: number;
  private readonly script: FixtureScript;
  private readonly timers = new Set<unknown>();
  private readonly turnScripts = new Map<AgentId, Script>();
  /** Prompts accepted but not started yet, per agent, in order. */
  private readonly queues = new Map<AgentId, Array<{ turnId: TurnId; text: string }>>();
  private seq: number;
  private disposed = false;

  constructor(store: AppStore, options: FixtureHubOptions = {}) {
    this.store = store;
    this.batcher = createEventBatcher(store);
    this.setTimeoutFn = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeoutFn =
      options.clearTimeout ??
      ((handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
    this.now = options.now ?? Date.now;
    this.latencyMs = options.latencyMs ?? 120;
    this.script = options.script ?? createFixtureScript();
    this.seq = store.getState().hub.lastSeq;
  }

  start(): void {
    this.store.getState().hub.setConnection({
      status: 'fixture',
      hubId: 'fixture-hub',
      attempt: 0,
      lastError: null,
    });
    this.emit(this.script.bootstrap);
    this.batcher.flush();
    let at = 0;
    for (const step of this.script.timeline) {
      at += step.delayMs;
      this.after(at, () => {
        this.emit(step.events);
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers) this.clearTimeoutFn(timer);
    this.timers.clear();
    this.batcher.dispose();
  }

  send<C extends HubCommand>(cmd: C): Promise<HubCommandResult<C['type']>> {
    const commandId = newId('msg');
    const ui = this.store.getState().ui;
    ui.commandStarted({
      commandId,
      type: cmd.type,
      key: commandKeyOf(cmd),
      startedAt: this.now(),
    });
    return new Promise((resolve, reject) => {
      this.after(this.latencyMs, () => {
        this.store.getState().ui.commandFinished(commandId);
        try {
          resolve(this.handle(cmd, commandId) as HubCommandResult<C['type']>);
        } catch (error) {
          reject(
            error instanceof CommandError
              ? error
              : new CommandError('internal', String(error), commandId),
          );
        }
      });
    });
  }

  // ---------------------------------------------------------------------------

  private handle(cmd: HubCommand, commandId: string): unknown {
    const world = this.store.getState().hub.world;
    const fail = (code: ConstructorParameters<typeof CommandError>[0], message: string): never => {
      throw new CommandError(code, message, commandId);
    };
    const agentOf = (agentId: AgentId) =>
      world.agents[agentId] ?? fail('unknown_agent', 'no such agent');

    switch (cmd.type) {
      case 'agent.spawn': {
        const kind = world.kinds[cmd.kindId];
        if (!kind) return fail('unknown_kind', `unknown kind ${cmd.kindId}`);
        if (!kind.installed && cmd.confirmInstall !== true) {
          return fail('install_confirmation_required', `${kind.name} is not installed yet`);
        }
        const agentId = newId('ag');
        const seed = Object.keys(world.agents).length + 1;
        this.emit([
          {
            type: 'agent.spawned',
            agentId,
            payload: {
              kindId: cmd.kindId,
              adapter: 'acp',
              displayName: cmd.displayName ?? `Penguin ${seed}`,
              appearance: { color: COLORS[seed % COLORS.length] ?? 0x4f8ef7, seed },
              cwd: cmd.cwd,
            },
          },
        ]);
        this.after(900, () => {
          this.emit([
            {
              type: 'agent.ready',
              agentId,
              payload: {
                sessionId: `sess-${seed}`,
                caps: {
                  prompt: true,
                  cancel: true,
                  setMode: false,
                  loadSession: false,
                  resume: false,
                },
              },
            },
          ]);
          this.startQueued(agentId);
        });
        return { agentId };
      }
      case 'agent.prompt': {
        const agent = agentOf(cmd.agentId);
        if (!PROMPTABLE.has(agent.status)) {
          return fail('invalid_state', `agent is ${agent.status}`);
        }
        const turnId = newId('tn');
        const text = cmd.blocks
          .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
          .join('\n');
        this.emit([
          { type: 'turn.queued', agentId: cmd.agentId, payload: { turnId, blocks: cmd.blocks } },
        ]);
        const queue = this.queues.get(cmd.agentId) ?? [];
        queue.push({ turnId, text });
        this.queues.set(cmd.agentId, queue);
        // Like the hub: start now when idle, otherwise when the agent is ready
        // or the running turn ends.
        if (agent.status === 'idle') this.startQueued(cmd.agentId);
        return { turnId };
      }
      case 'agent.cancel': {
        const agent = agentOf(cmd.agentId);
        if (agent.currentTurnId === null) return fail('invalid_state', 'no turn in progress');
        const turnId = agent.currentTurnId;
        this.abortScript(cmd.agentId);
        this.emit([{ type: 'turn.cancelRequested', agentId: cmd.agentId, payload: { turnId } }]);
        this.after(300, () => {
          this.settlePermissions(cmd.agentId, 'turn_cancelled');
          this.emit([
            {
              type: 'turn.ended',
              agentId: cmd.agentId,
              payload: { turnId, stopReason: 'cancelled' },
            },
          ]);
          this.startQueued(cmd.agentId);
        });
        return {};
      }
      case 'agent.stop': {
        agentOf(cmd.agentId);
        this.abortScript(cmd.agentId);
        this.queues.delete(cmd.agentId);
        this.emit([{ type: 'agent.stopRequested', agentId: cmd.agentId, payload: {} }]);
        this.after(700, () => {
          this.settlePermissions(cmd.agentId, 'agent_exited');
          this.emit([
            {
              type: 'agent.exited',
              agentId: cmd.agentId,
              payload: { exitCode: 0, signal: null, intended: true },
            },
          ]);
        });
        return {};
      }
      case 'agent.revive': {
        const agent = agentOf(cmd.agentId);
        this.emit([
          {
            type: 'agent.spawned',
            agentId: cmd.agentId,
            payload: {
              kindId: agent.kindId,
              adapter: agent.adapter,
              displayName: agent.displayName,
              appearance: agent.appearance,
              cwd: agent.cwd,
            },
          },
        ]);
        this.after(800, () => {
          this.emit([
            {
              type: 'agent.ready',
              agentId: cmd.agentId,
              payload: { sessionId: `sess-r${agent.restartCount + 1}`, caps: agent.caps },
            },
          ]);
          this.startQueued(cmd.agentId);
        });
        return {};
      }
      case 'agent.remove':
        agentOf(cmd.agentId);
        this.emit([{ type: 'agent.removed', agentId: cmd.agentId, payload: {} }]);
        return {};
      case 'agent.rename':
        agentOf(cmd.agentId);
        this.emit([
          {
            type: 'agent.renamed',
            agentId: cmd.agentId,
            payload: { displayName: cmd.displayName },
          },
        ]);
        return {};
      case 'agent.setMode':
        agentOf(cmd.agentId);
        this.emit([
          {
            type: 'agent.modeChanged',
            agentId: cmd.agentId,
            payload: { currentModeId: cmd.modeId },
          },
        ]);
        return {};
      case 'permission.resolve': {
        const permission = world.permissions[cmd.permissionId];
        if (!permission) return fail('unknown_permission', 'no such permission');
        if (permission.state !== 'pending') return fail('invalid_state', 'already resolved');
        const decision =
          cmd.choice.type === 'option'
            ? ({ type: 'selected', optionId: cmd.choice.optionId } as const)
            : ({ type: 'cancelled', reason: 'user' } as const);
        const allowed =
          decision.type === 'selected' &&
          permission.options
            .find((o) => o.optionId === decision.optionId)
            ?.kind.startsWith('allow') === true;
        this.emit([
          {
            type: 'permission.resolved',
            agentId: permission.agentId,
            payload: { permissionId: cmd.permissionId, decision },
          },
          {
            type: 'toolCall.updated',
            agentId: permission.agentId,
            payload: {
              toolCallId: permission.toolCallId,
              patch: allowed
                ? { status: 'completed', rawOutput: 'ok' }
                : { status: 'failed', rawOutput: { error: 'permission denied' } },
            },
          },
        ]);
        const script = this.turnScripts.get(permission.agentId);
        if (script?.waitingOn === cmd.permissionId) {
          script.waitingOn = null;
          script.resume?.();
        } else if (
          permission.turnId !== null &&
          permission.id === this.script.pendingPermissionId
        ) {
          // The canned turn from the script: finish it.
          this.finishCannedTurn(permission.agentId, permission.turnId, allowed);
        }
        return {};
      }
      case 'agent.getLogs': {
        const agent = agentOf(cmd.agentId);
        const lines = Array.from(
          { length: Math.min(cmd.lines ?? 40, 40) },
          (_, i) =>
            `[${new Date(this.now() - (40 - i) * 1000).toISOString()}] ${agent.displayName}: stderr line ${i + 1}`,
        );
        return { lines };
      }
      case 'kinds.refresh':
        return { count: Object.keys(world.kinds).length };
      case 'hub.shutdown':
        this.emit([{ type: 'hub.stopping', payload: { reason: 'user' } }]);
        this.after(200, () => {
          this.store.getState().hub.setConnection({ status: 'offline' });
        });
        return {};
    }
  }

  private finishCannedTurn(agentId: AgentId, turnId: TurnId, allowed: boolean): void {
    const messageId = newId('msg');
    this.after(400, () => {
      this.emit([
        {
          type: 'message.appended',
          agentId,
          payload: {
            messageId,
            turnId,
            role: 'agent',
            text: allowed
              ? 'Done — hello.txt now contains "hi".'
              : 'Understood, I did not write the file.',
          },
        },
        { type: 'message.completed', agentId, payload: { messageId } },
        { type: 'turn.ended', agentId, payload: { turnId, stopReason: 'end_turn' } },
      ]);
      this.startQueued(agentId);
    });
  }

  /** Scripted reply: thought, text, a tool call (permission for edits), text, end. */
  private runTurn(agentId: AgentId, turnId: TurnId, prompt: string): void {
    const script: Script = { cancelled: false, waitingOn: null, resume: null };
    this.turnScripts.set(agentId, script);
    const lower = prompt.toLowerCase();
    const kind: ToolKind = /\b(run|exec|test|build)\b/.test(lower)
      ? 'execute'
      : /\b(read|open|show|look)\b/.test(lower)
        ? 'read'
        : /\b(search|find|grep|where)\b/.test(lower)
          ? 'search'
          : 'edit';
    const userMsg: MessageId = newId('msg');
    const thought: MessageId = newId('msg');
    const reply: MessageId = newId('msg');
    const closing: MessageId = newId('msg');
    const callId = toolCallId(agentId, `call_${turnId.slice(-6)}`);
    const words =
      `Sure. Looking at "${prompt.slice(0, 60)}" — I'll start with a ${kind} step and report back.`.split(
        ' ',
      );

    const steps: Array<{ delay: number; run: () => void | Promise<void> }> = [
      {
        delay: 150,
        run: () => {
          this.emit([
            { type: 'turn.started', agentId, payload: { turnId } },
            {
              type: 'message.appended',
              agentId,
              payload: { messageId: userMsg, turnId, role: 'user', text: prompt },
            },
            { type: 'message.completed', agentId, payload: { messageId: userMsg } },
          ]);
        },
      },
      {
        delay: 400,
        run: () => {
          this.emit([
            {
              type: 'message.appended',
              agentId,
              payload: { messageId: thought, turnId, role: 'thought', text: 'Planning the steps…' },
            },
            { type: 'message.completed', agentId, payload: { messageId: thought } },
          ]);
        },
      },
      ...words.map((word, i) => ({
        delay: 60,
        run: () => {
          this.emit([
            {
              type: 'message.appended',
              agentId,
              payload: {
                messageId: reply,
                turnId,
                role: 'agent',
                text: (i === 0 ? '' : ' ') + word,
              },
            },
          ]);
        },
      })),
      {
        delay: 200,
        run: () => {
          this.emit([{ type: 'message.completed', agentId, payload: { messageId: reply } }]);
        },
      },
      {
        delay: 300,
        run: () => {
          this.emit([
            {
              type: 'toolCall.upserted',
              agentId,
              payload: {
                toolCallId: callId,
                turnId,
                acpId: `call_${turnId.slice(-6)}`,
                title:
                  kind === 'execute'
                    ? 'Run `pnpm test`'
                    : kind === 'read'
                      ? 'Read src/index.ts'
                      : kind === 'search'
                        ? 'Search workspace'
                        : 'Edit src/index.ts',
                kind,
                status: kind === 'edit' ? 'pending' : 'in_progress',
                locations: kind === 'search' ? [] : [{ path: '/work/src/index.ts', line: 12 }],
                content:
                  kind === 'edit'
                    ? [
                        {
                          type: 'diff',
                          path: '/work/src/index.ts',
                          oldText: 'export const greeting = "hello";\n',
                          newText: 'export const greeting = "hi";\n',
                        },
                      ]
                    : kind === 'execute'
                      ? [{ type: 'terminal', terminalId: 'term-1' }]
                      : [],
                rawInput: { prompt: prompt.slice(0, 200) },
                truncated: { rawInput: false, rawOutput: false },
              },
            },
          ]);
        },
      },
      {
        delay: 300,
        run: () => {
          if (kind !== 'edit') {
            this.emit([
              {
                type: 'toolCall.updated',
                agentId,
                payload: {
                  toolCallId: callId,
                  patch: {
                    status: 'completed',
                    content: [
                      { type: 'content', content: { type: 'text', text: 'ok: 3 results\n' } },
                    ],
                    rawOutput: 'ok',
                  },
                },
              },
            ]);
            return;
          }
          const permissionId: PermissionId = newId('pm');
          script.waitingOn = permissionId;
          this.emit([
            {
              type: 'permission.requested',
              agentId,
              payload: {
                permissionId,
                toolCallId: callId,
                turnId,
                options: [
                  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
                  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
                  { optionId: 'reject_always', name: 'Never allow', kind: 'reject_always' },
                ],
              },
            },
          ]);
          return new Promise<void>((resolve) => {
            script.resume = resolve;
          });
        },
      },
      {
        delay: 400,
        run: () => {
          this.emit([
            {
              type: 'message.appended',
              agentId,
              payload: { messageId: closing, turnId, role: 'agent', text: 'All done.' },
            },
            { type: 'message.completed', agentId, payload: { messageId: closing } },
            { type: 'turn.ended', agentId, payload: { turnId, stopReason: 'end_turn' } },
          ]);
          this.turnScripts.delete(agentId);
          this.startQueued(agentId);
        },
      },
    ];

    let index = 0;
    const next = (): void => {
      if (script.cancelled || this.disposed) return;
      const step = steps[index];
      if (!step) return;
      index += 1;
      this.after(step.delay, () => {
        if (script.cancelled) return;
        const result = step.run();
        if (result instanceof Promise) void result.then(next);
        else next();
      });
    };
    next();
  }

  /** Start the next queued prompt unless a scripted turn is already running. */
  private startQueued(agentId: AgentId): void {
    if (this.turnScripts.has(agentId)) return;
    const next = this.queues.get(agentId)?.shift();
    if (next === undefined) return;
    this.runTurn(agentId, next.turnId, next.text);
  }

  private abortScript(agentId: AgentId): void {
    const script = this.turnScripts.get(agentId);
    if (script) script.cancelled = true;
    this.turnScripts.delete(agentId);
  }

  private settlePermissions(agentId: AgentId, reason: 'turn_cancelled' | 'agent_exited'): void {
    const world = this.store.getState().hub.world;
    const events: HubEventInput[] = [];
    for (const permission of Object.values(world.permissions)) {
      if (permission.agentId !== agentId || permission.state !== 'pending') continue;
      events.push({
        type: 'permission.resolved',
        agentId,
        payload: { permissionId: permission.id, decision: { type: 'cancelled', reason } },
      });
    }
    this.emit(events);
  }

  private emit(inputs: readonly HubEventInput[]): void {
    if (this.disposed || inputs.length === 0) return;
    const ts = this.now();
    this.batcher.push(
      inputs.map((input) => {
        this.seq += 1;
        return sequenceEvent(input, this.seq, ts);
      }),
    );
  }

  private after(ms: number, fn: () => void): void {
    if (this.disposed) return;
    const handle = this.setTimeoutFn(() => {
      this.timers.delete(handle);
      if (!this.disposed) fn();
    }, ms);
    this.timers.add(handle);
  }
}
