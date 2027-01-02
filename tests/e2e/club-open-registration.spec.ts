import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import QRCode from 'qrcode';
import { test, origin, addStage, loginLocalDirector, removeLocalStage } from './stage';

test.use({ actionTimeout: 20000, trace: 'off', screenshot: 'off', video: 'off' });
test.beforeEach(loginLocalDirector);
test.afterEach(removeLocalStage);

const sample = {
  kind: 'pairs',
  name: '週末雙人賽',
  date: '2027-01-02',
  venue: '測試館',
  names: [],
};
const chicago = { gameMode: 'chicago', chicago: { boardsPerRound: 1, totalRounds: 2 } };
const rounds = '圈次與裝置收分';
const schedule = '賽程與牌局管理';
const generate = '產生下一圈（瑞士配對）';
const reissue = '重新簽發公開報名 QR';
const prompt = '請用手機掃碼報名，或請裁判代辦';
const timeout = 16000;
const button = (scope: Locator | Page, name: string) =>
  scope.getByRole('button', { name, exact: true });
const field = (scope: Locator | Page, name: string) => scope.getByLabel(name, { exact: true });
const waitFor = (scope: Page, text: string) =>
  expect(scope.getByText(text, { exact: true }).first()).toBeVisible({ timeout });
const confirm = (page: Page) =>
  page.once('dialog', async (d) => {
    expect(d.type()).toBe('confirm');
    await d.accept();
  });

async function phone(browser: Browser) {
  const page = await browser.newPage({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-TW',
  });
  await page.route('https://**/*', (route) => route.abort());
  return page;
}

async function scan(page: Page, url: string) {
  expect(new URL(url).origin === origin).toBe(true);
  // Don't include credential fragments in navigation errors or traces.
  try {
    await page.goto(url);
  } catch {
    throw new Error('無法開啟本機測試連結');
  }
}

async function shot(page: Page, file: string, area?: Locator) {
  const dir = process.env.VALET_REGISTRATION_SHOTS;
  if (!dir || test.info().project.name !== (file.startsWith('03-') ? 'desktop' : 'mobile')) return;
  await page.evaluate(() => document.fonts.ready);
  const options = { path: dir + '/' + file + '.png', animations: 'disabled' as const };
  if (area) await area.screenshot(options);
  else await page.screenshot(options);
}

async function themes(page: Page) {
  const original = page.viewportSize()!;
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['light', 'sepia', 'nord', 'dracula', 'forest']) {
      await page.evaluate((newValue) => {
        window.dispatchEvent(new StorageEvent('storage', { key: 'valet-theme', newValue }));
      }, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const valid = await page.evaluate((width) => {
        const root = document.documentElement;
        const content =
          document.querySelector('dialog[open]') ??
          document.querySelector('.admin-panel') ??
          document.querySelector('main')!;
        return (
          innerWidth === width &&
          root.scrollWidth <= innerWidth &&
          content.scrollWidth <= content.clientWidth + 1 &&
          Array.from(
            content.querySelectorAll('input:not([type]),input[type=text],input[name=maxPairs]'),
          ).every((el) => !el.clientWidth || parseFloat(getComputedStyle(el).fontSize) >= 16)
        );
      }, width);
      expect(valid, theme + ' ' + width + 'px').toBe(true);
    }
  }
  await page.setViewportSize(original);
}

