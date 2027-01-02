import { test, origin, addStage, loginLocalDirector, removeLocalStage } from './stage';
import { expect, type Locator, type Page, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { BridgeEvent } from '../../lib/model';
import { finalAdjustments, result } from '../helpers/knockout';

const numericFont = /^(["']?)IBM Plex Sans\1(?:,|$)/;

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
test.beforeEach(loginLocalDirector);
test.afterEach(removeLocalStage);

test('director configures a pure IMP final, adds overtime and applies a deciding penalty', async ({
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
  const publicMatch = (await hidden.json()).knockout.rounds[0].matches[0];
  expect(publicMatch.decision).toBeUndefined();
  expect(publicMatch.adjustment).toEqual({ a: -20, b: 0 });
  expect(await hidden.text()).not.toContain('遲到扣二十 IMP');
  await mutate(page.request, id, { action: 'knockout-release', matchId: 'r1m1', published: true });
  await page.reload();
  await page.getByRole('button', { name: '對戰表', exact: true }).filter({ visible: true }).click();
  await expect(page.locator('.knockout-grid .tree-name')).toHaveText(['Beta', 'Alpha']);
  await expect(page.getByRole('img', { name: '冠軍' })).toBeVisible();
  await expect(page.getByRole('img', { name: '亞軍' })).toBeVisible();
  await expect(page.locator('[data-place="3"], .winner-tick')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/\bVP\b/);
  await expect(page.getByRole('button', { name: '圈次與對戰', exact: true })).toHaveCount(0);
  await page.goto(`/?event=${id}&view=standings&round=${extra.round}`);
  await expect(page.locator('.knockout-card .match-meta')).toHaveText('冠軍賽 已結束');
  await expect(page.locator('.knockout-card .match-bottom')).toContainText('加賽 1');
  await page.getByRole('button', { name: /分節明細/ }).click();
  await expect(page.locator('dialog tbody th')).toHaveText(['第 1 節', '加賽 1', '罰分']);
  await expect(page.locator('dialog tr').filter({ hasText: '罰分' }).locator('td')).toHaveText([
    '−20.00',
    '0.00',
  ]);
  await expect(page.locator('dialog tfoot td')).toHaveCount(2);
  await page.keyboard.press('Escape');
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
  await expect(page.locator('.player-round-context')).toHaveText('第 1 桌 · 對手 Beta');
  await expect(page.locator('.player-round-context button, .team-match-summary button')).toHaveCount(0);
  await expect(page.locator('.team-imp-labels > span')).toHaveText(['T1', 'T2']);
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

test('league round picker starts on the live round and supports the keyboard and endpoints', async ({
  page,
}, info) => {
  const id = await addStage(page.request, origin, {
    name: `星橋循環賽 ${info.project.name}`,
    kind: 'teams',
    teamMethod: 'imp',
    names: Array.from({ length: 20 }, (_, i) => `星橋第${i + 1}隊`),
    date: '2026-10-28',
    venue: '',
    rounds: 19,
    boardsPerRound: 2,
  });
  await mutate(page.request, id, { action: 'round-control', round: 15, phase: 'playing' });
  await page.goto(`/?event=${id}&view=rounds`);
  const picker = page.getByRole('group', { name: '切換圈次' });
  const trigger = picker.locator('[aria-controls]');
  const grid = picker.getByRole('group', { name: '選擇圈次' });
  await expect(page.locator('.round-panel select, .round-strip')).toHaveCount(0);
  await expect(trigger).toHaveText('第 15 圈');
  await trigger.press('ArrowRight');
  await expect(trigger).toHaveText('第 16 圈');
  await trigger.press('ArrowLeft');
  await trigger.press('Enter');
  await expect(grid.getByRole('button', { name: '第 15 圈' })).toBeFocused();
  expect(
    await picker.getByRole('button').evaluateAll((buttons) =>
      buttons.every((button) => {
        const { width, height } = button.getBoundingClientRect();
        return width >= 44 && height >= 44;
      }),
    ),
  ).toBe(true);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  await expect(grid).toBeHidden();
  await expect(trigger).toHaveText('第 14 圈');
  await trigger.press('Space');
  await expect(grid).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(grid).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await grid.getByRole('button').first().click();
  await expect(picker.getByLabel('上一圈')).toBeDisabled();
  await trigger.click();
  await grid.getByRole('button').last().click();
  await expect(picker.getByLabel('下一圈')).toBeDisabled();
  await expect(trigger).toHaveText('第 19 圈');
});

test('pairs switch rounds from the grid and show standings without a refresh footer or revision', async ({
  page,
}) => {
  const id = await addStage(page.request, origin, {
    name: '星橋雙人賽',
    kind: 'pairs',
    names: ['甲', '乙', '丙', '丁'],
    date: '2026-10-28',
    venue: '',
    rounds: 3,
    boardsPerRound: 2,
  });
  await mutate(page.request, id, { action: 'round-control', round: 2, phase: 'playing' });
  await page.goto(`/?event=${id}&view=rounds`);
  const trigger = page.locator('.round-panel .round-picker-trigger');
  await expect(trigger).toHaveText('第 2 圈');
  await expect(page.locator('.round-panel select, .round-strip')).toHaveCount(0);
  await expect(page.locator('.round-pairs-table th')).toHaveText([
    '桌號',
    '南北',
    '東西',
    '牌號',
    '完成',
  ]);
  await trigger.click();
  await page.getByRole('button', { name: '第 3 圈', exact: true }).click();
  await expect(page.locator('.round-picker-grid')).toBeHidden();
  await expect(trigger).toHaveText('第 3 圈');
  await expect(page.getByRole('button', { name: '下一圈' })).toBeDisabled();
  await page.getByRole('button', { name: '總排名', exact: true }).filter({ visible: true }).click();
  await expect(page.locator('.pair-ranking-table')).toBeVisible();
  await expect(page.locator('.table-footer')).toHaveCount(0);
  await expect(page.locator('.page-footer .app-version')).toBeVisible();
});

async function expectFits(page: Page) {
  const wide = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        'main, .panel, .table-scroll, .knockout-grid, .round-picker, .match-card, .stat-card',
      ),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.className || el.tagName),
  );
  expect(wide).toEqual([]);
}

async function playFinals(page: Page) {
  const names = ['城市橋牌研習社'.repeat(8), '飛魚', '夏日', '春風'];
  const id = await addStage(page.request, origin, {
    name: '山海盃決賽',
    kind: 'teams',
    teamFormat: 'knockout',
    names,
    date: '2026-10-28',
    venue: '',
  });
  const update = (command: object) => mutate(page.request, id, command);
  await update({
    action: 'knockout-config',
    seeds: ['t1', 't2', 't3', 't4'],
    rounds: [{ segments: [1] }, { segments: [12] }],
    thirdPlace: true,
  });
  for (const round of [1, 2]) {
    const event = await update({ action: 'round-control', round, phase: 'playing' });
    const tables = event.assignments.filter((a) => a.round === round);
    await update({
      action: 'results',
      results: tables.flatMap((a) =>
        a.boards.map((n, i) => {
          const awayWins = round === 2 && a.table === 1 && i > 0;
          return result(a.id, n, a.room === (awayWins ? 'closed' : 'open'));
        }),
      ),
    });
    if (round === 2) await update({
      action: 'board-publication',
      board: tables[0].boards[0],
      item: 'vp',
      published: true,
    });
    if (round === 2) {
      for (const command of finalAdjustments) await update(command);
    }
    for (const { id: matchId } of event.knockout!.rounds[round - 1].matches) {
      await update({ action: 'knockout-decide', matchId });
      if (round === 1) await update({ action: 'knockout-release', matchId, published: true });
    }
  }
  const release = (matchId: string) =>
    update({ action: 'knockout-release', matchId, published: true });
  return { id, names, release };
}

test('completed matches keep home first until each result is published', async ({ page }) => {
  const { id, names, release } = await playFinals(page);
  await page.goto(`/?event=${id}&view=standings`);
  const finals = page.locator('.knockout-card[data-place]');
  await expect(finals.locator('.match-meta span')).toHaveText(['已比對 12 / 12 副', '已比對 12 / 12 副']);
  await expect(finals.locator('.tree-name')).toHaveText([names[0], names[1], names[3], names[2]]);
  await expect(finals.locator('.won, .winner-tick, .lucide-trophy')).toHaveCount(0);
  await release('r2m1');
  await page.reload();
  await expect(finals.locator('.tree-name')).toHaveText([names[1], names[0], names[3], names[2]]);
  await expect(finals.locator('.match-meta span')).toHaveText(['已結束', '已比對 12 / 12 副']);
  await expect(finals.locator('.lucide-trophy')).toHaveCount(2);
  await expect(page.locator('[data-place="3"] .lucide-trophy')).toHaveCount(0);
  await expect(page.locator('.public-bracket :is(table, .tree-podium)')).toHaveCount(0);
});

test('finals align awards and three-digit totals and keep the original team links', async ({
  page,
}) => {
  const { id, names, release } = await playFinals(page);
  await release('r2m1');
  await release('r2m2');
  await mutate(page.request, id, { action: 'settings', status: 'finished' });
  const url = `/?event=${id}&view=standings`;
  await page.goto(url);
  const finals = page.locator('.knockout-card[data-place]');
  const rows = finals.locator('.match-team');
  await expect(finals.locator('.match-meta h5')).toHaveText(['冠軍賽', '季軍賽']);
  await expect(page.locator('.public-bracket :is(table, .tree-podium)')).toHaveCount(0);
  await expect(rows.locator('small')).toHaveText([
    'T2 / 調整 +1.50 IMP',
    'T1 / 調整 −0.25 IMP',
    'T4 / 調整 +0.50 IMP',
    'T3 / 調整 −1.25 IMP',
  ]);
  await expect(rows.first().locator('b')).toHaveText(/^\d{3}\.50$/);
  await expect(rows.nth(1).locator('b')).toHaveText(/^\d{1,2}\.75$/);
  await expect(rows.locator('.winner-tick')).toHaveCount(0);
  for (const [index, name] of ['冠軍', '亞軍', '季軍'].entries()) {
    await expect(rows.nth(index).getByRole('img', { name })).toHaveAttribute('title', name);
  }
  await expect(rows.last().locator('svg')).toHaveCount(0);
  const long = rows.nth(1).locator('.tree-name');
  await expect(long).toHaveAttribute('title', names[0]);
  await expect(long).toHaveCSS('text-overflow', 'ellipsis');
  await expect(long).toHaveCSS('white-space', 'nowrap');
  const viewport = page.viewportSize()!;
  for (const width of [320, 390, 560, 990, 1440]) {
    await page.setViewportSize({ width, height: viewport.height });
    await expect(
      page.locator(width <= 560 ? '.knockout-grid.single' : '.knockout-grid.tree'),
    ).toBeVisible();
    await expectFits(page);
    expect(await long.evaluate((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth)).toBe(
      true,
    );
    const positions = await rows.evaluateAll((teams) =>
      teams.map((team) => {
        const score = team.querySelector('.score-value')!.getBoundingClientRect();
        const cup = team.querySelector('svg')?.getBoundingClientRect();
        const link = team.querySelector('.match-team-link')!.getBoundingClientRect();
        return {
          right: score.right,
          trophy: cup?.left,
          fits:
            link.right < (cup?.left ?? score.left) &&
            score.right < team.getBoundingClientRect().right,
        };
      }),
    );
    expect(positions.every((row) => row.fits)).toBe(true);
    expect(positions[0].trophy).toEqual(positions[1].trophy);
    for (const i of [0, 2]) expect(positions[i].right).toEqual(positions[i + 1].right);
  }
  await page.setViewportSize(viewport);
  const final = finals.first();
  await expect(rows).toHaveClass([/team-away/, /team-home/, /team-home/, /team-away/]);
  await final.locator('.match-results-link').click();
  const headers = page.locator('dialog thead th[title]');
  await expect(headers).toHaveText(names.slice(0, 2));
  await expect(page.locator('dialog tfoot td')).toHaveText(
    (await final.locator('b').allTextContents()).reverse(),
  );
  await page.keyboard.press('Escape');
  for (const [index, team] of ['T2', 'T1', 'T4', 'T3'].entries()) {
    await rows.nth(index).locator('.match-team-link').click();
    await expect(page.locator('.participant-picker-trigger .participant-picker-number')).toHaveText(
      team,
    );
    await expect(page.getByLabel('選擇成績圈次')).toHaveValue('2');
    await page.goto(url);
  }
});

for (const size of [4, 8, 32]) {
  test(`${size} teams use only the bracket, open the requested bracket segment and fit the available width`, async ({
    page,
  }) => {
    const mobile = page.viewportSize()!.width === 390;
    const depth = Math.log2(size);
    const custom = '校際橋藝大賽' + 'A'.repeat(68);
    const names = Array.from({ length: size }, (_, i) => '城市橋牌研習社'.repeat(7) + (i + 1));
    const id = await addStage(page.request, origin, {
      name: '山海淘汰賽',
      kind: 'teams',
      teamFormat: 'knockout',
      names,
      date: '2026-10-28',
      venue: '',
    });
    await mutate(page.request, id, {
      action: 'knockout-config',
      seeds: (await get(page.request, id)).participants.map((p) => p.id),
      rounds: Array.from({ length: depth }, (_, i) => ({
        segments: [2, 2],
        name: i === 0 ? custom : i === depth - 1 ? '冠軍決戰' : undefined,
      })),
      thirdPlace: true,
    });
    await mutate(page.request, id, { action: 'round-control', round: 1, phase: 'playing' });
    await page.goto(`/?event=${id}&view=standings&round=${depth * 2}`);
    await expect(page).toHaveURL(new RegExp('view=standings&round=' + depth * 2 + '$'));
    await expect(page.locator('.mobile-tabs button')).toHaveText([
      '對戰表',
      '逐副成績',
      '隊伍成績',
    ]);
    const bronze = page.locator('.knockout-card[data-place="3"]');
    await expect(bronze).toContainText('季軍賽');
    await expect(bronze).not.toContainText(/第 2 節|牌號|進行中/);
    await expect(bronze).not.toContainText('冠軍決戰');
    await expectFits(page);
    await page.goto(`/?event=${id}&view=standings`);
    const trigger = page.locator('.bracket-panel .round-picker-trigger');
    await expect(page.locator('.stat-round-title')).toContainText('第 1 節');
    const title = page.locator('.stat-round-title > span');
    await expect(title).toHaveText(custom);
    expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await title.click();
    await expect(page.locator('#current-round-information')).toContainText(custom + ' · 第 1 節');
    await page.keyboard.press('Escape');
    const stages = page.locator('.knockout-stage');
    if (!mobile && size !== 32) {
      await expect(stages).toHaveCount(depth);
      await expect(trigger).toHaveCount(0);
      expect(
        await page
          .locator('.tree-node')
          .first()
          .evaluate((el) => getComputedStyle(el, '::after').content),
      ).not.toBe('none');
      await expectFits(page);
      await page.setViewportSize({ width: size === 8 ? 960 : 520, height: 900 });
    }
    await expect(trigger).toHaveText(custom);
    await expect(stages).toHaveCount(1);
    await expect(page.locator('.tree-node')).toHaveCount(0);
    await expect(page.locator('.tree-name').first()).toHaveAttribute('title', names[0]);
    for (const label of [trigger.locator('span'), page.locator('.tree-name').first()]) {
      expect(
        await label.evaluate(
          (el) =>
            getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth,
        ),
      ).toBe(true);
    }
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const buttons = page.locator('.round-picker-grid button');
    await expect(buttons).toHaveCount(depth);
    await expect(page.locator('.round-picker-grid')).not.toContainText('第 1 節');
    await buttons.last().click();
    await expect(trigger).toHaveText('冠軍決戰');
    await expectFits(page);
    await page.getByLabel('上一輪').click();
    await expect(trigger).not.toHaveText('冠軍決戰');
  });
}

async function expectAlignedScores(column: Locator) {
  const edges = await column.evaluateAll(values => values.flatMap(value => {
    const digits = document.createTreeWalker(value, NodeFilter.SHOW_TEXT).nextNode()!;
    const whole = digits.textContent!.split('.')[0];
    if (!/\d/.test(whole)) return [];
    const range = document.createRange();
    range.setStart(digits, whole.length - 1);
    range.setEnd(digits, whole.length);
    return [{ units: range.getBoundingClientRect().right, end: value.getBoundingClientRect().right }];
  }));
  expect(edges.length).toBeGreaterThan(1);
  for (const key of ['units', 'end'] as const) {
    const positions = edges.map(e => e[key]);
    expect(Math.max(...positions) - Math.min(...positions), key).toBeLessThan(0.5);
  }
}

test('IMP segment scores align with carryover and totals in public and director summaries', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'teams', teamFormat: 'knockout', name: '分節明細', date: '2026-10-28', venue: '',
    names: ['甲隊', '乙隊'],
  });
  const update = (data: object) => mutate(page.request, id, data);
  const { assignments } = await update({
    action: 'knockout-config', seeds: ['t1', 't2'], rounds: [{ segments: [2, 2] }],
  });
  await update({ action: 'knockout-carryover', matchId: 'r1m1', a: 1.5, b: 0 });
  await update({
    action: 'results',
    results: assignments.flatMap(a => a.boards.map(b => result(a.id, b, b === 1 && a.room === 'open'))),
  });
  await update({ action: 'board-publication', board: 3, item: 'vp', published: true });
  for (const director of [false, true]) {
    if (director) await openKo(page, id);
    else await page.goto(`/?event=${id}&view=standings`);
    await page.getByRole('button', { name: /分節明細/ }).click();
    for (const n of [2, 3]) {
      const scores = page.locator(`.knockout-match-summary td:nth-child(${n}) .score-value`);
      await expect(scores).toHaveCount(4);
      if (n === 2) {
        const labels = director ? ['+9', '0', '+1.5', '+10.50'] : ['9', '0', '+1.50', '10.50'];
        await expect(scores).toHaveText(labels);
        expect(await scores.evaluateAll(els => els.map(el => el.getAttribute('aria-label')))).toEqual(labels);
      }
      await expectAlignedScores(scores);
    }
    await page.keyboard.press('Escape');
  }
  await update({ action: 'knockout-decide', matchId: 'r1m1' });
  await update({ action: 'knockout-release', matchId: 'r1m1', published: true });
  await openAdmin(page, id);
  await page.getByRole('button', { name: '暫不公開', exact: true }).click();
  await page.locator('.admin-tabs').getByRole('button', { name: '淘汰賽', exact: true }).click();
  await page.getByRole('button', { name: /分節明細/ }).click();
  const net = page.locator('.knockout-match-summary td:nth-child(2) .score-value');
  await expect(net).toHaveText(['+9', '0', '+1.5', '+10.50']);
  await expectAlignedScores(net);
  await page.goto(`/?event=${id}&view=players&person=t1&round=1`);
  await expect(page.locator('.player-round-context')).toHaveText('第 1 桌 · 對手 乙隊');
  await expect(page.locator('.team-imp-labels > span')).toHaveText(['T1', 'T2']);
  await expect(page.locator('.team-match-summary')).not.toContainText('帶分');
});

test('team scorecard labels both IMP columns and leaves Butler in statistics', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    name: '隊伍成績測試',
    kind: 'teams',
    date: '2026-10-28',
    venue: '',
    rounds: 2,
    boardsPerRound: 2,
    names: ['甲隊', '乙隊', '丙隊', '丁隊'],
  });
  const { assignments } = await get(page.request, id);
  const table = assignments.find(a => a.ns === 't4')!;
  await mutate(page.request, id, {
    action: 'lineups-import', confirmAdditions: true,
    csv: `assignmentId,N,E,S,W\n${table.id},測試甲,,測試乙,`,
  });
  await mutate(page.request, id, {
    action: 'results',
    results: assignments.flatMap((a) =>
      a.boards.map((b) => b === 4
        ? { ...result(a.id, b), level: 3, doubled: 4, tricks: 8 }
        : result(a.id, b, a.room === 'open' && b % 2 === 1)),
    ),
  });
  const closed = assignments.find(a => a.round === 2 && a.room === 'closed' && [a.ns, a.ew].includes('t4'))!;
  await mutate(page.request, id, { action: 'ruling', assignmentId: closed.id, board: 4, cancelled: true });
  await mutate(page.request, id, { action: 'board-publication', board: 3, item: 'vp', published: true });
  for (const board of [3, 4]) {
    await mutate(page.request, id, {
      action: 'board-publication', board, item: 'contract', published: true,
    });
  }
  await page.goto(`/?event=${id}&view=players&person=t1&round=1`);
  const card = page.locator('.team-player-results');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.player-results [role="switch"], .team-player-results .butler-imp')).toHaveCount(0);
  const context = page.locator('.player-round-context');
  const labels = card.locator('.team-imp-labels > span');
  const imps = card.locator('.team-imp-columns');
  const first = imps.first().locator(':scope > span');
  const summary = card.locator('.team-match-summary');
  await expect(context).toHaveText('第 1 桌 · 對手 丁隊');
  await expect(context.locator('button, a, [popover]')).toHaveCount(0);
  await expect(card.locator(':scope > thead th:not(:last-child)')).toHaveText([
    '牌號', '開室', '閉室',
  ]);
  await expect(labels).toHaveText(['T1', 'T4']);
  await expect(first).toHaveText(['9', '—']);
  const rawScores = card.locator('.team-raw-score');
  await expect(rawScores).toHaveText(['+420', '0', '0', '0']);
  const offsets = await rawScores.evaluateAll(scores => scores.map(score => {
    // Measure the actual text, since a centered block can still contain right-aligned digits.
    const range = document.createRange();
    range.selectNodeContents(score);
    const text = range.getBoundingClientRect();
    const contract = score.previousElementSibling!.getBoundingClientRect();
    return Math.abs(text.x + text.width / 2 - (contract.x + contract.width / 2));
  }));
  expect(Math.max(...offsets)).toBeLessThan(0.5);
  const color = (el: Element) => getComputedStyle(el).color;
  const positive = await imps.first().evaluate(color);
  const neutral = await imps.nth(1).evaluate(color);
  const missing = await imps.first().locator('.score-placeholder').evaluate(color);
  const font = (el: Element) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontFamily];
  expect(await labels.first().evaluate(font)).toEqual(await card.locator('th').first().evaluate(font));
  const [size, family] = await first.locator('.decimal-score').evaluate(font);
  const totalSize = page.viewportSize()!.width === 390 ? size : '15px';
  const totals = summary.locator('.mono > span');
  await expect(totals).toHaveText(['9', '0', '16.00', '4.00']);
  for (const value of await totals.all()) {
    expect(await value.evaluate(font)).toEqual([totalSize, family]);
  }
  for (const target of [summary.getByText('IMP 合計'), summary.locator('.mono').first()]) {
    await expect(target).not.toHaveCSS('cursor', 'pointer');
    await target.click();
    await expect(page.locator(':popover-open, dialog[open]')).toHaveCount(0);
  }
  await page.getByRole('button', { name: '選擇參賽者' }).click();
  await page.locator('.participant-options').getByText('丁隊').click();
  await expect(context).toHaveText('第 1 桌 · 對手 甲隊');
  await expect(labels).toHaveText(['T4', 'T1']);
  await expect(first).toHaveText(['—', '9']);
  await page.getByLabel('選擇成績圈次').selectOption('2');
  await expect(context).toHaveText('第 2 桌 · 對手 乙隊');
  await expect(labels).toHaveText(['T4', 'T2']);
  await expect(first).toHaveText(['—', '9']);
  const negative = await imps.first().evaluate(color);
  await page.locator('.team-butler-title-link').click();
  const dialog = page.getByRole('dialog', { name: 'Butler 統計', exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator('.team-butler-roster strong')).toHaveText('丁隊');
  const tabs = dialog.getByRole('group', { name: '統計類型' });
  await expect(tabs.getByRole('button')).toHaveText(['個人', '搭檔', '單副']);
  const typography = (cell: Element) => {
    // Measure the text itself. A nested span can change size inside a full-size score wrapper.
    const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode()!;
    const style = getComputedStyle(text.parentElement!);
    const range = document.createRange();
    range.selectNodeContents(text);
    const scaling = [];
    for (let el = text.parentElement; el; el = el.parentElement) {
      const { scale, transform, zoom } = getComputedStyle(el);
      if (scale !== 'none' || transform !== 'none' || zoom !== '1') scaling.push({ scale, transform, zoom });
    }
    return {
      font: [style.fontSize, style.fontWeight, style.fontFamily],
      height: range.getBoundingClientRect().height,
      scaling,
      color: style.color,
    };
  };
  const player = dialog.locator('tbody tr').first();
  const boardNumber = await card.locator('tbody .text-button').first().evaluate(typography);
  const numberFont = await player.locator('td').first().evaluate(typography);
  expect(numberFont.scaling).toEqual([]);
  const expectRoomScores = async (row: Locator, colors: string[]) => {
    const values = row.locator('.score-value');
    await expect(values).toHaveCount(colors.length);
    for (const [index, color] of colors.entries()) {
      expect(await values.nth(index).evaluate(typography)).toEqual({ ...numberFont, color });
    }
  };
  await tabs.getByRole('button', { name: '單副' }).click();
  await expect(dialog.locator('.team-butler-roster')).toHaveCount(0);
  const team = dialog.getByRole('combobox', { name: '查看隊伍' });
  const round = dialog.getByRole('combobox', { name: '查看圈次' });
  await expectFramedPicker(team, '8px', 'select');
  await expectFramedPicker(round, '8px', 'select');
  await expect(round.locator('option')).toHaveText(['第 1 圈', '第 2 圈']);
  await expect(round).toHaveValue('2');
  await expect(dialog).not.toContainText('已納入');
  await expect(dialog.locator('thead th')).toHaveText(['牌號', '開室', 'Butler', '閉室', 'Butler']);
  const rows = dialog.locator('tbody tr');
  await expect(rows.locator('td:first-child')).toHaveText(['3', '4']);
  await expect(rows.last().locator('.contract')).toHaveText('3NTxx 北 −1');
  await expect(rows.last().locator('td:nth-child(odd), td:nth-child(4)')).toHaveText(['4', '0', '—', '—']);
  const number = rows.first().locator('td').first();
  expect((await number.evaluate(typography)).font).toEqual(boardNumber.font);
  await expectRoomScores(rows.last(), [neutral, missing]);
  const viewport = page.viewportSize()!;
  for (const width of viewport.width === 390 ? [390, 320] : [viewport.width]) {
    await page.setViewportSize({ ...viewport, width });
    const roundBox = (await round.boundingBox())!;
    expect((await team.boundingBox())!.y).toBeCloseTo(roundBox.y);
    expect((await dialog.locator('.team-butler-scroll').boundingBox())!.y).toBeGreaterThan(roundBox.y + roundBox.height);
    for (const table of [card, dialog.locator('.team-butler-boards')]) {
      // The scorecard button can be centered while its digits are offset.
      const centers = await table.locator(':scope > :is(thead, tbody) > tr > :first-child').evaluateAll(cells =>
        cells.map(cell => {
          const range = document.createRange();
          range.selectNodeContents(cell.querySelector('button') ?? cell);
          const text = range.getBoundingClientRect();
          return text.left + text.width / 2;
        }));
      expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(0.5);
    }
    const inset = await card.locator('thead th').first().evaluate(cell => getComputedStyle(cell).paddingLeft);
    expect(inset).toBe('14px');
    for (const row of [dialog.locator('thead tr'), rows.first()]) {
      await expect(row.locator(':scope > :first-child')).toHaveCSS('padding-left', inset);
      await expect(row.locator(':scope > :last-child')).toHaveCSS('padding-right', inset);
    }
    const overflow = await dialog.locator('.team-butler-controls, .player-result-filters, .team-butler-scroll, th, td').evaluateAll(cells =>
      cells.filter(cell => cell.scrollWidth > cell.clientWidth ||
        (cell.querySelector('.contract')?.getClientRects().length ?? 0) > 1)
        .map(cell => cell.textContent));
    expect(overflow, `單副 ${width}px`).toEqual([]);
  }
  await round.selectOption('1');
  await expect(rows.locator('td:first-child')).toHaveText(['1', '2']);
  await expect(rows.first().locator('td:nth-child(odd)')).toHaveText(['1', '−5', '−5']);
  await expect(rows.first().locator('.contract[data-suit="S"] small')).toHaveText('北 =');
  await expect(rows.first().locator('.contract').last()).toHaveText('Pass');
  await expect(rows.first().locator('.team-raw-score')).toHaveText(['−420', '0']);
  await expectRoomScores(rows.first(), [negative, negative]);
  await team.selectOption('t1');
  await expect(round).toHaveValue('1');
  await expect(rows.first().locator('td:nth-child(odd)')).toHaveText(['1', '+5', '+5']);
  await expect(rows.first().locator('.team-raw-score')).toHaveText(['+420', '0']);
  await expectRoomScores(rows.first(), [positive, positive]);
});

