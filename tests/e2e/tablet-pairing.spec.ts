import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { test, origin, addStage, disableHotReload, loginLocalDirector, removeLocalStage } from './stage';

test.use({ actionTimeout: 15000, trace: 'off', screenshot: 'off', video: 'off' });
test.beforeEach(loginLocalDirector);
test.afterEach(removeLocalStage);

async function screenshot(page: Page, name: string) {
  const directory = process.env.VALET_TABLET_SCREENS;
  if (directory) await page.screenshot({ path: directory + '/' + name + '.png', animations: 'disabled' });
}

async function entry(page: Page, legacy = false) {
  if (legacy) {
    // The detector must redirect even if the main application never starts.
    await page.addInitScript(() => { Reflect.deleteProperty(HTMLScriptElement.prototype, 'noModule'); });
  }
  await page.goto(origin + '/t', { waitUntil: 'commit' });
  if (legacy) await expect(page).toHaveURL(origin + '/t-legacy.html');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex, nofollow/);
  const image = page.locator('#tablet-qr');
  await expect(image).toBeVisible({ timeout: 30000 });
  expect((await image.boundingBox())!.width).toBeGreaterThan(350);
  const code = await page.locator('#tablet-code').innerText();
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
  await expect(page.locator('main')).not.toContainText(/平板登錄|演練|第 \d+ 桌|成績/, { useInnerText: true });
  await expect(page.locator('#tablet-review')).toBeHidden();
  return { code, image: (await image.getAttribute('src'))! };
}

// Feed the real PNG from the waiting tablet into a video track. All decoding,
// duplicate suppression, ordering and writes are the production code paths.
async function frame(phone: Page, src: string) {
  await phone.evaluate(async src => {
    const canvas = (window as Window & { camera?: HTMLCanvasElement }).camera!;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 640, 480);
    if (src) {
      const image = new Image();
      image.src = src;
      await image.decode();
      ctx.drawImage(image, 146, 66, 348, 348);
    }
  }, src);
}

async function waitForScans(phone: Page, count = 5) {
  const scans = () => phone.evaluate(() => Number(document.querySelector('video')!.dataset.scans ?? 0));
  const before = await scans();
  await expect.poll(scans, { timeout: 10000 }).toBeGreaterThanOrEqual(before + count);
}

async function setupStage(phone: Page) {
  const id = await addStage(phone.request, origin, {
    name: '平板派機演練', kind: 'teams', names: ['赤隊', '藍隊', '黃隊', '綠隊'],
    date: '2026-12-31', venue: '練習館', rounds: 2, boardsPerRound: 2,
  });
  const stage = async () => (await phone.request.get('/api/admin/events/' + id)).json();
  async function configure(command: object) {
    const response = await phone.request.post('/api/admin/club/' + id, {
      headers: { origin }, data: { ...command, revision: (await stage()).revision },
    });
    expect(response.status()).toBe(200);
    return response.json();
  }
  await configure({ action: 'enable', enabled: true, mode: 'table' });
  const link = (await configure({ action: 'issue-table', deviceKey: '["1","open"]' })).path;
  const round = await phone.request.patch('/api/events/' + id, { headers: { origin }, data: {
    action: 'round-control', phase: 'playing', round: 1, revision: (await stage()).revision,
    requestId: randomUUID(), reason: '開始第一圈',
  } });
  expect(round.status()).toBe(200);
  return { id, stage, configure, link };
}

