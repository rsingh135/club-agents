import { describe, expect, it } from 'vitest';

import {
  AgentIdSchema,
  KindIdSchema,
  MessageIdSchema,
  PermissionIdSchema,
  ToolCallIdSchema,
  TurnIdSchema,
  asKindId,
  newId,
  parseToolCallId,
  toolCallId,
} from './ids.js';

describe('ids', () => {
  it('mints prefixed ULIDs that satisfy their schemas', () => {
    expect(AgentIdSchema.safeParse(newId('ag')).success).toBe(true);
    expect(TurnIdSchema.safeParse(newId('tn')).success).toBe(true);
    expect(MessageIdSchema.safeParse(newId('msg')).success).toBe(true);
    expect(PermissionIdSchema.safeParse(newId('pm')).success).toBe(true);
    expect(newId('ag')).toMatch(/^ag_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('is monotonic within a process', () => {
    const a = newId('tn');
    const b = newId('tn');
    expect(a < b).toBe(true);
    expect(a).not.toBe(b);
  });

  it('rejects wrong prefixes and malformed ULIDs', () => {
    expect(AgentIdSchema.safeParse(newId('tn')).success).toBe(false);
    expect(AgentIdSchema.safeParse('ag_short').success).toBe(false);
    expect(AgentIdSchema.safeParse('ag_IIIIIIIIIIIIIIIIIIIIIIIIII').success).toBe(false); // I not in alphabet
    expect(AgentIdSchema.safeParse('').success).toBe(false);
  });

  it('composes and parses tool-call ids', () => {
    const agentId = newId('ag');
    const id = toolCallId(agentId, 'call:with:colons');
    expect(id).toBe(`${agentId}:call:with:colons`);
    expect(ToolCallIdSchema.safeParse(id).success).toBe(true);
    expect(parseToolCallId(id)).toEqual({ agentId, acpToolCallId: 'call:with:colons' });
    expect(ToolCallIdSchema.safeParse(`${agentId}:`).success).toBe(false);
    expect(ToolCallIdSchema.safeParse('nope:call').success).toBe(false);
  });

  it('brands kind ids', () => {
    expect(asKindId('claude-acp')).toBe('claude-acp');
    expect(() => asKindId('')).toThrow();
    expect(KindIdSchema.safeParse('x'.repeat(201)).success).toBe(false);
  });
});