async function admin(page: Page, id: string) {
  await page.goto('/?event=' + id);
  await button(page, '登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await expect(page.locator('.admin-tabs')).toBeVisible();
}

async function create(page: Page, options: object = {}) {
  const id = await addStage(page.request, origin, {
    ...sample,
    clubOpenRegistrationMaxPairs: 8,
    ...options,
  });
  await admin(page, id);
  await button(page, '公開報名 QR').click();
  await expect(field(page, '公開報名連結')).toHaveCount(0);
  confirm(page);
  await button(page, reissue).click();
  return readQR(page);
}

async function readQR(page: Page) {
  await expect(button(page, '列印')).toBeEnabled({ timeout });
  const url = await field(page, '公開報名連結').inputValue();
  expect(url.startsWith(origin + '/')).toBe(true);
  expect(/^\/club\?event=[^#]+#[a-f0-9]{64}$/.test(url.slice(origin.length))).toBe(true);
  const { size, data } = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules;
  const matches = await page.getByAltText('公開報名 QR').evaluate(
    async (img: HTMLImageElement, qr) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      const width = (canvas.width = canvas.height = img.naturalWidth);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, width, width).data;
      const center = (i: number) => Math.floor(((i + 2.5) * width) / (qr.size + 4));
      return qr.data.every(
        (black, i) =>
          pixels[4 * (width * center(Math.floor(i / qr.size)) + center(i % qr.size))] ===
          (black ? 0 : 255),
      );
    },
    { size, data: Array.from(data) },
  );
  expect(matches).toBe(true);
  return url;
}

async function join(page: Page, url: string, name: string, partner?: string) {
  await scan(page, url);
  await field(page, '你的姓名').fill(name);
  await button(page, partner ? '已有同伴' : '還沒有同伴').click();
  if (partner) await field(page, '同伴姓名').fill(partner);
  await button(page, partner ? '送出報名' : '去找搭檔').click();
  await expect(button(page, partner ? '分享連結' : '不找了')).toBeVisible({ timeout });
  expect(new URL(page.url()).hash !== new URL(url).hash).toBe(true);
}

async function syncRoster(page: Page) {
  const id = new URL(page.url()).searchParams.get('event');
  const { revision } = await (await page.request.get('/api/admin/club/' + id)).json();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.admin-panel')).toHaveAttribute('data-revision', String(revision), {
    timeout,
  });
}

async function addSingle(page: Page, name: string) {
  await field(page, '選手姓名').fill(name);
  await button(page, '加入配對區').click();
  await expect(page.getByRole('checkbox', { name })).toBeEnabled({ timeout });
}

async function names(page: Page, a: string, b: string) {
  await field(page, '姓名 1').fill(a);
  await field(page, '姓名 2').fill(b);
  await button(page, '儲存搭檔名稱').click();
}