async function waitingWithScores(page: Page, code: string) {
  await expect(page.locator('#tablet-code')).toHaveText(code, { timeout: 20000 });
  await expect(page.locator('#tablet-qr')).toBeVisible();
  await expect(page.getByRole('button', { name: '核對補登成績' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/演練|第 \d+ 桌|第 \d+ 圈|牌 \d+|Pass/);
  await expect(page.getByRole('dialog')).toBeHidden();
}

async function review(page: Page) {
  await page.getByRole('button', { name: '核對補登成績' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('第 1 桌 · 開室 · 第 1 圈 · 牌 2 · Pass');
  return dialog;
}

for (const legacy of [false, true]) {
  test(`${legacy ? 'legacy' : 'modern'} tablet reload after release returns automatically to its code`, async ({ page, browser }) => {
    const { id } = await setupStage(page);
    await using tablet = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    await tablet.route('https://**/*', route => route.abort());
    const { code } = await entry(tablet, legacy);
    const dispatch = async (action: 'assign' | 'release') => {
      const response = await page.request.post('/api/admin/club/' + id + '/tablets', {
        headers: { origin }, data: { action, key: '["1","open"]', code },
      });
      expect(response.ok()).toBe(true);
    };
    const back = tablet.getByRole('link', { name: '回到平板登錄頁' });
    const card = tablet.getByRole('button', { name: '裝置 QR' });
    if (legacy) {
      await tablet.route('**/api/tablet', route => route.abort(), { times: 1 });
      await tablet.reload();
      await expect(back).toHaveAttribute('href', '/t');
      await back.click();
      await expect(tablet.locator('#tablet-code')).toHaveText(code);
    }
    await dispatch('assign');
    await expect(card).toBeVisible({ timeout: 20000 });
    await expect(back).toHaveCount(0);
    // Keep returning the revoked assignment until the code is visible.
    const lease = new URL(tablet.url()).hash.split('.')[1];
    await tablet.route('**/api/tablet', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), assignment: { id, lease } } });
    });
    await dispatch('release');
    await tablet.reload();
    await expect(tablet.locator('#tablet-code')).toHaveText(code);
    await expect(tablet.locator('#tablet-qr')).toBeVisible();
    await expect(tablet).toHaveURL(origin + (legacy ? '/t-legacy.html' : '/t') + '#retired');
    await expect(tablet.getByRole('button', { name: '返回收分卡' })).toBeHidden();
    await tablet.unroute('**/api/tablet');

    // The card can also fail while /api/tablet still reports the same assignment.
    await dispatch('assign');
    await expect(card).toBeVisible({ timeout: 20000 });
    await tablet.route('**/api/club/' + id, route => route.fulfill({
      status: 404, json: { error: '找不到賽事' },
    }), { times: 1 });
    await tablet.reload();
    await expect(tablet.locator('main')).toContainText('找不到賽事');
    await expect(back).toHaveAttribute('href', '/t');
    await back.click();
    await expect(tablet.locator('#tablet-code')).toHaveText(code);
    await expect(tablet.locator('#tablet-qr')).toBeVisible();
    await dispatch('assign');
    await expect(card).toBeVisible({ timeout: 20000 });
  });
}

test('director can cancel or confirm release-all, then reassign modern and legacy tablets', async ({ page, browser }) => {
  const { id } = await setupStage(page);
  const viewport = { width: 1024, height: 768 };
  await using modern = await browser.newPage({ viewport });
  await using legacy = await browser.newPage({ viewport });
  for (const tablet of [modern, legacy]) await tablet.route('https://**/*', route => route.abort());
  const one = await entry(modern);
  const two = await entry(legacy, true);
  await page.goto('/?event=' + id + '&view=standings');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await button('圈次與裝置收分').click();
  const panel = page.getByRole('region', { name: '平板派機' });
  const release = panel.getByRole('button', { name: '全部退掉' });
  const first = '第 1 桌 · 開室';
  const second = '第 1 桌 · 閉室';
  async function assign(table: string, code: string) {
    await button(table).click();
    await panel.getByLabel('裝置短碼').fill(code);
    await panel.getByRole('button', { name: '指派', exact: true }).click();
    await expect(button(table)).toContainText(code);
  }
  await expect(panel).toBeVisible();
  await expect(release).toBeHidden();
  await assign(first, one.code);
  await assign(second, two.code);
  await expect(modern.locator('main')).toContainText(first, { timeout: 20000 });
  await expect(legacy.locator('#card')).toContainText(second, { timeout: 20000 });

  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/tablets')) writes.push(request.postDataJSON().action);
  });
  page.once('dialog', dialog => dialog.dismiss());
  await release.click();
  expect(writes).toEqual([]);
  await expect(button(first)).toContainText(one.code);
  await expect(button(second)).toContainText(two.code);
  page.once('dialog', dialog => dialog.accept());
  await release.click();
  await expect(release).toBeHidden();
  expect(writes).toEqual(['release-all']);
  for (const [tablet, path, code] of [[modern, '/t', one.code], [legacy, '/t-legacy.html', two.code]] as const) {
    await expect(tablet).toHaveURL(origin + path + '#retired', { timeout: 20000 });
    await expect(tablet.locator('#tablet-code')).toHaveText(code);
    await expect(tablet.locator('#tablet-qr')).toBeVisible();
  }
  await assign(first, two.code);
  await assign(second, one.code);
  await expect(modern.locator('main')).toContainText(second, { timeout: 20000 });
  await expect(legacy.locator('#card')).toContainText(first, { timeout: 20000 });
  await button('操作紀錄').click();
  await expect(page.getByText('裁判退掉全部平板')).toBeVisible();
  await expect(page.getByText('共 2 台')).toBeVisible();
});

