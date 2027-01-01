import { expect, test, type Locator, type Page } from '@playwright/test';
import QRCode from 'qrcode';
import { addStage, loginLocalDirector } from './stage';

test.use({ actionTimeout: 20000, trace: 'off', video: 'off', screenshot: 'off' });
test.beforeEach(loginLocalDirector);
// Compiling /club in next dev can force a full reload in the other tab.
// Keep the director's in-memory print batch open, including real data polling.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).includes('/_next/hmr')) {
          this.addEventListener('message', (event) => {
            if (document.querySelector('.admin-panel')) event.stopImmediatePropagation();
          });
        }
      }
    };
  });
});

const origin = 'http://127.0.0.1:3117';
const sample = { kind: 'pairs', date: '2026-12-29', venue: '測試館', names: [] };
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const pair = '產生下一圈（瑞士配對）';
const roster = '賽程與牌局管理';
const rounds = '圈次與裝置收分';

async function shot(page: Page, file: string) {
  const directory = process.env.VALET_SEAT_SHOTS;
  if (!directory || page.viewportSize()?.width !== 390) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: directory + '/' + file + '.png',
    animations: 'disabled',
    fullPage: file === '05-print-cards-print',
  });
}

async function checkThemes(page: Page) {
  for (const theme of ['light', 'sepia', 'nord', 'dracula', 'forest']) {
    await page.evaluate((newValue) => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'valet-theme', newValue }));
    }, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
}

async function admin(page: Page, id?: string) {
  if (id) await page.goto('/?event=' + id);
  await button(page, '登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await expect(page.locator('.admin-tabs')).toBeVisible();
}

async function apply(page: Page, label: string) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/events/') && r.request().method() === 'PATCH',
    ),
    button(page, label).click(),
  ]);
  expect(response.status()).toBe(200);
}

async function pairChicago(page: Page, round: number) {
  const [dialog] = await Promise.all([
    page.waitForEvent('dialog').then(async (dialog) => {
      await dialog.accept();
      return dialog;
    }),
    apply(page, pair),
  ]);
  expect(dialog.type()).toBe('confirm');
  expect(dialog.message()).toContain(`產生第 ${round} 圈配對？`);
}

async function cards(page: Page, count: number) {
  await button(page, '位子 QR 碼').click();
  await page.getByLabel('手機可連線的網站網址').fill(origin);
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/admin/club/') && r.request().method() === 'POST',
    ),
    button(page, '產生 QR 碼').click(),
  ]);
  expect(response.status()).toBe(200);
  const issued: { number: number; path: string }[] = (await response.json()).cards;
  expect(new Set(issued.map((c) => c.path)).size).toBe(count);
  await expect(button(page, '列印')).toBeEnabled();
  const images = page.locator('.club-link-card');
  await expect(images).toHaveCount(count);
  for (const [index, card] of issued.entries()) {
    expect(card.number).toBe(index + 1);
    expect(/^\/club\?event=[^#]+#[a-f0-9]{64}$/.test(card.path)).toBe(true);
    await expect(images.nth(index)).toHaveText('位子 ' + card.number);
    // Compare every QR module with the issued URL, without logging any URL or image on failure.
    const { size, data } = QRCode.create(origin + card.path, { errorCorrectionLevel: 'M' }).modules;
    const matches = await images
      .nth(index)
      .locator('img')
      .evaluate(
        async (img: HTMLImageElement, qr) => {
          await img.decode();
          const canvas = document.createElement('canvas');
          const width = (canvas.width = canvas.height = img.naturalWidth);
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, width, width).data;
          const center = (i: number) => Math.floor((width * (i + 2.5)) / (qr.size + 4));
          return qr.data.every((black, i) => {
            const offset = width * center(Math.floor(i / qr.size)) + center(i % qr.size);
            return pixels[4 * offset] === (black ? 0 : 255);
          });
        },
        { size, data: Array.from(data) },
      );
    expect(matches).toBe(true);
  }
  return issued.map((c) => origin + c.path);
}

async function scan(page: Page, url: string) {
  if (page.url() === 'about:blank') {
    await page.route('https://**/*', (route) => route.abort());
  }
  // Do not include the private fragment in a Playwright navigation error.
  try {
    await page.goto(url);
  } catch {
    throw new Error('無法載入本機收分卡');
  }
}

async function names(page: Page, first: string, second: string) {
  await page.getByLabel('姓名 1').fill(first);
  await page.getByLabel('姓名 2').fill(second);
  await button(page, '儲存搭檔名稱').click();
}