test('建立三種登錄方式，首次簽發、列印、重整與重發', async ({ page, browser }) => {
  await page.goto('/');
  await button(page, '建立賽事').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('賽事名稱').fill('週末橋牌俱樂部');
  await button(dialog, '建立賽事').click();
  await button(page, '新增賽段').click();
  const registration = dialog.getByRole('combobox', { name: '俱樂部收分 · 登錄方式' });
  await expect(registration).toHaveCount(0);
  await button(dialog, '叢林盃').click();
  await expect(registration).toHaveCount(0);
  await button(dialog, '雙人賽').click();
  await expect(registration).toHaveValue('manual');
  await expect(registration.locator('option')).toHaveText([
    '裁判輸入名單',
    '位子 QR',
    '自由報名＋配對區',
  ]);
  await expect(field(dialog, '位子數')).toHaveCount(0);
  await expect(field(dialog, '最大搭檔數')).toHaveCount(0);
  await registration.selectOption('seat');
  await field(dialog, '位子數').fill('6');
  await registration.selectOption('open');
  await expect(field(dialog, '位子數')).toHaveCount(0);
  await expect(field(dialog, '最大搭檔數')).toHaveValue('20');
  for (const mode of ['minibridge', 'chicago', 'bridge']) {
    await dialog.getByLabel('橋牌模式').selectOption(mode);
    await expect(registration).toHaveValue('open');
    await expect(field(dialog, '最大搭檔數')).toBeVisible();
  }
  await field(dialog, '新賽段名稱').fill('週六下午場');
  const limit = field(dialog, '最大搭檔數');
  for (const invalid of ['', '0', '81', '2.5']) {
    await limit.fill(invalid);
    expect(await limit.evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(false);
  }
  await limit.fill('20');
  await limit.blur();
  await themes(page);
  await dialog.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await shot(page, '01-create-stage');
  await button(dialog, '建立賽段').click();
  const first = await readQR(page);
  await themes(page);
  await page.locator('.admin-panel').evaluate((el) => el.scrollIntoView());
  await shot(page, '02-admin-open-qr');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.club-seat-cards img')).toBeVisible();
  await expect(page.locator('.admin-tabs')).toBeHidden();
  await expect(field(page, '公開報名連結')).toBeHidden();
  await shot(page, '02b-admin-print');
  await page.emulateMedia({ media: 'screen' });
  const id = new URL(first).searchParams.get('event')!;
  await admin(page, id);
  await button(page, '公開報名 QR').click();
  await expect(field(page, '公開報名連結')).toHaveCount(0);
  page.once('dialog', (d) => d.dismiss());
  await button(page, reissue).click();
  await using player = await phone(browser);
  await scan(player, first);
  await expect(field(player, '你的姓名')).toBeVisible({ timeout });
  confirm(page);
  await button(page, reissue).click();
  const fresh = await readQR(page);
  expect(fresh !== first).toBe(true);
  await player.reload();
  await expect(player.locator('main').getByRole('alert')).toContainText('連結已失效', { timeout });
  await scan(player, fresh);
  await expect(field(player, '你的姓名')).toBeVisible();
});

test('芝加哥自由報名與賽程分開儲存，匯出不含配對區資料', async ({ page }) => {
  const id = await addStage(page.request, origin, { ...sample, ...chicago });
  await admin(page, id);
  await button(page, schedule).click();
  await button(page, '自由報名＋配對區').click();
  await field(page, '最大搭檔數').fill('6');
  await button(page, '啟用自由報名').click();
  await readQR(page);
  await expect(page.locator('.admin-tabs button')).toHaveText([
    '比賽資訊', schedule, rounds, '公開報名 QR', '裁判排行榜', '裁判更正成績', '判罰調整', '操作紀錄',
  ]);
  await button(page, schedule).click();
  await field(page, '圈數').fill('3');
  await field(page, '每圈副數').fill('2');
  await addSingle(page, '配對測試甲');
  await button(page, '截止報名').click();
  await expect(button(page, '重新開放報名')).toBeEnabled();
  await expect(field(page, '圈數')).toHaveValue('3');
  await expect(field(page, '每圈副數')).toHaveValue('2');
  await button(page, '儲存賽程').click();
  await expect(button(page, '儲存賽程')).toBeEnabled();
  await admin(page, id);
  await button(page, schedule).click();
  await waitFor(page, '已配對 0 對 · 配對區 1 人 · 上限 6 對');
  await expect(button(page, '重新開放報名')).toBeEnabled();
  await expect(page.locator('.export-row button')).toHaveText([
    '成績 CSV', '賽程編排 CSV', '賽段資料匯出',
  ]);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(page, '賽段資料匯出').click(),
  ]);
  const json = new TextDecoder().decode(await readFile(await file.path()));
  expect(/配對測試甲|openRegistration|tokens|recorderName/.test(json)).toBe(false);
  expect(JSON.parse(json)).toMatchObject({ rounds: 3, boardsPerRound: 2, participants: [] });
});