test('a reissued single-table link still follows retirement after a reload', async ({ page, browser }) => {
  const { id, configure, link } = await setupStage(page);
  await using tablet = await browser.newPage();
  await tablet.route('https://**/*', route => route.abort());
  let probes = 0;
  tablet.on('request', request => {
    if (request.url().includes('/registration')) probes++;
  });
  try {
    await tablet.goto(origin + link);
  } catch {
    throw new Error('無法開啟本機桌次連結');
  }
  await tablet.getByRole('button', { name: /北家.*指定為輸入者/ }).click({ timeout: 30000 });
  // The score card can open before seating updates the revision that configure reads.
  const [seating] = await Promise.all([
    tablet.waitForResponse(r =>
      r.url() === origin + '/api/club/' + id && r.request().method() === 'POST' &&
      'seating' in r.request().postDataJSON(),
    ),
    tablet.getByRole('button', { name: '入座完成' }).click(),
  ]);
  expect(seating.status()).toBe(200);
  expect((await seating.json()).ok).toBe(true);
  await expect(tablet.getByRole('button', { name: '輸入牌 1' })).toBeVisible();
  const endpoint = '/api/admin/club/' + id + '/tablets';
  const [{ key, code }] = (await (await page.request.get(endpoint)).json()).tablets;
  await configure({ action: 'issue-table', deviceKey: key });
  await tablet.reload();
  await expect(tablet.locator('main').getByRole('alert')).toContainText('連結已失效');
  await expect(tablet.getByRole('link', { name: '回到平板登錄頁' })).toHaveAttribute('href', '/t');
  const released = await page.request.post(endpoint, {
    headers: { origin }, data: { action: 'release', key, code },
  });
  expect(released.ok()).toBe(true);
  await expect(tablet.getByText('已被裁判退掉')).toBeVisible({ timeout: 20000 });
  const tabletCode = tablet.locator('#tablet-code');
  await expect(tabletCode).not.toBeEmpty();
  expect(await tabletCode.innerText() === code).toBe(true);
  expect(probes).toBe(0);
});

