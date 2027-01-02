import { readFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib';
import { clubTokenHash } from '../../lib/club-token';
import { makeBoard } from '../../lib/domain/board-factory';
import { exportPbn } from '../../lib/imports';
import type { DirectorJungleRoster } from '../../lib/read-models/jungle-registration';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import { test, origin, addStage, loginLocalDirector } from './stage';

test.use({ trace: 'off', screenshot: 'off', video: 'off', actionTimeout: 15000 });
test.beforeEach(loginLocalDirector);
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const dialog = (p: Page) => p.getByRole('dialog');
const title = '冬季測試賽';
const schedule = '賽程與牌局管理';
const rounds = '圈次與裝置收分';
const identity = '身分與指認';
const tabs = ['比賽資訊', schedule, rounds, identity, '裁判更正成績', '判罰調整', '操作紀錄'];
const draw = '隨機分 4 人隊並暗抽間諜';
const reissue = '重新簽發公開報名 QR';
const names = ['藍鵲', '白鷺', '蒼鷹', '灰雁', '雨燕', '翠鳥', '山雀', '海鷗'];
const timeout = 16000;
const roster = (p: Page) => p.locator('.registration-roster .club-pair-links button');
const confirm = (p: Page, yes = true) =>
  p.once('dialog', async (d) => {
    expect(d.type()).toBe('confirm');
    await (yes ? d.accept() : d.dismiss());
  });
const poll = (p: Page) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

async function admin(p: Page, id: string) {
  await p.goto('/?event=' + id);
  await button(p, '登入身分：裁判').click();
  await p.locator('.identity-menu').click();
  await expect(p.locator('.admin-tabs button')).toHaveText(tabs);
  await expect(p.locator('.admin-tabs .selected')).toHaveText('比賽資訊');
  await button(p, schedule).click();
  await expect(p.locator('.admin-tabs .selected')).toHaveText(schedule);
}
async function manual(p: Page, jungle?: { totalRounds: number; boardsPerRound: number }) {
  const id = await addStage(p.request, origin, {
    kind: 'teams',
    teamFormat: 'jungle',
    jungle,
    name: title,
    names: [],
    date: '2027-01-02',
    venue: '',
  });
  await admin(p, id);
  return id;
}
async function phone(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-TW',
  });
  await context.route('https://**/*', (r) => r.abort());
  return context.newPage();
}
async function scan(p: Page, url: string) {
  expect(new URL(url).origin === origin).toBe(true);
  try {
    await p.goto(url);
  } catch {
    throw new Error('無法開啟本機連結');
  }
}
async function waiting(p: Page, name: string) {
  await expect(p.getByRole('heading', { name, exact: true })).toBeVisible({ timeout });
  await expect(p.getByText('等待分隊')).toBeVisible();
  await expect(p.locator('main')).not.toContainText(/同伴|搭檔|配對|分享/);
}
async function register(p: Page, url: string, name: string) {
  await scan(p, url);
  await p.getByLabel('你的姓名').fill(name);
  await button(p, '送出報名').click();
  await waiting(p, name);
}
async function checkLayout(p: Page) {
  const original = p.viewportSize()!;
  for (const width of [320, 390, 1440]) {
    await p.setViewportSize({ width, height: 844 });
    for (const theme of ['light', 'nord', 'sepia', 'dracula', 'forest']) {
      await p.evaluate(
        (value) =>
          window.dispatchEvent(
            new StorageEvent('storage', { key: 'valet-theme', newValue: value }),
          ),
        theme,
      );
      await expect(p.locator('html')).toHaveAttribute('data-theme', theme);
      const fits = await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          Array.from(
            document.querySelectorAll(
              'dialog[open],.registration-roster,.club-page,.registration-row,.registration-qr',
            ),
          ).every((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      expect(fits, theme + ' ' + width).toBe(true);
    }
  }
  await p.setViewportSize(original);
}
async function shot(p: Page, file: string) {
  const dir = process.env.VALET_JUNGLE_SHOTS;
  if (!dir || test.info().project.name !== 'mobile') return;
  await p.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  const options = {
    path: dir + '/' + file + '.png',
    animations: 'disabled',
    fullPage: true,
  } as const;
  if (file === '04-admin-roster') {
    const height = await p
      .locator('.registration-roster')
      .evaluate((el) => Math.ceil(el.getBoundingClientRect().bottom + window.scrollY + 16));
    await p.screenshot({ ...options, clip: { x: 0, y: 0, width: 390, height } });
  } else await p.screenshot(options);
}
async function qr(p: Page) {
  await expect(button(p, '列印')).toBeEnabled({ timeout });
  const url = await p.getByLabel('公開報名連結').inputValue();
  const pixels = await p.getByAltText('公開報名 QR').evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const canvas = document.createElement('canvas');
    const size = (canvas.width = canvas.height = img.naturalWidth);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    return { size, data: Array.from(ctx.getImageData(0, 0, size, size).data) };
  });
  expect(jsQR(new Uint8ClampedArray(pixels.data), pixels.size, pixels.size)?.data === url).toBe(
    true,
  );
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(p, '複製連結').click();
  await expect(p.getByText('已複製連結')).toBeVisible();
  expect(
    await p.evaluate(async (link) => (await navigator.clipboard.readText()) === link, url),
  ).toBe(true);
  return url;
}
async function enable(p: Page) {
  confirm(p);
  await button(p, '啟用共用 QR').click();
  const url = await qr(p);
  await button(dialog(p), '關閉').click();
  return url;
}
async function rotate(p: Page) {
  await button(p, '公開報名 QR').click();
  confirm(p);
  await button(p, reissue).click();
  await expect(button(p, reissue)).toBeEnabled();
  const url = await qr(p);
  await button(dialog(p), '關閉').click();
  return url;
}
async function add(p: Page, text: string) {
  await button(p, '新增選手').click();
  await dialog(p).getByRole('textbox').fill(text);
  await button(dialog(p), '新增').click();
}
async function personal(p: Page, name: string) {
  await expect(p.locator('.jungle-card')).toHaveAccessibleName('按住看身分', { timeout });
  await expect(p.locator('h1')).toContainText(name + ' · 第 ');
  await expect(p.locator('main')).not.toContainText(/分享|配對|搭檔/);
}
async function reopen(p: Page, url: string) {
  const context = p.context();
  await p.close();
  const next = await context.newPage();
  await scan(next, url);
  return next;
}

