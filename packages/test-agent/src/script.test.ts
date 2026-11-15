import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { BUNDLED_SCRIPTS } from './index.js';
import { ScriptSchema, selectTurn, StepSchema, type ScriptInput } from './script.js';

const SCRIPTS_DIR = fileURLToPath(new URL('../scripts/', import.meta.url));

describe('bundled scripts', () => {
  it('every scripts/*.json validates and BUNDLED_SCRIPTS lists exactly those files', async () => {
    const files = (await readdir(SCRIPTS_DIR)).filter((f) => f.endsWith('.json')).sort();
    expect(files.map((f) => f.replace(/\.json$/, ''))).toEqual([...BUNDLED_SCRIPTS].sort());
    for (const file of files) {
      const raw: unknown = JSON.parse(await readFile(`${SCRIPTS_DIR}${file}`, 'utf8'));
      const parsed = ScriptSchema.safeParse(raw);
      expect(parsed.success, `${file}: ${parsed.success ? '' : parsed.error.message}`).toBe(true);
    }
  });

  it('demo.json covers the documented happy path in order', async () => {
    const raw: unknown = JSON.parse(await readFile(`${SCRIPTS_DIR}demo.json`, 'utf8'));
    const script = ScriptSchema.parse(raw);
    const main = selectTurn(script, 'please add a greeting');
    const kinds = main.steps.map((s) => (s.type === 'tool' ? `tool:${s.kind}` : s.type));
    expect(kinds).toEqual([
      'wait',
      'text',
      'thought',
      'tool:read',
      'tool:edit',
      'tool:execute',
      'plan',
      'usage',
      'text',
      'end',
    ]);
    const edit = main.steps.find((s) => s.type === 'tool' && s.kind === 'edit');
    expect(edit?.type === 'tool' && edit.permission).toBe('ask');
    expect(script.capabilities.loadSession).toBe(false);
  });

  it('load.json advertises loadSession and replays onLoad', async () => {
    const raw: unknown = JSON.parse(await readFile(`${SCRIPTS_DIR}load.json`, 'utf8'));
    const script = ScriptSchema.parse(raw);
    expect(script.capabilities.loadSession).toBe(true);
    expect(script.onLoad.length).toBeGreaterThan(0);
  });
});

describe('ScriptSchema', () => {
  it('applies defaults', () => {
    const script = ScriptSchema.parse({
      turns: [
        {
          steps: [
            { type: 'text', text: 'hi' },
            { type: 'tool', title: 'x' },
          ],
        },
      ],
    } satisfies ScriptInput);
    expect(script.capabilities).toEqual({ loadSession: false });
    expect(script.onLoad).toEqual([]);
    const [text, tool] = script.turns[0]!.steps;
    expect(text).toEqual({ type: 'text', text: 'hi', chunkSize: 12, delayMs: 0 });
    expect(tool).toMatchObject({
      type: 'tool',
      kind: 'other',
      permission: 'none',
      onAllow: [],
      onReject: [],
      content: [],
      locations: [],
      status: 'completed',
      delayMs: 0,
    });
  });

  it('rejects an empty turn list, invalid regexes, bad step types and raw updates without sessionUpdate', () => {
    expect(ScriptSchema.safeParse({ turns: [] }).success).toBe(false);
    expect(ScriptSchema.safeParse({ turns: [{ match: '(', steps: [] }] }).success).toBe(false);
    expect(StepSchema.safeParse({ type: 'explode' }).success).toBe(false);
    expect(StepSchema.safeParse({ type: 'update', update: { foo: 1 } }).success).toBe(false);
    expect(StepSchema.safeParse({ type: 'crash', exitCode: 300 }).success).toBe(false);
    expect(StepSchema.safeParse({ type: 'end', stopReason: 'done' }).success).toBe(false);
  });

  it('parses nested onAllow/onReject steps recursively', () => {
    const step = StepSchema.parse({
      type: 'tool',
      title: 'nested',
      permission: 'ask',
      onAllow: [
        { type: 'tool', title: 'inner', onReject: [{ type: 'end', stopReason: 'refusal' }] },
      ],
    });
    expect(
      step.type === 'tool' && step.onAllow[0]?.type === 'tool' && step.onAllow[0].onReject,
    ).toEqual([{ type: 'end', stopReason: 'refusal' }]);
  });
});

describe('selectTurn', () => {
  const script = ScriptSchema.parse({
    turns: [
      { match: '^ping', steps: [{ type: 'text', text: 'pong' }] },
      { match: 'cancel', steps: [{ type: 'wait', ms: 1 }] },
      { steps: [{ type: 'end', stopReason: 'end_turn' }] },
    ],
  } satisfies ScriptInput);

  it('returns the first matching turn', () => {
    expect(selectTurn(script, 'ping me').steps[0]?.type).toBe('text');
    expect(selectTurn(script, 'please cancel').steps[0]?.type).toBe('wait');
  });

  it('falls back to the last turn', () => {
    expect(selectTurn(script, 'unrelated').steps[0]?.type).toBe('end');
    const strict = ScriptSchema.parse({ turns: [{ match: '^only$', steps: [] }] });
    expect(selectTurn(strict, 'nope')).toBe(strict.turns[0]);
  });
});