test('fixed tablet entry, camera dispatch, takeover, old links and retired offline scores', async ({ page: phone, browser, browserName }) => {
  test.setTimeout(180000);
  await phone.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  phone.on('pageerror', e => errors.push(e.message));
  await phone.addInitScript(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    Object.assign(window, { camera: canvas });
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    setInterval(() => ctx.fillRect(0, 0, 2, 2), 100);
    const pixels = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      const video = document.querySelector('video');
      const frame = pixels.apply(this, args);
      if (video && this.canvas.width === 640 && this.canvas.height === 480) {
        video.dataset.scans = String(Number(video.dataset.scans ?? 0) + 1);
        const glare = Number(video.dataset.glare);
        if (glare > 0) {
          frame.data.fill(255);
          video.dataset.glare = String(glare - 1);
        }
      }
      return frame;
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => canvas.captureStream(10) },
    });
  });
  const { id, stage, configure, link } = await setupStage(phone);

  await disableHotReload(phone);
  const contexts = await Promise.all([1, 2, 3].map(() => browser.newContext({
    viewport: { width: 1024, height: 768 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', hasTouch: true,
  })));
  try {
    for (const context of contexts) {
      await context.route('https://**/*', route => route.abort());
      context.on('page', page => page.on('pageerror', e => errors.push(e.message)));
    }
    let a = await contexts[0].newPage();
    const b = await contexts[1].newPage();
    const legacy = await contexts[2].newPage();
    const one = await entry(a);
    await screenshot(a, '01-tablet-entry');
    await a.reload();
    await expect(a.locator('#tablet-code')).toHaveText(one.code);
    const two = await entry(b);
    const three = await entry(legacy, true);
    await screenshot(legacy, '02-legacy-entry');
    expect(new Set([one.code, two.code, three.code]).size).toBe(3);

    const button = (name: string) => phone.getByRole('button', { name, exact: true });
    await phone.goto('/?event=' + id + '&view=standings');
    await expect(phone.getByRole('region', { name: '總排名' })).toBeVisible({ timeout: 20000 });
    await button('登入身分：裁判').click({ timeout: 25000 });
    await phone.locator('.identity-menu').click();
    await button('圈次與裝置收分').click();
    const panel = phone.getByRole('region', { name: '平板派機' });
    const target = panel.locator('.tablet-target');
    const first = '第 1 桌 · 開室';
    const second = '第 1 桌 · 閉室';
    const third = '第 2 桌 · 開室';
    await expect(target).toHaveText(first);
    await button('待處理 4').click();
    await button(first + ' 成績核對').click();
    await expect(phone.getByRole('heading', { name: /成績核對/ })).toBeVisible();
    await phone.keyboard.press('Escape');
    await phone.keyboard.press('Escape');
    const states = async () => (await (await phone.request.get('/api/admin/club/' + id + '/tablets')).json()).tablets;
    expect(await states()).toEqual([]);
    await button(third).click();
    await panel.getByLabel('裝置短碼').fill(two.code);
    await panel.getByRole('button', { name: '指派', exact: true }).click();
    await expect(button(third)).toContainText(two.code);
    await button(first).click();
    await button('開始掃描').click();
    await expect(panel.locator('video')).toBeVisible();
    await frame(phone, one.image);
    await expect(target).toHaveText(second, { timeout: 15000 });
    await expect(button(first)).toContainText(one.code);
    // Leave A in the camera while manually selecting B's occupied table.
    await button(third).click();
    await waitForScans(phone);
    await expect(target).toHaveText(third + ' · 將替換 ' + two.code);
    // Five unreadable frames, then the same QR still in the camera.
    await panel.locator('video').evaluate(video => { video.dataset.glare = '5'; });
    await waitForScans(phone, 10);
    await expect(target).toHaveText(third + ' · 將替換 ' + two.code);
    expect(await states()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: '["1","open"]', code: one.code }),
      expect.objectContaining({ key: '["2","open"]', code: two.code }),
    ]));
    // Removing and then presenting A again allows a deliberate rescan.
    await frame(phone, '');
    await waitForScans(phone, 18);
    await button(first).click();
    await frame(phone, one.image);
    await expect(target).toHaveText(second);
    await panel.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await screenshot(phone, '03-director-scan');
    await frame(phone, two.image);
    await expect(target).toHaveText(third);
    await frame(phone, three.image);
    await expect(target).toHaveText('第 2 桌 · 閉室');
    await frame(phone, '');
    // WebKit's second canvas stream can stay at 0 × 0. Keep scanning blank
    // frames there, and exercise the camera restart in Chromium.
    if (browserName !== 'webkit') await button('停止掃描').click();
    // A and B may have opened their first cards mid-scan. Each new lease
    // resets lastSeen, so wait for three check-ins before using the cards.
    await expect(panel.locator('time')).toHaveCount(3, { timeout: 32000 });
    await expect(a).toHaveURL(/\/club\?event=.*#tablet\./, { timeout: 20000 });
    await expect(b).toHaveURL(/\/club\?event=.*#tablet\./, { timeout: 20000 });
    await expect(legacy).toHaveURL(/\/club-legacy\.html\?event=.*#tablet\./, { timeout: 20000 });
    await expect(legacy.locator('#card')).toContainText(third);
    await expect(b.locator('main')).toContainText(second);
    await a.getByRole('button', { name: /北家.*指定為輸入者/ }).click({ timeout: 20000 });
    await a.getByRole('button', { name: '入座完成' }).click();
    const savePass = async (board: number) => {
      await a.getByRole('button', { name: '輸入牌 ' + board, exact: true }).click();
      await a.getByRole('radio', { name: 'Pass' }).click();
      await a.getByRole('button', { name: '儲存 Pass' }).click();
    };
    await savePass(1);
    await expect.poll(async () => (await stage()).results['r1m1o:1']?.level).toBe(0);
    for (const theme of ['light', 'sepia', 'nord', 'dracula', 'forest']) {
      await phone.evaluate(t => document.documentElement.dataset.theme = t, theme);
      await expect(button('全部退掉')).toBeEnabled();
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    }
    await panel.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await screenshot(phone, '04-director-devices');

    await b.getByRole('button', { name: '裝置 QR' }).click();
    await expect(b.locator('#tablet-code')).toHaveText(two.code);
    await button(first).click();
    if (browserName !== 'webkit') await button('開始掃描').click();
    await waitForScans(phone);
    await frame(phone, (await b.locator('#tablet-qr').getAttribute('src'))!);
    await expect(button(first)).toContainText(two.code);
    await expect(button(second)).not.toContainText(two.code);
    await button('停止掃描').click();
    await expect(panel.locator('video')).toHaveCount(0);
    await expect(a.locator('#tablet-code')).toHaveText(one.code, { timeout: 20000 });
    await expect(a.getByText('已被裁判退掉')).toBeVisible();
    await screenshot(a, '05-tablet-retired');
    await expect(b.getByRole('button', { name: /更正牌 1/ })).toBeVisible({ timeout: 20000 });
    await a.goto(origin + link);
    await expect(a.locator('main').getByRole('alert')).toContainText(first + '已有其他裝置使用');
    await expect(a.getByRole('link', { name: '回到平板登錄頁' })).toHaveAttribute('href', '/t');
    await expect(a.locator('main')).not.toContainText(/演練|Pass|入座|南北|東西/);
    await screenshot(a, '06-link-occupied');
    await button('退掉' + first + ' ' + two.code).click();
    await expect(button(first)).not.toContainText(two.code);
    await a.getByRole('button', { name: '重試' }).click();
    await expect(a.getByRole('button', { name: /更正牌 1/ })).toBeVisible();
    await a.reload();
    await expect(a.getByRole('button', { name: /更正牌 1/ })).toBeVisible();
    await a.close();
    a = await contexts[0].newPage();
    await a.goto(origin + link);
    await expect(a.getByRole('button', { name: /更正牌 1/ })).toBeVisible();
    await expect(b.locator('#tablet-code')).toHaveText(two.code, { timeout: 20000 });

    await contexts[0].setOffline(true);
    await savePass(2);
    await expect(a.getByText(/1 筆待送/)).toBeVisible();
    let replays = 0;
    a.on('request', r => { if (r.method() === 'POST' && r.url().includes('/api/club/')) replays++; });
    await configure({ action: 'issue-table', deviceKey: '["1","open"]' });
    const status = a.waitForResponse(origin + '/api/tablet');
    await contexts[0].setOffline(false);
    await expect(a.locator('main')).toContainText('連結已失效', { timeout: 15000 });
    await expect(a.locator('main')).not.toContainText(/演練|Pass|重送/);
    expect((await status).ok()).toBe(true);
    await button(first).click();
    await panel.getByLabel('裝置短碼').fill(two.code);
    await panel.getByRole('button', { name: /^(換機|指派)$/ }).click();
    await expect(button(first)).toContainText(two.code);
    await waitingWithScores(a, one.code);
    await expect(a.getByText('已被裁判退掉')).toBeVisible();
    await screenshot(a, '08-retired-offline-entry');
    await a.goto(origin + '/t');
    await waitingWithScores(a, one.code);
    const dialog = await review(a);
    await screenshot(a, '07-retired-offline-review');
    await dialog.getByRole('button', { name: '關閉' }).click();
    await waitingWithScores(a, one.code);

    // Closing the review doesn't acknowledge it or block dispatch to a new table.
    await button(second).click();
    await panel.getByLabel('裝置短碼').fill(one.code);
    await panel.getByRole('button', { name: '指派', exact: true }).click();
    await expect(a.locator('main')).toContainText(second, { timeout: 15000 });
    await expect(a.locator('main')).not.toContainText(/Pass|待送/);
    await a.getByRole('button', { name: '裝置 QR' }).click();
    await waitingWithScores(a, one.code);
    await button(first).click();
    await panel.getByLabel('裝置短碼').fill(one.code);
    await panel.getByRole('button', { name: '換機' }).click();
    await expect(button(first)).toContainText(one.code);
    await expect(a.getByRole('button', { name: '輸入牌 2' })).toBeVisible({ timeout: 15000 });
    await a.reload();
    await expect(a.getByRole('button', { name: '輸入牌 2' })).toBeVisible();
    await a.getByRole('button', { name: '裝置 QR' }).click();
    await (await review(a)).getByRole('button', { name: /已核對/ }).click();
    await a.getByRole('button', { name: '返回收分卡' }).click();
    await expect(a.getByRole('button', { name: '輸入牌 2' })).toBeVisible();
    expect(replays).toBe(0);
    expect((await stage()).results['r1m1o:2']).toBeUndefined();

    await contexts[0].setOffline(true);
    await savePass(2);
    await expect(a.getByText(/1 筆待送/)).toBeVisible();
    await configure({ action: 'enable', enabled: false });
    expect(await states()).toEqual([]);
    replays = 0;
    await contexts[0].setOffline(false);
    await waitingWithScores(a, one.code);
    await expect(legacy.locator('#tablet-code')).toHaveText(three.code, { timeout: 15000 });
    await expect(legacy.locator('#tablet-qr')).toBeVisible();

    await a.reload();
    await waitingWithScores(a, one.code);
    await (await review(a)).getByRole('button', { name: /已核對/ }).click();
    await a.reload();
    await expect(a.locator('#tablet-code')).toHaveText(one.code);
    await expect(a.getByRole('button', { name: '核對補登成績' })).toBeHidden();
    expect(replays).toBe(0);
    expect((await stage()).results['r1m1o:2']).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

test('legacy tablet follows release after link rotation and keeps only a local review across reload and reassignment', async ({ page: phone, browser }) => {
  const { id, link, stage, configure } = await setupStage(phone);
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  try {
    await context.route('https://**/*', route => route.abort());
    let legacy = await context.newPage();
    const { code } = await entry(legacy, true);
    const key = '["1","open"]';
    const dispatch = async (action: 'assign' | 'release') => {
      const response = await phone.request.post('/api/admin/club/' + id + '/tablets', {
        headers: { origin }, data: { action, key, code },
      });
      expect(response.status()).toBe(200);
    };
    await legacy.goto(origin + link, { waitUntil: 'commit' });
    await legacy.getByRole('button', { name: /北家.*指定為輸入者/ }).click();
    await legacy.getByRole('button', { name: '入座完成' }).click();
    await legacy.getByRole('button', { name: '輸入牌 2' }).click();
    const lead = legacy.getByRole('button', { name: '首引黑桃' });
    const result = legacy.getByRole('button', { name: '=', exact: true });
    await expect(lead).toBeVisible();
    await expect(lead).toHaveCSS('opacity', '0.45');
    await legacy.getByRole('button', { name: '3 階' }).click();
    await legacy.getByRole('button', { name: '無將' }).click();
    await expect(lead).toBeDisabled();
    await expect(result).toBeDisabled();
    await legacy.getByRole('button', { name: '北', exact: true }).click();
    await expect(result).toBeEnabled();
    await lead.click();
    await legacy.getByRole('button', { name: 'Pass', exact: true }).click();
    await expect(lead).toBeDisabled();
    await expect(lead).toHaveAttribute('aria-pressed', 'false');
    await context.setOffline(true);
    await legacy.getByRole('button', { name: '儲存 Pass' }).click();
    await expect(legacy.locator('#messages')).toContainText('連線中斷');
    let replays = 0;
    context.on('request', r => { if (r.method() === 'POST' && r.url().includes('/api/club/')) replays++; });
    await configure({ action: 'issue-table', deviceKey: key });
    await context.setOffline(false);
    await expect(legacy.locator('#messages')).toContainText('連結已失效', { timeout: 20000 });
    await expect(legacy.getByRole('link', { name: '回到平板登錄頁' })).toHaveAttribute('href', '/t');
    await expect(legacy.locator('#card')).toBeEmpty();
    await dispatch('release');
    await waitingWithScores(legacy, code);
    await expect(legacy.getByText('已被裁判退掉')).toBeVisible();
    await screenshot(legacy, '09-legacy-offline-entry');
    await legacy.reload();
    const dialog = await review(legacy);
    await screenshot(legacy, '10-legacy-offline-review');
    const close = dialog.getByRole('button', { name: '關閉' });
    await expect(close).toHaveText('×');
    await close.click();
    await expect(dialog).toBeHidden();

    await legacy.close();
    legacy = await context.newPage();
    await legacy.goto(origin + '/t-legacy.html');
    await waitingWithScores(legacy, code);
    await dispatch('assign');
    await expect(legacy.getByRole('button', { name: '輸入牌 2' })).toBeVisible({ timeout: 15000 });
    await expect(legacy.locator('#card')).not.toContainText('Pass');
    await expect(legacy.locator('#card a, #card nav')).toHaveCount(0);
    const showQR = legacy.getByRole('button', { name: '裝置 QR' });
    const box = await showQR.boundingBox();
    expect(box!.x + box!.width / 2).toBeCloseTo(legacy.viewportSize()!.width / 2, 0);
    await showQR.click();
    await (await review(legacy)).getByRole('button', { name: /已核對/ }).click();
    await legacy.reload();
    await expect(legacy.locator('#tablet-code')).toHaveText(code);
    await expect(legacy.getByRole('button', { name: '核對補登成績' })).toBeHidden();
    expect(replays).toBe(0);
    expect((await stage()).results['r1m1o:2']).toBeUndefined();
  } finally {
    await context.close();
  }
});