test('兩支手機互選，同卡進入芝加哥收分，南北登分、東西核對', async ({ page, browser }) => {
  const url = await create(page, chicago);
  await using a = await phone(browser);
  await using b = await phone(browser);
  await using opponent = await phone(browser);
  await join(a, url, '陳小明');
  const member = a.url();
  await scan(a, url);
  const header = a.locator('main header');
  await expect(header.locator('.eyebrow')).toHaveText('找搭檔');
  await expect(header.locator('h1')).toHaveText('陳小明');
  await expect(header.locator('.club-event-name')).toHaveText(sample.name);
  await expect(header.getByRole('button')).toHaveText(['更改姓名', '不找了']);
  await expect(a).not.toHaveTitle(/配對區/);
  await expect(a.locator('main')).not.toContainText(/配對區|等待其他選手加入|想跟你搭檔|選搭檔/);
  const links = a.getByRole('navigation', { name: '收分參考工具' }).getByRole('link');
  const eventId = new URL(url).searchParams.get('event')!;
  await expect(links).toHaveText(['公開記分板↗\uFE0E', '收分操作手冊↗\uFE0E']);
  await expect(links.first()).toHaveAttribute(
    'href',
    `/?event=${encodeURIComponent(eventId)}&view=standings`,
  );
  await expect(links.last()).toHaveAttribute('href', '/manual/players.html');
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(a.url() === member).toBe(true);
  await join(b, url, '林小華');
  const roster = a.getByRole('group', { name: '選搭檔' });
  const partner = button(roster, '林小華');
  const incoming = button(b, '陳小明');
  await partner.click();
  await expect(partner).toHaveAttribute('aria-pressed', 'true');
  await expect(incoming).toHaveAccessibleDescription('已選你', { timeout });
  await expect(b.locator('.participant-picker-label')).toHaveText(['想跟你搭檔']);
  await button(page, schedule).click();
  await syncRoster(page);
  await addSingle(page, '周大成');
  await addSingle(page, '吳小芸');
  await expect(roster.getByRole('button')).toHaveText(['林小華', '周大成', '吳小芸'], { timeout });
  await expect(roster).toHaveCSS('flex-wrap', 'wrap');
  await expect(a.locator('.participant-picker-label')).toHaveText(['選搭檔']);
  await waitFor(b, '吳小芸');
  await expect(b.locator('.participant-picker-label')).toHaveText(['想跟你搭檔', '選搭檔']);
  await expect(b.getByRole('group', { name: '想跟你搭檔' }).getByRole('button')).toHaveText([
    '陳小明',
  ]);
  await expect(b.getByRole('group', { name: '選搭檔' }).getByRole('button')).toHaveText([
    '周大成',
    '吳小芸',
  ]);
  const other = button(a, '周大成');
  const primary = await partner.evaluate((el) => getComputedStyle(el).borderColor);
  await expect(partner).toHaveCSS('background-color', primary);
  await expect(incoming).toHaveCSS('border-color', primary);
  await expect(incoming).not.toHaveCSS('background-color', primary);
  await expect(other).not.toHaveCSS('border-color', primary);
  await other.click();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(partner).toHaveAttribute('aria-pressed', 'false');
  await expect(incoming).toHaveAccessibleDescription('', { timeout });
  await expect(b.locator('.participant-picker-label')).toHaveText(['選搭檔']);
  await partner.click();
  await expect(partner).toHaveAttribute('aria-pressed', 'true');
  await expect(other).toHaveAttribute('aria-pressed', 'false');
  await expect(incoming).toHaveAccessibleDescription('已選你', { timeout });
  await expect(incoming).toHaveAttribute('aria-pressed', 'false');
  await themes(a);
  await themes(b);
  await shot(a, '06-player-desk-waiting');
  await shot(b, '07-player-desk-incoming');
  await incoming.click();
  for (const p of [a, b]) {
    await expect(button(p, '分享連結')).toBeVisible({ timeout });
    await expect(p.locator('h1')).toContainText('陳小明');
    await expect(p.locator('h1')).toContainText('林小華');
    await expect(p.getByText('P1 · 尚未開始')).toBeVisible();
  }
  await shot(a, '08-player-matched-scorecard');
  await syncRoster(page);
  for (const name of ['周大成', '吳小芸']) await page.getByRole('checkbox', { name }).check();
  await button(page, '配成一對').click();
  await scan(opponent, await field(page, '專屬連結').inputValue());
  await button(page.getByRole('dialog'), '關閉').click();
  await expect(page.getByText(/已配對 2 對 · 配對區 0 人/)).toBeVisible({ timeout });
  await button(page, rounds).click();
  confirm(page);
  await button(page, generate).click();
  await expect(page.getByRole('table', { name: '本圈配對' })).toBeVisible({ timeout });
  await button(page, schedule).click();
  await waitFor(page, '已截止報名');
  await expect(button(page, '重新開放報名')).toHaveCount(0);
  // One phone seats the pair. Its partner must pick up both the seats and the result.
  for (const p of [a, opponent]) {
    await expect(button(p, '入座完成')).toBeVisible({ timeout });
    await expect(button(p, '更改姓名')).toHaveCount(0);
    await expect(button(p, '取消報名')).toHaveCount(0);
    await button(p, '入座完成').click();
  }
  await a.locator('.club-board-list button').first().click();
  for (const seat of ['北', '東', '南', '西']) await a.getByLabel(seat + '家大牌點').fill('10');
  await a.getByRole('radio', { name: 'Pass' }).click();
  await button(a, '儲存 Pass').click();
  await waitFor(a, '待對方確認');
  await expect(b.locator('.club-board-list')).toContainText('Pass', { timeout });
  await expect(button(b, '入座完成')).toHaveCount(0);
  await expect(button(opponent, '確認並鎖定')).toBeEnabled({ timeout });
  confirm(opponent);
  await button(opponent, '確認並鎖定').click();
  await waitFor(opponent, '本圈已結算');
});

