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
        Array.from(
          document.querySelectorAll(
            '.jungle-section, .club-section, .jungle-section table, .jungle-players th, .jungle-result, dialog',
          ),
        ).every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  ).toBe(true);
}

async function holdIdentity(phone: Page, role: string) {
  const card = phone.locator('.jungle-card');
  await expect(button(phone, '按住看身分')).toBeVisible();
  await expect(card).not.toContainText(/間諜|隊員/);
  const back = await card.screenshot();
  const face = card.getByText(role, { exact: true });
  await card.hover();
  await phone.mouse.down();
  await expect(face).toBeVisible();
  await phone.mouse.up();
  await expect(face).toHaveCount(0);
  await phone.mouse.down();
  await expect(face).toBeVisible();
  await phone.mouse.move(0, 0);
  await expect(face).toHaveCount(0);
  await phone.mouse.up();
  await card.focus();
  for (const key of ['Space', 'Enter']) {
    await phone.keyboard.down(key);
    await expect(face).toBeVisible();
    await phone.keyboard.up(key);
    await expect(face).toHaveCount(0);
  }
  await phone.keyboard.down('Space');
  await phone.keyboard.press('Tab');
  await expect(face).toHaveCount(0);
  await phone.keyboard.up('Space');
  if (await phone.evaluate(() => navigator.maxTouchPoints > 0)) {
    const cdp = await phone.context().newCDPSession(phone);
    const box = (await card.boundingBox())!;
    const touchPoints = [{ x: box.x + 25, y: box.y + 30 }];
    for (const type of ['touchEnd', 'touchCancel'] as const) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
      await phone.waitForTimeout(650);
      await expect(face).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [] });
      await expect(face).toHaveCount(0);
    }
    await cdp.detach();
  }
  return back;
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
  await dialog.locator('[name=boardsPerRound]').fill('2');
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
  await roster.fill('山羌\n水鹿\n石虎\n黑熊\n白鷺\n飛鼠\n花豹\n藍鵲');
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
  const viewer = await browser.newContext({
    viewport: page.viewportSize(),
    baseURL: origin,
    isMobile: test.info().project.use.isMobile,
    hasTouch: test.info().project.use.hasTouch,
  });
  await viewer.route('https://**/*', (r) => r.abort());
  const phone = await viewer.newPage();
  await phone.goto(origin + links.p1);
  await expect(button(phone, '按住看身分')).toBeVisible({ timeout: 15000 });
  await expect(phone.getByText(/等待裁判產生/)).toBeVisible();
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
  const north = (room: string) => cards.find((c) => c.table?.room === room && c.table.ns && !c.isSpy)!;
  const open = north('open'),
    closed = north('closed');
  const goto = async (card: JungleCard) => {
    await phone.goto(origin + links[card.player.id]);
    await expect(phone.getByRole('heading', { name: card.player.name + ' · ' + card.team })).toBeVisible();
  };
  const openSpy = cards.find((c) => c.team === open.team && c.isSpy)!;
  const closedSpy = cards.find((c) => c.team === closed.team && c.isSpy)!;
  await goto(openSpy);
  const spyBack = await holdIdentity(phone, '間諜');
  await goto(open);
  expect((await holdIdentity(phone, '隊員')).equals(spyBack)).toBe(true);

  const scores = phone.locator('.jungle-scores');
  const detail = phone.getByRole('dialog');
  const first = scores.locator('.jungle-result').first();
  const save = button(phone, '儲存這副成績');
  const pass = async (n: number) => {
    await button(phone, '牌 ' + n).click();
    await phone.getByRole('radio', { name: 'Pass', exact: true }).click();
    await save.click();
    await expect(save).toHaveCount(0);
  };
  await expect(phone.getByText(/先洗牌 1 副/)).toBeVisible();
  await expect(scores).not.toContainText(/待收分|南北登分|更正/);
  await button(phone, '牌 1').click();
  for (const name of ['1 階', '無將', '北']) await phone.getByRole('radio', { name, exact: true }).click();
  await phone.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  await fits(phone);
  await save.click();
  await expect(first).toContainText('南北 +90');
  await first.click();
  await expect(detail.locator('tr').filter({ hasText: '原始分' }).locator('td')).toHaveText(['+90', '—']);
  await button(phone, '更正').click();
  await expect(phone.getByRole('radio', { name: '剛好完成，7 墩' })).toBeChecked();
  await phone.getByRole('radio', { name: '超 1 墩，8 墩' }).click();
  await save.click();
  await expect(first).toContainText('南北 +120');
  const centers = await first.locator(':scope > *').evaluateAll((cells) =>
    cells.map((cell) => {
      const rect = cell.getBoundingClientRect();
      return rect.top + rect.height / 2;
    }),
  );
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  await expect(button(phone, '更正')).toHaveCount(0);
  await fits(phone);
  const east = cards.find((c) => c.table?.room === 'open' && !c.table.ns)!;
  await goto(east);
  await expect(scores.getByRole('button')).toHaveCount(1);
  await expect(scores.locator('.jungle-result').last().locator('svg')).toHaveCount(0);
  await scores.getByText('牌 2').click();
  await expect(save).toHaveCount(0);
  await first.click();
  await expect(detail).toBeVisible();
  await expect(button(phone, '更正')).toHaveCount(0);
  await button(phone, '關閉').click();
  await goto(open);
  await pass(2);
  await goto(closed);
  await expect(phone.getByText(/先洗牌 2 副/)).toBeVisible();
  await pass(1);
  await pass(2);
  await first.click();
  await expect(detail.locator('thead th')).toHaveText(['', '開室南北', '閉室南北']);
  const row = (name: string) => detail.locator('tr').filter({ hasText: name }).locator('td');
  await expect(row('合約')).toHaveText([/1NT.*北.*\+1/, /PASS/]);
  await expect(row('原始分')).toHaveText(['+120', '0']);
  await expect(row('淨差')).toHaveText(['+120', '-120']);
  await expect(row('BAM')).toHaveText(['5', '0']);
  await fits(phone);
  await phone.keyboard.press('Escape');
  await scores.locator('.jungle-result').last().click();
  await expect(row('BAM')).toHaveText(['2', '2']);
  await button(phone, '關閉').click();
  await expect(button(page, '開放指認投票')).toBeVisible({ timeout: 12000 });
  await button(page, '開放指認投票').click();
  const vote = phone.getByLabel('同隊隊友');
  await expect(vote).toBeVisible({ timeout: 12000 });
  await expect(phone.locator('select option:not([disabled])')).toHaveCount(3);
  await vote.selectOption(closed.teammates.find((p) => p.id !== closedSpy.player.id)!.id);
  await button(phone, '送出指認').click();
  await expect(phone.getByText(/已指認/)).toBeVisible();
  await vote.selectOption(closedSpy.player.id);
  await button(phone, '更改指認').click();
  await expect(phone.getByText('已指認 ' + closedSpy.player.name)).toBeVisible();
  await expect(page.getByRole('heading', { name: '已投票 1 / 8 人' })).toBeVisible({ timeout: 12000 });
  for (const [i, voter] of openSpy.teammates.entries()) {
    await page.locator('.jungle-row').filter({ hasText: voter.name }).getByText('代登').click();
    await dialog.getByLabel('指認對象').selectOption(openSpy.player.id);
    await button(page, '確認代登').click();
    await expect(page.getByRole('heading', { name: `已投票 ${i + 2} / 8 人` })).toBeVisible();
  }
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
  await expect(button(publicPage, '間諜')).toHaveCount(0);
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
  const search = publicPage.getByRole('searchbox', { name: '搜尋姓名或隊名' });
  const rows = publicPage.locator('.jungle-players tbody tr');
  const votes = publicPage.getByRole('dialog');
  await expect(button(publicPage, '非間諜')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(6);
  await expect(publicPage.locator('.jungle')).not.toContainText(/各隊身分與投票揭曉|倍率|→/);
  await fits(publicPage);
  await search.fill(closed.player.name);
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('td').last()).toHaveText('17');
  await rows.click();
  await expect(votes).toContainText(closed.team + ' · 投票明細');
  await expect(votes).toContainText('間諜 ' + closedSpy.player.name + ' · 1 票');
  await expect(votes).toContainText('對手 BAM 7 × 85% = 6');
  await expect(votes.locator('.jungle-votes > div')).toHaveCount(4);
  for (const c of cards.filter((c) => c.team === closed.team)) {
    await expect(votes).toContainText(
      c.player.name + ' → ' + (c === closed ? closedSpy.player.name : '未投票'),
    );
  }
  await fits(publicPage);
  await button(publicPage, '關閉').click();
  await search.fill(open.team.replaceAll(' ', ''));
  await expect(rows).toHaveCount(3);
  await button(publicPage, '間諜').click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('三燈獎出局');
  await search.clear();
  await expect(publicPage.locator('.jungle-players th')).toHaveText([
    '排名',
    '選手',
    '對手 BAM',
    '得票',
    '總分',
  ]);
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('td')).toHaveText([
    '1',
    new RegExp(closedSpy.player.name),
    '7',
    '1',
    '6',
  ]);
  await fits(publicPage);
  await rows.first().getByRole('button').press('Enter');
  await expect(votes).toContainText('對手 BAM 7 × 85% = 6');
  await button(publicPage, '關閉').click();
  await rows.last().click({ position: { x: 8, y: 14 } });
  await expect(votes).toContainText('間諜 ' + openSpy.player.name + ' · 3 票 · 三燈獎出局');
  for (const voter of openSpy.teammates)
    await expect(votes).toContainText(voter.name + ' → ' + openSpy.player.name);
  await publicPage.keyboard.press('Escape');
  await expect(votes).toHaveCount(0);
  await button(publicPage, '非間諜').click();
  await expect(rows).toHaveCount(6);
  await viewer.close();
});
