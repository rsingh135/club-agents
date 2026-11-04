import { createContext, useContext, type JSX, type ReactNode } from 'react';

import type { CommandSender } from '../net/CommandClient.js';

const NetContext = createContext<CommandSender | null>(null);

export function NetProvider({
  commands,
  children,
}: {
  commands: CommandSender;
  children: ReactNode;
}): JSX.Element {
  return <NetContext.Provider value={commands}>{children}</NetContext.Provider>;
}

export function useCommandSender(): CommandSender {
  const sender = useContext(NetContext);
  if (!sender) throw new Error('useCommandSender: no <NetProvider> above this component');
  return sender;
}
