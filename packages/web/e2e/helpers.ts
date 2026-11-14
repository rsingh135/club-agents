/**
 * Spec helpers: talk to the launcher's control endpoint, open the app with
 * the hub token, and read the world through `window.__clubAgents`.
 */
import { expect, type Locator, type Page } from '@playwright/test';

import { controlOrigin } from './constants.js';

/** One row of `game.debug.entities()` (see src/state/devHooks.ts). */
export interface DebugEntity {
  agentId: string;
  x: number;
  y: number;
  zone: string;
  anim: string;
}

/** What the specs read from the page. Mirrors `ClubAgentsHooks` structurally. */
interface PageHooks {
  store: {
    getState(): {
      hub: {
        lastSeq: number;
        connection: { status: string };
        world: {
          agents: Record<
            string,
            {
              status: string;
              currentTurnId: string | null;
              messageIds: string[];
              turnIds: string[];
            }
          >;
          turns: Record<string, { stopReason: string | null; endedAt: number | null }>;
          messages: Record<string, { text: string; role: string }>;
        };
      };
    };
  };
  game: { debug: { entities(): DebugEntity[] } } | null;
}

declare global {
  interface Window {
    __clubAgents?: PageHooks;
  }
}

async function controlRequest<T>(method: 'GET' | 'POST', path: string): Promise<T> {
  const response = await fetch(`${controlOrigin()}${path}`, { method });
  if (!response.ok) throw new Error(`${method} ${path} → ${String(response.status)}`);
  return (await response.json()) as T;
}

export const hubControl = {
  token: async (): Promise<string> =>
    (await controlRequest<{ token: string }>('GET', '/token')).token,
  stop: (): Promise<unknown> => controlRequest('POST', '/stop'),
  start: (): Promise<unknown> => controlRequest('POST', '/start'),
};

export const connectionStatus = (page: Page): Locator => page.locator('.conn[data-status]');

/** Loads the app with the current token (`?fast=1` unless told otherwise) and waits for sync. */
export async function openWorld(page: Page, options: { fast?: boolean } = {}): Promise<void> {
  const token = await hubControl.token();
  const search = options.fast === false ? '' : '?fast=1';
  // A token change is only a hash change: leave the page first so the app re-initialises.
  await page.goto('about:blank');
  await page.goto(`/${search}#t=${token}`);
  await expect(connectionStatus(page)).toHaveAttribute('data-status', 'open', { timeout: 10_000 });
  await expect(page.getByTestId('world-canvas').locator('canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__clubAgents?.game !== null)).toBe(true);
}

export const entities = (page: Page): Promise<DebugEntity[]> =>
  page.evaluate(() => window.__clubAgents?.game?.debug.entities() ?? []);

export const entityOf = async (page: Page, agentId: string): Promise<DebugEntity | undefined> =>
  (await entities(page)).find((e) => e.agentId === agentId);

export const agentStatus = (page: Page, agentId: string): Promise<string | null> =>
  page.evaluate(
    (id) => window.__clubAgents?.store.getState().hub.world.agents[id]?.status ?? null,
    agentId,
  );

export const rosterRow = (page: Page, agentId: string): Locator =>
  page.locator(`.roster-row[data-agent-id="${agentId}"]`);

const agentIds = (page: Page): Promise<string[]> =>
  page.evaluate(() => Object.keys(window.__clubAgents?.store.getState().hub.world.agents ?? {}));

/** The permission card for one agent (others may be pending too, e.g. on a retry). */
export const permissionCard = (page: Page, agentId: string): Locator =>
  page.locator(`[data-permission-id][data-agent-id="${agentId}"]`);

/**
 * Opens the spawn dialog, picks `test-agent`, submits, and returns the new
 * agent id. The id is the one that was not in the world before: names repeat
 * when a spec is retried against the same hub.
 */
export async function spawnTestAgent(page: Page, displayName: string): Promise<string> {
  const before = new Set(await agentIds(page));
  await page.getByRole('button', { name: '+ Add penguin' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a penguin' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: /Test agent/ }).check();
  await dialog.getByLabel('Project folder').fill(process.cwd());
  await dialog.getByText('More options').click();
  await dialog.getByLabel('Name', { exact: true }).fill(displayName);
  await dialog.getByRole('button', { name: 'Add penguin', exact: true }).click();
  await expect(dialog).toBeHidden();

  let added: string[] = [];
  await expect
    .poll(async () => {
      added = (await agentIds(page)).filter((id) => !before.has(id));
      return added.length;
    })
    .toBe(1);
  const agentId = added[0];
  if (agentId === undefined) throw new Error('no new agent');
  await expect(rosterRow(page, agentId)).toContainText(displayName);
  return agentId;
}

/** Selects the agent via the roster and sends `text` through the chat prompt box. */
export async function prompt(page: Page, agentId: string, text: string): Promise<void> {
  await rosterRow(page, agentId).locator('.roster-row__main').click();
  const box = page.getByLabel('Prompt', { exact: true });
  await expect(box).toBeEnabled({ timeout: 10_000 });
  await box.fill(text);
  await box.press('Enter');
}

export async function waitForStatus(
  page: Page,
  agentId: string,
  status: string,
  timeout = 20_000,
): Promise<void> {
  await expect.poll(() => agentStatus(page, agentId), { timeout }).toBe(status);
}

/** Collects every zone the agent's entity is seen in until `until` resolves true. */
export async function zonesVisitedUntil(
  page: Page,
  agentId: string,
  until: () => Promise<boolean>,
  timeoutMs = 30_000,
): Promise<Set<string>> {
  const seen = new Set<string>();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entity = await entityOf(page, agentId);
    if (entity) seen.add(entity.zone);
    if (await until()) return seen;
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out; zones seen: ${[...seen].join(', ')}`);
}
