/**
 * The scripted ACP agent: an `AgentApp` whose handlers replay a {@link Script}.
 *
 * `runAgent(stream, script)` connects it to any ACP {@link Stream} (stdio in
 * `bin.ts`, crossed PassThrough streams in hub tests). Process-level effects
 * (`crash`, `garbage`) are injected via {@link RunAgentOptions} so the same
 * code runs in-process without touching `process`.
 */
import { randomBytes } from 'node:crypto';
import { resolve as resolvePath } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  agent,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AgentApp,
  type AgentConnection,
  type AgentContext,
  type ClientCapabilities,
  type ContentBlock,
  type PermissionOption,
  type SessionUpdate,
  type Stream,
  type ToolCallContent,
  type ToolCallLocation,
} from '@agentclientprotocol/sdk';

import { selectTurn, type Script, type Step, type StopReason } from './script.js';

export const TEST_AGENT_NAME = 'club-agents-test-agent' as const;
export const TEST_AGENT_VERSION = '0.0.0' as const;

/** The four standard permission options offered on every `permission: "ask"` tool. */
export const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
  { optionId: 'reject_always', name: 'Always reject', kind: 'reject_always' },
];

export interface RunAgentOptions {
  /**
   * `crash` step. The bin exits the process; the default closes the connection
   * without answering the in-flight prompt, which is what a dead process looks
   * like to the client.
   */
  exit?: (exitCode: number) => void | Promise<void>;
  /** `garbage` step: write one raw, non-JSON line to the transport. Default: log only. */
  writeRaw?: (line: string) => void | Promise<void>;
  /** Diagnostics sink (stderr in the bin). Default: discard. */
  log?: (message: string) => void;
}

interface SessionState {
  id: string;
  cwd: string;
  /** Aborts the step loop of the in-flight prompt; null when idle. */
  activeTurn: AbortController | null;
  toolCounter: number;
  /** Tool call ids already sent: ACP ids must be unique within a session. */
  usedToolIds: Set<string>;
}

interface TurnContext {
  client: AgentContext;
  session: SessionState;
  signal: AbortSignal;
}

/** `cancelled` is also used internally to unwind the step loop after an abort. */
type StepOutcome = StopReason | undefined;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** ULID-shaped id (48-bit ms timestamp + 80 random bits, Crockford base32). */
export function ulid(now = Date.now()): string {
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  const bytes = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) {
    // `bytes[i]` is defined for i < 16; the `?? 0` only satisfies noUncheckedIndexedAccess.
    rand += CROCKFORD.charAt((bytes[i] ?? 0) % 32);
  }
  return time + rand;
}