test('已有同伴、同卡分享、額滿與截止仍可重掃，撤銷和重發使舊連結失效', async ({
  page,
  browser,
}) => {
  const url = await create(page, { clubOpenRegistrationMaxPairs: 1 });
  await using owner = await phone(browser);
  await using other = await phone(browser);
  await using visitor = await phone(browser);
  await owner.context().grantPermissions(['clipboard-write', 'clipboard-read'], { origin });
  await scan(owner, url);
  await field(owner, '你的姓名').fill('王大文');
  await button(owner, '還沒有同伴').click();
  await expect(button(owner, '去找搭檔')).toBeEnabled();
  await themes(owner);
  await shot(owner, '04-player-register');
  await button(owner, '已有同伴').click();
  await field(owner, '同伴姓名').fill('張小美');
  await field(owner, '同伴姓名').blur();
  await themes(owner);
  await button(owner, '送出報名').click();
  await expect(button(owner, '分享連結')).toBeVisible();
  await themes(owner);
  await shot(owner, '05-player-pair-card');
  await owner.bringToFront();
  await button(owner, '分享連結').click();
  await waitFor(owner, '已複製連結');
  const shared = await owner.evaluate(() => navigator.clipboard.readText());
  expect(shared === owner.url() && shared !== url).toBe(true);
  await scan(other, shared);
  await expect(button(other, '取消報名')).toBeVisible();
  await button(other, '更改姓名').click();
  await names(other, '王大文', '吳小芸');
  await expect(other.locator('h1')).toContainText('吳小芸');
  await scan(visitor, url);
  await waitFor(visitor, '已額滿');
  await themes(visitor);
  await shot(visitor, '09-player-full');
  await scan(owner, url);
  await expect(button(owner, '取消報名')).toBeVisible();
  expect(owner.url() === shared).toBe(true);
  await button(page, schedule).click();
  await button(page, 'P1 王大文 / 吳小芸').waitFor({ timeout });
  await button(page, '截止報名').click();
  await waitFor(visitor, '已截止報名');
  await themes(visitor);
  await shot(visitor, '09b-player-closed');
  await scan(owner, url);
  await expect(button(owner, '分享連結')).toBeVisible();
  await expect(button(owner, '取消報名')).toHaveCount(0);
  await expect(button(other, '更改姓名')).toHaveCount(0, { timeout });
  await button(page, 'P1 王大文 / 吳小芸').click();
  confirm(page);
  await button(page, '撤銷搭檔卡').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(other.locator('main').getByRole('alert')).toContainText('連結已失效', { timeout });
  await scan(visitor, shared);
  await expect(visitor.locator('main').getByRole('alert')).toContainText('連結已失效', { timeout });
  await button(page, 'P1 王大文 / 吳小芸').click();
  await button(page, '簽發搭檔卡').click();
  const renewed = await field(page, '專屬連結').inputValue();
  expect(renewed !== shared).toBe(true);
  await scan(other, renewed);
  await expect(button(other, '分享連結')).toBeVisible();
  const remembered = owner.waitForResponse(
    (r) => r.url().endsWith('/registration') && r.request().method() === 'POST' && r.ok(),
  );
  await scan(owner, renewed);
  await remembered;
  await scan(owner, url);
  await expect(button(owner, '分享連結')).toBeVisible();
  expect(owner.url() === renewed).toBe(true);
  await scan(owner, shared);
  await expect(owner.locator('main').getByRole('alert')).toContainText('連結已失效');
  await button(page.getByRole('dialog'), '關閉').click();
  await button(page, '重新開放報名').click();
  await expect(button(other, '取消報名')).toBeVisible({ timeout });
  confirm(other);
  await button(other, '取消報名').click();
  await waitFor(other, '已取消報名');
  await scan(visitor, url);
  await expect(field(visitor, '你的姓名')).toBeVisible();
});

