/**
 * Send hub commands from components. Failures become toasts; `pendingCommands`
 * is recorded by the command sender so spinners/tests can observe them.
 */
import type { HubCommand, HubCommandResult } from '@club-agents/protocol';
import { useCallback, useMemo } from 'react';

import { CommandError } from '../../net/CommandClient.js';
import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { isCommandPending } from '../../state/selectors.js';
import { useCommandSender } from '../NetContext.js';

export interface RunOptions {
  /** Toast title on success; none by default. */
  readonly success?: string;
  /** Toast title on failure; defaults to a generic one with the command type. */
  readonly failure?: string;
}

export interface Commands {
  /** Raw send: rejects with `CommandError`. */
  readonly send: <C extends HubCommand>(cmd: C) => Promise<HubCommandResult<C['type']>>;
  /** Send and toast on failure; resolves `null` instead of rejecting. */
  readonly run: <C extends HubCommand>(
    cmd: C,
    options?: RunOptions,
  ) => Promise<HubCommandResult<C['type']> | null>;
}

export function describeCommandError(error: unknown): string {
  if (error instanceof CommandError) {
    if (error.code === 'timeout') {
      return 'The hub did not answer in time; the command may still have gone through.';
    }
    if (error.code === 'not_connected' || error.code === 'disconnected') {
      return 'Not connected to the hub.';
    }
    if (error.code === 'install_confirmation_required') {
      return 'This agent kind is not installed yet; confirm the install first.';
    }
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function useCommands(): Commands {
  const sender = useCommandSender();
  const store = useAppStoreApi();
  const send = useCallback(<C extends HubCommand>(cmd: C) => sender.send(cmd), [sender]);
  const run = useCallback(
    async <C extends HubCommand>(cmd: C, options: RunOptions = {}) => {
      try {
        const result = await sender.send(cmd);
        if (options.success) {
          store.getState().ui.pushToast({ level: 'success', title: options.success });
        }
        return result;
      } catch (error) {
        store.getState().ui.pushToast({
          level: 'error',
          title: options.failure ?? `${cmd.type} failed`,
          detail: describeCommandError(error),
        });
        return null;
      }
    },
    [sender, store],
  );
  return useMemo(() => ({ send, run }), [send, run]);
}

/** True while a command with this key (see `commandKeyOf`) is in flight. */
export function usePending(key: string): boolean {
  return useAppStore((state) => isCommandPending(state, key));
}