test('BAM board VP aligns integers, tenths and hundredths in both views', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'teams', teamMethod: 'bam', bam: { win: 1, draw: 0.5, loss: 0.25 },
    name: '單副 VP', date: '2026-10-28', venue: '', rounds: 1, boardsPerRound: 3,
    names: ['甲隊', '乙隊', '丙隊', '丁隊', '戊隊', '己隊'],
  });
  const { assignments } = await get(page.request, id);
  await mutate(page.request, id, {
    action: 'results',
    results: assignments.flatMap(a => a.boards.map(b => {
      // Both table 1 and board 1 show one win, one draw and one loss.
      const win = a.room === 'open' ? b === 1 && a.table === 1 : b === 3 || b === 1 && a.table === 3;
      return result(a.id, b, win);
    })),
  });
  for (const item of ['vp', 'contract']) {
    await mutate(page.request, id, { action: 'board-publication', board: 1, item, published: true });
  }
  for (const [view, selector] of [
    ['players&person=t1', '.team-imp-average-trigger'],
    ['boards&board=1', '.board-results td.accent'],
  ]) {
    await page.goto(`/?event=${id}&view=${view}`);
    const scores = page.locator(selector);
    await expect(scores).toHaveText(view.startsWith('boards') ? ['1', '0.5', '0.25'] : ['+1', '+0.5', '+0.25']);
    await expectAlignedScores(scores);
  }
});

