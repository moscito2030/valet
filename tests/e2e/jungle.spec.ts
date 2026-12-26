import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { addStage, loginLocalDirector } from './stage';
import { jungleNames } from '../helpers/jungle-names';
import type { PublicEvent } from '../../lib/model';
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
            '.jungle-section, .club-section, .jungle-section table, .jungle-matches table, .jungle-boards .table-scroll, .jungle-boards th, .jungle-boards td, .jungle-players th, .jungle-result, dialog',
          ),
        ).every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  ).toBe(true);
}

async function holdIdentity(phone: Page, role: string) {
  const card = phone.locator('.jungle-card');
  await expect(button(phone, '按住看身分')).toBeVisible();
  await expect(card).toHaveText('');
  await expect(card.locator('.jungle-back')).toBeVisible();
  await expect(card).toHaveCSS('user-select', 'none');
  await expect(phone.locator('header h1')).toHaveCSS('user-select', 'none');
  await expect(phone.locator('.club-section h2').first()).toHaveCSS('user-select', 'none');
  await expect(card).toHaveCSS('touch-action', 'none');
  expect(
    await card.evaluate((el) =>
      el.dispatchEvent(new Event('contextmenu', { cancelable: true, bubbles: true })),
    ),
  ).toBe(false);
  const back = await card.screenshot();
  const face = card.locator(role === '間諜' ? '.jungle-face.spy' : '.jungle-face:not(.spy)');
  const shown = async () => {
    await expect(card).toHaveAccessibleName(role);
    await expect(face).toHaveCSS('opacity', '1');
    await expect(face).toHaveCSS('transform', 'none');
    await expect(face).toHaveCSS('transition-property', 'opacity');
    await expect(face.locator('use').first()).toBeVisible();
    await expect(card).toHaveText('');
  };
  const hidden = async () => {
    await expect(card).toHaveAccessibleName('按住看身分');
    await expect(face).toHaveCSS('opacity', '0');
  };
  await card.hover();
  await phone.mouse.down();
  await shown();
  await phone.mouse.up();
  await hidden();
  await phone.mouse.down();
  await shown();
  await phone.mouse.move(0, 0);
  await shown();
  await phone.mouse.up();
  await hidden();
  await card.focus();
  for (const key of ['Space', 'Enter']) {
    await phone.keyboard.down(key);
    await shown();
    await phone.keyboard.up(key);
    await hidden();
  }
  await phone.keyboard.down('Space');
  await phone.keyboard.press('Tab');
  await hidden();
  await phone.keyboard.up('Space');
  if (await phone.evaluate(() => navigator.maxTouchPoints > 0)) {
    const cdp = await phone.context().newCDPSession(phone);
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    const x = box.x + box.width / 2;
    const touchPoints = [{ x, y: box.y + box.height / 2 }];
    for (const type of ['touchEnd', 'touchCancel'] as const) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
      await phone.waitForTimeout(650);
      await shown();
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: box.y + box.height + 48 }],
      });
      // Hold outside for longer than the fade-out before releasing the finger.
      await phone.waitForTimeout(400);
      await shown();
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [] });
      await hidden();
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
  const stageName = dialog.getByLabel('新賽段名稱');
  if (page.viewportSize()!.width === 390) {
    await expect(stageName).toHaveCSS('font-size', '16px');
    await expect(dialog.locator('[name=boardsPerRound]')).toHaveCSS('font-size', '14px');
  }
  await stageName.fill('手機測試');
  await dialog.locator('[name=spyMultiplier2]').fill('101');
  expect(await dialog.locator('form').evaluate((form) => (form as HTMLFormElement).checkValidity())).toBe(
    false,
  );
  await dialog.locator('[name=spyMultiplier2]').fill('60');
  await dialog.locator('[name=boardsPerRound]').fill('2');
  await button(page, '建立賽段').click();
  await page.getByRole('link', { name: /手機測試/ }).click();
  await expect(page.getByText('尚未分隊')).toBeVisible({ timeout: 30000 });
  const id = new URL(page.url()).searchParams.get('event')!;
  await openAdmin(page);
  const roster = page.locator('textarea[name=names]');
  await expect(roster).toHaveCSS('user-select', 'text');
  if (page.viewportSize()!.width === 390) await expect(roster).toHaveCSS('font-size', '16px');
  await roster.fill(jungleNames.slice(0, 3).join('\n'));
  const draw = button(page, '隨機分 4 人隊並暗抽間諜');
  await draw.click();
  await expect(page.getByText(/無法成隊/)).toBeVisible();
  await roster.fill(jungleNames.slice(0, 8).join('\n'));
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
  expect((await holdIdentity(phone, '探員')).equals(spyBack)).toBe(true);

  const scores = phone.locator('.jungle-scores');
  const detail = phone.getByRole('dialog');
  const first = scores.locator('.jungle-result').first();
  const save = button(phone, '儲存這副成績');
  const pass = async (n: number) => {
    await button(phone, '牌 ' + n).click();
    await phone.getByRole('radio', { name: 'Pass', exact: true }).click();
    await expect(phone.locator('.contract-lead')).toContainText('首引（免填）');
    await expect(phone.getByRole('radio', { name: '首引紅心' })).toBeDisabled();
    await save.click();
    await expect(save).toHaveCount(0);
  };
  await expect(phone.getByText(/先洗牌 1 副/)).toBeVisible();
  await expect(scores).not.toContainText(/待收分|南北登分|更正/);
  await button(phone, '牌 1').click();
  for (const name of ['1 階', '無將', '北']) await phone.getByRole('radio', { name, exact: true }).click();
  await expect(phone.locator('#club-score-editor')).toContainText('夢家 南');
  await expect(phone.locator('#club-score-editor')).not.toContainText('實得墩數');
  await phone.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  const leadSuit = phone.getByRole('radio', { name: '首引紅心' });
  const leadRank = phone.getByRole('radio', { name: '首引 10' });
  await expect(phone.locator('.contract-lead')).toContainText('首引（必填）');
  await expect(save).toBeDisabled();
  await leadSuit.click();
  await expect(save).toBeDisabled();
  await leadRank.click();
  await expect(save).toBeEnabled();
  await fits(phone);
  await save.click();
  await expect(first.locator('.contract')).toHaveText('1NT 北 =');
  await expect(first).toContainText('南北 +90');
  await first.click();
  const row = (name: string) => detail.locator('tr').filter({ hasText: name }).locator('td');
  await expect(row('原始分')).toHaveText(['+90']);
  await expect(row('首引')).toHaveText([/♥.*10/]);
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差/);
  await button(phone, '更正').click();
  await expect(phone.getByRole('radio', { name: '剛好完成，7 墩' })).toBeChecked();
  await expect(leadSuit).toBeChecked();
  await expect(leadRank).toBeChecked();
  await phone.getByRole('radio', { name: '超 1 墩，8 墩' }).click();
  await expect(save).toBeEnabled();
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
  await expect(row('首引')).toHaveText([/♥.*10/]);
  await expect(button(phone, '更正')).toHaveCount(0);
  await button(phone, '關閉').click();
  await goto(open);
  await pass(2);
  await goto(closed);
  await expect(phone.getByText(/先洗牌 2 副/)).toBeVisible();
  await pass(1);
  await pass(2);
  await first.click();
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差|1NT|120|♥/);
  await expect(detail).toContainText('PASS');
  const publicPage = await viewer.newPage();
  await publicPage.goto(origin + '/?event=' + id);
  const publicContent = publicPage.locator('.jungle');
  const match = publicContent.locator('.jungle-matches');
  await expect(match).toContainText('未公開');
  await expect(match).not.toContainText(/1NT|120|隊伍名單|累計 \d/);
  await expect(match.locator('th')).toHaveText(['桌號', '南北', '東西', '完成']);
  const rooms = match.locator('tbody tr');
  await expect(rooms.locator('td:last-child')).toHaveText(['2/2', '2/2']);
  await expect(rooms.locator('td:first-child')).toHaveText([/1.*公開/, /1.*關閉/]);
  for (const c of cards) {
    const room = rooms.nth(c.table!.room === 'open' ? 0 : 1);
    const pair = room.locator('td').nth(c.table!.ns ? 1 : 2);
    await expect(pair).toContainText(c.player.name);
    await expect(pair).toHaveClass(c.team === open.team ? /team-home/ : /team-away/);
  }
  await expect(button(publicPage, '隊伍總排名')).toHaveCount(0);
  await expect(publicPage.locator('.mobile-tabs button')).toHaveText(['對戰', '逐副', '個人揭曉']);
  const card = match.locator('article');
  await card.click({ position: { x: 32, y: (await card.boundingBox())!.height - 24 } });
  await expect(publicContent).toContainText('尚未公開');
  await expect(publicContent.locator('.team-player-results thead th')).toHaveText([
    '牌號',
    '開室',
    '閉室',
    '淨差',
    'BAM',
  ]);
  const boardRows = publicContent.locator('.team-player-results tbody tr');
  await expect(boardRows).toHaveCount(2);
  await expect(boardRows.locator('td:not(:first-child)')).toHaveText(Array(8).fill(''));
  await boardRows.first().click();
  const boardDialog = publicPage.getByRole('dialog');
  await expect(boardDialog).toHaveCount(0);
  await fits(publicPage);
  await expect(button(page, '結束本圈並公開成績')).toBeEnabled({ timeout: 15000 });
  await button(page, '開室牌 1 更正').click();
  await expect(dialog.getByRole('radio', { name: '超 1 墩，8 墩' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: '首引 10' })).toBeChecked();
  await button(page, '清除首引').click();
  await expect(button(page, '儲存這副成績')).toBeDisabled();
  await dialog.getByRole('radio', { name: '首引紅心' }).click();
  await dialog.getByRole('radio', { name: '首引 10' }).click();
  await dialog.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  await fits(page);
  await button(page, '儲存這副成績').click();
  await expect(page.locator('.jungle-boards')).toContainText('+90');
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差|1NT/);
  await button(page, '結束本圈並公開成績').click();
  await expect(page.getByRole('heading', { name: '第 1 圈 · 圈間休息' })).toBeVisible();
  await expect(publicContent).toContainText('BAM 合計', { timeout: 12000 });
  await expect(boardRows.first().locator('td')).toHaveText([
    '1',
    /1NT.*北.*=.*[+]90/,
    /PASS/,
    '+90',
    '5 / 0',
  ]);
  await expect(publicContent).not.toContainText(/首引|♥/);
  for (const c of cards) await expect(publicContent).not.toContainText(c.player.name);
  await boardRows.first().click();
  await expect(boardDialog).toContainText('牌 1 · 北家發牌 · 雙方無身價');
  for (const c of cards) await expect(boardDialog).toContainText(c.player.name);
  await expect(boardDialog.locator('thead th')).toHaveText(['', /開室/, /閉室/]);
  await expect(boardDialog.locator('tbody th')).toHaveText(['南北', '東西', '合約', '首引', '南北原始分']);
  const detailRow = (label: string) => boardDialog.locator('tr').filter({ hasText: label }).locator('td');
  await expect(detailRow('首引')).toHaveText([/♥.*10/, '—']);
  await expect(detailRow('合約')).toHaveText([/1NT.*北.*=/, /PASS/]);
  await expect(detailRow('原始分')).toHaveText(['+90', '0']);
  await expect(boardDialog).toContainText('淨差 +90');
  await expect(boardDialog).toContainText('BAM 5 / 0');
  await expect(boardDialog).not.toContainText('更正');
  await fits(publicPage);
  await publicPage.keyboard.press('Escape');
  await fits(publicPage);
  await button(publicPage, '對戰').click();
  await expect(match).toContainText('累計 7 · #1');
  await expect(match).toContainText('累計 2 · #2');
  await expect(match).toContainText('7 – 2');
  await expect(match).not.toContainText('未公開');
  await fits(publicPage);
  await expect(detail.locator('thead th')).toHaveText(['', '開室南北', '閉室南北'], {
    timeout: 12000,
  });
  await expect(row('合約')).toHaveText([/1NT.*北.*=/, /PASS/]);
  await expect(row('首引')).toHaveText([/♥.*10/, '']);
  await expect(row('原始分')).toHaveText(['+90', '0']);
  await expect(row('淨差')).toHaveText(['+90', '-90']);
  await expect(row('BAM')).toHaveText(['5', '0']);
  await fits(phone);
  await phone.keyboard.press('Escape');
  await scores.locator('.jungle-result').last().click();
  await expect(row('BAM')).toHaveText(['2', '2']);
  await button(phone, '關閉').click();
  await expect(phone.getByText(/總 BAM 2$/)).toBeVisible();
  for (const round of [2, 3]) {
    await button(page, '產生下一圈（瑞士配對）').click();
    await expect(page.getByRole('heading', { name: `第 ${round} 圈 · 收分中` })).toBeVisible();
    await expect(phone.getByRole('heading', { name: new RegExp('第 ' + round + ' 圈 ·') })).toBeVisible({
      timeout: 12000,
    });
    const roundChoice = phone.getByLabel('本桌成績圈次');
    await expect(roundChoice).toHaveValue(String(round));
    await roundChoice.selectOption('1');
    await first.click();
    await expect(row('BAM')).toHaveText(['5', '0']);
    await expect(button(phone, '更正')).toHaveCount(0);
    await button(phone, '關閉').click();
    await roundChoice.selectOption(String(round));
    const view: PublicEvent = await (await viewer.request.get('/api/events/' + id)).json();
    for (const table of view.assignments.filter((a) => a.round === round)) {
      for (const board of table.boards) {
        const { revision } = await (await page.request.get(directorUrl)).json();
        const response = await page.request.post(directorUrl, {
          headers: { origin },
          data: {
            revision,
            input: {
              type: 'score',
              result: {
                assignmentId: table.id,
                board,
                level: 0,
                strain: 'NT',
                doubled: 1,
                declarer: 'N',
                tricks: 0,
                lead: '',
              },
            },
          },
        });
        expect(response.ok()).toBe(true);
      }
    }
    const finish = button(page, round === 2 ? '結束本圈並公開成績' : '結束本圈並開放指認投票');
    await expect(finish).toBeEnabled({ timeout: 15000 });
    await expect(first).toContainText('PASS', { timeout: 12000 });
    await first.click();
    await expect(detail).not.toContainText(/BAM|淨差/);
    await finish.click();
    await expect(row('BAM')).toHaveText(['2', '2'], { timeout: 12000 });
    await button(phone, '關閉').click();
  }
  await expect(phone.getByText(/總 BAM 10$/)).toBeVisible();
  const ballot = phone.locator('.jungle-ballot');
  await expect(ballot.getByRole('button')).toHaveCount(3);
  const other = closed.teammates.find((p) => p.id !== closedSpy.player.id)!;
  const initial = button(phone, other.name);
  const changed = button(phone, closedSpy.player.name);
  await initial.click();
  await expect(initial).toHaveAttribute('aria-pressed', 'true');
  await changed.click();
  await expect(changed).toHaveAttribute('aria-pressed', 'true');
  await expect(changed.locator('svg')).toBeVisible();
  await expect(initial).toHaveAttribute('aria-pressed', 'false');
  await expect(phone.locator('main')).not.toContainText(/已指認|已投給|送出指認|更改指認/);
  await goto(closedSpy);
  await expect(ballot.getByRole('button')).toHaveCount(3);
  for (const p of closedSpy.teammates) await expect(button(phone, p.name)).toBeEnabled();
  await goto(closed);
  await expect(changed).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '已投票 1 / 8 人' })).toBeVisible({
    timeout: 12000,
  });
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
  await button(publicPage, '個人揭曉').click();
  await expect(publicContent).toContainText('已投票 4 / 8', { timeout: 12000 });
  const progress = publicContent.getByRole('progressbar', { name: '已投票' });
  await expect(progress).toHaveAttribute('aria-valuenow', '4');
  await expect(progress).toHaveAttribute('aria-valuemax', '8');
  await expect(button(publicPage, '間諜')).toHaveCount(0);
  await expect(button(publicPage, '探員')).toHaveCount(0);
  await button(publicPage, '逐副').click();
  await expect(publicPage.getByRole('columnheader', { name: '淨差' })).toBeVisible();
  await fits(publicPage);
  await button(publicPage, '對戰').click();
  await expect(match).toContainText('累計 15 · #1');
  await fits(publicPage);
  await page.reload();
  await openAdmin(page);
  await button(page, '揭曉結果').click();
  await button(page, '確認揭曉').click();
  await expect(phone.getByRole('link', { name: '個人揭曉榜' })).toBeVisible({ timeout: 12000 });
  await publicPage.goto(origin + '/?event=' + id + '&view=players');
  const search = publicPage.getByRole('searchbox', { name: '搜尋姓名、隊名或隊號' });
  const rows = publicPage.locator('.jungle-players tbody tr');
  const votes = publicPage.getByRole('dialog');
  const agentTab = button(publicPage, '探員');
  await expect(agentTab).toHaveAttribute('aria-pressed', 'true');
  const headings = publicPage.locator('.jungle-players th');
  await expect(headings).toHaveText(['名次', '隊', '姓名', '本隊', '指認', '總分']);
  await expect(search).toHaveCSS('user-select', 'text');
  await expect(search).toHaveCSS('font-size', page.viewportSize()!.width === 390 ? '16px' : '14px');
  const tabBox = (await agentTab.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  expect(Math.abs(tabBox.y + tabBox.height / 2 - searchBox.y - searchBox.height / 2)).toBeLessThan(2);
  await expect(rows).toHaveCount(6);
  await expect(rows.locator('td:nth-child(5)').filter({ hasText: '—' })).toHaveCount(2);
  await expect(publicPage.locator('.jungle')).not.toContainText(/各隊身分與投票揭曉|倍率|→/);
  await fits(publicPage);
  await search.fill(closed.player.name);
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('td')).toHaveText([
    '4',
    closed.player.team.slice(1),
    closed.player.name,
    '10',
    '+15',
    '25',
  ]);
  await rows.click();
  await expect(votes).toContainText(closed.team + ' · 投票明細');
  await expect(votes).toContainText('間諜 ' + closedSpy.player.name + ' · 1 票');
  await expect(votes).toContainText('本隊 BAM 10 + 指認獎金 15 = 25');
  await expect(votes.locator('.jungle-votes > div')).toHaveCount(4);
  for (const c of cards.filter((c) => c.team === closed.team)) {
    await expect(votes).toContainText(
      c.player.name + ' → ' + (c === closed ? closedSpy.player.name : '未投票'),
    );
  }
  await fits(publicPage);
  await button(publicPage, '關閉').click();
  await search.fill(open.player.team.toUpperCase());
  await expect(rows).toHaveCount(3);
  await search.fill(open.team.replaceAll(' ', ''));
  await expect(rows).toHaveCount(3);
  await button(publicPage, '間諜').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('td')).toHaveText([
    '—',
    openSpy.player.team.slice(1),
    openSpy.player.name,
    '10',
    '3 票',
    '0',
  ]);
  await search.clear();
  await expect(headings).toHaveText(['名次', '隊', '姓名', '對手', '得票', '總分']);
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('td')).toHaveText([
    '1',
    closedSpy.player.team.slice(1),
    closedSpy.player.name,
    '15',
    '1 票',
    '13',
  ]);
  await fits(publicPage);
  await rows.first().getByRole('button').press('Enter');
  await expect(votes).toContainText('對手 BAM 15 × 85% = 13');
  await expect(votes).not.toContainText('指認獎金');
  await button(publicPage, '關閉').click();
  await rows.last().click({ position: { x: 8, y: 14 } });
  await expect(votes).toContainText('間諜 ' + openSpy.player.name + ' · 3 票 · 三燈獎出局');
  await expect(votes).toContainText('對手 BAM 10 × 0% = 0');
  for (const voter of openSpy.teammates)
    await expect(votes).toContainText(voter.name + ' → ' + openSpy.player.name);
  await publicPage.keyboard.press('Escape');
  await expect(votes).toHaveCount(0);
  await agentTab.click();
  await expect(rows).toHaveCount(6);
  await viewer.close();
});

