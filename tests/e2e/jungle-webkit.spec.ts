import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { JunglePlayer } from '../../lib/jungle';
import type { PublicEvent } from '../../lib/model';
import { jungleNames } from '../helpers/jungle-names';
import { addStage, loginLocalDirector } from './stage';

test.use({ trace: 'off', video: 'off', screenshot: 'off', actionTimeout: 15000 });
const origin = 'http://127.0.0.1:3117';

async function revealedCup(page: Page, names: string[]) {
  await loginLocalDirector({ page });
  const id = await addStage(page.request, origin, {
    name: '叢林盃手機分頁 ' + randomUUID().slice(0, 6),
    kind: 'teams',
    teamFormat: 'jungle',
    names: [],
    venue: '',
    date: '2026-12-28',
  });
  const url = '/api/admin/club/' + id + '/jungle';
  async function direct(input: object) {
    const { revision } = await (await page.request.get(url)).json();
    const response = await page.request.post(url, {
      headers: { origin },
      data: { revision, draftRevision: revision, input },
    });
    expect(response.ok()).toBe(true);
  }
  await direct({
    type: 'schedule', totalRounds: 1, boardsPerRound: 2,
  });
  await direct({
    type: 'draw',
    names,
    settings: {},
  });
  await direct({ type: 'next' });
  const view: PublicEvent = await (await page.request.get('/api/events/' + id)).json();
  for (const room of view.assignments) {
    for (const board of room.boards) {
      await direct({
        type: 'score',
        result: {
          assignmentId: room.id,
          board,
          level: 3,
          strain: 'NT',
          declarer: 'E',
          doubled: 1,
          tricks: room.room === 'open' ? 11 : 8,
          lead: 'CT',
        },
      });
    }
  }
  await direct({ type: 'open' });
  const players: JunglePlayer[] = (await (await page.request.get(url)).json()).players;
  for (const voter of players) {
    const target = players.find((p) => p.team === voter.team && p.id !== voter.id)!;
    await direct({ type: 'proxy', playerId: voter.id, target: target.id });
  }
  await direct({ type: 'reveal' });
  await page.context().clearCookies();
  return id;
}

test('revealed Jungle Cup tabs, player rows and match close handle WebKit taps', async ({
  page,
  baseURL,
  browserName,
}) => {
  expect(baseURL).toBe(origin);
  expect(browserName).toBe('webkit');
  expect(page.viewportSize()).toEqual({ width: 390, height: 844 });
  const id = await revealedCup(page, [...jungleNames.slice(0, 5), '小栗', '秋田小虎', 'Avery']);
  await page.goto('/?event=' + id + '&view=players');
  const tab = (name: string) => page.getByRole('button', { name, exact: true });
  const rows = page.locator('.jungle-players tbody tr');
  const dialog = page.getByRole('dialog');
  async function closeDialog() {
    await dialog.getByRole('button', { name: '關閉' }).tap();
    await expect(dialog).toHaveCount(0);
  }

  // Start on a ranking. A stretched row hit area used to intercept taps on the tabs.
  await expect(rows).toHaveCount(6);
  await tab('逐副').tap();
  await expect(page.getByRole('columnheader', { name: 'BAM' })).toBeVisible();
  for (const name of ['探員', '間諜']) {
    await tab(name).tap();
    await expect(rows).toHaveCount(name === '探員' ? 6 : 2);
    for (const team of ['第 1 隊', '第 2 隊']) {
      const row = rows.filter({ hasText: team }).first();
      const player = await row.locator('.jungle-name').innerText();
      // Hit cells outside the keyboard-accessible name button.
      await row.getByRole('cell').first().tap();
      await expect(dialog.getByRole('heading')).toHaveText(team + ' · 投票明細');
      await expect(dialog.locator('.jungle-votes > div')).toHaveCount(4);
      const selected = name === '探員' ? '.jungle-votes p b' : '.jungle-votes strong';
      await expect(dialog.locator(selected)).toContainText(player);
      await closeDialog();
    }
  }
  await tab('圈次與對戰').tap();
  await page.locator('button.jungle-match-heading').tap();
  await expect(dialog.getByRole('columnheader')).toHaveText(['牌', '開室', '閉室', 'BAM']);
  await dialog.locator('tbody tr').first().getByRole('cell').first().tap();
  await expect(dialog).toHaveCount(1);
  await closeDialog();
  await expect(page.locator('button.jungle-match-heading')).toBeVisible();
});

test('four-character names fit one line per room after the spy reveal at 375px', async ({
  page,
  baseURL,
}) => {
  expect(baseURL).toBe(origin);
  await page.setViewportSize({ width: 375, height: 812 });
  const names = Array.from('甲乙丙丁戊己庚辛', (suffix) => `測試員${suffix}`);
  const id = await revealedCup(page, names);
  await page.goto('/?event=' + id + '&view=rounds');
  await page.locator('button.jungle-match-heading').tap();
  const lineups = page.getByRole('dialog').locator('.jungle-lineup');
  await expect(lineups.locator('.jungle-spy')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const lines = await lineups.evaluateAll((rows) =>
    rows.map((row) => Math.round(row.clientHeight / parseFloat(getComputedStyle(row).lineHeight))),
  );
  expect(lines).toEqual([1, 1]);
});
