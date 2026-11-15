/**
 * Canned hub event stream for `?fixture=1`: lets the HUD be developed with no
 * hub running. Ids are real ULIDs so ordering/decoding behaves like production.
 */
import {
  asKindId,
  newId,
  toolCallId,
  type AgentId,
  type AgentKind,
  type HubEventInput,
  type MessageId,
  type PermissionId,
  type ToolCallId,
  type TurnId,
} from '@club-agents/protocol';

export const FIXTURE_KINDS: AgentKind[] = [
  {
    id: asKindId('claude-acp'),
    name: 'Claude Code',
    version: '0.100.0',
    description: 'Anthropic Claude Code via the ACP adapter.',
    source: 'registry',
    launch: { type: 'npx', package: '@agentclientprotocol/claude-agent-acp', args: [] },
    installed: true,
  },
  {
    id: asKindId('codex-acp'),
    name: 'Codex',
    version: '0.16.0',
    description: 'OpenAI Codex CLI via the ACP adapter.',
    source: 'registry',
    launch: { type: 'npx', package: '@zed-industries/codex-acp', args: [] },
    installed: false,
  },
  {
    id: asKindId('gemini'),
    name: 'Gemini CLI',
    version: '0.9.0',
    source: 'registry',
    launch: { type: 'binary', cmd: 'gemini', args: ['--acp'] },
    installed: false,
  },
  {
    id: asKindId('test-agent'),
    name: 'Test agent',
    version: '0.0.0',
    description: 'Scripted fake agent; no API key needed.',
    source: 'builtin',
    launch: { type: 'command', cmd: 'node', args: ['test-agent'] },
    installed: true,
  },
];

export interface FixtureAgentIds {
  readonly waddles: AgentId;
  readonly pebble: AgentId;
  readonly frosty: AgentId;
  readonly glacier: AgentId;
}

export interface FixtureScript {
  readonly ids: FixtureAgentIds;
  /** Applied synchronously at start. */
  readonly bootstrap: readonly HubEventInput[];
  /** Streamed afterwards, `delayMs` after the previous step. */
  readonly timeline: ReadonlyArray<{ delayMs: number; events: readonly HubEventInput[] }>;
  /** Permission the timeline leaves pending (the HUD should show a card). */
  readonly pendingPermissionId: PermissionId;
  readonly pendingToolCallId: ToolCallId;
}

const CAPS = { prompt: true, cancel: true, setMode: true, loadSession: true, resume: false };

function spawn(
  agentId: AgentId,
  kindId: string,
  displayName: string,
  color: number,
  seed: number,
  cwd: string,
): HubEventInput[] {
  return [
    {
      type: 'agent.spawned',
      agentId,
      payload: {
        kindId: asKindId(kindId),
        adapter: 'acp',
        displayName,
        appearance: { color, seed },
        cwd,
        pid: 40_000 + seed,
      },
    },
    {
      type: 'agent.ready',
      agentId,
      payload: {
        sessionId: `sess-${seed}`,
        caps: CAPS,
        modes: {
          currentModeId: 'ask',
          availableModes: [
            { id: 'ask', name: 'Ask before edits' },
            { id: 'code', name: 'Code' },
          ],
        },
      },
    },
  ];
}

