/**
 * `createNet(store)`: wires the hub connection (or the in-browser fixture)
 * to the store and returns the command sender the HUD uses.
 */
import type { AppStore } from '../state/store.js';
import { CommandClient, type CommandSender } from './CommandClient.js';
import { FixtureHub } from './fixture/FixtureHub.js';
import { HubSocket, type WebSocketCtor } from './HubSocket.js';
import { hubSocketUrl, readToken } from './token.js';

export type NetMode = 'hub' | 'fixture';

export interface Net {
  readonly mode: NetMode;
  readonly commands: CommandSender;
  destroy(): void;
}

export interface CreateNetOptions {
  readonly mode?: NetMode;
  readonly location?: Location;
  readonly sessionStorage?: Storage | null;
  readonly WebSocket?: WebSocketCtor;
  readonly clientId?: string;
}

const CLIENT_ID_KEY = 'club-agents.clientId';

function clientIdFrom(storage: Storage | null): string {
  try {
    const existing = storage?.getItem(CLIENT_ID_KEY);
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    storage?.setItem(CLIENT_ID_KEY, fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
}

export function createNet(store: AppStore, options: CreateNetOptions = {}): Net {
  const location = options.location ?? window.location;
  const storage =
    options.sessionStorage === undefined ? window.sessionStorage : options.sessionStorage;
  const mode: NetMode =
    options.mode ??
    (new URLSearchParams(location.search).get('fixture') === '1' ? 'fixture' : 'hub');

  if (mode === 'fixture') {
    const hub = new FixtureHub(store);
    hub.start();
    return {
      mode,
      commands: hub,
      destroy: () => {
        hub.dispose();
      },
    };
  }

  const token = readToken({
    location,
    sessionStorage: storage,
    replaceUrl: (url) => {
      history.replaceState(null, '', url);
    },
  });
  const socket = new HubSocket({
    store,
    url: hubSocketUrl(location),
    token: token ?? '',
    clientId: options.clientId ?? clientIdFrom(storage),
    ...(options.WebSocket ? { WebSocket: options.WebSocket } : {}),
  });
  const commands = new CommandClient(socket, { store });
  // Pasting a freshly printed `#t=…` URL into an open tab only changes the
  // fragment, which does not reload the page: adopt the new token and reload
  // so the tab connects to the (possibly restarted) hub.
  const onHashChange = (): void => {
    const fresh = readToken({
      location,
      sessionStorage: storage,
      replaceUrl: (url) => {
        history.replaceState(null, '', url);
      },
    });
    if (fresh !== null && fresh !== token) location.reload();
  };
  window.addEventListener('hashchange', onHashChange);

  if (token === null) {
    store.getState().hub.setConnection({
      status: 'unauthorized',
      lastError: 'No hub token. Open the URL the hub printed (it ends in #t=…).',
    });
  } else {
    socket.connect();
  }
  return {
    mode,
    commands,
    destroy() {
      window.removeEventListener('hashchange', onHashChange);
      commands.dispose();
      socket.close();
    },
  };
}

export { CommandClient, CommandError, type CommandSender } from './CommandClient.js';
export { HubSocket } from './HubSocket.js';