test('報名寫入後遺失回應與 Cookie，重試或重掃都能回到原身分', async ({ page, browser }) => {
  const url = await create(page);
  for (const together of [false, true]) {
    await using player = await phone(browser);
    await scan(player, url);
    await field(player, '你的姓名').fill(together ? '測試乙' : '測試甲');
    if (together) await field(player, '同伴姓名').fill('測試丙');
    else await button(player, '還沒有同伴').click();
    await player.route('**/registration', async (route) => {
      const request = route.request();
      if (request.method() !== 'POST' || !request.postDataJSON().action.startsWith('register-'))
        return route.continue();
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await player.context().clearCookies();
      await route.abort('failed');
    });
    await button(player, together ? '送出報名' : '去找搭檔').click();
    await expect(button(player, '重試')).toBeVisible();
    if (together) {
      await player.goto('about:blank');
      await scan(player, url);
    } else await button(player, '重試').click();
    const control = button(player, together ? '分享連結' : '不找了');
    await expect(control).toBeVisible({ timeout });
    const restored = player.url();
    expect(restored !== url).toBe(true);
    expect(
      await player.evaluate(() =>
        Object.keys(localStorage).some((key) => key.startsWith('valet:club-signup:')),
      ),
    ).toBe(false);
    await scan(player, url);
    await expect(control).toBeVisible();
    expect(player.url() === restored).toBe(true);
  }
  await button(page, schedule).click();
  await syncRoster(page);
  await waitFor(page, '已配對 1 對 · 配對區 1 人 · 上限 8 對');
});

test('兩支手機同時改名會重載最新姓名，有判罰的搭檔不能自行取消', async ({ page, browser }) => {
  const url = await create(page, chicago);
  await using a = await phone(browser);
  await using b = await phone(browser);
  await join(a, url, '甲', '乙');
  await scan(b, a.url());
  // Keep B on the version it opened, as if both saves fell between polls.
  await b.route('**/registration?v=*', (route) => route.fulfill({ json: { unchanged: true } }));
  await button(b, '更改姓名').click();
  await field(b, '姓名 2').fill('乙乙');
  await button(a, '更改姓名').click();
  await names(a, '甲甲', '乙');
  await expect(a.locator('h1')).toContainText('甲甲');
  await button(b, '儲存搭檔名稱').click();
  await waitFor(b, '姓名已變更，請重新核對');
  await expect(field(b, '姓名 1')).toHaveValue('甲甲');
  await expect(field(b, '姓名 2')).toHaveValue('乙');
  await names(b, '甲甲', '乙乙');
  await expect(b.locator('h1')).toContainText('乙乙');
  const id = new URL(url).searchParams.get('event');
  const { revision } = await (await page.request.get('/api/admin/club/' + id)).json();
  const penalty = await page.request.patch('/api/events/' + id, {
    headers: { origin },
    data: {
      action: 'penalty',
      requestId: randomUUID(),
      revision,
      participantId: 'p1',
      round: 1,
      amount: 4000,
      reason: '測試調整',
    },
  });
  expect(penalty.ok()).toBe(true);
  confirm(b);
  await button(b, '取消報名').click();
  await waitFor(b, '已有裁判調整分，請洽裁判');
  await expect(button(b, '分享連結')).toBeVisible();
  await expect(b.locator('h1')).toContainText('甲甲');
});