export function createFixtureScript(): FixtureScript {
  const ids: FixtureAgentIds = {
    waddles: newId('ag'),
    pebble: newId('ag'),
    frosty: newId('ag'),
    glacier: newId('ag'),
  };

  const waddlesTurn: TurnId = newId('tn');
  const waddlesUser: MessageId = newId('msg');
  const waddlesThought: MessageId = newId('msg');
  const waddlesReply: MessageId = newId('msg');
  const waddlesRead = toolCallId(ids.waddles, 'call_read_1');
  const waddlesEdit = toolCallId(ids.waddles, 'call_edit_1');
  const permissionId: PermissionId = newId('pm');

  const glacierTurn: TurnId = newId('tn');
  const glacierMsg: MessageId = newId('msg');
  const glacierSearch = toolCallId(ids.glacier, 'call_search_1');

  const frostyTurn: TurnId = newId('tn');

  const bootstrap: HubEventInput[] = [
    { type: 'hub.started', payload: { hubId: 'fixture-hub', protocolVersion: 1 } },
    { type: 'kinds.replaced', payload: { kinds: FIXTURE_KINDS } },
    ...spawn(ids.waddles, 'claude-acp', 'Waddles', 0x4f8ef7, 11, '/Users/me/code/club-agents'),
    ...spawn(ids.pebble, 'codex-acp', 'Pebble', 0xf7a84f, 23, '/Users/me/code/website'),
    ...spawn(ids.frosty, 'test-agent', 'Frosty', 0x7bd389, 37, '/tmp/scratch'),
    ...spawn(ids.glacier, 'claude-acp', 'Glacier', 0xc77dff, 41, '/Users/me/code/api'),
    // Frosty crashed mid-turn earlier.
    { type: 'turn.started', agentId: ids.frosty, payload: { turnId: frostyTurn } },
    {
      type: 'agent.exited',
      agentId: ids.frosty,
      payload: { exitCode: 137, signal: 'SIGKILL', intended: false },
    },
    // Pebble has a plan and some usage.
    {
      type: 'agent.planReplaced',
      agentId: ids.pebble,
      payload: {
        entries: [
          { content: 'Audit CSS bundle', priority: 'high', status: 'completed' },
          { content: 'Split vendor chunk', priority: 'medium', status: 'completed' },
          { content: 'Add Lighthouse CI', priority: 'low', status: 'pending' },
        ],
      },
    },
    { type: 'agent.usageUpdated', agentId: ids.pebble, payload: { used: 142_000, size: 200_000 } },
    { type: 'agent.infoUpdated', agentId: ids.pebble, payload: { title: 'Bundle size work' } },
    // Glacier is searching.
    { type: 'turn.started', agentId: ids.glacier, payload: { turnId: glacierTurn } },
    {
      type: 'message.appended',
      agentId: ids.glacier,
      payload: {
        messageId: glacierMsg,
        turnId: glacierTurn,
        role: 'user',
        text: 'Where do we validate the auth token?',
      },
    },
    { type: 'message.completed', agentId: ids.glacier, payload: { messageId: glacierMsg } },
    {
      type: 'toolCall.upserted',
      agentId: ids.glacier,
      payload: {
        toolCallId: glacierSearch,
        turnId: glacierTurn,
        acpId: 'call_search_1',
        title: 'Search "verifyToken"',
        kind: 'search',
        status: 'in_progress',
        locations: [],
        content: [],
        rawInput: { pattern: 'verifyToken', path: 'src/' },
        truncated: { rawInput: false, rawOutput: false },
      },
    },
    // Waddles starts a turn.
    { type: 'turn.started', agentId: ids.waddles, payload: { turnId: waddlesTurn } },
    {
      type: 'message.appended',
      agentId: ids.waddles,
      payload: {
        messageId: waddlesUser,
        turnId: waddlesTurn,
        role: 'user',
        text: 'Create hello.txt containing "hi" and tell me when done.',
      },
    },
    { type: 'message.completed', agentId: ids.waddles, payload: { messageId: waddlesUser } },
  ];

  const chunk = (
    agentId: AgentId,
    messageId: MessageId,
    turnId: TurnId,
    role: 'agent' | 'thought',
    text: string,
  ): HubEventInput => ({
    type: 'message.appended',
    agentId,
    payload: { messageId, turnId, role, text },
  });

  const timeline: FixtureScript['timeline'] = [
    {
      delayMs: 400,
      events: [
        chunk(ids.waddles, waddlesThought, waddlesTurn, 'thought', 'The user wants a new file. '),
      ],
    },
    {
      delayMs: 300,
      events: [
        chunk(
          ids.waddles,
          waddlesThought,
          waddlesTurn,
          'thought',
          'I should check whether it already exists first.',
        ),
        { type: 'message.completed', agentId: ids.waddles, payload: { messageId: waddlesThought } },
      ],
    },
    {
      delayMs: 300,
      events: [
        {
          type: 'toolCall.upserted',
          agentId: ids.waddles,
          payload: {
            toolCallId: waddlesRead,
            turnId: waddlesTurn,
            acpId: 'call_read_1',
            title: 'Read hello.txt',
            kind: 'read',
            status: 'in_progress',
            locations: [{ path: '/Users/me/code/club-agents/hello.txt' }],
            content: [],
            rawInput: { path: 'hello.txt' },
            truncated: { rawInput: false, rawOutput: false },
          },
        },
      ],
    },
    {
      delayMs: 700,
      events: [
        {
          type: 'toolCall.updated',
          agentId: ids.waddles,
          payload: {
            toolCallId: waddlesRead,
            patch: {
              status: 'failed',
              content: [
                {
                  type: 'content',
                  content: { type: 'text', text: 'ENOENT: no such file or directory' },
                },
              ],
              rawOutput: { error: 'ENOENT' },
            },
          },
        },
      ],
    },
    {
      delayMs: 300,
      events: [
        chunk(ids.waddles, waddlesReply, waddlesTurn, 'agent', 'The file does not exist yet. '),
      ],
    },
    {
      delayMs: 250,
      events: [chunk(ids.waddles, waddlesReply, waddlesTurn, 'agent', "I'll create it now.")],
    },
    {
      delayMs: 400,
      events: [
        {
          type: 'toolCall.upserted',
          agentId: ids.waddles,
          payload: {
            toolCallId: waddlesEdit,
            turnId: waddlesTurn,
            acpId: 'call_edit_1',
            title: 'Write hello.txt',
            kind: 'edit',
            status: 'pending',
            locations: [{ path: '/Users/me/code/club-agents/hello.txt', line: 1 }],
            content: [
              {
                type: 'diff',
                path: '/Users/me/code/club-agents/hello.txt',
                oldText: null,
                newText: 'hi\n',
              },
            ],
            rawInput: { path: 'hello.txt', content: 'hi\n' },
            truncated: { rawInput: false, rawOutput: false },
          },
        },
        {
          type: 'permission.requested',
          agentId: ids.waddles,
          payload: {
            permissionId,
            toolCallId: waddlesEdit,
            turnId: waddlesTurn,
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'allow_always', name: 'Always allow writes here', kind: 'allow_always' },
              { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
            ],
          },
        },
      ],
    },
  ];

  return {
    ids,
    bootstrap,
    timeline,
    pendingPermissionId: permissionId,
    pendingToolCallId: waddlesEdit,
  };
}
