import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { makeBoard } from '../../lib/domain/board-factory';
import { exportPbn } from '../../lib/imports';
import { addStage, loginLocalDirector, origin, removeLocalStage, test } from './stage';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

async function checkPrint(page: Page, count: number) {
  await page.evaluate(() => {
    window.print = () => {
      document.body.dataset.printed = 'true';
    };
  });
  await page.getByRole('button', { name: `列印（共 ${count} 張）` }).click();
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'true');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.sheet-controls:visible')).toHaveCount(0);
  await expect(page.locator('.score-sheet')).toHaveCount(count);
  expect(
    await page.locator('.sheet-pages').evaluate((pages) => pages.scrollWidth <= pages.clientWidth),
  ).toBe(true);
  const options = { format: 'A4', preferCSSPageSize: true, printBackground: true };
  for (const scale of [1, 1.1, 1.75]) {
    const pdf = await PDFDocument.load(await page.pdf({ ...options, scale }));
    expect(pdf.getPageCount(), `print scale ${scale}`).toBe(count);
    for (const sheet of pdf.getPages()) {
      expect(Math.abs(sheet.getWidth() - 595.28)).toBeLessThan(1);
      expect(Math.abs(sheet.getHeight() - 841.89)).toBeLessThan(1);
    }
  }
  // A small shift in Safari's print origin can spill a full-height sheet onto another page.
  const offset = await page.addStyleTag({
    content: '@media print { .sheet-pages { padding-top: 1mm; } }',
  });
  const shifted = await PDFDocument.load(await page.pdf(options));
  expect(shifted.getPageCount(), '100% with a 1 mm offset').toBe(count);
  await offset.evaluate((style) => {
    style.parentNode?.removeChild(style);
  });
  await page.emulateMedia({ media: 'screen' });
}

test('manual sheets use no stage requests and collate the two-page rounds', async ({ page }) => {
  const api: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) api.push(new URL(request.url()).pathname);
  });
  await page.route('https://**/*', (route) => route.abort());
  await page.goto('/sheets');
  const input = page.getByRole('textbox', { name: '牌號', exact: true });
  await input.fill('7-12\n2,2');
  await expect(page.locator('main').getByRole('alert')).toHaveText('第 2 行牌號 2 重複');
  await expect(page.getByRole('button', { name: /列印/ })).toBeDisabled();
  await input.fill('7-12\n1-20');
  await page.getByLabel('份數').fill('2');
  const pages = page.locator('.score-sheet');
  await expect(pages).toHaveCount(6);
  expect(
    await pages.evaluateAll((nodes) =>
      nodes.map((n) => n.querySelector('.sheet-number')!.textContent),
    ),
  ).toEqual(['7', '7', '1', '15', '1', '15']);
  await expect(pages.nth(2)).toContainText('1 / 2');
  await expect(pages.nth(2)).not.toContainText('VP 換算');
  await expect(pages.nth(3)).toContainText('VP 換算 · 20 副');
  await expect(pages.nth(3)).toContainText('2 / 2');
  await checkPrint(page, 6);
  expect([...new Set(api)]).toEqual(['/api/competitions']);
});