test('裁判代加和配對、改名、截止與重開，配對區阻擋瑞士首圈', async ({ page, browser }) => {
  const url = await create(page, chicago);
  await using a = await phone(browser);
  await using b = await phone(browser);
  await using c = await phone(browser);
  await join(a, url, '陳小明');
  const longName = 'W'.repeat(56);
  await join(b, url, longName);
  await expect(button(a, longName)).toBeVisible({ timeout });
  await themes(a);
  await themes(b);
  await button(b, '更改姓名').click();
  await field(b, '你的姓名').fill('甲/乙');
  await button(b, '儲存姓名').click();
  await expect(b.locator('main').getByRole('alert')).toContainText('請填寫一個姓名');
  await field(b, '你的姓名').fill('吳小芸');
  await button(b, '儲存姓名').click();
  await expect(b.locator('header h1')).toHaveText('吳小芸');
  const partner = button(a, '吳小芸');
  await partner.click();
  await expect(button(b, '陳小明')).toHaveAccessibleDescription('已選你', { timeout });
  await button(page, schedule).click();
  // The rename can already be visible while the later pick is still syncing.
  await syncRoster(page);
  await expect(page.getByRole('checkbox', { name: '吳小芸' })).toBeEnabled({ timeout });
  await button(page, '調整上限').click();
  const limit = page.getByRole('dialog');
  await field(limit, '最大搭檔數').fill('6');
  await button(limit, '儲存上限').click();
  await expect(limit).toHaveCount(0);
  await addSingle(page, '王大文');
  await addSingle(page, '張小美');
  await button(page, '代填搭檔').click();
  await names(page, '周大成', '林小華');
  await expect(field(page, '專屬連結')).toBeVisible();
  await button(page.getByRole('dialog'), '關閉').click();
  await page.getByRole('checkbox', { name: '王大文' }).check();
  await page.getByRole('checkbox', { name: '張小美' }).check();
  await expect(button(page, '配成一對')).toBeEnabled();
  await waitFor(page, '已配對 1 對 · 配對區 4 人 · 上限 6 對');
  await themes(page);
  if (test.info().project.name === 'desktop')
    await page.setViewportSize({ width: 1440, height: 1300 });
  await shot(page, '03-admin-desk', page.locator('.admin-panel'));
  await button(page, '截止報名').click();
  for (const player of [a, b]) {
    const roster = player.locator('main').getByRole('group');
    await expect(roster.getByRole('button', { disabled: true })).toHaveCount(3, { timeout });
    await expect(player.locator('main header button')).toHaveCount(0);
    await expect(player.locator('main')).not.toContainText('已截止報名');
  }
  await scan(c, url);
  await waitFor(c, '已截止報名');
  const original = page.viewportSize()!;
  const dialog = page.getByRole('dialog');
  await page.setViewportSize({ width: 360, height: 844 });
  await button(
    page.locator('.registration-member').filter({ hasText: '陳小明' }),
    '更正姓名',
  ).click();
  await field(dialog, '選手姓名').fill('陳小文');
  await themes(page);
  await shot(page, '03b-admin-rename-360');
  await button(dialog, '儲存姓名').click();
  await expect(dialog).toHaveCount(0);
  await expect(a.locator('header h1')).toHaveText('陳小文', { timeout });
  await expect(partner).toHaveAttribute('aria-pressed', 'true');
  await expect(button(b, '陳小文')).toHaveAccessibleDescription('已選你', { timeout });
  await page.setViewportSize({ width: 320, height: 844 });
  const oldPair = button(page, 'P1 周大成 / 林小華');
  await oldPair.click();
  await themes(page);
  await shot(page, '03c-admin-remove-320');
  page.once('dialog', (d) => d.dismiss());
  await button(dialog, '移除搭檔').click();
  await expect(dialog).toBeVisible();
  confirm(page);
  await button(dialog, '移除搭檔').click();
  await expect(dialog).toHaveCount(0);
  await expect(oldPair).toHaveCount(0);
  await waitFor(page, '已配對 0 對 · 配對區 4 人 · 上限 6 對');
  await page.setViewportSize(original);
  await button(page, '配成一對').click();
  await expect(field(page, '專屬連結')).toBeVisible();
  await button(page.getByRole('dialog'), '關閉').click();
  await button(page, rounds).click();
  await expect(button(page, generate)).toBeDisabled();
  await waitFor(page, '配對區還有 2 人尚未配對，請先配對或移出');
  await button(page, schedule).click();
  await button(page, '重新開放報名').click();
  await expect(field(c, '你的姓名')).toBeVisible({ timeout });
  await expect(button(b, '陳小文')).toBeEnabled({ timeout });
  await partner.click();
  await expect(partner).toHaveAttribute('aria-pressed', 'false');
  await partner.click();
  await expect(partner).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/配對區 2 人/)).toBeVisible();
  await syncRoster(page);
  await expect(page.getByRole('checkbox', { name: '吳小芸' })).toBeEnabled();
  confirm(page);
  await button(page.locator('.registration-member').filter({ hasText: '吳小芸' }), '移出').click();
  await expect(page.getByRole('checkbox', { name: '吳小芸' })).toHaveCount(0);
  await expect(partner).toHaveCount(0, { timeout });
  await expect(a.locator('main')).not.toContainText(/對方已配對|等待其他選手加入/);
  await expect(a.locator('main').getByRole('button')).toHaveText(['更改姓名', '不找了']);
  await join(c, url, '林小華');
  c.once('dialog', async (d) => {
    expect(d.type()).toBe('confirm');
    expect(d.message()).toBe('確定不找搭檔了？報名會取消，原連結會立即失效。');
    await d.accept();
  });
  await button(c, '不找了').click();
  await waitFor(c, '已取消報名');
  await expect(page.getByRole('checkbox', { name: '陳小文' })).toBeVisible();
  await syncRoster(page);
  await addSingle(page, '周大成');
  await page.getByRole('checkbox', { name: '陳小文' }).check();
  await page.getByRole('checkbox', { name: '周大成' }).check();
  await button(page, '配成一對').click();
  await expect(button(a, '分享連結')).toBeVisible({ timeout });
  await expect(a.locator('h1')).toContainText('周大成');
});

