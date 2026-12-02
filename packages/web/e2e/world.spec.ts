/**
 * Browser ↔ hub end-to-end against the real hub (in-process, real ACP adapter;
 * see hub-server.ts) spawning real `test-agent` processes, and the built SPA.
 * The agent replays packages/test-agent/scripts/demo.json: text → thought →
 * read tool → edit tool behind a permission prompt → execute tool → plan →
 * usage → text; `ping` answers `PONG`.
 *
 * Serial on purpose: the hub is shared and the last spec restarts it.
 */
import { expect, test } from '@playwright/test';

import {
  agentStatus,
  connectionStatus,
  entities,
  entityOf,
  hubControl,
  openWorld,
  permissionCard,
  prompt,
  rosterRow,
  spawnTestAgent,
  waitForStatus,
  zonesVisitedUntil,
} from './helpers.js';

test.describe.configure({ mode: 'serial' });

test('spawn: roster entry and a penguin that lands in the plaza', async ({ page }) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Spawny');

  await expect(rosterRow(page, agentId)).toContainText('Spawny');
  await expect(rosterRow(page, agentId)).toContainText('Test agent');
  await expect.poll(() => entityOf(page, agentId)).toBeDefined();
  await waitForStatus(page, agentId, 'idle');
  await expect
    .poll(async () => (await entityOf(page, agentId))?.zone, { timeout: 15_000 })
    .toBe('plaza');
  await expect(page.locator(`.ca-agent[data-agent-id="${agentId}"] .ca-name`)).toContainText(
    'Spawny',
  );

  await prompt(page, agentId, 'ping');
  await expect(page.getByLabel('Transcript')).toContainText('PONG');
  await waitForStatus(page, agentId, 'idle');
});

test('prompt: tool zones, permission toast + card, approve, back to idle', async ({ page }) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Toolsy');
  await waitForStatus(page, agentId, 'idle');
  await prompt(page, agentId, 'add a greeting module');

  const card = permissionCard(page, agentId);
  const zonesBeforePermission = await zonesVisitedUntil(page, agentId, () => card.isVisible());
  expect([...zonesBeforePermission]).toContain('library');

  // Toast + card, and the penguin walks up to the player and waves.
  await expect(
    page.getByRole('status').filter({ hasText: 'Toolsy asks permission' }),
  ).toBeVisible();
  await expect(card).toHaveAttribute('role', 'alertdialog');
  await expect(card).toContainText('Edit src/index.ts');
  await expect(rosterRow(page, agentId)).toContainText('Needs permission');
  await expect
    .poll(async () => {
      const e = await entityOf(page, agentId);
      return e ? `${e.zone}/${e.anim}` : null;
    })
    .toBe('player/wave');

  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(card).toBeHidden();
  await expect(rosterRow(page, agentId)).not.toContainText('Needs permission');

  const zonesAfter = await zonesVisitedUntil(
    page,
    agentId,
    async () => (await agentStatus(page, agentId)) === 'idle',
  );
  expect([...zonesAfter]).toEqual(expect.arrayContaining(['workshop', 'boiler_room']));
  await expect(page.getByLabel('Transcript')).toContainText('tests pass');
  await expect(page.getByLabel('Transcript')).toContainText('add a greeting module');
  await expect(rosterRow(page, agentId)).toContainText('3/4');
  // The app shell never scrolls (e.g. a live region escaping the chat scroller).
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return { h: root.scrollHeight - window.innerHeight, w: root.scrollWidth - window.innerWidth };
  });
  expect(overflow).toEqual({ h: 0, w: 0 });
});

test('cancel: cancelling while a permission is pending ends the turn as cancelled', async ({
  page,
}) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Cancelly');
  await waitForStatus(page, agentId, 'idle');
  await prompt(page, agentId, 'add a greeting module');
  const card = permissionCard(page, agentId);
  await expect(card).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Cancel turn' }).click();
  await expect(card).toBeHidden();
  await waitForStatus(page, agentId, 'idle');
  await expect(page.getByRole('button', { name: 'Cancel turn' })).toHaveCount(0);
  const stopReasons = await page.evaluate((id) => {
    const world = window.__clubAgents?.store.getState().hub.world;
    const agent = world?.agents[id];
    return agent?.turnIds.map((t) => world?.turns[t]?.stopReason ?? null) ?? [];
  }, agentId);
  expect(stopReasons).toEqual(['cancelled']);
});

