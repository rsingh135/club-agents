/** Render helpers: a store, a recording fake command sender and the providers. */
import type { HubCommand, HubCommandResult } from '@club-agents/protocol';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';

import type { CommandSender } from '../../net/CommandClient.js';
import { StoreProvider } from '../../state/react.js';
import { createAppStore, type AppStore, type CreateStoreOptions } from '../../state/store.js';
import { NetProvider } from '../NetContext.js';
import { WorldApiProvider } from '../WorldApiContext.js';

export interface FakeCommands extends CommandSender {
  readonly calls: HubCommand[];
  /** Resolve the n-th outstanding call (FIFO) with `result`. */
  resolveNext(result?: unknown): void;
  rejectNext(error: Error): void;
  readonly outstanding: number;
}

/**
 * Commands resolve immediately with `{}` unless `manual` is set, in which case
 * the test settles them with `resolveNext` / `rejectNext`.
 */
export function fakeCommands(options: { manual?: boolean; store?: AppStore } = {}): FakeCommands {
  const calls: HubCommand[] = [];
  const queue: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = [];
  let counter = 0;
  return {
    calls,
    get outstanding() {
      return queue.length;
    },
    send<C extends HubCommand>(cmd: C): Promise<HubCommandResult<C['type']>> {
      calls.push(cmd);
      const store = options.store;
      counter += 1;
      const commandId = `fake-${counter}`;
      store?.getState().ui.commandStarted({
        commandId,
        type: cmd.type,
        key: keyOf(cmd),
        startedAt: 0,
      });
      const finish = (): void => {
        store?.getState().ui.commandFinished(commandId);
      };
      return new Promise<unknown>((resolve, reject) => {
        if (options.manual) {
          queue.push({
            resolve: (value) => {
              finish();
              resolve(value);
            },
            reject: (error) => {
              finish();
              reject(error);
            },
          });
        } else {
          finish();
          resolve({});
        }
      }) as Promise<HubCommandResult<C['type']>>;
    },
    resolveNext(result: unknown = {}) {
      queue.shift()?.resolve(result);
    },
    rejectNext(error: Error) {
      queue.shift()?.reject(error);
    },
  };
}

function keyOf(cmd: HubCommand): string {
  if ('agentId' in cmd) return `${cmd.type}:${cmd.agentId}`;
  if ('permissionId' in cmd) return `${cmd.type}:${cmd.permissionId}`;
  if ('kindId' in cmd) return `${cmd.type}:${cmd.kindId}`;
  return cmd.type;
}

export interface RenderOptions {
  store?: AppStore;
  storeOptions?: CreateStoreOptions;
  commands?: CommandSender;
}

export function renderWithStore(
  ui: ReactElement,
  options: RenderOptions = {},
): RenderResult & { store: AppStore; commands: CommandSender } {
  const store = options.store ?? createAppStore(options.storeOptions);
  const commands = options.commands ?? fakeCommands({ store });
  const result = render(
    <StoreProvider store={store}>
      <NetProvider commands={commands}>
        <WorldApiProvider>{ui}</WorldApiProvider>
      </NetProvider>
    </StoreProvider>,
  );
  return { ...result, store, commands };
}
