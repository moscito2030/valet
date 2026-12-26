import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginLocalDirector } from './stage';
import type { JungleCard } from '../../lib/read-models/jungle';

test.use({ trace: 'off', screenshot: 'off', actionTimeout: 15000 });
test.beforeEach(loginLocalDirector);
const origin = 'http://127.0.0.1:3117';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function openAdmin(page: Page) {
  await button(page, '登入身分：裁判').click();
  await page.locator('.identity-menu').click();
}
async function fits(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        Array.from(document.querySelectorAll('.jungle-section, .club-section, .jungle-section table')).every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
    ),
  ).toBe(true);
}

test('Jungle Cup from stage dialog to phone scoring and public reveal', async ({ page, browser }) => {
  test.setTimeout(150000);
  const competition = await page.request.post('/api/competitions', {
    headers: { origin },
    data: { name: '本機叢林測試' + randomUUID(), venue: '' },
  });
  const { id: root } = await competition.json();
  await page.goto('/?competition=' + root);
  await button(page, '新增賽段').click();
  await button(page, '叢林盃').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[name=totalRounds]')).toHaveValue('3');
  await expect(dialog.locator('[name=boardsPerRound]')).toHaveValue('8');
  await dialog.getByLabel('新賽段名稱').fill('手機測試');
  await dialog.locator('[name=spyMultiplier2]').fill('101');
  expect(await dialog.locator('form').evaluate((form) => (form as HTMLFormElement).checkValidity())).toBe(
    false,
  );
  await dialog.locator('[name=spyMultiplier2]').fill('60');
  await dialog.locator('[name=totalRounds]').fill('1');
  await dialog.locator('[name=boardsPerRound]').fill('1');
  await button(page, '建立賽段').click();
  await page.getByRole('link', { name: /手機測試/ }).click();
  await expect(page.getByText('尚未分隊')).toBeVisible({ timeout: 30000 });
  const id = new URL(page.url()).searchParams.get('event')!;
  await openAdmin(page);
  const roster = page.locator('textarea[name=names]');
  await roster.fill('甲\n乙\n丙');
  const draw = button(page, '隨機分 4 人隊並暗抽間諜');
  await draw.click();
  await expect(page.getByText(/無法成隊/)).toBeVisible();
  await roster.fill('甲\n乙\n丙\n丁\n戊\n己\n庚\n辛');
  const directorUrl = '/api/admin/club/' + id + '/jungle';
  const issuing = page.waitForResponse(
    (res) => res.url().endsWith(directorUrl) && res.request().method() === 'POST',
  );
  await draw.click();
  const links: Record<string, string> = (await (await issuing).json()).links;
  await button(page, '個人連結').first().click();
  await expect(dialog.getByRole('img', { name: '個人收分 QR 碼' })).toBeVisible();
  expect((await dialog.locator('input').inputValue()) === origin + links.p1).toBe(true);
  await button(page, '關閉').click();
  await fits(page);
  const viewer = await browser.newContext({ viewport: page.viewportSize(), baseURL: origin });
  await viewer.route('https://**/*', (r) => r.abort());
  const phone = await viewer.newPage();
  await phone.goto(origin + links.p1);
  await expect(button(phone, '點一下查看身分')).toBeVisible({ timeout: 15000 });
  await expect(phone.getByText(/你是間諜|你不是間諜/)).toHaveCount(0);
  await button(phone, '點一下查看身分').click();
  await expect(phone.getByText(/你是間諜|你不是間諜/)).toBeVisible();
  await phone.getByText(/你是間諜|你不是間諜/).click();
  await expect(phone.getByText(/等待裁判產生/)).toBeVisible();
  await expect(phone.getByText(/你是間諜|你不是間諜/)).toHaveCount(0);
  // A fresh director visit must not recover previously issued credentials.
  await page.reload();
  await openAdmin(page);
  await expect(button(page, '重發連結')).toHaveCount(8);
  await button(page, '產生下一圈（瑞士配對）').click();
  await expect(phone.getByText(/第 1 圈 · 開室第 1 桌/)).toBeVisible({ timeout: 12000 });
  const cards: JungleCard[] = [];
  for (const link of Object.values(links)) {
    cards.push(
      await (
        await viewer.request.get(origin + '/api/club/' + id + '/jungle', {
          headers: { Authorization: 'Bearer ' + link.split('#')[1] },
        })
      ).json(),
    );
  }
  const north = (room: string) => cards.find((c) => c.table?.room === room && c.table.ns)!;
  const open = north('open'),
    closed = north('closed');
  const goto = async (card: JungleCard) => {
    await phone.goto(origin + links[card.player.id]);
    await expect(phone.getByRole('heading', { name: card.player.name + ' · ' + card.team })).toBeVisible();
  };
  await goto(open);
  await expect(phone.getByText(/先洗牌 1 副/)).toBeVisible();
  await button(phone, '登分').click();
  for (const name of ['1 階', '無將', '北']) await phone.getByRole('radio', { name, exact: true }).click();
  await phone.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  await fits(phone);
  await button(phone, '儲存這副成績').click();
  await expect(phone.getByText(/南北 \+90/)).toBeVisible();
  await goto(closed);
  await expect(phone.getByText(/等開室傳牌/)).toBeVisible();
  await button(phone, '登分').click();
  await phone.getByRole('radio', { name: 'Pass', exact: true }).click();
  await button(phone, '儲存這副成績').click();
  await expect(phone.getByText(/淨差 \+90 · BAM 5 \/ 0/)).toBeVisible();
  const [board, contract, score, comparison] = await phone
    .locator('.jungle-result > *')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().toJSON()));
  expect(contract.top).toBe(board.top);
  expect(contract.bottom).toBe(board.bottom);
  expect(score.top).toBe(contract.top);
  expect(comparison.top).toBeGreaterThanOrEqual(contract.bottom);
  expect(comparison.left).toBe(contract.left);
  const edit = await button(phone, '更正').boundingBox();
  expect(edit!.x).toBeGreaterThan(Math.max(score.right, comparison.right));
  await expect(button(page, '開放指認投票')).toBeVisible({ timeout: 12000 });
  await button(page, '開放指認投票').click();
  await expect(phone.getByLabel('同隊隊友')).toBeVisible({ timeout: 12000 });
  await expect(phone.locator('select option:not([disabled])')).toHaveCount(3);
  await phone.getByLabel('同隊隊友').selectOption({ index: 1 });
  await button(phone, '送出指認').click();
  await expect(phone.getByText(/已指認/)).toBeVisible();
  await phone.getByLabel('同隊隊友').selectOption({ index: 2 });
  await button(phone, '更改指認').click();
  await expect(phone.getByText('已指認 ' + closed.teammates[1].name)).toBeVisible();
  await expect(page.getByRole('heading', { name: '已投票 1 / 8 人' })).toBeVisible({ timeout: 12000 });
  await page.locator('.jungle-row').filter({ hasText: '未投票' }).first().getByText('代登').click();
  await dialog.getByLabel('指認對象').selectOption({ index: 1 });
  await button(page, '確認代登').click();
  await expect(page.getByRole('heading', { name: '已投票 2 / 8 人' })).toBeVisible();
  for (const path of [
    '/?event=' + id,
    '/?competition=' + root,
    '/club/jungle?event=' + id,
    '/api/events/' + id + '/boards/1/discussion',
    '/api/events/' + id + '/published.pbn',
    '/api/competitions/' + root,
    '/api/events',
    '/api/competitions',
    '/api/events/' + id,
    '/api/events/' + id + '/progress',
    '/api/events/' + id + '/standings/test',
  ]) {
    const response = await viewer.request.get(origin + path);
    expect(response.status()).toBe(
      path.endsWith('published.pbn') ? 204 : path === '/api/competitions/' + root ? 404 : 200,
    );
    const text = await response.text();
    expect(Object.values(links).some((link) => text.includes(link.split('#')[1]))).toBe(false);
    expect(/"(spyPlayerId|spies|votes|isSpy|reveal|hashes|submitted|agents|regular)"\s*:/.test(text)).toBe(
      false,
    );
  }
  const publicPage = await viewer.newPage();
  await publicPage.goto(origin + '/?event=' + id + '&view=players');
  await expect(publicPage.getByText('尚待裁判揭曉身分與個人排名')).toBeVisible();
  await button(publicPage, '逐圈對戰').click();
  await expect(publicPage.getByText('主隊淨差')).toBeVisible();
  await fits(publicPage);
  await button(publicPage, '隊伍總排名').click();
  await expect(publicPage.getByText('總分', { exact: true })).toBeVisible();
  await fits(publicPage);
  await page.reload();
  await openAdmin(page);
  await button(page, '揭曉結果').click();
  await button(page, '確認揭曉').click();
  await expect(phone.getByRole('link', { name: '個人揭曉榜' })).toBeVisible({ timeout: 12000 });
  await publicPage.goto(origin + '/?event=' + id + '&view=players');
  for (const name of ['非間諜組個人榜', '間諜組個人榜', '各隊身分與投票揭曉'])
    await expect(publicPage.getByRole('heading', { name, exact: true })).toBeVisible();
  await fits(publicPage);
  await viewer.close();
});