test('共用 QR 小卡、七支手機、保留修改、分隊與重掃、只重發本人', async ({ page, browser }) => {
  test.setTimeout(180000);
  await page.goto('/');
  await button(page, '建立賽事').click();
  await dialog(page).getByLabel('賽事名稱').fill('週末測試系列');
  await button(dialog(page), '建立賽事').click();
  await button(page, '新增賽段').click();
  await button(dialog(page), '叢林盃').click();
  const entry = dialog(page).getByLabel('登錄方式');
  await expect(entry).toHaveValue('manual');
  await expect(entry.locator('option')).toHaveText(['裁判輸入名單', '共用 QR 自助登錄']);
  await entry.selectOption('open');
  await dialog(page).getByLabel('新賽段名稱').fill(title);
  await button(dialog(page), '建立賽段').click();
  const url = await qr(page);
  const id = new URL(url).searchParams.get('event')!;
  const adminUrl = '/api/admin/club/' + id + '/jungle';
  await checkLayout(page);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.club-seat-cards img')).toBeVisible();
  await expect(page.locator('.admin-tabs')).toBeHidden();
  await expect(page.getByLabel('公開報名連結')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
  await button(dialog(page), '關閉').click();

  await expect(page.locator('.admin-tabs button')).toHaveText(tabs);
  await expect(page.locator('.admin-tabs .selected')).toHaveText(schedule);
  await button(page, '操作紀錄').click();
  await expect(button(page, '公開報名 QR')).toHaveCount(0);
  await button(page, schedule).click();
  await button(page.locator('.registration-roster'), '公開報名 QR').click();
  expect((await page.getByLabel('公開報名連結').inputValue()) === url).toBe(true);
  await button(dialog(page), '關閉').click();
  await expect(button(page, '儲存名單')).toHaveCount(1);
  const phones: Page[] = [];
  const initial = ['藍鵲', '白路', '蒼鷹', '灰雁', '雨燕', '翠鳥', '候補'];
  for (const name of initial) {
    const p = await phone(browser);
    phones.push(p);
    if (phones.length === 1) {
      await scan(p, url);
      await expect(p.getByRole('heading', { name: '自由報名' })).toBeVisible();
      await expect(p.locator('main input')).toHaveCount(1);
      await expect(p.locator('main')).not.toContainText(/搭檔|同伴|配對/);
      await checkLayout(p);
      await shot(p, '01-player-register');
      await p.getByLabel('你的姓名').fill(name);
      await button(p, '送出報名').click();
      await waiting(p, name);
      await checkLayout(p);
      await shot(p, '02-player-waiting');
      await p.reload();
      await waiting(p, name);
    } else await register(p, url, name);
    if (phones.length > 1) await poll(page);
    await expect(roster(page)).toHaveText(initial.slice(0, phones.length), { timeout });
  }
  await button(page, '儲存名單').click();
  await expect(button(page, '儲存名單')).toBeEnabled();
  await admin(page, id);
  await expect(roster(page)).toHaveText(initial);
  await button(page, '公開報名 QR').click();
  await expect(page.getByLabel('公開報名連結')).toHaveCount(0);
  confirm(page, false);
  await button(page, reissue).click();
  await button(dialog(page), '關閉').click();
  await button(page, '白路').click();
  await dialog(page).getByLabel('姓名').fill('白鷺');
  await button(dialog(page), '確定').click();
  await button(page, '候補').click();
  confirm(page, false);
  await button(dialog(page), '移除選手').click();
  await expect(dialog(page)).toBeVisible();
  confirm(page);
  await button(dialog(page), '移除選手').click();
  await add(page, '海鷗');
  const removed = phones.pop()!;
  const last = await phone(browser);
  phones.push(last);
  await button(page, '判罰調整').click();
  await register(last, url, '山雀');
  // The director poll stays active away from the roster, but cannot advance its draft.
  await page.waitForResponse((r) => r.url().endsWith(adminUrl) && r.request().method() === 'GET', {
    timeout,
  });
  await button(page, schedule).click();
  await expect(roster(page)).toHaveText(names, { timeout });
  await expect(button(page, '儲存名單')).toBeDisabled();
  confirm(page);
  await button(page, '已核對變更').click();
  await button(page, '儲存名單').click();
  await expect(button(page, '放棄草稿')).toHaveCount(0);
  await poll(phones[1]);
  await waiting(phones[1], '白鷺');
  await poll(removed);
  await expect(removed.locator('main').getByRole('alert')).toContainText('失效', { timeout });
  await removed.context().close();
  await admin(page, id);
  await expect(roster(page)).toHaveText(names);
  await expect(page.locator('.registration-roster')).not.toContainText(/自助|代填/);
  const progress = page.locator('.section-collapse[aria-expanded=true]');
  if (await progress.isVisible()) await progress.click();
  await checkLayout(page);
  await shot(page, '04-admin-roster');
  await button(page, '截止報名').click();
  await expect(button(page, '重新開放報名')).toBeEnabled();
  const visitor = await phone(browser);
  await scan(visitor, url);
  await expect(visitor.getByText('已截止報名')).toBeVisible();
  phones[0] = await reopen(phones[0], url);
  await waiting(phones[0], names[0]);
  await expect(button(phones[0], '更改姓名')).toHaveCount(0);
  await button(page, '重新開放報名').click();
  await expect(button(page, '截止報名')).toBeEnabled();
  await button(page, draw).click();
  await expect(page.getByText('分隊完成')).toBeVisible({ timeout });
  await expect(button(page, '公開報名 QR')).toBeVisible();
  await expect(button(page, '個人連結')).toHaveCount(0);
  await expect(button(page, '查看身分')).toHaveCount(0);
  await button(page, identity).click();
  await button(page, '查看身分').click();
  await expect(dialog(page).locator('.jungle-row')).toHaveCount(2);
  await button(dialog(page), '關閉').click();
  await expect(button(page, '個人連結')).toHaveCount(0);
  await button(page, rounds).click();
  await expect(button(page, '公開報名 QR')).toHaveCount(0);
  await expect(button(page, '查看身分')).toHaveCount(0);
  await expect(button(page, '個人連結')).toHaveCount(1);
  await expect(button(page, '重發連結')).toHaveCount(7);
  await button(page, '操作紀錄').click();
  await button(page, rounds).click();
  await button(page, '個人連結').click();
  await expect(dialog(page).getByAltText('個人收分 QR 碼')).toBeVisible();
  await scan(visitor, await dialog(page).locator('input').inputValue());
  phones.push(visitor);
  await button(dialog(page), '關閉').click();
  const { players, spies } = await (await page.request.get(adminUrl)).json();
  for (const [index, p] of phones.entries()) {
    await personal(p, names[index]);
    const player = players.find((row: { name: string }) => row.name === names[index]);
    await expect(p.locator('h1')).toHaveText(
      names[index] + ' · 第 ' + player.team.slice(1) + ' 隊',
    );
    const card = p.locator('.jungle-card');
    await card.focus();
    await p.keyboard.down('Space');
    await expect(card).toHaveAccessibleName(spies[player.team] === player.id ? '間諜' : '探員');
    await p.keyboard.up('Space');
    await expect(card).toHaveAccessibleName('按住看身分');
    await p.reload();
    await personal(p, names[index]);
    phones[index] = await reopen(p, url);
    await personal(phones[index], names[index]);
  }
  const row = page.locator('.jungle-row').filter({ hasText: '藍鵲' });
  confirm(page);
  await button(row, '重發連結').click();
  const replacement = await phone(browser);
  await scan(replacement, await dialog(page).locator('input').inputValue());
  await personal(replacement, '藍鵲');
  const restored = await reopen(replacement, url);
  await personal(restored, '藍鵲');
  await poll(phones[0]);
  await expect(phones[0].locator('main').getByRole('alert')).toContainText('失效', { timeout });
  await scan(phones[0], url);
  await expect(phones[0].getByText('已截止報名')).toBeVisible();
  await restored.context().close();
  for (const p of phones) await p.context().close();
});

test('手打名單接續報名，遺失回應與 Cookie、舊碼失效、分隊前後找回', async ({ page, browser }) => {
  const id = await manual(page);
  const manualNames = page.locator('textarea[name=names]');
  await manualNames.fill('海鷗\n\n山雀');
  await page.getByLabel('每圈副數').fill('8');
  await button(page, '比賽資訊').click();
  const win = page.locator('.jungle-fields [name=winPoints]');
  await win.fill('9');
  await button(page, schedule).click();
  await expect(page.getByLabel('每圈副數')).toHaveValue('8');
  await expect(manualNames).toHaveValue('海鷗\n\n山雀');
  await button(page, '啟用共用 QR').click();
  await expect(page.getByText('請先儲存名單或放棄草稿')).toBeVisible();
  await button(page, '儲存名單').click();
  await expect(button(page, '放棄草稿')).toHaveCount(0);
  await button(page, '比賽資訊').click();
  await expect(win).toHaveValue('9');
  confirm(page, false);
  await button(page, '儲存計分設定').click();
  await expect(win).toHaveValue('9');
  confirm(page);
  await button(page, '儲存計分設定').click();
  await expect(button(page, '放棄草稿')).toHaveCount(0);
  await admin(page, id);
  await button(page, '比賽資訊').click();
  await expect(win).toHaveValue('9');
  await win.fill('10');
  await button(page, '放棄草稿').click();
  await expect(win).toHaveValue('9');
  await button(page, schedule).click();
  await expect(manualNames).toHaveValue('海鷗\n山雀');
  confirm(page, false);
  await button(page, '啟用共用 QR').click();
  await expect(manualNames).toHaveValue('海鷗\n山雀');
  const old = await enable(page);
  const pending = (p: Page) =>
    p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('valet:club-signup:')));
  const lost: Page[] = [];
  for (const name of ['白鷺', '藍鵲']) {
    const p = await phone(browser);
    lost.push(p);
    await scan(p, old);
    await p.getByLabel('你的姓名').fill(name);
    let sent = false;
    await p.route('**/registration', async (route) => {
      const req = route.request();
      if (sent) return route.abort();
      if (req.method() !== 'POST' || req.postDataJSON().action !== 'register-jungle')
        return route.continue();
      sent = true;
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await p.context().clearCookies();
      await route.abort();
    });
    await button(p, '送出報名').click();
    await expect(button(p, '重試')).toBeVisible();
    await expect(p.getByText('等待分隊')).toHaveCount(0);
    expect(await pending(p)).toBe(true);
  }
  await poll(page);
  await expect(roster(page)).toHaveText(['海鷗', '山雀', '白鷺', '藍鵲'], { timeout });
  const fresh = await rotate(page);
  expect(fresh !== old).toBe(true);
  for (const p of lost) {
    await p.unroute('**/registration');
    await button(p, '送出報名').click();
    await expect(p.locator('main').getByRole('alert')).toContainText('失效');
    expect(await pending(p)).toBe(true);
  }
  await scan(lost[0], fresh);
  await waiting(lost[0], '白鷺');
  expect(await pending(lost[0])).toBe(false);
  await button(page, draw).click();
  await expect(page.getByText('分隊完成')).toBeVisible();
  await personal(lost[0], '白鷺');
  const again = await reopen(lost[0], fresh);
  await personal(again, '白鷺');
  await scan(lost[1], fresh);
  await personal(lost[1], '藍鵲');
  expect(await pending(lost[1])).toBe(false);
  await again.context().close();
  await lost[1].context().close();
});

