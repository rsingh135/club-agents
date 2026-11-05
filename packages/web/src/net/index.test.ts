import { describe, expect, it, vi } from 'vitest';

import { createAppStore } from '../state/store.js';
import type { WebSocketCtor, WebSocketLike } from './HubSocket.js';
import { createNet } from './index.js';
import { TOKEN_STORAGE_KEY } from './token.js';

class InertWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  send(): void {
    /* never opens */
  }
  close(): void {
    this.readyState = 3;
  }
}

function fakeLocation(hash: string): Location & { reload: ReturnType<typeof vi.fn> } {
  const loc = {
    hash,
    pathname: '/',
    search: '',
    protocol: 'http:',
    host: '127.0.0.1:4400',
    reload: vi.fn(),
  };
  return loc as unknown as Location & { reload: ReturnType<typeof vi.fn> };
}

describe('createNet', () => {
  it('reloads when a new #t= token is pasted into the open tab', () => {
    sessionStorage.clear();
    const location = fakeLocation('#t=old');
    const net = createNet(createAppStore(), {
      location,
      sessionStorage,
      WebSocket: InertWebSocket as unknown as WebSocketCtor,
      clientId: 'c1',
    });
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe('old');

    // Same token (or none) in the fragment: nothing to do.
    location.hash = '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(location.reload).not.toHaveBeenCalled();

    location.hash = '#t=fresh';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(sessionStorage.getItem(TOKEN_STORAGE_KEY)).toBe('fresh');
    expect(location.reload).toHaveBeenCalledTimes(1);

    net.destroy();
    location.hash = '#t=later';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(location.reload).toHaveBeenCalledTimes(1);
  });
});
