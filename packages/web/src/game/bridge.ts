/**
 * GameBridge — the ONLY surface between the React/zustand side and the Pixi
 * `Game`. Shared contract: the web-game agent implements `createGame` against
 * it, the web-state/ui agents implement a `GameBridge` on top of the store.
 *
 * Rules (see docs/DESIGN.md "Three kinds of state"):
 *  - Facts flow store -> game through coarse, shallow-equal selectors; message
 *    text never flows into the game except via the throttled `getBubbleText`.
 *  - Game -> store only through `select`, `openChat`, `setPlayerPos`.
 */

export type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'switch_mode'
  | 'other';

export type AgentStatus =
  | 'starting'
  | 'idle'
  | 'busy'
  | 'awaiting_permission'
  | 'cancelling'
  | 'stopping'
  | 'stopped'
  | 'crashed'
  | 'error'
  | 'detached';

export interface AgentFacts {
  id: string;
  kindId: string;
  displayName: string;
  /** Body tint, 0xRRGGBB. */
  color: number;
  /** Deterministic per-agent seed (spawn position jitter, wander RNG). */
  seed: number;
  status: AgentStatus;
  activeToolKind: ToolKind | null;
  isThinking: boolean;
  isTyping: boolean;
  hasPlan: boolean;
  planDone: number;
  planTotal: number;
  /** 0..100, or null when the agent reports no usage. */
  usagePct: number | null;
  pendingPermissionId: string | null;
}

export interface GameSettings {
  reducedMotion: boolean;
  showAllBubbles: boolean;
  debug: boolean;
}

export type Unsubscribe = () => void;

export interface GameBridge {
  getAgentFacts(): readonly AgentFacts[];
  subscribeAgentFacts(cb: (facts: readonly AgentFacts[]) => void): Unsubscribe;

  getSelectedAgentId(): string | null;
  subscribeSelection(cb: (id: string | null) => void): Unsubscribe;

  getSettings(): GameSettings;
  subscribeSettings(cb: (s: GameSettings) => void): Unsubscribe;

  /** Throttled (<= every 300ms) tail of the agent's current message, or null. */
  getBubbleText(
    agentId: string,
  ): { text: string; role: 'agent' | 'thought'; completedAt: number | null } | null;

  select(agentId: string | null): void;
  openChat(agentId: string): void;
  /** Called at <= 10Hz while the player moves. World coordinates. */
  setPlayerPos(p: { x: number; y: number }): void;
}

export interface GameApi {
  destroy(): void;
  focusAgent(agentId: string): void;
  worldToScreen(p: { x: number; y: number }): { x: number; y: number };
  debug: {
    // `'player'` is kept in the union as documentation of the sentinel id.
    /* eslint-disable @typescript-eslint/no-redundant-type-constituents */
    entities(): Array<{
      agentId: string | 'player';
      x: number;
      y: number;
      zone: string;
      anim: string;
    }>;
    /* eslint-enable @typescript-eslint/no-redundant-type-constituents */
  };
}

/**
 * Mounts the Pixi world into `host`. Resolves once assets are loaded and the
 * first frame rendered. `fast` = ticker x10 (e2e), `freeze` = no sim ticks
 * (visual regression), `seed` = deterministic RNG.
 */
export type CreateGame = (
  host: HTMLElement,
  bridge: GameBridge,
  opts?: {
    fast?: boolean;
    freeze?: boolean;
    seed?: number;
    /** Aborting tears down whatever was built so far and rejects. */
    signal?: AbortSignal;
  },
) => Promise<GameApi>;