async function fillSeat(page: Page, n: number) {
  await button(page, '位子 ' + n).click();
  await names(page, '測試甲' + n, '測試乙' + n);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: new RegExp('位子 ' + n + '.*測試甲' + n) }),
  ).toBeVisible();
}

test('Chicago seat cards support registration, printing, removal, pairing and repeat scans', async ({
  page,
  browser,
}) => {
  await using first = await browser.newPage();
  await using second = await browser.newPage();
  await page.goto('/');
  await button(page, '建立賽事').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('賽事名稱').fill('俱樂部測試');
  await button(dialog, '建立賽事').click();
  await button(page, '新增賽段').click();
  await dialog.getByLabel('橋牌模式').selectOption('chicago');
  await dialog.getByLabel('每圈副數').fill('1');
  await dialog.getByLabel('新賽段名稱').fill('芝加哥測試場');
  await dialog.getByLabel('俱樂部收分 · 位子數（選填）').fill('4');
  await dialog.getByLabel('俱樂部收分 · 位子數（選填）').blur();
  await checkThemes(page);
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await shot(page, '06-create-seat-count');
  await button(dialog, '建立賽段').click();
  await page.getByRole('link', { name: /芝加哥測試場/ }).click();
  await admin(page);
  let issued = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/admin/club/') && request.method() === 'POST') issued++;
  });
  const urls = await cards(page, 4);
  await checkThemes(page);
  await page.locator('.admin-panel').evaluate((el) => el.scrollIntoView());
  await shot(page, '04-print-cards');
  await page.emulateMedia({ media: 'print' });
  await expect(button(page, '列印')).toBeHidden();
  await expect(page.locator('.admin-tabs')).toBeHidden();
  await expect(page.locator('.club-link-card:visible img')).toHaveCount(4);
  await shot(page, '05-print-cards-print');
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => {
    window.print = () =>
      (document.body.dataset.printed = String(Number(document.body.dataset.printed ?? 0) + 1));
  });
  await button(page, '列印').click();
  const revision = await page.locator('.admin-panel').getAttribute('data-revision');
  await scan(first, urls[0]);
  await expect(first.getByText('位子 1', { exact: true })).toBeVisible();
  await expect(button(first, '儲存搭檔名稱')).toBeDisabled();
  await checkThemes(first);
  await shot(first, '01-player-register');
  await names(first, '測試甲', '測試乙');
  await expect(button(first, '更改姓名')).toBeVisible();
  await first.reload();
  await expect(button(first, '更改姓名')).toBeVisible();
  await shot(first, '02-player-registered');
  await button(first, '更改姓名').click();
  await expect(first.getByLabel('姓名 1')).toHaveValue('測試甲');
  await names(first, '測試壹', '測試乙');
  await expect(button(first, '更改姓名')).toBeVisible();
  await scan(second, urls[3]);
  await expect(second.getByText('位子 4', { exact: true })).toBeVisible();
  await names(second, '測試庚', '測試辛');
  await expect(button(second, '更改姓名')).toBeVisible();
  // Polling after a registration must keep this print batch in memory.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.admin-panel')).not.toHaveAttribute('data-revision', revision!);
  await expect(page.locator('.club-link-card img')).toHaveCount(4);
  await button(page, '列印').click();
  await expect(page.locator('body')).toHaveAttribute('data-printed', '2');
  expect(issued).toBe(1);
  await button(page, '參賽名單').click();
  await expect(page.getByRole('button', { name: /位子 1.*測試壹/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /位子 4.*測試庚/ })).toBeVisible();
  await checkThemes(page);
  await page.locator('.admin-panel').evaluate((el) => el.scrollIntoView());
  await shot(page, '03-director-seats');
  await button(page, rounds).click();
  await expect(button(page, pair)).toBeDisabled();
  await button(page, '參賽名單').click();
  await page.getByLabel('位子數').fill('3');
  await button(page, '儲存參賽名單').click();
  await expect(dialog).toContainText('位子 4');
  await button(dialog, '取消').click();
  await expect(page.getByRole('button', { name: /位子 4.*測試庚/ })).toBeVisible();
  await page.getByLabel('位子數').fill('3');
  await button(page, '儲存參賽名單').click();
  await apply(page, '確認移除');
  await second.reload();
  await expect(second.locator('main').getByRole('alert')).toContainText('連結已失效');
  await fillSeat(page, 2);
  await fillSeat(page, 3);
  await button(page, rounds).click();
  await pairChicago(page, 1);
  await first.reload();
  await expect(button(first, '入座完成')).toBeVisible();
  await expect(button(first, '更改姓名')).toHaveCount(0);
  await scan(second, urls[2]);
  await expect(second.getByText(/本圈輪空/)).toBeVisible();
  await expect(button(second, '更改姓名')).toHaveCount(0);
  await button(first, '入座完成').click();
  await first.locator('.club-board-list button').first().click();
  for (const seat of ['北', '東', '南', '西']) await first.getByLabel(seat + '家大牌點').fill('10');
  await first.getByRole('radio', { name: 'Pass' }).click();
  await button(first, '儲存 Pass').click();
  await expect(first.getByText('待對方確認')).toBeVisible();
  await scan(second, urls[1]);
  await button(second, '入座完成').click();
  second.once('dialog', (d) => d.accept());
  await button(second, '確認並鎖定').click();
  await expect(second.getByText('本圈已結算')).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await pairChicago(page, 2);
  await first.reload();
  await expect(first.locator('.seating-panel')).toContainText('第 2 圈');
});