test('Butler IMP aligns the units digit of integers and adjusted scores in all three views', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'pairs', pairMethod: 'butler', name: '調整分測試', date: '2026-10-28', venue: '',
    names: Array.from({ length: 8 }, (_, i) => `搭檔 ${i + 1}`), rounds: 3, boardsPerRound: 2,
  });
  const { assignments } = await get(page.request, id);
  await mutate(page.request, id, {
    action: 'results',
    results: assignments.filter(a => a.round <= 2).flatMap(a =>
      a.boards.map(b => result(a.id, b, a.table === 1 && b !== 4))),
  });
  await mutate(page.request, id, {
    action: 'adjusted-score', assignmentId: assignments[0].id, board: 2, award: { ns: 'A+', ew: 'A−' },
  });
  for (const board of [1, 3]) {
    await mutate(page.request, id, { action: 'board-publication', board, published: true });
  }
  for (const [view, column, integer, decimal] of [
    ['standings', '.big-score button', '6', '−13.33'],
    ['players&person=p8', '.player-points', '−7', '−3.33'],
    ['boards&board=2', '.board-results td:last-child', '+0', '−3.33'],
  ]) {
    await page.goto(`/?event=${id}&view=${view}`);
    if (view.startsWith('boards')) await page.locator('.side-switch').click();
    const scores = column + ' .score-value';
    await expect(page.locator(`${scores}[aria-label="${decimal}"]`)).toBeVisible();
    await expect(page.locator(`${scores}[aria-label="${integer}"]`).first()).toBeVisible();
    await expectAlignedScores(page.locator(scores));
  }
});

