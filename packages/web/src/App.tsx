import { PROTOCOL_VERSION } from '@club-agents/protocol';
import type { JSX } from 'react';

/**
 * Scaffold placeholder. The web-ui agent replaces this with the HUD grid
 * (WorldCanvas + ChatPanel + Roster + ...).
 */
export function App(): JSX.Element {
  return (
    <main>
      <h1>club-agents</h1>
      <p>Scaffold placeholder (protocol v{PROTOCOL_VERSION}).</p>
    </main>
  );
}