test('舊裝置自動分流後只提示登錄，裁判代填後同一張位子卡可入座收分', async ({ page, browser }) => {
  const id = await addStage(page.request, origin, {
    ...sample, name: '舊版位子測試', gameMode: 'chicago', seatCount: 2,
    chicago: { boardsPerRound: 1, totalRounds: 2 },
  });
  await admin(page, id);
  const [url] = await cards(page, 2);
  await using legacy = await browser.newPage();
  await legacy.addInitScript(() => { Reflect.deleteProperty(HTMLScriptElement.prototype, 'noModule'); });
  await scan(legacy, url);
  await expect(legacy.locator('#messages .notice')).toHaveText('請用手機掃描位子卡登錄姓名，或請裁判代填');
  expect(new URL(legacy.url()).pathname).toBe('/club-legacy.html');
  await expect(legacy.locator('button, input, form, .panel')).toHaveCount(0);
  await button(page, '參賽名單').click();
  await fillSeat(page, 1);
  await fillSeat(page, 2);
  await legacy.reload();
  await expect(legacy.locator('#card')).toContainText('測試甲1 / 測試乙1');
  await expect(legacy.locator('#messages')).toBeEmpty();
  await expect(legacy.locator('button, input, form')).toHaveCount(0);
  await button(page, rounds).click();
  await pairChicago(page, 1);
  await scan(legacy, url);
  await button(legacy, '入座完成').click();
  await legacy.locator('button.board').click();
  for (const seat of ['北', '東', '南', '西']) await legacy.getByLabel(seat + '家大牌點').fill('10');
  await button(legacy, 'Pass').click();
  await button(legacy, '儲存 Pass').click();
  await expect(legacy.locator('.board')).toContainText('已收分');
});