test('迷你橋牌空賽段啟用自由報名，阻擋編排、CSV 和開圈，舊版僅提示並自動進收分', async ({
  page,
  browser,
}) => {
  const id = await addStage(page.request, origin, { ...sample, gameMode: 'minibridge' });
  await admin(page, id);
  await button(page, schedule).click();
  await button(page, '自由報名＋配對區').click();
  await button(page, '啟用自由報名').click();
  const url = await readQR(page);
  await using legacy = await phone(browser);
  await legacy.setViewportSize({ width: 768, height: 1024 });
  let posts = 0;
  legacy.on('request', (r) => {
    if (r.method() === 'POST') posts++;
  });
  const old = (url: string) => url.replace('/club?', '/club-legacy.html?');
  await scan(legacy, old(url));
  await waitFor(legacy, prompt);
  await expect(legacy.locator('button, input, form, .panel')).toHaveCount(0);
  await expect(legacy.locator('#card')).toBeEmpty();
  await shot(legacy, '10-legacy-prompt');
  await button(page, schedule).click();
  await waitFor(page, '已配對 0 對 · 配對區 0 人 · 上限 20 對');
  await using a = await phone(browser);
  await join(a, url, '陳小明');
  await legacy.goto('about:blank');
  await scan(legacy, old(a.url()));
  await waitFor(legacy, prompt);
  // The public QR must still be a prompt in a browser with a registration cookie.
  await scan(a, old(url));
  await waitFor(a, prompt);
  await expect(page.getByRole('checkbox', { name: '陳小明' })).toBeVisible({ timeout });
  await expect(page.getByLabel('適用的編排方式')).toBeDisabled();
  await expect(page.locator('option[value=movement]')).toHaveJSProperty('disabled', true);
  await expect(page.getByText(/無法匯入賽程編排，配對區還有 1 人/)).toBeVisible();
  await button(page, rounds).click();
  await expect(button(page, '開始第 1 圈')).toBeDisabled();
  await waitFor(page, '配對區還有 1 人尚未配對，請先配對或移出');
  await button(page, schedule).click();
  await addSingle(page, '林小華');
  await page.getByRole('checkbox', { name: '陳小明' }).check();
  await page.getByRole('checkbox', { name: '林小華' }).check();
  await button(page, '配成一對').click();
  await expect(legacy.locator('#card')).toContainText('陳小明 / 林小華', { timeout });
  await expect(legacy.locator('#messages')).toBeEmpty();
  await expect(a.locator('#messages')).toHaveText(prompt);
  await expect(a.locator('#card')).toBeEmpty();
  expect(posts).toBe(0);
});

test('位子 QR 同步截止，未填姓名與已登錄的手機都受限', async ({ page, browser }) => {
  const id = await addStage(page.request, origin, { ...sample, ...chicago, seatCount: 2 });
  await admin(page, id);
  await button(page, '位子 QR 碼').click();
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/admin/club/' + id),
    ),
    button(page, '產生 QR 碼').click(),
  ]);
  const cards = (await response.json()).cards;
  await using a = await phone(browser);
  await using b = await phone(browser);
  await scan(a, origin + cards[0].path);
  await names(a, '陳小明', '林小華');
  await button(a, '更改姓名').click();
  await scan(b, origin + cards[1].path);
  await expect(field(b, '姓名 1')).toBeVisible();
  await button(page, schedule).click();
  await expect(page.getByRole('button', { name: /位子 1 · 陳小明/ })).toBeVisible({ timeout });
  await button(page, '截止報名').click();
  for (const player of [a, b]) {
    await waitFor(player, '已截止報名');
    await expect(field(player, '姓名 1')).toHaveCount(0);
    await expect(button(player, '更改姓名')).toHaveCount(0);
  }
  await button(page, '重新開放報名').click();
  await expect(button(a, '更改姓名')).toBeVisible({ timeout });
  await expect(field(b, '姓名 1')).toBeVisible({ timeout });
});
