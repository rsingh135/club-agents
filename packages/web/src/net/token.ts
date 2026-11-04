/**
 * Hub auth token. The hub prints `http://127.0.0.1:<port>/#t=<token>`; the
 * fragment never reaches the server. We move it into sessionStorage so a
 * reload keeps working and strip it from the URL so it does not leak into
 * screenshots or history.
 */

export const TOKEN_STORAGE_KEY = 'club-agents.token';

export interface TokenSources {
  readonly location: Pick<Location, 'hash' | 'pathname' | 'search'>;
  readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly replaceUrl?: (url: string) => void;
}

const HASH_TOKEN = /(?:^#|&)t=([^&]+)/;

export function readToken(sources: TokenSources): string | null {
  const match = HASH_TOKEN.exec(sources.location.hash);
  if (match?.[1]) {
    const token = decodeURIComponent(match[1]);
    try {
      sources.sessionStorage?.setItem(TOKEN_STORAGE_KEY, token);
    } catch {
      /* private mode / blocked storage: the token still works for this load */
    }
    sources.replaceUrl?.(`${sources.location.pathname}${sources.location.search}`);
    return token;
  }
  try {
    return sources.sessionStorage?.getItem(TOKEN_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function hubSocketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/ws`;
}
