import { act, screen, within } from '@testing-library/react';
import { Profiler } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { renderWithStore, fakeCommands } from '../../ui/testing/render.js';
import {
  agentId,
  applyInputs,
  callId,
  messageId,
  spawnInputs,
  turnId,
  worldWithAgent,
} from '../../state/testing/worldBuilder.js';
import { ChatPanel } from './ChatPanel.js';

function busyWorld() {
  const { world: base, id } = worldWithAgent('Waddles');
  const { world } = applyInputs(base, [
    { type: 'turn.started', agentId: id, payload: { turnId: turnId(1) } },
    {
      type: 'message.appended',
      agentId: id,
      payload: { messageId: messageId(1), turnId: turnId(1), role: 'user', text: 'Make hello.txt' },
    },
    { type: 'message.completed', agentId: id, payload: { messageId: messageId(1) } },
    {
      type: 'message.appended',
      agentId: id,
      payload: { messageId: messageId(2), turnId: turnId(1), role: 'thought', text: 'Secret plan' },
    },
    {
      type: 'message.appended',
      agentId: id,
      payload: { messageId: messageId(3), turnId: turnId(1), role: 'agent', text: 'Hello ' },
    },
    {
      type: 'message.appended',
      agentId: id,
      payload: { messageId: messageId(3), turnId: turnId(1), role: 'agent', text: 'world' },
    },
    {
      type: 'toolCall.upserted',
      agentId: id,
      payload: {
        toolCallId: callId(id, 1),
        turnId: turnId(1),
        acpId: 'call_1',
        title: 'Write hello.txt',
        kind: 'edit',
        status: 'in_progress',
        locations: [{ path: '/tmp/work/hello.txt', line: 1 }],
        content: [{ type: 'diff', path: '/tmp/work/hello.txt', oldText: 'a\n', newText: 'b\n' }],
        truncated: { rawInput: false, rawOutput: false },
      },
    },
  ]);
  return { world, id };
}