test('過期儲存與分隊、同列改名、跨分頁重試與斷線後自動進個人頁', async ({ page, browser }) => {
  const id = await manual(page);
  const url = await enable(page);
  const first = await phone(browser);
  const second = await first.context().newPage();
  for (const p of [first, second]) {
    await scan(p, url);
    await p.getByLabel('你的姓名').fill('雨燕');
  }
  await Promise.all([first, second].map((p) => button(p, '送出報名').click()));
  for (const p of [first, second]) await waiting(p, '雨燕');
  expect(first.url() === second.url()).toBe(true);
  await second.close();
  await poll(page);
  await expect(roster(page)).toHaveText(['雨燕'], { timeout });
  await button(page, '雨燕').click();
  const field = dialog(page).getByLabel('姓名');
  await field.fill('白鷺');
  await button(first, '更改姓名').click();
  await first.getByLabel('你的姓名').fill('灰雁');
  await button(first, '儲存姓名').click();
  await waiting(first, '灰雁');
  await poll(page);
  await expect(roster(page)).toHaveText(['灰雁'], { timeout });
  await expect(field).toHaveValue('白鷺');
  await button(dialog(page), '確定').click();
  await page.getByLabel('保留現值　灰雁').check();
  await button(page, '已核對變更').click();
  await expect(roster(page)).toHaveText(['灰雁']);
  await add(page, '海鷗\n山雀');
  const endpoint = '/api/admin/club/' + id + '/jungle';
  const late = await phone(browser);
  for (const [action, name] of [
    ['儲存名單', '翠鳥'],
    [draw, '候補'],
  ]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const ready = new Promise<void>((resolve) => (started = resolve));
    await page.route('**' + endpoint, async (route) => {
      if (route.request().method() === 'POST') {
        started();
        await held;
      }
      await route.continue();
    });
    await button(page, action).click();
    await ready;
    await register(late, url, name);
    const result = page.waitForResponse(
      (r) => r.url().endsWith(endpoint) && r.request().method() === 'POST',
    );
    release();
    expect((await result).status()).toBe(409);
    await page.unroute('**' + endpoint);
    if (action === '儲存名單') {
      await expect(roster(page)).toHaveText(['灰雁', '翠鳥', '海鷗', '山雀']);
      await button(page, '已核對變更').click();
      await button(page, '儲存名單').click();
      await expect(button(page, '放棄草稿')).toHaveCount(0);
      await late.context().clearCookies();
      await late.goto('about:blank');
    } else {
      await expect(roster(page)).toHaveText(['灰雁', '翠鳥', '海鷗', '山雀', '候補']);
      await expect(page.getByText('分隊完成')).toHaveCount(0);
      await expect(button(page, draw)).toBeDisabled();
    }
  }
  confirm(late, false);
  await button(late, '取消報名').click();
  await waiting(late, '候補');
  confirm(late);
  await button(late, '取消報名').click();
  await expect(late.getByText('已取消報名')).toBeVisible();
  await poll(page);
  await expect(roster(page)).toHaveCount(4, { timeout });
  await button(page, '已核對變更').click();
  await scan(late, url);
  await late.getByLabel('你的姓名').fill('遲到');
  let release!: () => void;
  const pause = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const ready = new Promise<void>((resolve) => (started = resolve));
  await late.route('**/registration', async (route) => {
    if (
      route.request().method() === 'POST' &&
      route.request().postDataJSON().action === 'register-jungle'
    ) {
      started();
      await pause;
    }
    await route.continue();
  });
  await button(late, '送出報名').click();
  await ready;
  await first.context().setOffline(true);
  await button(page, draw).click();
  await expect(page.getByText('分隊完成')).toBeVisible();
  release();
  await expect(late.getByText('已截止報名')).toBeVisible();
  await first.context().setOffline(false);
  await personal(first, '灰雁');
  await first.context().close();
  await late.context().close();
});

