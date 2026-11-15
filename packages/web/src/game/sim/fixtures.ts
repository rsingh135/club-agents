import type { AgentFacts } from '../bridge.js';

/** Test fixture: AgentFacts with sensible defaults. */
export const facts = (over: Partial<AgentFacts> = {}): AgentFacts => ({
  id: 'ag_1',
  kindId: 'claude-acp',
  displayName: 'Pengu',
  color: 0xff0000,
  seed: 1,
  status: 'busy',
  activeToolKind: null,
  isThinking: false,
  isTyping: false,
  hasPlan: false,
  planDone: 0,
  planTotal: 0,
  usagePct: null,
  pendingPermissionId: null,
  ...over,
});