test('director review aligns rank, deduction and total for one- and two-digit values', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'teams', name: '定案排名測試', date: '2026-10-28', venue: '',
    names: Array.from({ length: 12 }, (_, i) => `隊伍 ${i + 1}`), rounds: 1, boardsPerRound: 2,
  });
  const { assignments } = await mutate(page.request, id, {
    action: 'penalty', participantId: 't3', round: 1, amount: 11.25,
  });
  await mutate(page.request, id, {
    action: 'results',
    results: assignments.flatMap(a =>
      a.boards.map(b => result(a.id, b, a.room === 'open' && Number(a.table) <= 2))),
  });
  await openAdmin(page, id);
  await page.getByRole('button', { name: '暫不公開', exact: true }).click();
  await page.getByRole('button', { name: '圈次與裝置收分' }).click();
  await page.getByRole('button', { name: '完成覆核並結束賽段' }).click();
  const table = page.getByRole('table', { name: '裁判版總排名' });
  for (const selector of ['td:first-child', 'td:nth-child(3) .score-value', 'td:last-child .score-value']) {
    const column = table.locator(selector);
    await expect(column).toHaveCount(12);
    await expect(column.first()).toHaveCSS('font-family', numericFont);
    await expect(column.first()).toHaveCSS('font-variant-numeric', /tabular-nums/);
    const edges = await column.evaluateAll(cells => cells.map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getBoundingClientRect().right;
    }));
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(0.5);
  }
  await page.keyboard.press('Escape');
});