test('暫存失敗不送出，Cookie 回讀中斷可重試，拒收 Cookie 時保留私人連結', async ({
  page,
  browser,
}) => {
  await manual(page);
  const url = await enable(page);
  const blocked = await phone(browser);
  await blocked.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('valet:club-signup:')) throw new Error('storage unavailable');
      original.call(this, key, value);
    };
  });
  await scan(blocked, url);
  await blocked.getByLabel('你的姓名').fill('麻雀');
  await button(blocked, '送出報名').click();
  await expect(blocked.getByText('無法儲存報名資料，請重試或洽裁判')).toBeVisible();
  await blocked.context().close();

  const p = await phone(browser);
  await scan(p, url);
  await p.getByLabel('你的姓名').fill('灰雁');
  let sent = false;
  await p.route('**/registration', async (route) => {
    if (sent) return route.abort();
    if (
      route.request().method() === 'POST' &&
      route.request().postDataJSON().action === 'register-jungle'
    )
      sent = true;
    await route.continue();
  });
  await button(p, '送出報名').click();
  await expect(button(p, '重試')).toBeVisible();
  await expect(p.getByText('等待分隊')).toHaveCount(0);
  await p.unroute('**/registration');
  await button(p, '重試').click();
  await waiting(p, '灰雁');
  await p.context().close();

  const rejected = await phone(browser);
  await rejected.route('**/registration', async (route) => {
    const saved = await route.fetch();
    const headers = saved.headers();
    delete headers['set-cookie'];
    await rejected.context().clearCookies();
    await route.fulfill({ response: saved, headers });
  });
  await register(rejected, url, '白鷺');
  await expect(rejected.getByText('無法記住這支手機，請保留個人連結')).toBeVisible();
  expect(rejected.url() !== url).toBe(true);
  expect(
    await rejected.evaluate(() =>
      Object.keys(localStorage).some((k) => k.startsWith('valet:club-signup:')),
    ),
  ).toBe(true);
  await rejected.reload();
  await waiting(rejected, '白鷺');
  await poll(page);
  await expect(roster(page)).toHaveText(['灰雁', '白鷺'], { timeout });
  await rejected.context().close();
});