test('match links select a single board comparison and keep the chosen round on reload', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    name: '本機多場測試' + randomUUID(),
    kind: 'teams',
    teamFormat: 'jungle',
    names: [],
    venue: '',
    date: '2026-12-26',
  });
  const url = '/api/admin/club/' + id + '/jungle';
  async function direct(input: object) {
    const { revision } = await (await page.request.get(url)).json();
    const response = await page.request.post(url, {
      headers: { origin },
      data: { revision, input },
    });
    expect(response.ok()).toBe(true);
  }
  await direct({
    type: 'draw',
    names: jungleNames.slice(0, 20),
    settings: {},
  });
  await direct({ type: 'next' });
  const view: PublicEvent = await (await page.request.get('/api/events/' + id)).json();
  for (const a of view.assignments) {
    for (const board of a.boards) {
      await direct({
        type: 'score',
        result: {
          assignmentId: a.id,
          board,
          level: 1,
          strain: 'NT',
          declarer: 'N',
          doubled: 1,
          tricks: a.boards[0] === 1 ? 7 : 8,
          lead: a.room === 'open' ? 'DA' : 'S9',
        },
      });
    }
  }
  await direct({ type: 'next' });
  await page.goto('/?event=' + id);
  const matches = page.locator('.jungle-matches button');
  await expect(matches).toHaveCount(2);
  await expect(page.locator('.jungle-matches')).toContainText('輪空');
  const picker = page.locator('.jungle .round-picker');
  await expect(picker.locator('.round-picker-trigger')).toHaveText('第 2 圈');
  await expect(picker.locator('.round-picker-trigger svg')).toHaveCount(0);
  await expect(button(page, '上一圈')).toHaveCSS('border-width', '0px');
  await expect(picker).toHaveCSS('padding-inline-start', '12px');
  await expect(picker).toHaveCSS('padding-inline-end', '12px');
  await picker.locator('.round-picker-trigger').click();
  await picker.locator('.round-picker-grid').getByRole('button', { name: '第 1 圈' }).click();
  await matches.last().click();
  const detail = page.locator('.jungle-boards');
  await expect(detail).toContainText('+120');
  await expect(detail).not.toContainText('+90');
  await page.reload();
  await expect(detail).toContainText('+120');
  await page.getByLabel('對戰場次').selectOption({ index: 0 });
  await expect(detail).toContainText('+90');
  await expect(detail).not.toContainText('+120');
  await button(page, '下一圈').click();
  await expect(picker.locator('.round-picker-trigger')).toHaveText('第 2 圈');
  await expect(picker.locator('.round-picker-trigger svg')).toHaveCount(0);
  await expect(detail).toContainText('尚未公開');
  const rows = detail.locator('tbody tr');
  await expect(rows.locator('td:first-child')).toHaveText(['1', '2', '3', '4', '5', '6', '7', '8']);
  await expect(rows.locator('td:not(:first-child)')).toHaveText(Array(32).fill(''));
  await expect(rows.getByRole('button')).toHaveCount(0);
  await fits(page);
  await button(page, '上一圈').click();
  await expect(rows.first().locator('td')).toHaveText(['1', /[+]90/, /[+]90/, '0', '2 / 2']);
  await rows.first().click();
  const board = page.getByRole('dialog');
  await expect(board).toContainText(/♦.*A/);
  await expect(board).toContainText(/♠.*9/);
  await fits(page);
  await button(page, '更正開室').click();
  await expect(page.getByRole('radio', { name: '首引方塊' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '首引 A' })).toBeChecked();
  await page.getByRole('radio', { name: '超 1 墩，8 墩' }).click();
  await button(page, '儲存這副成績').click();
  await expect(board).toHaveCount(0);
  await expect(rows.first().locator('td')).toHaveText(['1', /[+]120/, /[+]90/, '+30', '5 / 0']);
});