describe('ChatPanel', () => {
  it('shows a placeholder without a selection', () => {
    renderWithStore(<ChatPanel />);
    expect(screen.getByText(/select a penguin/i)).toBeInTheDocument();
  });

  it('groups streamed chunks by messageId, collapses thoughts and renders tool cards', () => {
    const { world, id } = busyWorld();
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    renderWithStore(<ChatPanel />, { store });

    const transcript = screen.getByRole('list', { name: 'Transcript' });
    const agentMessages = transcript.querySelectorAll('.chat-msg--agent');
    expect(agentMessages).toHaveLength(1);
    expect(agentMessages[0]).toHaveTextContent('Hello world');
    expect(agentMessages[0]).toHaveAttribute('aria-busy', 'true');
    expect(within(transcript).getByText('Make hello.txt')).toBeInTheDocument();

    const thought = transcript.querySelector('details.chat-thought');
    expect(thought).not.toBeNull();
    expect(thought).not.toHaveAttribute('open');
    expect(thought).toHaveTextContent('Secret plan');

    const card = screen.getByRole('article', { name: 'Tool call: Write hello.txt' });
    expect(within(card).getByRole('group', { name: /diff of/i })).toBeInTheDocument();
    expect(within(card).getByText('/tmp/work/hello.txt:1')).toBeInTheDocument();
  });

  it('appends to the same bubble when more chunks arrive', () => {
    const { world, id } = busyWorld();
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    renderWithStore(<ChatPanel />, { store });
    const { events } = applyInputs(world, [
      {
        type: 'message.appended',
        agentId: id,
        payload: { messageId: messageId(3), turnId: turnId(1), role: 'agent', text: '!' },
      },
    ]);
    act(() => {
      store.getState().hub.applyEvents(events);
    });
    expect(
      screen.getByRole('list', { name: 'Transcript' }).querySelectorAll('.chat-msg--agent'),
    ).toHaveLength(1);
    expect(screen.getByText('Hello world!')).toBeInTheDocument();
  });

  it('sends on Enter, keeps newline on Shift+Enter, offers cancel while busy', async () => {
    const user = userEvent.setup();
    const { world, id } = busyWorld();
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    const commands = fakeCommands({ store });
    renderWithStore(<ChatPanel />, { store, commands });

    const box = screen.getByRole('textbox', { name: 'Prompt' });
    await user.type(box, 'line one{Shift>}{Enter}{/Shift}line two');
    expect(box).toHaveValue('line one\nline two');
    await user.keyboard('{Enter}');
    expect(commands.calls[0]).toMatchObject({
      type: 'agent.prompt',
      agentId: id,
      blocks: [{ type: 'text', text: 'line one\nline two' }],
    });
    expect(box).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Cancel turn' }));
    expect(commands.calls[1]).toEqual({ type: 'agent.cancel', agentId: id });
  });

  it('disables the prompt for an agent that cannot be prompted', () => {
    const { world: base, id } = worldWithAgent();
    const { world } = applyInputs(base, [
      {
        type: 'agent.exited',
        agentId: id,
        payload: { exitCode: 1, signal: null, intended: false },
      },
    ]);
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    renderWithStore(<ChatPanel />, { store });
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('does not re-render for events that only touch other agents', () => {
    const { world: base, id } = busyWorld();
    const other = agentId(9);
    const { world } = applyInputs(base, [
      ...spawnInputs(other, 'Pebble', { seed: 9 }),
      { type: 'turn.started', agentId: other, payload: { turnId: turnId(9) } },
    ]);
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    let commits = 0;
    renderWithStore(
      <Profiler
        id="chat"
        onRender={() => {
          commits += 1;
        }}
      >
        <ChatPanel />
      </Profiler>,
      { store },
    );
    const before = commits;
    let current = world;
    for (let i = 0; i < 5; i += 1) {
      const step = applyInputs(current, [
        {
          type: 'message.appended',
          agentId: other,
          payload: { messageId: messageId(90), turnId: turnId(9), role: 'agent', text: `x${i}` },
        },
      ]);
      current = step.world;
      act(() => {
        store.getState().hub.applyEvents(step.events);
      });
    }
    expect(store.getState().hub.world.messages[messageId(90)]?.text).toBe('x0x1x2x3x4');
    expect(commits).toBe(before);

    // Its own events still render.
    const own = applyInputs(current, [
      {
        type: 'message.appended',
        agentId: id,
        payload: { messageId: messageId(3), turnId: turnId(1), role: 'agent', text: '!' },
      },
    ]);
    act(() => {
      store.getState().hub.applyEvents(own.events);
    });
    expect(commits).toBeGreaterThan(before);
    expect(screen.getByText('Hello world!')).toBeInTheDocument();
  });

  it('is not a live region while streaming; announces each completed reply once', () => {
    const { world, id } = busyWorld();
    const store = createAppStore({ world });
    store.getState().ui.select(id);
    renderWithStore(<ChatPanel />, { store });
    const transcript = screen.getByRole('list', { name: 'Transcript' });
    expect(transcript).not.toHaveAttribute('aria-live');
    expect(transcript.closest('[aria-live]')).toBeNull();
    const status = screen.getByRole('status', { name: 'Latest reply' });
    expect(status).toHaveTextContent('');

    const chunk = applyInputs(world, [
      {
        type: 'message.appended',
        agentId: id,
        payload: { messageId: messageId(3), turnId: turnId(1), role: 'agent', text: '!' },
      },
    ]);
    act(() => {
      store.getState().hub.applyEvents(chunk.events);
    });
    expect(status).toHaveTextContent('');

    const done = applyInputs(chunk.world, [
      { type: 'message.completed', agentId: id, payload: { messageId: messageId(3) } },
    ]);
    act(() => {
      store.getState().hub.applyEvents(done.events);
    });
    expect(status).toHaveTextContent('Hello world!');
  });
});