test('共用報名在分隊前、分隊後、投票中與揭曉後的八種下載都排除私人資料', async ({
  page,
  browser,
}) => {
  test.setTimeout(150000);
  const id = await manual(page, { totalRounds: 1, boardsPerRound: 1 });
  const endpoint = '/api/admin/club/' + id + '/jungle';
  const read = async (): Promise<DirectorJungleRoster> => (await page.request.get(endpoint)).json();
  const pbn = exportPbn({ boards: [makeBoard(1)] });
  await page.getByLabel('或貼上內容').fill(pbn);
  await button(page, '驗證並預覽').click();
  await button(page, '確認匯入').click();
  await expect(button(page, '牌型 PBN')).toBeEnabled({ timeout });

  const url = await enable(page);
  const player = await phone(browser);
  const signup = player.waitForRequest(
    (r) =>
      r.url().endsWith('/registration') &&
      r.method() === 'POST' &&
      r.postDataJSON().action === 'register-jungle',
  );
  await register(player, url, names[0]);
  const { requestId, recoveryKey } = (await signup).postDataJSON();
  const privateValues: string[] = [
    new URL(url).hash.slice(1),
    new URL(player.url()).hash.slice(1),
    requestId,
    recoveryKey,
  ];
  await player.context().close();
  await poll(page);
  await expect(roster(page)).toHaveText([names[0]], { timeout });
  await add(page, names.slice(1).join('\n'));
  await button(page, '儲存名單').click();
  await expect(button(page, '放棄草稿')).toHaveCount(0);
  const rows = (await read()).registration!.rows;
  expect(rows.length).toBe(8);
  privateValues.push(...rows.map((row) => row.id));

  const csv = new Map([
    [
      '成績 CSV',
      'round,table,room,board,assignmentId,ns,ew,status,contract,declarer,tricks,nsScore,lead,nsBam,ewBam',
    ],
    ['賽程編排 CSV', 'round,table,room,ns,ew,boards'],
    ['隊伍賽員名單 CSV', 'teamId,teamName,captain,players'],
    ['入座名單 CSV', 'assignmentId,N,E,S,W'],
    ['各圈時間區間 CSV', 'round,startAt,endAt'],
  ]);
  const files = [...csv.keys(), '牌型 PBN', '牌譜 PDF', '賽段資料匯出'];
  async function downloads(phase: string) {
    const { revision } = await read();
    await expect(page.locator('.admin-panel')).toHaveAttribute('data-revision', String(revision), {
      timeout,
    });
    await expect(page.locator('.export-row button:enabled')).toHaveCount(8, { timeout });
    const forbidden = privateValues.flatMap((v) => [v, clubTokenHash(v)]);
    for (const label of files) {
      await test.step(phase + ' ' + label, async () => {
        const [file] = await Promise.all([
          page.waitForEvent('download', { timeout }),
          button(page.locator('.export-row'), label).click(),
        ]);
        const bytes = await readFile(await file.path());
        await file.delete();
        expect(bytes.length).toBeGreaterThan(0);
        let text = bytes.toString('utf8').replace(/^\uFEFF/, '');
        if (label === '牌譜 PDF') {
          const pdf = await PDFDocument.load(bytes);
          expect(pdf.getPageCount()).toBe(1);
          // Also scan the decompressed content and the encoded strings.
          text += pdf.getTitle() ?? '';
          for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
            text +=
              obj instanceof PDFRawStream
                ? Buffer.from(decodePDFRawStream(obj).decode()).toString('utf8')
                : obj.toString();
          }
          expect(forbidden.every((value) => !text.includes(value))).toBe(true);
          text = text.replace(/<([0-9a-f]+)>/gi, (_, hex) =>
            Buffer.from(hex, 'hex').toString('utf8').replaceAll('\0', ''),
          );
        }
        // Fail with only the phase and label. Never log a file body or a credential.
        expect(
          forbidden.every((value) => !!value && !text.includes(value)),
          phase + label,
        ).toBe(true);
        expect(
          /\/club[/?]|[a-f0-9]{64}|間諜|探員|指認|投票|未存選手/i.test(text),
          phase + label,
        ).toBe(false);
        if (csv.has(label)) {
          const [header, ...records] = text.trim().split(/\r?\n/);
          expect(header === csv.get(label)).toBe(true);
          const started = phase === '投票中' || phase === '揭曉後';
          const hasRows = label === '隊伍賽員名單 CSV' ? phase !== '分隊前' : started;
          expect(records.length).toBe(label === '各圈時間區間 CSV' ? 1 : hasRows ? 2 : 0);
          expect(
            /\b(?:p\d+|spies|spy|agent|votes?|identity|links?|roles?|hashes|registration|cards)\b/i.test(
              text,
            ),
          ).toBe(false);
        }
        if (label === '牌型 PBN') expect(text === pbn).toBe(true);
        if (label === '賽段資料匯出') {
          const data = JSON.parse(text);
          expect(data.revision).toBe(revision);
          const privateKey =
            /"(?:spies|spyPlayerId|isSpy|votes?|voting|voted|cards|submitted|reveal|hashes|links|club|registration|issueVersion|[^"]*token[^"]*|[^"]*recovery[^"]*|requests?|audit|recorderName)"\s*:/i;
          expect(privateKey.test(text) || /"p\d+"/i.test(text)).toBe(false);
          expect(Object.keys(data.jungle).sort()).toEqual(
            phase === '分隊前' ? ['roster', 'settings'] : ['settings'],
          );
          if (phase === '分隊前') expect(data.jungle.roster).toEqual(names);
          else expect(data.participants.length).toBe(2);
          expect(data.boards.some((b: { published?: boolean }) => b.published)).toBe(false);
        }
      });
    }
    expect((await read()).revision).toBe(revision);
  }

  await add(page, '未存選手');
  await downloads('分隊前');
  await button(page, '放棄草稿').click();
  const drawn = page.waitForResponse(
    (r) => r.url().endsWith(endpoint) && r.request().method() === 'POST',
  );
  await button(page, draw).click();
  const { links } = await (await drawn).json();
  expect(Object.keys(links).length).toBe(7);
  privateValues.push(...Object.values<string>(links).map((path) => path.split('#')[1]));
  await expect(page.getByText('分隊完成')).toBeVisible();
  await downloads('分隊後');
  await button(page, rounds).click();
  confirm(page);
  await button(page, '產生下一圈（瑞士配對）').click();
  await expect(page.getByText('缺分', { exact: true })).toBeVisible();
  await button(page, '裁判更正成績').click();
  for (const room of ['開室', '閉室']) {
    await button(page, room + '牌 1 登分').click();
    await dialog(page).getByRole('radio', { name: 'Pass', exact: true }).click();
    await button(dialog(page), '儲存 Pass').click();
    await expect(button(page, room + '牌 1 更正')).toBeVisible({ timeout });
  }
  await button(page, identity).click();
  confirm(page);
  await button(page, '結束本圈並開放指認投票').click();
  await button(page, '代登').first().click();
  await dialog(page).getByLabel('指認對象').selectOption({ index: 1 });
  await button(dialog(page), '確認代登').click();
  await expect(page.getByText('已投票 1 / 8 人', { exact: true })).toBeVisible();
  await button(page, schedule).click();
  await downloads('投票中');
  await button(page, identity).click();
  await button(page, '揭曉結果').click();
  confirm(page);
  await button(dialog(page), '例外強制揭曉').click();
  await expect(page.getByText('已揭曉結果', { exact: true })).toBeVisible();
  await button(page, schedule).click();
  await downloads('揭曉後');
});