test('stop: the penguin boards a boat and leaves the world', async ({ page }) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Leavy');
  await waitForStatus(page, agentId, 'idle');
  await expect.poll(() => entityOf(page, agentId)).toBeDefined();

  await rosterRow(page, agentId).getByRole('button', { name: 'Actions for Leavy' }).click();
  await page.getByRole('menuitem', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();

  await waitForStatus(page, agentId, 'stopped');
  await expect(rosterRow(page, agentId)).toContainText('Stopped');
  await expect
    .poll(async () => (await entities(page)).some((e) => e.agentId === agentId), {
      timeout: 15_000,
    })
    .toBe(false);
});

test('reload mid-turn: resume without duplicated messages', async ({ page }) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Streamy');
  await waitForStatus(page, agentId, 'idle');
  await prompt(page, agentId, 'add a greeting module');
  await expect(page.getByLabel('Transcript')).toContainText('Sure');

  await page.reload();
  await expect(connectionStatus(page)).toHaveAttribute('data-status', 'open', { timeout: 10_000 });
  await rosterRow(page, agentId).locator('.roster-row__main').click();
  const card = permissionCard(page, agentId);
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await waitForStatus(page, agentId, 'idle');

  const counts = await page.evaluate((id) => {
    const state = window.__clubAgents?.store.getState();
    const agent = state?.hub.world.agents[id];
    const ids = agent?.messageIds ?? [];
    const dom = [...document.querySelectorAll('[data-message-id]')].map((el) =>
      el.getAttribute('data-message-id'),
    );
    const texts = ids.map((m) => state?.hub.world.messages[m]?.text ?? '');
    return {
      store: ids.length,
      dom: dom.length,
      domUnique: new Set(dom).size,
      texts,
    };
  }, agentId);
  expect(counts.dom).toBe(counts.store);
  expect(counts.domUnique).toBe(counts.dom);
  expect(counts.texts).toContain('Sure! Let me have a look at the codebase first.');
  expect(counts.texts.filter((t) => t.includes('tests pass'))).toHaveLength(1);
  for (const text of counts.texts) expect(text).not.toMatch(/(.{12,})\1/);
});

test('slow page: missing the hello window reconnects instead of ending unauthorized', async ({
  page,
}) => {
  // The main thread stalls past the hub's 5 s authentication window right
  // after the first socket is created (a busy machine, a software renderer).
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    let stalled = false;
    window.WebSocket = new Proxy(Native, {
      construct(target, args: ConstructorParameters<typeof WebSocket>) {
        const socket = new target(...args);
        if (!stalled) {
          stalled = true;
          setTimeout(() => {
            const end = Date.now() + 6000;
            while (Date.now() < end);
          }, 0);
        }
        return socket;
      },
    });
  });
  const token = await hubControl.token();
  await page.goto(`/?fast=1#t=${token}`);
  await expect(connectionStatus(page)).toHaveAttribute('data-status', 'open', { timeout: 30_000 });
});

test('hub killed: reconnect banner, then a fresh token reconnects', async ({ page }) => {
  await openWorld(page);
  const agentId = await spawnTestAgent(page, 'Sticky');
  await waitForStatus(page, agentId, 'idle');

  await hubControl.stop();
  await expect(connectionStatus(page)).toHaveAttribute('data-status', 'reconnecting', {
    timeout: 10_000,
  });
  await expect(connectionStatus(page)).toContainText('Reconnecting');

  await hubControl.start();
  await openWorld(page);
  // No auto-resume in e2e: the agent survives in the log as detached.
  await waitForStatus(page, agentId, 'detached');
  await expect(rosterRow(page, agentId)).toContainText('Detached');
});
