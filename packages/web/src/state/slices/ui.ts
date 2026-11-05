/**
 * `ui` slice: selection, panels, settings, in-flight commands, toasts and the
 * inspector's event ring. Nothing here is derived from `World`.
 */
import {
  AgentIdSchema,
  type AgentId,
  type HubCommandType,
  type HubEvent,
} from '@club-agents/protocol';
import type { StoreApi } from 'zustand/vanilla';

export type Panel = 'chat' | 'inspector' | 'spawn';

export interface Settings {
  reducedMotion: boolean;
  showAllBubbles: boolean;
  debug: boolean;
}

export type ToastLevel = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  id: string;
  level: ToastLevel;
  title: string;
  detail?: string;
  /** Clicking the toast selects this agent. */
  agentId?: string;
  createdAt: number;
}

export type ToastInput = Omit<Toast, 'id' | 'createdAt'>;

export interface PendingCommand {
  commandId: string;
  type: HubCommandType;
  /** Target key, see `commandKeyOf` in selectors. */
  key: string;
  startedAt: number;
}

export interface UiSlice {
  selectedAgentId: AgentId | null;
  openPanel: Panel | null;
  settings: Settings;
  pendingCommands: Record<string, PendingCommand>;
  toasts: Toast[];
  /** Raw hub events, newest last, only collected while the inspector is open. */
  eventRing: HubEvent[];
  playerPos: { x: number; y: number };
  /** Incremented by `openChat`; the chat panel focuses its prompt on change. */
  chatFocusNonce: number;

  select(agentId: string | null): void;
  openChat(agentId: string): void;
  setOpenPanel(panel: Panel | null): void;
  togglePanel(panel: Panel): void;
  updateSettings(patch: Partial<Settings>): void;
  pushToast(toast: ToastInput): string;
  dismissToast(id: string): void;
  commandStarted(command: PendingCommand): void;
  commandFinished(commandId: string): void;
  setPlayerPos(p: { x: number; y: number }): void;
  clearEventRing(): void;
}

export const MAX_TOASTS = 6;

export interface UiSliceOptions {
  readonly settings?: Partial<Settings>;
  readonly now?: () => number;
}

export const DEFAULT_SETTINGS: Settings = {
  reducedMotion: false,
  showAllBubbles: false,
  debug: false,
};

function asAgentId(value: string | null): AgentId | null {
  if (value === null) return null;
  const parsed = AgentIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The part of the app state this slice touches: only itself. */
export interface UiSliceHost {
  ui: UiSlice;
}

export function createUiSlice(
  set: StoreApi<UiSliceHost>['setState'],
  get: StoreApi<UiSliceHost>['getState'],
  options: UiSliceOptions = {},
): UiSlice {
  const now = options.now ?? Date.now;
  let toastCounter = 0;
  const patchUi = (patch: Partial<UiSlice>): void => {
    set((state) => ({ ui: { ...state.ui, ...patch } }));
  };

  return {
    selectedAgentId: null,
    openPanel: null,
    settings: { ...DEFAULT_SETTINGS, ...options.settings },
    pendingCommands: {},
    toasts: [],
    eventRing: [],
    playerPos: { x: 0, y: 0 },
    chatFocusNonce: 0,

    select(agentId) {
      const next = asAgentId(agentId);
      if (get().ui.selectedAgentId === next) return;
      patchUi({ selectedAgentId: next });
    },

    openChat(agentId) {
      const next = asAgentId(agentId);
      if (next === null) return;
      set((state) => ({
        ui: {
          ...state.ui,
          selectedAgentId: next,
          openPanel: 'chat',
          chatFocusNonce: state.ui.chatFocusNonce + 1,
        },
      }));
    },

    setOpenPanel(panel) {
      if (get().ui.openPanel === panel) return;
      // Leaving the inspector drops the ring; it is only meaningful while visible.
      patchUi(panel === 'inspector' ? { openPanel: panel } : { openPanel: panel, eventRing: [] });
    },

    togglePanel(panel) {
      get().ui.setOpenPanel(get().ui.openPanel === panel ? null : panel);
    },

    updateSettings(patch) {
      set((state) => ({ ui: { ...state.ui, settings: { ...state.ui.settings, ...patch } } }));
    },

    pushToast(toast) {
      toastCounter += 1;
      const id = `toast-${toastCounter}`;
      set((state) => {
        const toasts = [...state.ui.toasts, { ...toast, id, createdAt: now() }];
        return { ui: { ...state.ui, toasts: toasts.slice(-MAX_TOASTS) } };
      });
      return id;
    },

    dismissToast(id) {
      set((state) =>
        state.ui.toasts.some((toast) => toast.id === id)
          ? { ui: { ...state.ui, toasts: state.ui.toasts.filter((toast) => toast.id !== id) } }
          : state,
      );
    },

    commandStarted(command) {
      set((state) => ({
        ui: {
          ...state.ui,
          pendingCommands: { ...state.ui.pendingCommands, [command.commandId]: command },
        },
      }));
    },

    commandFinished(commandId) {
      set((state) => {
        if (!(commandId in state.ui.pendingCommands)) return state;
        const { [commandId]: _done, ...rest } = state.ui.pendingCommands;
        return { ui: { ...state.ui, pendingCommands: rest } };
      });
    },

    setPlayerPos(p) {
      patchUi({ playerPos: { x: p.x, y: p.y } });
    },

    clearEventRing() {
      if (get().ui.eventRing.length === 0) return;
      patchUi({ eventRing: [] });
    },
  };
}
