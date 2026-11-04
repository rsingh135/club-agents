import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createAppStore } from '../../state/store.js';
import { renderWithStore, fakeCommands } from '../../ui/testing/render.js';
import {
  applyInputs,
  callId,
  messageId,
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
});