test('cumulative VP stays aligned when the team on a bye has no provisional score', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'teams', name: '逐副公開', names: ['甲隊', '乙隊', '丙隊', '丁隊', '戊隊'],
    date: '2026-10-28', venue: '', rounds: 3, boardsPerRound: 2,
  });
  const event = await get(page.request, id);
  await mutate(page.request, id, {
    action: 'results',
    results: event.assignments.flatMap((a) =>
      a.boards.filter((board) => board <= 3).map((board) => result(a.id, board, a.room === 'open')),
    ),
  });
  await page.goto(`/?event=${id}&view=standings`);
  const totals = page.locator('.team-ranking-table .big-score');
  await expect(totals).toHaveCount(5);
  await expect(totals.locator('small:visible')).toHaveText(Array(4).fill('（含暫定）'));
  const viewport = page.viewportSize()!;
  for (const width of [320, viewport.width]) {
    await page.setViewportSize({ ...viewport, width });
    await expectFits(page);
    const edges = await totals.locator('button .score-value').evaluateAll((values) =>
      values.map((value) => {
        const range = document.createRange();
        range.selectNodeContents(value);
        return range.getBoundingClientRect().right;
      }),
    );
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(0.5);
  }
});

async function expectFramedPicker(picker: Locator, radius: string, kind: 'button' | 'select') {
  await expect(picker).toHaveCSS('border-width', '1px');
  await expect(picker).toHaveCSS('border-radius', radius);
  await expect(picker).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  if (kind === 'button') {
    await expect(picker).toHaveCSS('padding', '9px 12px');
    await expect(picker.locator('.lucide-chevron-down')).toBeVisible();
  } else {
    await expect(picker).toHaveJSProperty('tagName', 'SELECT');
    await expect(picker).toHaveCSS('appearance', 'none');
    await expect(picker).toHaveCSS('padding', '9px 26px 9px 12px');
    await expect(picker).toHaveCSS('background-image', /linear-gradient\(45deg,.*linear-gradient\(135deg,/);
    await expect(picker).toHaveCSS('background-repeat', /^no-repeat(?:, no-repeat)?$/);
  }
}

for (const kind of ['teams', 'pairs'] as const) {
  test(`${kind} standings and pairings fit long names and a cumulative deduction`, async ({
    page,
    hasTouch,
  }) => {
    const names = ['城市橋牌交流聯隊'.repeat(7), '飛魚', '夏日', '春風'];
    const id = await addStage(page.request, origin, {
      kind,
      name: '青山盃',
      names,
      date: '2026-10-28',
      venue: '',
      rounds: 3,
      boardsPerRound: 2,
    });
    const team = kind === 'teams';
    const participantId = team ? 't1' : 'p1';
    await page.goto(`/?event=${id}&view=standings`);
    const table = page.locator('.ranking-table');
    await expect(table).toBeVisible();
    await expect(table.locator('.penalty')).toHaveCount(0);
    const event = await mutate(page.request, id, { action: 'penalty', round: 1, ...(!team && { pairMethod: 'mp' }), participantId, amount: 2 });
    await page.reload();
    await expect(table).toBeVisible();
    await expect(table.locator('.penalty')).toHaveCount(team ? 0 : 4);
    await expect(table.locator('.penalty').filter({ hasText: '−2' })).toHaveCount(team ? 0 : 1);
    const label = table.locator('.tournament-name').filter({ hasText: names[0] });
    await expect(label).toHaveAttribute('title', names[0]);
    await expect(label).toHaveCSS('text-overflow', 'ellipsis');
    await expect(label).toHaveCSS('white-space', 'nowrap');
    const checkRows = async () => {
      await expectFits(page);
      const panel = await page.locator('.league-panel').boundingBox();
      expect(panel!.width).toBe((await page.locator('#event-dashboard').boundingBox())!.width);
      expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(
        await page
          .locator('tbody tr')
          .evaluateAll((rows) => new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height))).size),
      ).toBe(1);
    };
    const search = page.locator('.league-panel > .panel-heading .search');
    const input = search.getByLabel('搜尋參賽者');
    await expect(input).toHaveAttribute('placeholder', team ? '搜尋隊名、隊員或隊長…' : '搜尋姓名或搭檔…');
    await expect(table.locator('thead :is(button, input)')).toHaveCount(0);
    const box = await search.boundingBox();
    const header = await table.locator('thead').boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(header!.y);
    const viewport = page.viewportSize()!;
    for (const width of [viewport.width, 768, 561, 560]) {
      await page.setViewportSize({ ...viewport, width });
      await checkRows();
      const title = page.locator('.league-panel > .panel-heading h3');
      await expect(title).toBeVisible({ visible: width > 560 });
      if (!team) {
        await expect(table.locator('.penalty-col')).toHaveText('調整');
        await expect(table.locator('.penalty-col')).toBeVisible({ visible: width > 560 });
        await expect(table.locator('td.penalty:visible')).toHaveCount(width > 560 ? names.length : 0);
      }
      const [left, right] = await search.evaluate((el) => {
        const parent = el.parentElement!;
        const style = getComputedStyle(parent);
        const card = parent.getBoundingClientRect();
        const field = el.getBoundingClientRect();
        return [
          field.left - card.left - parseFloat(style.paddingLeft),
          card.right - field.right - parseFloat(style.paddingRight),
        ];
      });
      expect(right).toBe(0);
      expect(left > 0).toBe(width > 560);
      await expect(input).toHaveCSS('font-size', width <= 560 ? '16px' : '11px');
      if (team) {
        const number = table.getByText('T1', { exact: true });
        await expect(number).toBeVisible();
        const name = (await label.boundingBox())!;
        expect((await number.boundingBox())!.y).toBeGreaterThanOrEqual(name.y + name.height);
      }
    }
    await page.setViewportSize(viewport);
    await input.fill(participantId.toUpperCase());
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table.locator('thead')).toBeVisible();
    await input.clear();
    await expect(table.locator('tbody tr')).toHaveCount(4);
    await checkRows();
    if (team) {
      const row = table.locator('tbody tr').filter({ hasText: names[0] });
      const caption = row.locator('.participant-link small');
      await expect(caption).toHaveText('T1');
      const tables = event.assignments.filter((a) => a.round === 1);
      await mutate(page.request, id, {
        action: 'results',
        results: tables.flatMap((a) => a.boards.map((n) => result(a.id, n))),
      });
      await page.reload();
      await expect(caption).toHaveText('T1 判罰 −2.00');
      await expect(caption).toHaveCSS('white-space', 'nowrap');
      await checkRows();
      await row.locator('.contract-link').click();
      await expect(row.locator('.player-detail-popover')).toContainText('判罰 −2.00 VP');
      await expect(caption).toHaveText('T1 判罰 −2.00', { useInnerText: true });
      await page.keyboard.press('Escape');
    }
    await page
      .getByRole('button', { name: '圈次與對戰', exact: true })
      .filter({ visible: true })
      .click();
    if (team) {
      const link = page.locator('.match-team-link').filter({ hasText: names[0] });
      await expect(link.locator('strong')).toHaveText(names[0]);
      await expect(link.locator('small')).toHaveText('T1 / 8.00 VP / #4');
      await expect(link.locator('small')).toHaveCSS('display', 'block');
    } else {
      await expect(page.locator('.round-pair-summary').first()).toBeVisible();
    }
    await expectFits(page);

    const picker = page.locator('.round-panel .round-picker');
    for (const width of hasTouch ? [320, viewport.width] : [viewport.width]) {
      await page.setViewportSize({ ...viewport, width });
      const panel = (await page.locator('.round-panel').boundingBox())!;
      const box = (await picker.boundingBox())!;
      expect(box.x + box.width / 2).toBeCloseTo(panel.x + panel.width / 2);
      expect(box.width).toBeLessThanOrEqual(width <= 560 ? 280 : 342);
      expect((await picker.locator('.round-picker-trigger').boundingBox())!.width).toBeGreaterThan(150);
    }

    await page.getByRole('button', { name: team ? '隊伍成績' : '搭檔成績', exact: true }).click();
    const trigger = page.getByRole('button', { name: '選擇參賽者' });
    await expectFramedPicker(trigger, team ? '8px' : '6px', 'button');
    if (team) {
      const round = page.getByLabel('選擇成績圈次');
      await expectFramedPicker(round, '8px', 'select');
    }
    const options = page.locator('.participant-options:visible button');
    await trigger.press('Enter');
    await expect(options.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(trigger).toContainText(names[1]);
    await expect(trigger).toBeFocused();
    await trigger.press('Space');
    await expect(options.nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    if (hasTouch) await trigger.tap();
    else await trigger.click();
    if (hasTouch) await options.first().tap();
    else await options.first().click();
    await expect(trigger).toContainText(names[0]);
    await expect(options).toHaveCount(0);
    if (team) {
      await page.locator('.team-butler-title-link').click();
      const picker = page.getByRole('combobox', { name: '查看隊伍' });
      await expectFramedPicker(picker, '6px', 'select');
      await picker.selectOption('t2');
      await expect(page.locator('.team-butler-roster strong')).toHaveText(names[1]);
    }
  });
}