function promptText(prompt: ContentBlock[]): string {
  return prompt
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

function chunk(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Thrown (and swallowed by the prompt handler) when a step observes cancellation. */
class CancelledError extends Error {
  constructor() {
    super('turn cancelled');
    this.name = 'CancelledError';
  }
}

/**
 * Builds the agent app for a script. One app serves one connection at a time
 * (the bin's stdio); `runAgent` is the usual entry point.
 */
export function createAgentApp(script: Script, options: RunAgentOptions = {}): AgentApp {
  const log = options.log ?? (() => undefined);
  const sessions = new Map<string, SessionState>();
  let clientCaps: ClientCapabilities = {};
  let connection: AgentConnection | null = null;

  const exit =
    options.exit ??
    ((exitCode: number) => {
      log(`crash: closing connection (exitCode ${exitCode})`);
      connection?.close(new Error(`test-agent crashed with exit code ${exitCode}`));
    });
  const writeRaw =
    options.writeRaw ??
    ((line: string) => {
      log(`garbage step has no transport writer; would have written: ${line}`);
    });

  const requireSession = (sessionId: string): SessionState => {
    const session = sessions.get(sessionId);
    if (!session) throw RequestError.sessionNotFound(sessionId);
    return session;
  };

  const openSession = (id: string, cwd: string): SessionState => {
    const session: SessionState = {
      id,
      cwd,
      activeTurn: null,
      toolCounter: 0,
      usedToolIds: new Set<string>(),
    };
    sessions.set(id, session);
    return session;
  };

  const notify = (ctx: TurnContext, update: SessionUpdate): Promise<void> =>
    ctx.client.notify(methods.client.session.update, { sessionId: ctx.session.id, update });

  const checkCancelled = (ctx: TurnContext): void => {
    if (ctx.signal.aborted) throw new CancelledError();
  };

  const pause = async (ctx: TurnContext, ms: number): Promise<void> => {
    if (ms <= 0) return;
    try {
      await sleep(ms, undefined, { signal: ctx.signal });
    } catch {
      throw new CancelledError();
    }
  };

  const streamText = async (
    ctx: TurnContext,
    kind: 'agent_message_chunk' | 'agent_thought_chunk',
    step: Extract<Step, { type: 'text' | 'thought' }>,
  ): Promise<void> => {
    const pieces = chunk(step.text, step.chunkSize);
    for (const [index, piece] of pieces.entries()) {
      checkCancelled(ctx);
      await notify(ctx, {
        sessionUpdate: kind,
        content: { type: 'text', text: piece },
        ...(step.messageId !== undefined ? { messageId: step.messageId } : {}),
      });
      if (index < pieces.length - 1) await pause(ctx, step.delayMs);
    }
  };

  const toToolContent = (ctx: TurnContext, content: Step & { type: 'tool' }): ToolCallContent[] =>
    content.content.map((item) =>
      item.type === 'text'
        ? { type: 'content', content: { type: 'text', text: item.text } }
        : {
            type: 'diff',
            path: resolvePath(ctx.session.cwd, item.path),
            oldText: item.oldText ?? null,
            newText: item.newText,
          },
    );

  const toLocations = (ctx: TurnContext, step: Step & { type: 'tool' }): ToolCallLocation[] =>
    step.locations.map((loc) => ({
      path: resolvePath(ctx.session.cwd, loc.path),
      line: loc.line ?? null,
    }));

  const runTool = async (ctx: TurnContext, step: Step & { type: 'tool' }): Promise<StepOutcome> => {
    // Scripted ids repeat when a turn script runs again; keep them session-unique
    // (first use keeps the scripted id verbatim).
    const base = step.id ?? `call_${String(++ctx.session.toolCounter)}`;
    let toolCallId = base;
    for (let n = 2; ctx.session.usedToolIds.has(toolCallId); n++)
      toolCallId = `${base}~${String(n)}`;
    ctx.session.usedToolIds.add(toolCallId);
    const locations = toLocations(ctx, step);
    await notify(ctx, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: step.title,
      kind: step.kind,
      status: 'pending',
      locations,
      ...(step.name !== undefined ? { name: step.name } : {}),
      ...(step.rawInput !== undefined ? { rawInput: step.rawInput } : {}),
    });

    let allowed = true;
    if (step.permission === 'ask') {
      let response;
      try {
        response = await ctx.client.request(
          methods.client.session.requestPermission,
          {
            sessionId: ctx.session.id,
            toolCall: { toolCallId, title: step.title, kind: step.kind, status: 'pending' },
            options: [...PERMISSION_OPTIONS],
          },
          { cancellationSignal: ctx.signal, stopWaitingOnCancel: true },
        );
      } catch (err) {
        // -32800 after our own cancellation; anything else is a client bug.
        if (ctx.signal.aborted) throw new CancelledError();
        throw err;
      }
      const outcome = response.outcome;
      if (outcome.outcome === 'cancelled') throw new CancelledError();
      const selected = PERMISSION_OPTIONS.find((o) => o.optionId === outcome.optionId);
      allowed = selected?.kind.startsWith('allow') ?? false;
      const branch = await runSteps(ctx, allowed ? step.onAllow : step.onReject);
      if (branch !== undefined) return branch;
    }

    checkCancelled(ctx);
    if (!allowed) {
      await notify(ctx, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'failed',
        rawOutput: { error: 'permission rejected' },
      });
      return undefined;
    }

    await notify(ctx, { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
    await pause(ctx, step.delayMs);
    await notify(ctx, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: step.status,
      content: toToolContent(ctx, step),
      ...(step.rawOutput !== undefined ? { rawOutput: step.rawOutput } : {}),
    });
    return undefined;
  };

  const echo = (ctx: TurnContext, text: string): Promise<void> =>
    notify(ctx, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

  const runFsRead = async (ctx: TurnContext, step: Step & { type: 'fsRead' }): Promise<void> => {
    if (clientCaps.fs?.readTextFile !== true) {
      log('fsRead skipped: client did not advertise fs.readTextFile');
      return;
    }
    const path = resolvePath(ctx.session.cwd, step.path);
    try {
      const res = await ctx.client.request(methods.client.fs.readTextFile, {
        sessionId: ctx.session.id,
        path,
        line: step.line ?? null,
        limit: step.limit ?? null,
      });
      if (step.echo) await echo(ctx, res.content);
    } catch (err) {
      log(`fs/read_text_file failed: ${errorMessage(err)}`);
      if (step.echo) await echo(ctx, `[fs/read_text_file error: ${errorMessage(err)}]`);
    }
  };

  const runFsWrite = async (ctx: TurnContext, step: Step & { type: 'fsWrite' }): Promise<void> => {
    if (clientCaps.fs?.writeTextFile !== true) {
      log('fsWrite skipped: client did not advertise fs.writeTextFile');
      return;
    }
    const path = resolvePath(ctx.session.cwd, step.path);
    try {
      await ctx.client.request(methods.client.fs.writeTextFile, {
        sessionId: ctx.session.id,
        path,
        content: step.content,
      });
      if (step.echo) await echo(ctx, `[wrote ${path}]`);
    } catch (err) {
      log(`fs/write_text_file failed: ${errorMessage(err)}`);
      if (step.echo) await echo(ctx, `[fs/write_text_file error: ${errorMessage(err)}]`);
    }
  };

  const runStep = async (ctx: TurnContext, step: Step): Promise<StepOutcome> => {
    switch (step.type) {
      case 'update':
        // Deliberately unchecked: scripts use this to send arbitrary (even
        // unknown) update variants so the client's tolerance can be tested.
        await notify(ctx, step.update as unknown as SessionUpdate);
        return undefined;
      case 'text':
        await streamText(ctx, 'agent_message_chunk', step);
        return undefined;
      case 'thought':
        await streamText(ctx, 'agent_thought_chunk', step);
        return undefined;
      case 'tool':
        return runTool(ctx, step);
      case 'plan':
        await notify(ctx, { sessionUpdate: 'plan', entries: step.entries });
        return undefined;
      case 'usage':
        await notify(ctx, { sessionUpdate: 'usage_update', used: step.used, size: step.size });
        return undefined;
      case 'fsRead':
        await runFsRead(ctx, step);
        return undefined;
      case 'fsWrite':
        await runFsWrite(ctx, step);
        return undefined;
      case 'wait':
        await pause(ctx, step.ms);
        return undefined;
      case 'end':
        return step.stopReason;
      case 'crash':
        await exit(step.exitCode);
        // Unreachable in the bin; in-process the connection is gone, so unwind quietly.
        throw new CancelledError();
      case 'garbage':
        await writeRaw(step.line);
        return undefined;
    }
  };

  const runSteps = async (ctx: TurnContext, steps: Step[]): Promise<StepOutcome> => {
    for (const step of steps) {
      checkCancelled(ctx);
      const outcome = await runStep(ctx, step);
      if (outcome !== undefined) return outcome;
    }
    return undefined;
  };

  const app = agent({ name: TEST_AGENT_NAME })
    .onConnect((conn) => {
      connection = conn;
    })
    .onRequest(methods.agent.initialize, ({ params }) => {
      clientCaps = params.clientCapabilities ?? {};
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: script.capabilities.loadSession },
        authMethods: [],
        agentInfo: { name: TEST_AGENT_NAME, version: TEST_AGENT_VERSION },
      };
    })
    .onRequest(methods.agent.session.new, ({ params }) => {
      const session = openSession(ulid(), params.cwd);
      log(`session/new ${session.id} cwd=${session.cwd}`);
      return { sessionId: session.id };
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client, signal }) => {
      const session = requireSession(params.sessionId);
      if (session.activeTurn) {
        throw RequestError.invalidRequest(undefined, 'a prompt is already in flight');
      }
      const text = promptText(params.prompt);
      const turn = selectTurn(script, text);
      const abort = new AbortController();
      session.activeTurn = abort;
      const ctx: TurnContext = {
        client,
        session,
        signal: AbortSignal.any([abort.signal, signal]),
      };
      log(
        `session/prompt ${session.id}: ${JSON.stringify(text)} -> ${String(turn.steps.length)} steps`,
      );
      try {
        const outcome = await runSteps(ctx, turn.steps);
        if (ctx.signal.aborted) return { stopReason: 'cancelled' };
        return { stopReason: outcome ?? 'end_turn' };
      } catch (err) {
        if (err instanceof CancelledError || ctx.signal.aborted) return { stopReason: 'cancelled' };
        throw err;
      } finally {
        session.activeTurn = null;
      }
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      const session = sessions.get(params.sessionId);
      if (!session?.activeTurn) {
        log(`session/cancel ${params.sessionId}: nothing in flight`);
        return;
      }
      log(`session/cancel ${session.id}`);
      session.activeTurn.abort();
    });

  if (script.capabilities.loadSession) {
    app.onRequest(methods.agent.session.load, async ({ params, client, signal }) => {
      const session = sessions.get(params.sessionId) ?? openSession(params.sessionId, params.cwd);
      session.cwd = params.cwd;
      log(`session/load ${session.id}: replaying ${String(script.onLoad.length)} steps`);
      const ctx: TurnContext = { client, session, signal };
      try {
        await runSteps(ctx, script.onLoad);
      } catch (err) {
        if (!(err instanceof CancelledError)) throw err;
      }
      return {};
    });
  }

  return app;
}

/** Connects the scripted agent to `stream`; resolves `connection.closed` when the client goes away. */
export function runAgent(
  stream: Stream,
  script: Script,
  options: RunAgentOptions = {},
): AgentConnection {
  return createAgentApp(script, options).connect(stream);
}