const teams = {
  name: '星河測試盃',
  kind: 'teams',
  names: ['虛構藍隊', '虛構紅隊', '虛構黃隊', '虛構紫隊'],
  venue: '',
  date: '2027-01-02',
};
async function admin(page: Page, id: string, tab: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?event=' + id);
  await button('登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await page.locator('.admin-tabs').getByRole('button', { name: tab, exact: true }).click();
  if (tab === '淘汰賽') await button('備牌與 PBN').click();
}

async function mutate(page: Page, id: string, command: object) {
  const { revision } = await (await page.request.get('/api/admin/events/' + id)).json();
  const response = await page.request.patch('/api/events/' + id, {
    headers: { origin },
    data: { requestId: randomUUID(), revision, reason: '本機計分紙測試', ...command },
  });
  expect(response.status()).toBe(200);
}

test.describe('local schedule', () => {
  test.beforeEach(loginLocalDirector);
  test.afterEach(removeLocalStage);

  test('a guest prints the planned sets and actual round numbers without revealing deals', async ({
    page,
  }) => {
    const id = await addStage(page.request, origin, { ...teams, rounds: 11, boardsPerRound: 6 });
    await mutate(page, id, { action: 'settings', status: 'live', maxBoardNumber: 30 });
    await mutate(page, id, { action: 'pbn', pbn: exportPbn({ boards: [makeBoard(7)] }) });
    await mutate(page, id, { action: 'round-control', round: 2, phase: 'playing' });
    await admin(page, id, '賽程與牌局管理');
    const link = page.getByRole('link', { name: '計分紙' });
    const url = '/sheets?event=' + id + '&round=2';
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', url);
    await expect(page.locator('.export-row')).toContainText(/牌譜 PDF\s*計分紙\s*賽段資料匯出/);
    const read = async () => (await page.request.get('/api/admin/events/' + id)).json();
    const before = await read();
    const guest = await page.context().browser()!.newPage({ viewport: page.viewportSize() });
    try {
      await guest.route('https://**/*', (route) => route.abort());
      const api: string[] = [];
      guest.on('request', (request) => {
        if (request.url().includes('/api/')) api.push(new URL(request.url()).pathname);
      });
      const response = await guest.request.get(origin + '/api/sheets/' + id);
      expect(response.status()).toBe(200);
      const data = await response.json();
      expect(Object.keys(data).sort()).toEqual([
        'competitionName',
        'currentRound',
        'format',
        'rounds',
      ]);
      expect(Object.keys(data.rounds[1]).sort()).toEqual(['groups', 'round', 'vpBoards']);
      expect(Object.keys(data.rounds[1].groups[0][0]).sort()).toEqual([
        'dealer',
        'number',
        'vulnerability',
      ]);
      const first = guest.locator('.score-sheet').first();
      const heading = first.locator('g').first();
      await guest.goto(origin + url);
      await expect(heading).toContainText('星河測試盃圈數2桌號');
      await expect(heading.locator('.sheet-name')).toHaveAttribute('x', '110');
      await expect(heading.locator('.sheet-name')).toHaveAttribute('y', '150.875');
      await expect(first).toHaveAttribute('aria-label', '計分紙，牌號 7, 8, 9, 10, 11, 12');
      expect(await guest.content()).not.toMatch(/虛構|r2m1o|"(deal|table|nsScore|participants)"/);
      await guest.reload();
      await expect(heading).toContainText('圈數2桌號');
      await checkPrint(guest, 1);
      await guest.getByRole('button', { name: '範圍' }).click();
      await guest.getByRole('combobox', { name: '至' }).selectOption('10');
      await expect(guest.locator('.score-sheet')).toHaveCount(9);
      await expect(guest.locator('.score-sheet').last()).toContainText('圈數10桌號');
      await guest.getByRole('button', { name: '全部' }).click();
      await expect(guest.locator('.score-sheet')).toHaveCount(11);
      await guest.getByLabel('份數').fill('2');
      await expect(guest.locator('.score-sheet')).toHaveCount(22);
      await expect(guest.locator('.score-sheet').last()).toContainText('圈數11桌號');
      await guest.goto(origin + '/sheets?event=' + id);
      await expect(heading).toContainText('星河測試盃圈數桌號');
      await expect(first).toHaveAttribute('aria-label', /牌號 7, 8/);
      await guest.getByRole('combobox', { name: '比賽' }).selectOption({ label: '手動輸入' });
      await expect(guest).toHaveURL(origin + '/sheets');
      expect([...new Set(api)]).toEqual(['/api/competitions', '/api/sheets/' + id]);
    } finally {
      await guest.close();
    }
    const after = await read();
    expect(after.revision).toBe(before.revision);
    expect(after.boards).toEqual(before.boards);
  });

  test('knockout sheets are available before PBN and omit VP', async ({ page }) => {
    const name = '2027 SUMMER KNOCKOUT TEAM CHAMPIONSHIP';
    const id = await addStage(page.request, origin, { ...teams, name, teamFormat: 'knockout' });
    await mutate(page, id, {
      action: 'knockout-config',
      seeds: ['t1', 't2', 't3', 't4'],
      rounds: [{ segments: [12, 12] }, { segments: [16] }],
    });
    await admin(page, id, '淘汰賽');
    const link = page.getByRole('link', { name: '計分紙' });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', '/sheets?event=' + id + '&round=1');
    await page.getByRole('button', { name: '賽員名單', exact: true }).click();
    await expect(link).toHaveCount(0);
    await page.goto('/sheets?event=' + id + '&round=3');
    await expect(page.getByRole('combobox', { name: '圈次' }).locator('option:checked')).toHaveText(
      '決賽 · 第 1 節',
    );
    const sheet = page.locator('.score-sheet');
    await expect(sheet).toContainText('IMP 換算');
    await expect(sheet).not.toContainText('VP');
    const title = sheet.locator('.sheet-name');
    await expect(title).toHaveText(name);
    for (const media of ['print', 'screen'] as const) {
      await page.emulateMedia({ media });
      const bounds = await title.boundingBox();
      const round = await sheet.getByText('圈數', { exact: true }).boundingBox();
      expect(bounds!.x + bounds!.width).toBeLessThan(round!.x);
    }
    await checkPrint(page, 1);
  });

  test('BAM does not offer score sheets', async ({ page }) => {
    const id = await addStage(page.request, origin, {
      ...teams,
      teamMethod: 'bam',
      rounds: 2,
      boardsPerRound: 4,
    });
    await admin(page, id, '賽程與牌局管理');
    await expect(page.locator('.export-row')).toBeVisible();
    await expect(page.getByText('計分紙', { exact: true })).toHaveCount(0);
    expect((await page.request.get('/api/sheets/' + id)).status()).toBe(404);
  });
});