test('director adds two penalties for one round and revokes only the chosen entry', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    kind: 'teams', name: '逐筆判罰', names: ['城市橋牌交流聯隊'.repeat(7), '飛魚', '夏日', '春風'],
    date: '2026-10-28', venue: '', rounds: 3, boardsPerRound: 1,
  });
  await openAdmin(page, id);
  await page.getByRole('button', { name: '判罰調整' }).click();
  const form = page.locator('.penalty-form');
  const rows = page.locator('.penalty-list li');
  await expect(form.locator('[name=round]')).toHaveValue('1');
  const mobile = page.viewportSize()!.width === 390;
  await expect(form.locator('[name=participantId]')).toHaveCSS('font-size', mobile ? '16px' : '12px');
  await expect(form.locator('[name=round]')).toHaveCSS('font-size', mobile ? '14px' : '12px');
  await expect(form.locator('[name=amount]')).toHaveCSS('font-size', mobile ? '14px' : '12px');
  await expect(form.locator('[name=round]')).toHaveCSS('font-family', numericFont);
  await expect(form.locator('[name=round]')).toHaveCSS('font-variant-numeric', /tabular-nums/);
  for (const name of ['participantId', 'round', 'direction']) {
    const select = form.locator(`select[name=${name}]`);
    await expectFramedPicker(select, '5px', 'select');
    expect(await select.evaluate(el => {
      const style = getComputedStyle(el);
      return el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) >= parseFloat(style.lineHeight);
    })).toBe(true);
  }
  for (const [amount, reason, count] of [['3', '程序違規', 1], ['0.25', '遲到', 2]] as const) {
    await form.locator('[name=round]').selectOption('2');
    await form.locator('[name=amount]').fill(amount);
    await form.locator('[name=reason]').fill(reason);
    await form.getByRole('button', { name: '新增判罰' }).click();
    await expect(rows).toHaveCount(count);
  }
  await expectFits(page);
  const first = rows.filter({ hasText: '程序違規' });
  await expect(first).toContainText('第 2 圈');
  await expect(first).toContainText('−3.00');
  expect(await first.locator('[title]').first().evaluate(el =>
    el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true);
  await first.getByRole('button', { name: '撤銷' }).click();
  await page.getByLabel('撤銷原因').fill('重複登記');
  await page.getByRole('button', { name: '確認撤銷' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('−0.25');
  await expect(rows).toContainText('遲到');
  await expectFits(page);
});
