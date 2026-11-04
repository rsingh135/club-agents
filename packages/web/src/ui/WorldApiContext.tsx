/**
 * The HUD's view of the running game, registered by `WorldCanvas`. Defined
 * structurally so no component other than WorldCanvas imports `game/`.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from 'react';

export interface DebugEntity {
  agentId: string;
  x: number;
  y: number;
  zone: string;
  anim: string;
}

export interface WorldApi {
  focusAgent(agentId: string): void;
  debugEntities(): DebugEntity[];
}

interface WorldApiContextValue {
  api: WorldApi | null;
  setApi: (api: WorldApi | null) => void;
}

const WorldApiContext = createContext<WorldApiContextValue>({
  api: null,
  setApi: () => {
    /* no provider */
  },
});

export function WorldApiProvider({ children }: { children: ReactNode }): JSX.Element {
  const [api, setApiState] = useState<WorldApi | null>(null);
  const setApi = useCallback((next: WorldApi | null) => {
    setApiState(() => next);
  }, []);
  const value = useMemo(() => ({ api, setApi }), [api, setApi]);
  return <WorldApiContext.Provider value={value}>{children}</WorldApiContext.Provider>;
}

export function useWorldApi(): WorldApi | null {
  return useContext(WorldApiContext).api;
}

export function useSetWorldApi(): (api: WorldApi | null) => void {
  return useContext(WorldApiContext).setApi;
}
