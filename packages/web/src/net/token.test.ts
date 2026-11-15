import { describe, expect, it } from 'vitest';

import { hubSocketUrl, readToken, TOKEN_STORAGE_KEY } from './token.js';

function memStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

describe('readToken', () => {
  it('reads #t=, stores it and strips the hash', () => {
    const storage = memStorage();
    const replaced: string[] = [];
    const token = readToken({
      location: { hash: '#t=abc%2F1', pathname: '/', search: '?fixture=1' },
      sessionStorage: storage,
      replaceUrl: (url) => replaced.push(url),
    });
    expect(token).toBe('abc/1');
    expect(storage.map.get(TOKEN_STORAGE_KEY)).toBe('abc/1');
    expect(replaced).toEqual(['/?fixture=1']);
  });
  it('falls back to sessionStorage', () => {
    const storage = memStorage();
    storage.setItem(TOKEN_STORAGE_KEY, 'saved');
    expect(
      readToken({ location: { hash: '', pathname: '/', search: '' }, sessionStorage: storage }),
    ).toBe('saved');
    expect(
      readToken({ location: { hash: '', pathname: '/', search: '' }, sessionStorage: null }),
    ).toBeNull();
  });
  it('builds the ws url from the page origin', () => {
    expect(hubSocketUrl({ protocol: 'http:', host: '127.0.0.1:4400' })).toBe(
      'ws://127.0.0.1:4400/ws',
    );
    expect(hubSocketUrl({ protocol: 'https:', host: 'x.test' })).toBe('wss://x.test/ws');
  });
});