for (const mini of [false, true]) {
  test(
    (mini ? 'Minibridge double' : 'Bridge single') +
      ' locks seat edits when the movement is applied',
    async ({ page, browser }) => {
      const count = mini ? 6 : 4;
      const id = await addStage(page.request, origin, {
        ...sample,
        name: '測試雙人場',
        ...(mini ? { gameMode: 'minibridge', rankingMode: 'double', seatCount: count } : {}),
      });
      await admin(page, id);
      if (!mini) {
        await button(page, roster).click();
        await button(page, '位子 QR 碼').click();
        await page.getByRole('dialog').getByLabel('位子數').fill(String(count));
        await page.getByRole('dialog').getByRole('button', { name: '儲存參賽名單' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      const urls = await cards(page, count);
      await using player = await browser.newPage();
      await scan(player, urls[0]);
      await names(player, '測試甲', '測試乙');
      await expect(button(player, '更改姓名')).toBeVisible();
      await button(page, roster).click();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByRole('button', { name: /位子 1.*測試甲/ })).toBeVisible();
      for (let n = 2; n < count; n++) await fillSeat(page, n);
      await expect(page.getByText('請先填寫位子 ' + count + ' 的姓名')).toBeVisible();
      await expect(button(page, '確認套用賽程編排')).toHaveCount(0);
      await fillSeat(page, count);
      await page.getByLabel('圈數', { exact: true }).fill('2');
      await page.getByLabel('每圈牌數', { exact: true }).fill('1');
      await page.getByLabel('適用的編排方式').selectOption(mini ? 'double-barometer' : 'barometer');
      await button(page, '預覽完整賽程').click();
      await player.reload();
      await button(player, '更改姓名').click();
      await apply(page, '確認套用賽程編排');
      // An already open form loses access before the director starts the round.
      await expect(player.getByText('等待裁判指定目前圈數。')).toBeVisible({ timeout: 15000 });
      await expect(button(player, '更改姓名')).toHaveCount(0);
      await button(page, '比賽資訊').click();
      await page.getByLabel('選擇搭檔').selectOption('p1');
      await page.getByLabel('搭檔姓名/名稱').fill('測試改名/測試乙');
      await apply(page, '儲存搭檔名稱');
      await button(page, rounds).click();
      await apply(page, '開始第 1 圈');
      await player.reload();
      await expect(player.locator('.seating-panel')).toContainText('測試改名');
      await button(player, '入座完成').click();
      await button(player, '輸入').click();
      if (mini) {
        await expect(player.getByLabel('迷你橋牌 合約')).toBeVisible();
        await expect(player.getByLabel('北家大牌點')).toBeVisible();
      } else {
        await player.getByRole('radio', { name: 'Pass' }).click();
        await button(player, '儲存 Pass').click();
        await expect(player.getByText('待對方確認')).toBeVisible();
      }
    },
  );
}

test('double winner uses the selected ranking and keeps seat seven when only seat eight is absent', async ({
  page,
  browser,
}) => {
  const id = await addStage(page.request, origin, { ...sample, name: '測試雙優勝' });
  await admin(page, id);
  await button(page, roster).click();
  const ranking = page.getByRole('combobox', { name: '排名方式' });
  await expect(ranking).toHaveValue('single');
  await ranking.selectOption('double');
  await button(page, '位子 QR 碼').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('位子數').fill('5');
  await expect(dialog.getByRole('alert')).toHaveText('請填 6 到 80 對');
  await expect(button(dialog, '儲存參賽名單')).toBeDisabled();
  await shot(page, '07-double-count');
  await dialog.getByLabel('位子數').fill('8');
  await button(dialog, '儲存參賽名單').click();
  await expect(dialog).toHaveCount(0);
  const urls = await cards(page, 8);
  await button(page, roster).click();
  for (let n = 1; n <= 7; n++) await fillSeat(page, n);
  await expect(page.getByText('請先填寫位子 8 的姓名')).toBeVisible();
  await page.getByLabel('位子數').fill('7');
  await apply(page, '儲存參賽名單');
  const groups = page.locator('.club-pair-links');
  await expect(groups).toHaveCount(2);
  await expect(groups.first().getByRole('button')).toHaveCount(4);
  await expect(groups.last().getByRole('button')).toHaveCount(3);
  await expect(groups.last()).toContainText('位子 7 · 測試甲7 / 測試乙7');
  await checkThemes(page);
  await page.getByRole('heading', { name: '參賽名單' }).evaluate((el) => el.scrollIntoView());
  await shot(page, '08-double-seven');
  await page.getByLabel('圈數', { exact: true }).fill('3');
  await page.getByLabel('每圈牌數', { exact: true }).fill('2');
  await page.getByLabel('適用的編排方式').selectOption('double-acbl-WEB4-3');
  await button(page, '預覽完整賽程').click();
  await apply(page, '確認套用賽程編排');
  await button(page, rounds).click();
  await apply(page, '開始第 1 圈');
  await using player = await browser.newPage();
  await scan(player, urls[6]);
  await expect(player.locator('.seating-panel')).toContainText('測試甲7');
  await scan(player, urls[3]);
  await expect(player.getByText(/本圈輪空/)).toBeVisible();
  await scan(player, urls[7]);
  await expect(player.locator('main').getByRole('alert')).toContainText('連結已失效');
});

test('A manual roster still issues a single existing scorecard without seat registration', async ({
  page,
  browser,
}) => {
  const id = await addStage(page.request, origin, {
    ...sample,
    name: '測試手打',
    gameMode: 'chicago',
  });
  await admin(page, id);
  await button(page, '參賽名單').click();
  await page.getByLabel(/搭檔名稱（一行一個/).fill('測試甲/測試乙\n測試丙/測試丁');
  await apply(page, '儲存參賽名單');
  await expect(page.locator('.admin-tabs')).not.toContainText('位子 QR 碼');
  await button(page, rounds).click();
  await button(page, '收分詳細設定').click();
  await page.getByLabel('手機可連線的網站網址').fill(origin);
  await button(page, 'P1 測試甲/測試乙').click();
  const link = page.getByLabel('專屬連結');
  await expect(link).toBeVisible();
  await using player = await browser.newPage();
  await scan(player, await link.inputValue());
  await expect(player.getByText('等待裁判指定目前圈數。')).toBeVisible();
  await expect(button(player, '更改姓名')).toHaveCount(0);
});
