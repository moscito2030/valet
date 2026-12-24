import { addStage } from './stage';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { BridgeEvent } from '../../lib/model';
import { readFile } from 'node:fs/promises';

const origin = 'http://127.0.0.1:3117';
async function get(request: APIRequestContext, id: string): Promise<BridgeEvent> {
  const response = await request.get(`/api/admin/events/${id}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
async function mutate(request: APIRequestContext, id: string, command: object) {
  const event = await get(request, id);
  const response = await request.patch(`/api/events/${id}`, {
    headers: { origin },
    data: {
      revision: event.revision,
      requestId: randomUUID(),
      reason: '隔離本機驗證',
      ...command,
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return get(request, id);
}
async function openAdmin(page: Page, id: string) {
  await page.goto(`/?event=${id}&view=standings`);
  await page.getByRole('button', { name: '登入身分：裁判', exact: true }).click();
  await page.locator('.identity-menu').click();
  await expect(page.getByRole('heading', { name: '裁判後台' })).toBeVisible();
}
async function openKo(page: Page, id: string) {
  await openAdmin(page, id);
  await page.locator('.admin-tabs').getByRole('button', { name: '淘汰賽', exact: true }).click();
}
test.beforeEach(async ({ page }) => {
  await page.route('https://**/*', (route) => route.abort());
  const response = await page.request.get('/api/session');
  expect((await response.json()).storage).toBe('local');
  const login = await page.request.post('/api/session', {
    headers: { origin },
    data: { password: 'local-e2e-director-2026' },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
});

test('director configures a pure IMP final, adds overtime, applies a deciding penalty and exports results', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const id = await addStage(page.request, origin, {
    name: `IMP 端到端 ${info.project.name}`,
    kind: 'teams',
    teamMethod: 'imp',
    teamFormat: 'knockout',
    names: [],
    date: '2026-10-28',
    venue: '',
  });
  await openAdmin(page, id);
  await page.getByLabel('隊伍名稱', { exact: false }).fill('Alpha\nBeta');
  await page.getByRole('button', { name: '儲存參賽名單', exact: true }).click();
  await expect.poll(async () => (await get(page.request, id)).participants.length).toBe(2);
  await page.locator('.admin-tabs').getByRole('button', { name: '淘汰賽', exact: true }).click();
  await page.getByLabel('決賽副數或分節').fill('2');
  await page.getByRole('button', { name: '建立 1 輪對戰表' }).click();
  await expect.poll(async () => (await get(page.request, id)).assignments.length).toBe(2);
  let event = await get(page.request, id);
  const passRows = event.assignments.flatMap((a) =>
    a.boards.map((board) => ({
      assignmentId: a.id,
      board,
      level: 0,
      strain: 'NT',
      declarer: 'N',
      doubled: 1,
      tricks: 0,
      lead: '',
    })),
  );
  await mutate(page.request, id, { action: 'results', results: passRows });
  await openKo(page, id);
  await page.getByRole('button', { name: '加賽', exact: true }).click();
  await page.getByRole('button', { name: '確認加賽' }).click();
  await expect
    .poll(async () => (await get(page.request, id)).knockout?.rounds[0].overtime.length)
    .toBe(1);
  event = await get(page.request, id);
  const extra = event.assignments.find(
    (a) => a.matchId === event.knockout!.rounds[0].overtime[0].dealSet,
  )!;
  const rows = event.assignments
    .filter((a) => a.round === extra.round)
    .flatMap((a) =>
      a.boards.map((board) => ({
        assignmentId: a.id,
        board,
        level: a.room === 'open' ? 4 : 0,
        strain: a.room === 'open' ? 'S' : 'NT',
        declarer: 'N',
        doubled: 1,
        tricks: a.room === 'open' ? 10 : 0,
        lead: '',
      })),
    );
  await mutate(page.request, id, { action: 'results', results: rows });
  await mutate(page.request, id, {
    action: 'knockout-adjust',
    matchId: 'r1m1',
    a: -20,
    b: 0,
    reason: '遲到扣二十 IMP',
  });
  await openKo(page, id);
  await page.getByRole('button', { name: '確認勝方 · Beta', exact: true }).click();
  await page.getByRole('button', { name: '暫不公開', exact: true }).click();
  await expect
    .poll(async () => (await get(page.request, id)).knockout?.rounds[0].matches[0].decision?.winner)
    .toBe('t2');
  const hidden = await page.request.get(`/api/events/${id}`);
  expect((await hidden.json()).knockout.rounds[0].matches[0].decision).toBeUndefined();
  await mutate(page.request, id, { action: 'knockout-release', matchId: 'r1m1', published: true });
  await page.reload();
  await page.getByRole('button', { name: '總排名', exact: true }).filter({ visible: true }).click();
  await expect(page.locator('.knockout-grid .won .tree-name')).toHaveText('Beta');
  await expect(page.locator('main')).not.toContainText(/\bVP\b/);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: '列印淘汰賽成績' }).click();
  const popup = await popupPromise;
  await expect(popup.locator('table')).toContainText('加賽節');
  await expect(popup.locator('body')).not.toContainText(/\bVP\b/);
  await popup.close();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出淘汰賽成績 CSV' }).click();
  const download = await downloadPromise;
  const target = info.outputPath('knockout.csv');
  await download.saveAs(target);
  const csv = await readFile(target, 'utf8');
  expect(csv).toContain('加賽節');
  expect(csv).not.toContain('遲到扣二十 IMP');
  expect(csv).toContain('Beta');
  expect(csv).not.toMatch(/\bVP\b/);
  await page
    .getByRole('button', { name: '圈次與對戰', exact: true })
    .filter({ visible: true })
    .click();
  await expect(page.locator('main')).not.toContainText(/\bVP\b/);
  await page
    .getByRole('button', { name: '隊伍成績', exact: true })
    .filter({ visible: true })
    .click();
  await expect(page.locator('.player-results')).toBeVisible();
  await expect(page.locator('.player-results')).not.toContainText(/\bVP\b/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBeTruthy();
  await page.getByLabel('選擇成績圈次').selectOption(String(extra.round));
  await page.locator('.match-context-trigger').click();
  await expect(
    page.locator('#player-preround-summary tr').filter({ hasText: '調整' }).locator('td'),
  ).toHaveText(['-20', '0']);
  await page.screenshot({ path: info.outputPath('pure-imp-player.png'), fullPage: true });
  expect(errors).toEqual([]);
});

test('unfinished match can forfeit through the API without fabricated scores and staff cannot decide', async ({
  page,
}) => {
  const id = await addStage(page.request, origin, {
    name: '棄權本機驗證',
    kind: 'teams',
    teamFormat: 'knockout',
    names: ['甲', '乙'],
    date: '2026-10-28',
    venue: '',
  });
  await mutate(page.request, id, {
    action: 'knockout-config',
    seeds: ['t1', 't2'],
    rounds: [{ segments: [2, 2] }],
  });
  await mutate(page.request, id, {
    action: 'knockout-forfeit',
    matchId: 'r1m1',
    loser: 't1',
    withdraw: false,
  });
  await expect
    .poll(async () => (await get(page.request, id)).knockout?.rounds[0].matches[0].decision?.method)
    .toBe('forfeit');
  expect((await get(page.request, id)).results).toEqual({});
  const finished = await mutate(page.request, id, { action: 'settings', status: 'finished' });
  expect(finished.status).toBe('finished');
  await page.request.post('/api/session', {
    headers: { origin },
    data: { password: 'local-e2e-admin-2026' },
  });
  const denied = await page.request.patch(`/api/events/${id}`, {
    headers: { origin },
    data: {
      action: 'knockout-reopen',
      matchId: 'r1m1',
      revision: finished.revision,
      requestId: randomUUID(),
      reason: '賽務不可決勝',
    },
  });
  expect(denied.status()).toBe(403);
});
