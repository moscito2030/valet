import { expect, type Locator, type Page, type Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { seatNames, vulNames } from '../../lib/board-labels';
import { exportPbn } from '../../lib/imports';
import { openingLeadMismatches } from '../../lib/lead-mismatches';
import { predealContract, predealNames, predeals } from '../helpers/jungle-predeal';
import { test, origin, addStage, disableHotReload, loginLocalDirector } from './stage';
import { jungleNames } from '../helpers/jungle-names';
import type { PublicEvent } from '../../lib/model';
import type { JungleCard } from '../../lib/read-models/jungle';

test.use({ trace: 'off', video: 'off', screenshot: 'off', actionTimeout: 15000 });
test.beforeEach(loginLocalDirector);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function openAdmin(page: Page) {
  await button(page, '登入身分：裁判').click();
  await page.locator('.identity-menu').click();
}
async function answerConfirm(trigger: Locator, accept = true) {
  const [dialog] = await Promise.all([
    trigger.page().waitForEvent('dialog').then(async (dialog) => {
      await (accept ? dialog.accept() : dialog.dismiss());
      return dialog;
    }),
    trigger.click(),
  ]);
  expect(dialog.type()).toBe('confirm');
  return dialog.message();
}
async function advance(page: Page, title: string) {
  const trigger = button(page, title);
  let writes = 0;
  const record = (request: Request) => {
    if (request.method() === 'POST' && request.url().endsWith('/jungle')) writes++;
  };
  page.on('request', record);
  expect(await answerConfirm(trigger, false)).toBe(title);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toBe(0);
  expect(await answerConfirm(trigger)).toBe(title);
  await expect.poll(() => writes).toBe(1);
  page.off('request', record);
}

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        Array.from(
          document.querySelectorAll(
            '.jungle-section, .club-section, .jungle-section table, .jungle-matches table, .jungle-pair, .jungle-lineup, .jungle-boards .table-scroll, .jungle-boards th, .jungle-boards td, .jungle-players th, .jungle-players td, .jungle-name, .jungle-result, dialog',
          ),
        ).every((el) => el.scrollWidth <= el.clientWidth + 1),
    ),
  ).toBe(true);
}

async function fitsMatch(page: Page) {
  const viewport = page.viewportSize()!;
  if (viewport.width !== 390) return fits(page);
  await page.evaluate(() => document.fonts.ready);
  // The appearance menu is inaccessible while a match dialog is open.
  for (const width of [375, 390]) {
    await page.setViewportSize({ ...viewport, width });
    for (const theme of ['sepia', 'light', 'nord', 'dracula', 'forest']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await fits(page);
      const lines = await page.locator('.jungle-lineup').evaluateAll((rows) =>
        rows.map((row) => Math.round(row.clientHeight / parseFloat(getComputedStyle(row).lineHeight))),
      );
      expect(lines).toEqual([1, 1]);
    }
  }
}

async function capture(page: Page, name: string) {
  if (page.viewportSize()!.width === 390) {
    await fits(page);
    await page.screenshot({ path: test.info().outputPath(name + '.png') });
  }
}

async function cardTouches(card: Locator) {
  const page = card.page();
  const cdp = page.context().browser()?.browserType().name() === 'chromium'
    ? await page.context().newCDPSession(page)
    : undefined;
  const events = { touchStart: 'pointerdown', touchMove: 'pointermove', touchEnd: 'pointerup', touchCancel: 'pointercancel' };
  type Finger = { x: number; y: number; id: number };
  let active: Finger[] = [];
  return {
    async send(type: keyof typeof events, touchPoints: Finger[] = []) {
      if (cdp) return cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      // Playwright only supports taps across engines. Send the card's touch pointers
      // directly, including moves outside the card while it has pointer capture.
      const changed = touchPoints.length ? touchPoints.slice(-1) : active;
      for (const { x, y, id } of changed) {
        await card.dispatchEvent(events[type], {
          pointerType: 'touch', pointerId: id, isPrimary: id === 1,
          clientX: x, clientY: y, button: type === 'touchMove' ? -1 : 0, buttons: touchPoints.length ? 1 : 0,
        });
      }
      active = touchPoints;
    },
    detach: () => cdp?.detach(),
  };
}

async function deniableCard(
  phone: Page,
  visit: (card: JungleCard) => Promise<void>,
  spy: JungleCard,
  agent: JungleCard,
) {
  const card = phone.locator('.jungle-card');
  const face = card.locator('.jungle-face:not(.spy)');
  const real = card.locator('.jungle-face.spy');
  const touch = test.info().project.use.hasTouch && await cardTouches(card);
  const hold = async () => {
    await card.scrollIntoViewIfNeeded();
    if (!touch) {
      await card.hover();
      return phone.mouse.down();
    }
    const box = (await card.boundingBox())!;
    const finger = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    await touch.send('touchStart', [finger]);
    return finger;
  };
  const release = async () => {
    if (touch) await touch.send('touchEnd');
    else await phone.mouse.up();
    await expect(card).toHaveAccessibleName('按住看身分');
    await expect(face).toHaveCSS('opacity', '0');
    await expect(real).toHaveCSS('opacity', '0');
  };
  async function inspect(name: string, role?: string) {
    await expect(card).toHaveAccessibleName(role ?? '按住看身分');
    await expect(face).toHaveCSS('opacity', role === '探員' ? '1' : '0');
    await expect(real).toHaveCSS('opacity', role === '間諜' ? '1' : '0');
    await capture(phone, name);
    return {
      html: await card.evaluate((el) => el.outerHTML),
      image: await card.screenshot({ path: test.info().outputPath(name + '-crop.png') }),
    };
  }

  async function swipe(dx: number, seen: boolean) {
    const before = await card.screenshot();
    const finger = await hold();
    if (touch && finger) {
      await touch.send('touchMove', [{ ...finger, x: finger.x + dx }]);
    } else {
      const box = (await card.boundingBox())!;
      await phone.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2);
    }
    // Even a swipe paused past the hold threshold must stay completely covered.
    await phone.waitForTimeout(650);
    expect((await card.screenshot()).equals(before)).toBe(true);
    const saved =
      seen &&
      phone.waitForResponse(
        (res) => res.request().method() === 'PATCH' && res.request().postDataJSON().type === 'destroy',
      );
    await release();
    if (saved) expect(await (await saved).json()).toEqual({});
    expect((await card.screenshot()).equals(before)).toBe(true);
  }

  await visit(spy);
  // Hold the first frame at zero opacity so this does not depend on fetch latency.
  const delay = await phone.addStyleTag({
    content: '.jungle-face[data-active="true"] { transition-delay: 30s !important; }',
  });
  const writes: string[] = [];
  const record = (req: Request) => {
    if (req.method() === 'PATCH') writes.push(req.postDataJSON().type);
  };
  phone.on('request', record);
  if (touch) {
    await card.tap();
    await expect(card).toHaveAccessibleName('按住看身分');
  }
  await hold();
  await expect(real).toHaveAttribute('data-active', 'true');
  await expect(real).toHaveCSS('opacity', '0');
  await release();
  await delay.evaluate((el) => {
    el.parentNode?.removeChild(el);
  });
  await swipe(100, false);
  phone.off('request', record);
  expect(writes).toEqual([]);
  const finger = await hold();
  const original = await inspect('spy-real-card', '間諜');
  if (touch && finger) {
    await touch.send('touchStart', [finger, { ...finger, id: 2, x: finger.x + 100 }]);
    await expect(card).toHaveAccessibleName('間諜');
  }
  await release();
  await card.focus();
  await phone.keyboard.down('Shift');
  await phone.keyboard.down('Space');
  await expect(card).toHaveAccessibleName('間諜');
  await phone.keyboard.up('Space');
  await phone.keyboard.up('Shift');
  await phone.reload();
  await expect(button(phone, '按住看身分')).toBeVisible();
  await swipe(-100, true);
  const back = await inspect('spy-destroyed-back');
  await hold();
  const shown = await inspect('spy-destroyed-card', '探員');
  expect(shown.image.equals(original.image)).toBe(false);
  if (touch && finger) {
    await touch.send('touchMove', [{ ...finger, y: finger.y + 150 }]);
    await expect(card).toHaveAccessibleName('探員');
  }
  await release();
  await phone.reload();
  await expect(button(phone, '按住看身分')).toBeVisible();
  await hold();
  await expect(card).toHaveAccessibleName('探員');
  await expect(face).toHaveCSS('opacity', '1');
  await release();

  await visit(agent);
  await swipe(-100, false);
  const agentBack = await inspect('agent-back');
  await hold();
  const agentFace = await inspect('agent-card', '探員');
  await release();
  for (const [a, b] of [
    [back, agentBack],
    [shown, agentFace],
  ]) {
    expect(a.html).toBe(b.html);
    expect(a.image.equals(b.image)).toBe(true);
  }
  if (touch) await touch.detach();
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
  // WebKit reports zero maxTouchPoints even in the touch-enabled project.
  if (test.info().project.use.hasTouch) {
    const touch = await cardTouches(card);
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    const x = box.x + box.width / 2;
    const touchPoints = [{ x, y: box.y + box.height / 2, id: 1 }];
    for (const type of ['touchEnd', 'touchCancel'] as const) {
      await touch.send('touchStart', touchPoints);
      await phone.waitForTimeout(650);
      await shown();
      await touch.send('touchMove', [{ x, y: box.y + box.height + 48, id: 1 }]);
      // Hold outside for longer than the fade-out before releasing the finger.
      await phone.waitForTimeout(400);
      await shown();
      await touch.send(type);
      await hidden();
    }
    await touch.detach();
  }
  return back;
}

for (const scenario of ['delayed seen', 'one 503', 'reload during outage']) {
  test('Jungle Cup keeps a swipe after ' + scenario, async ({ page, browser }) => {
    const id = await addStage(page.request, origin, {
      name: '證件測試 ' + randomUUID(),
      kind: 'teams',
      teamFormat: 'jungle',
      names: [],
      venue: '',
      date: '2026-12-26',
    });
    const admin = '/api/admin/club/' + id + '/jungle';
    const url = '/api/club/' + id + '/jungle';
    const { revision } = await (await page.request.get(admin)).json();
    const input = { type: 'draw', names: jungleNames.slice(0, 8) };
    const draw = await page.request.post(admin, { headers: { origin }, data: { revision, input } });
    const { links } = await draw.json();
    const { spies } = await (await page.request.get(admin)).json();
    const link = links[spies.t1];
    const headers = { origin, Authorization: 'Bearer ' + link.split('#')[1] };
    const serverFace = async () => (await page.request.get(url + '?identity', { headers })).json();
    const card = page.locator('.jungle-card');
    const hold = async (role: string, phone = page, seen?: Promise<unknown>) => {
      const card = phone.locator('.jungle-card');
      await card.hover();
      await phone.mouse.down();
      await expect(card).toHaveAccessibleName(role);
      await expect(card.locator('.jungle-face[data-active="true"]')).toHaveCSS('opacity', '1');
      // CSS opacity can reach 1 before the painted-frame callback records the reveal.
      if (seen) await seen;
      await phone.mouse.up();
      await expect(card.locator('.jungle-face.spy')).toHaveCSS('opacity', '0');
    };
    await page.goto(link);
    await expect(card).toBeVisible();
    let delayed: string | undefined;
    let offline = scenario === 'reload during outage';
    if (scenario === 'delayed seen') {
      // Keep the first request unresolved even across navigation, then deliver it last.
      const seen = page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const send = window.fetch;
            window.fetch = (input, init) => {
              if (init?.method === 'PATCH' && JSON.parse(String(init.body)).type === 'seen') {
                resolve(String(init.body));
                return new Promise<Response>(() => {});
              }
              return send(input, init);
            };
          }),
      );
      await hold('間諜', page, seen);
      delayed = await seen;
    } else {
      const seen = page.waitForResponse((r) =>
        r.url().endsWith(url) && r.request().method() === 'PATCH' &&
        r.request().postDataJSON().type === 'seen' && r.ok(),
      );
      await hold('間諜', page, seen);
      let failNext = true;
      await page.context().route('**/jungle', (route) => {
        const req = route.request();
        if (req.method() === 'PATCH' && req.postDataJSON().type === 'destroy' && (failNext || offline)) {
          failNext = false;
          return route.fulfill({ status: 503, json: {} });
        }
        return route.continue();
      });
    }
    const tab = offline && (await page.context().newPage());
    if (tab) {
      await tab.route('https://**/*', (route) => route.abort());
      await tab.goto(link);
      await expect(tab.locator('.jungle-card')).toBeVisible();
    }
    // The storage event cancels any active press in the second tab. Its own
    // failed PATCH proves the tab has handled the swipe before we press again.
    const failedDestroy = (phone: Page) => phone.waitForResponse((r) =>
      r.url().endsWith(url) && r.request().method() === 'PATCH' &&
      r.request().postDataJSON().type === 'destroy' && r.status() === 503,
    );
    const failed = delayed ? [] : [failedDestroy(page)];
    if (tab) failed.push(failedDestroy(tab));
    await card.hover();
    const box = (await card.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2);
    await page.mouse.up();
    await Promise.all(failed);
    if (delayed || offline) await page.reload();
    else {
      // WebKit can omit 304s from Playwright's response events. Observe the poll in the page.
      await page.evaluate(url => new Promise<void>(resolve => {
        const send = window.fetch;
        window.fetch = async (...args) => {
          const response = await send(...args);
          if (response.url.endsWith(url) && response.status === 304) {
            window.fetch = send;
            resolve();
          }
          return response;
        };
      }), url);
    }
    if (delayed) {
      await expect.poll(serverFace).toEqual({ face: 'agent' });
      const late = await page.request.patch(url, { headers, data: JSON.parse(delayed) });
      expect(late.status()).toBe(200);
    } else if (tab) {
      await hold('探員');
      await hold('探員', tab);
      await tab.close();
      expect(await serverFace()).toEqual({ face: 'spy' });
      offline = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    }
    await expect.poll(serverFace, { timeout: 8000 }).toEqual({ face: 'agent' });
    await expect
      .poll(() => page.evaluate(() => Object.values(localStorage).includes('destroy')))
      .toBe(false);
    await page.reload();
    await hold('探員');
    const other = await browser.newPage({ baseURL: origin });
    await other.route('https://**/*', (route) => route.abort());
    await other.goto(link);
    await hold('探員', other);
    await other.close();
  });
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
  await expect(dialog.locator('[name=boardsPerRound]')).toHaveValue('6');
  await expect(dialog.locator('[name=correctAccusationBonus]')).toHaveValue('15');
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
  await button(page, '賽程與牌局管理').click();
  const roster = page.locator('textarea[name=names]');
  await expect(roster).toHaveCSS('user-select', 'text');
  if (page.viewportSize()!.width === 390) await expect(roster).toHaveCSS('font-size', '16px');
  await roster.fill(jungleNames.slice(0, 3).join('\n'));
  const draw = button(page, '隨機分 4 人隊並暗抽間諜');
  await draw.click();
  await expect(page.getByText(/無法成隊/)).toBeVisible();
  await roster.fill(predealNames.slice(-8).join('\n'));
  const directorUrl = '/api/admin/club/' + id + '/jungle';
  const issuing = page.waitForResponse(
    (res) => res.url().endsWith(directorUrl) && res.request().method() === 'POST',
  );
  await draw.click();
  const links: Record<string, string> = (await (await issuing).json()).links;
  await button(page, '圈次與裝置收分').click();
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
  const ballot = phone.locator('.jungle-ballot');
  const review = phone.locator('.jungle-boards');
  const picker = phone.locator('.round-picker');
  await expect(ballot).toHaveCount(0);
  // A fresh director visit must not recover previously issued credentials.
  await page.reload();
  await openAdmin(page);
  await button(page, '圈次與裝置收分').click();
  await expect(button(page, '重發連結')).toHaveCount(8);
  expect(await answerConfirm(button(page, '重發連結').first(), false)).toContain('舊連結將立即失效');
  await expect(dialog).toHaveCount(0);
  await advance(page, '產生下一圈（瑞士配對）');
  await expect(phone.getByText(/第 1 圈 · 開室第 1 桌/)).toBeVisible({ timeout: 12000 });
  const ownUrl = origin + '/api/club/' + id + '/jungle';
  const playerHeaders = (link: string) => ({ Authorization: 'Bearer ' + link.split('#')[1] });
  async function readPhone(link: string): Promise<JungleCard> {
    const response = await viewer.request.get(ownUrl, { headers: playerHeaders(link) });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const cards: JungleCard[] = [];
  for (const link of Object.values(links)) cards.push(await readPhone(link));
  const { spies: spyIds, revision } = await (await page.request.get(directorUrl)).json();
  const isSpy = (c: JungleCard) => spyIds[c.player.team] === c.player.id;
  const north = (room: string) =>
    cards.find((c) => c.table?.room === room && c.table.ns && !isSpy(c))!;
  const open = north('open'),
    closed = north('closed');
  const goto = async (card: JungleCard) => {
    await phone.goto(origin + links[card.player.id]);
    await expect(phone.getByRole('heading', { name: card.player.name + ' · ' + card.team })).toBeVisible();
  };
  const openSpy = cards.find((c) => c.team === open.team && isSpy(c))!;
  const closedSpy = cards.find((c) => c.team === closed.team && isSpy(c))!;
  const partner = cards.find((c) => c.player.name === openSpy.partner)!;
  await deniableCard(phone, goto, openSpy, partner);
  const headers = playerHeaders(links[openSpy.player.id]);
  expect(await (await viewer.request.get(ownUrl, { headers })).text()).not.toMatch(
    /"isSpy"|"face"|"spies"|"cards"/,
  );
  expect(await (await viewer.request.get(ownUrl + '?identity', { headers })).json()).toEqual({
    face: 'agent',
  });
  expect((await (await page.request.get(directorUrl)).json()).revision).toBe(revision);
  await expect(page.getByText('重發後舊連結失效')).toBeVisible();
  await button(page, '身分與指認').click();
  await button(page, '查看身分').click();
  await expect(dialog).toContainText(openSpy.team + ' · ' + openSpy.player.name);
  await button(page, '關閉').click();
  await button(page, '圈次與裝置收分').click();
  await goto(closedSpy);
  const spyBack = await holdIdentity(phone, '間諜');
  await goto(open);
  expect((await holdIdentity(phone, '探員')).equals(spyBack)).toBe(true);

  const scores = phone.locator('.jungle-scores');
  const detail = phone.getByRole('dialog');
  const first = scores.locator('.jungle-result').first();
  const seating = scores.locator('.jungle-seating');
  const matchup = scores.locator('.jungle-matchup');
  const unscored = scores.locator('.jungle-unscored');
  const save = phone.locator('#club-score-editor .button.primary');
  const pass = async (n: number) => {
    const target = button(phone, '牌 ' + n);
    if (test.info().project.use.hasTouch) await target.tap();
    else await target.click();
    await expect(phone.locator('#club-score-editor h2')).toContainText(`牌 ${n} ·`);
    await phone.getByRole('radio', { name: 'Pass', exact: true }).click();
    await expect(phone.locator('.contract-lead')).toContainText('首引（免填）');
    await expect(phone.getByRole('radio', { name: '首引紅心' })).toBeDisabled();
    await expect(save).toHaveText('儲存 Pass');
    await save.click();
    await expect(save).toHaveCount(0);
  };
  await expect(phone.locator('main')).not.toContainText('洗牌');
  await expect(seating).toContainText('目前累積 BAM 0');
  await expect(matchup.locator('.club-seat-label')).toHaveText(['南北 · 我方', '東西']);
  await expect(matchup.locator('.club-seat-label + strong')).toHaveText([open.table!.nsPair, open.table!.ewPair]);
  await expect(matchup.locator('div').first()).toContainText(open.team);
  await expect(matchup.locator('div').last()).toContainText(closed.team);
  await expect(scores).not.toContainText(/本桌成績|待收分|南北登分|更正/);
  await expect(unscored.locator('svg')).toHaveCount(2);
  await expect(unscored.locator('span')).toHaveText(['—', '—']);
  await expect(first).toHaveCSS('touch-action', 'manipulation');
  await expect(first).toHaveCSS('user-select', 'none');
  await expect(first.locator('strong')).toHaveCSS('font-family', /IBM Plex Sans/);
  await expect(first.locator('strong')).toHaveCSS('font-variant-numeric', 'tabular-nums');
  const colors = await unscored.evaluateAll((rows) =>
    rows.map((row) => [row, ...row.children].map((el) => getComputedStyle(el).color)),
  );
  expect(colors[0]).toEqual(colors[1]);
  expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await button(phone, '牌 1').click();
  for (const name of ['1 階', '無將', '北']) await phone.getByRole('radio', { name, exact: true }).click();
  await expect(phone.locator('#club-score-editor')).not.toContainText('夢家');
  await expect(save).toHaveText('儲存這副成績');
  await expect(save).toBeDisabled();
  await expect(phone.locator('#club-score-editor')).not.toContainText('實得墩數');
  await phone.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  const leadSuit = phone.getByRole('radio', { name: '首引紅心' });
  const leadRank = phone.getByRole('radio', { name: '首引 T' });
  await expect(leadRank).toHaveText('T');
  await expect(phone.locator('.contract-lead')).toContainText('首引（必填）');
  await expect(save).toHaveText('儲存 1NT 北 = · +90');
  await expect(save).toBeDisabled();
  await expect(phone.locator('#club-score-editor')).not.toContainText('原始分');
  await phone.getByRole('radio', { name: '東', exact: true }).click();
  await expect(save).toHaveText('儲存 1NT 東 = · −90');
  await phone.getByRole('radio', { name: '北', exact: true }).click();
  await leadSuit.click();
  await expect(save).toBeDisabled();
  await leadRank.click();
  await expect(save).toBeEnabled();
  await expect(save).toHaveText('儲存 1NT 北 = · +90');
  await fits(phone);
  await save.click();
  await expect(first.locator('.contract')).toHaveText('1NT 北 =');
  await expect(first.locator('.contract small')).toHaveCSS('font-size', phone.viewportSize()!.width > 560 ? '14px' : '12px');
  await expect(first.locator('.club-lead-separator')).toHaveText('/');
  await expect(first.getByRole('img', { name: /首引 ♥.*T/ })).toBeVisible();
  await expect(first).toContainText('+90');
  await expect(seating).toContainText('目前累積 BAM 0');
  await expect(first.locator('svg')).toHaveCount(0);
  await expect(first.locator(':scope > span:last-child')).toHaveCSS('font-family', /IBM Plex Sans/);
  await expect(unscored.locator('svg')).toHaveCount(1);
  await first.click();
  const row = (name: string) => detail.locator('tr').filter({ hasText: name }).locator('td');
  await expect(row('原始分')).toHaveText(['+90']);
  await expect(row('首引')).toHaveText([/♥.*T$/]);
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差/);
  await button(phone, '更正').click();
  await expect(phone.getByRole('radio', { name: '剛好完成，7 墩' })).toBeChecked();
  await expect(leadSuit).toBeChecked();
  await expect(leadRank).toBeChecked();
  await phone.getByRole('radio', { name: '超 1 墩，8 墩' }).click();
  await expect(save).toBeEnabled();
  await expect(save).toHaveText('儲存 1NT 北 +1 · +120');
  await save.click();
  await expect(first).toContainText('+120');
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
  await expect(matchup.locator('.club-seat-label')).toHaveText(['南北', '東西 · 我方']);
  await expect(matchup.locator('.club-seat-label + strong')).toHaveText([open.table!.nsPair, open.table!.ewPair]);
  await expect(scores.getByRole('button')).toHaveCount(1);
  await expect(first).toContainText('−120');
  await expect(unscored.locator('svg')).toHaveCount(0);
  await expect(unscored.locator(':scope > *')).toHaveText(['牌 2', '', '—']);
  await scores.getByText('牌 2').click();
  await expect(save).toHaveCount(0);
  await first.click();
  await expect(detail).toBeVisible();
  await expect(row('首引')).toHaveText([/♥.*T$/]);
  await expect(button(phone, '更正')).toHaveCount(0);
  await button(phone, '關閉').click();
  await goto(open);
  await pass(2);
  const contracts = scores.locator('.contract');
  await expect(contracts).toHaveCount(2);
  expect((await contracts.last().boundingBox())!.x).toBe((await contracts.first().boundingBox())!.x);
  await goto(closed);
  await expect(phone.locator('main')).not.toContainText('洗牌');
  await pass(2);
  await expect(first).toHaveText('牌 1—');
  await expect(scores.locator('.jungle-result').last()).toContainText('Pass');
  await expect(button(page, '結束本圈並公開成績')).toBeDisabled();
  const publicPage = await viewer.newPage();
  await publicPage.goto(origin + '/?event=' + id);
  const publicContent = publicPage.locator('.jungle');
  const match = publicContent.locator('.jungle-matches');
  await expect(match.locator('.jungle-match-heading')).toContainText('已比對 1 / 2 副');
  await pass(1);
  await expect(seating).toContainText('目前累積 BAM 0');
  await expect(unscored).toHaveCount(0);
  await first.click();
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差|1NT|120|♥/);
  await expect(detail).toContainText('Pass');
  async function checkBlackout(round: number) {
    await expect(ballot).toHaveCount(0);
    await expect(review).toHaveCount(0);
    await expect(picker).toHaveCount(0);
    await expect(scores.locator('.jungle-result')).toHaveCount(2);
    const card = await readPhone(links[closed.player.id]);
    expect(card.table?.round).toBe(round);
    expect(card.published).toBe(false);
    expect(JSON.stringify(card.table)).not.toMatch(/"roundBam"|"otherPairs"|"peer"|"comparison"|"diff"|"bam/i);
    expect(JSON.stringify(card)).not.toMatch(/"isSpy"|"spies"|"votes"|"reveal"|"face"/);
  }
  await checkBlackout(1);
  await expect(match).toContainText('已比對 2 / 2 副', { timeout: 12000 });
  await expect(match).toContainText('未公開');
  await expect(match).not.toContainText(/1NT|120|隊伍名單|累計|BAM/);
  await expect(match.locator('th, svg, .jungle-spy')).toHaveCount(0);
  await expect(match.locator('.jungle-match-heading')).toContainText('第 1 桌');
  const rooms = match.locator('.jungle-room');
  await expect(rooms.locator('.jungle-pair')).toHaveText([
    open.table!.nsPair,
    open.table!.ewPair,
    closed.table!.ewPair,
    closed.table!.nsPair,
  ]);
  await expect(rooms).toHaveCount(2);
  const pairs = rooms.locator('.jungle-pair');
  await expect(pairs.first()).toHaveCSS('border-left-width', '0px');
  await expect(pairs.first()).toHaveCSS('text-align', 'center');
  await expect(pairs.last()).toHaveCSS('text-align', 'center');
  const columnCenters = await match
    .locator('.team-home, .team-away, .jungle-pair')
    .evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left + rect.width / 2;
      }),
    );
  columnCenters.forEach((x, i) => expect(Math.abs(x - columnCenters[i % 2])).toBeLessThan(1));
  await expect(button(publicPage, '隊伍總排名')).toHaveCount(0);
  await expect(publicPage.locator('.mobile-tabs button')).toHaveText(['圈次與對戰', '逐副', '探員', '間諜']);
  const matchDialog = publicPage.getByRole('dialog');
  await match.locator('button.jungle-match-heading').click();
  await expect(matchDialog).toContainText('未公開');
  await expect(matchDialog.locator('.contract, .contract-link, .round-picker, .participant-picker-trigger')).toHaveCount(0);
  await expect(matchDialog).not.toContainText(/1NT|120|累計|BAM 合計/);
  await publicPage.keyboard.press('Escape');
  await rooms.last().click();
  const boardRows = publicPage.locator('.board-results tbody tr');
  const boardNumber = publicPage.getByLabel('選擇牌號');
  await expect(boardNumber).toHaveValue('1');
  await expect(publicPage.locator('.jungle-boards')).toHaveCount(0);
  await expect(publicPage.locator('.board-results th')).toHaveText(['對戰', '南北合約', '東西合約', 'BAM']);
  await expect(boardRows).toHaveCount(1);
  await expect(boardRows).toHaveClass(/selected-result/);
  await expect(boardRows.locator('td[aria-pressed=true]')).toHaveAccessibleName(/東西合約/);
  await expect(boardRows).toContainText(open.team);
  await expect(boardRows).toContainText(closed.team);
  await expect(boardRows.locator('.contract')).toHaveCount(0);
  await expect(boardRows.locator('.accent')).toHaveText('—');
  await expect(publicPage.locator('.deal-panel')).toContainText('牌型尚未公開');
  await fits(publicPage);
  await expect(button(page, '結束本圈並公開成績')).toBeEnabled({ timeout: 15000 });
  await button(page, '裁判更正成績').click();
  await button(page, '開室牌 1 更正').click();
  await expect(dialog.getByRole('radio', { name: '超 1 墩，8 墩' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: '首引 T' })).toBeChecked();
  await expect(dialog).not.toContainText('原始分');
  await button(page, '清除首引').click();
  await expect(button(page, '儲存 1NT 北 +1 · +120')).toBeDisabled();
  await dialog.getByRole('radio', { name: '東', exact: true }).click();
  await expect(button(page, '儲存 1NT 東 +1 · −120')).toBeDisabled();
  await dialog.getByRole('radio', { name: '北', exact: true }).click();
  await dialog.getByRole('radio', { name: '首引紅心' }).click();
  await dialog.getByRole('radio', { name: '首引 T' }).click();
  await dialog.getByRole('radio', { name: '剛好完成，7 墩' }).click();
  await fits(page);
  await button(page, '儲存 1NT 北 = · +90').click();
  await expect(page.locator('.jungle-boards')).toContainText('+90');
  await expect(detail).not.toContainText(/開室|閉室|BAM|淨差|1NT/);
  await button(page, '圈次與裝置收分').click();
  await advance(page, '結束本圈並公開成績');
  await expect(page.getByRole('heading', { name: '第 1 圈 · 圈間休息' })).toBeVisible();
  await expect(boardRows.locator('.accent')).toHaveText('5', { timeout: 12000 });
  await expect(boardRows.locator('td')).toHaveText([
    new RegExp(open.team + '.*' + closed.team),
    /1NT.*北.*=.*[+]90/,
    /Pass/,
    '5',
  ]);
  for (const c of cards) await expect(boardRows).not.toContainText(c.player.name);
  await button(publicPage, '改看客隊').click();
  await expect(boardRows.locator('td')).toHaveText([
    new RegExp(closed.team + '.*' + open.team),
    /Pass/,
    /1NT.*北.*=.*−90/,
    '0',
  ]);
  await button(publicPage, '下一副').click();
  await expect(boardNumber).toHaveValue('2');
  await expect(boardRows.locator('.accent')).toHaveText('2');
  await fits(publicPage);
  await button(publicPage, '圈次與對戰').click();
  await expect(match).not.toContainText(' · #');
  await expect(match).toContainText('7 – 2');
  await expect(match).not.toContainText(/未公開|累計|BAM/);
  const scoresBySide = match.locator('.jungle-match-score > span');
  await expect(scoresBySide).toHaveCount(2);
  await expect(scoresBySide.first()).toHaveCSS('font-family', /IBM Plex Sans/);
  const [winning, losing] = await scoresBySide.evaluateAll((sides) =>
    sides.map((side) => Number(getComputedStyle(side).fontWeight)),
  );
  expect(winning).toBeGreaterThan(losing);
  await match.locator('.jungle-match-score').click();
  await expect(matchDialog.locator('.team-home')).toContainText('7 · #1');
  await expect(matchDialog.locator('.team-away')).toContainText('2 · #2');
  // The same two rooms appear in both views. The BAM column follows the
  // selected team (home on the public scoreboard, away on this player's phone).
  for (const view of [publicPage, phone]) {
    const table = view.locator('.jungle-boards');
    await expect(table).toBeVisible({ timeout: 12000 });
    await expect(table.locator('thead th')).toHaveText(['牌', '開室', '閉室', 'BAM']);
    await expect(table).not.toContainText(/淨差|發牌|身價/);
    await expect(table.locator('tbody button, .jungle-spy')).toHaveCount(0);
    const lineups = table.locator('.jungle-lineup');
    await expect(lineups).toHaveCount(2);
    for (const [i, player] of [open, closed].entries()) {
      await expect(lineups.nth(i)).toContainText(i ? '閉室' : '開室');
      await expect(lineups.nth(i)).toContainText(player.table!.nsPair);
      await expect(lineups.nth(i)).toContainText(player.table!.ewPair);
    }
    const rows = table.locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.first().locator('td')).toHaveText([
      '1', /1NT 北 = \/ .*♥.*T.*\+90/, /Pass/, view === phone ? '0' : '5',
    ]);
    await expect(rows.first().locator('.team-raw-score')).toHaveText(['+90', '0']);
    await expect(rows.last().locator('td')).toHaveText(['2', /Pass/, /Pass/, '2']);
    await expect(table.locator('tfoot td').last()).toHaveText(view === phone ? '2' : '7');
    await rows.first().locator('td').first().click();
    await expect(view.getByRole('dialog')).toHaveCount(view === phone ? 0 : 1);
    await fitsMatch(view);
  }
  await button(publicPage, '關閉').click();
  await expect(match.locator('.jungle-match-score')).toBeVisible();
  await expect(scores).toHaveCount(0);
  await expect(picker).toHaveCount(0);
  await expect(ballot).toHaveCount(0);
  await expect(phone.getByText(/目前累積 BAM 2$/)).toBeVisible();
  for (const round of [2, 3]) {
    await advance(page, '產生下一圈（瑞士配對）');
    await expect(page.getByRole('heading', { name: `第 ${round} 圈 · 收分中` })).toBeVisible();
    await expect(phone.getByRole('heading', { name: new RegExp('第 ' + round + ' 圈 ·') })).toBeVisible({
      timeout: 12000,
    });
    await expect(scores.locator('select, .contract')).toHaveCount(0);
    await expect(seating).toContainText(`目前累積 BAM ${round === 2 ? 2 : 6}`);
    await expect(unscored).toHaveText([`牌 ${round * 2 - 1}—`, `牌 ${round * 2}—`]);
    const view: PublicEvent = await (await viewer.request.get('/api/events/' + id)).json();
    for (const table of view.assignments.filter((a) => a.round === round)) {
      for (const board of table.boards) {
        const { revision } = await (await page.request.get(directorUrl)).json();
        const response = await page.request.post(directorUrl, {
          headers: { origin },
          data: {
            revision,
            draftRevision: revision,
            input: {
              type: 'score',
              result: {
                assignmentId: table.id,
                board,
                level: board % 2 ? 0 : 3,
                strain: 'NT',
                doubled: 1,
                declarer: 'E',
                tricks: board % 2 ? 0 : round === 2 ? 11 : 8,
                lead: board % 2 ? '' : 'CT',
              },
            },
          },
        });
        expect(response.ok()).toBe(true);
      }
    }
    if (round === 3) await button(page, '身分與指認').click();
    const finish = button(page, round === 2 ? '結束本圈並公開成績' : '結束本圈並開放指認投票');
    await expect(finish).toBeEnabled({ timeout: 15000 });
    await expect(first).toContainText('Pass', { timeout: 12000 });
    await first.click();
    await expect(detail).not.toContainText(/BAM|淨差/);
    await checkBlackout(round);
    await advance(page, round === 2 ? '結束本圈並公開成績' : '結束本圈並開放指認投票');
    await expect(picker.locator('.round-picker-trigger')).toHaveText(`第 ${round} 圈`, { timeout: 12000 });
    await expect(detail).toHaveCount(0);
    await expect(scores).toHaveCount(0);
    await expect(review.locator('tbody td:last-child')).toHaveText(['2', '2']);
    await expect(review).toContainText(round === 2 ? /3NT 東 \+2 \/ .*♣.*T/ : /3NT 東 −1 \/ .*♣.*T/);
    await fitsMatch(phone);
    const numbers = review.locator('tbody td:first-child');
    await expect(numbers).toHaveText(round === 2 ? ['3', '4'] : ['5', '6']);
    await expect(ballot).toHaveCount(round === 2 ? 0 : 1);
    await picker.locator('.round-picker-trigger').click();
    const choices = picker.locator('.round-picker-grid button');
    await expect(choices).toHaveCount(round);
    await choices.first().click();
    await expect(numbers).toHaveText(['1', '2']);
    await expect(review).toContainText(/1NT 北 = \/ .*♥.*T/);
    if (round === 3) {
      await button(phone, '下一圈').click();
      await expect(numbers).toHaveText(['3', '4']);
      await button(phone, '下一圈').click();
      await expect(numbers).toHaveText(['5', '6']);
    }
  }
  await expect(phone.getByText(/目前累積 BAM 10$/)).toBeVisible();
  expect((await ballot.boundingBox())!.y).toBeLessThan((await review.boundingBox())!.y);
  await expect(ballot.getByRole('button')).toHaveCount(3);
  const other = closed.teammates.find((p) => p.id !== closedSpy.player.id)!;
  const initial = button(phone, other.name);
  const changed = button(phone, closedSpy.player.name);
  const voterLink = links[closed.player.id];
  let votesSent = 0;
  const recordVote = (request: Request) => {
    if (request.method() === 'POST' && request.url() === ownUrl) votesSent++;
  };
  phone.on('request', recordVote);
  expect(await answerConfirm(changed, false)).toBe(`確定指認 ${closedSpy.player.name}？\n送出後無法更改。`);
  await expect(detail).toHaveCount(0);
  expect(votesSent).toBe(0);
  expect(await answerConfirm(initial)).toContain(other.name);
  await expect(initial).toHaveAttribute('aria-pressed', 'true');
  phone.off('request', recordVote);
  expect(votesSent).toBe(1);
  await expect(ballot.locator('button:disabled')).toHaveCount(3);
  await expect(initial.locator('svg')).toBeVisible();
  const amber = await initial.evaluate((el) => {
    const style = getComputedStyle(el);
    return style.getPropertyValue('--theme-warning') || style.getPropertyValue('--follow-star');
  });
  expect(await initial.evaluate(el => getComputedStyle(el).getPropertyValue('--accent').trim())).toBe(amber.trim());
  await expect(phone.locator('main')).not.toContainText(/已指認|已投給|送出指認|更改指認/);
  const voted = await readPhone(voterLink);
  expect(voted.vote).toBe(other.id);
  const denied = await viewer.request.post(ownUrl, {
    headers: { origin, ...playerHeaders(voterLink) },
    data: {
      revision: voted.revision,
      input: { type: 'vote', target: closedSpy.player.id, previous: voted.vote },
    },
  });
  expect(denied.status()).toBe(409);
  expect((await denied.json()).error).toContain('指認已送出，無法更改');
  expect((await readPhone(voterLink)).vote).toBe(other.id);
  // Only the director can correct a submitted ballot.
  const submitted = page.locator('.jungle-group .jungle-row').filter({ hasText: closed.player.name });
  await expect(submitted.locator('small')).toHaveText('已投票', { timeout: 12000 });
  await submitted.getByRole('button', { name: '代登' }).click();
  await dialog.getByLabel('指認對象').selectOption(closedSpy.player.id);
  await button(page, '覆寫原票').click();
  await expect(dialog).toHaveCount(0);
  await expect(changed).toHaveAttribute('aria-pressed', 'true', { timeout: 12000 });
  await expect(changed.locator('svg')).toBeVisible();
  await expect(initial).toHaveAttribute('aria-pressed', 'false');
  await expect(ballot.locator('button:disabled')).toHaveCount(3);
  await goto(closedSpy);
  await expect(ballot.getByRole('button')).toHaveCount(3);
  for (const p of closedSpy.teammates) await expect(button(phone, p.name)).toBeEnabled();
  await goto(closed);
  await expect(changed).toHaveAttribute('aria-pressed', 'true');
  await expect(ballot.locator('button:disabled')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: '已投票 1 / 8 人' })).toBeVisible({
    timeout: 12000,
  });
  await page.reload();
  await openAdmin(page);
  await button(page, '身分與指認').click();
  for (const [i, voter] of openSpy.teammates.entries()) {
    await button(page, '揭曉結果').click();
    await expect(dialog).toContainText(`尚有 ${7 - i} 人未投票`);
    const pending = dialog.locator('.jungle-row');
    await expect(pending).toHaveCount(7 - i);
    await expect(dialog).not.toContainText(closed.player.name);
    for (const p of openSpy.teammates.slice(0, i)) await expect(dialog).not.toContainText(p.name);
    const name = voter.name + ' · ' + openSpy.team;
    if (!i) await capture(page, 'director-vote-pending');
    await pending.filter({ hasText: name }).getByText('代登').click();
    await expect(dialog.locator('option:not(:disabled)')).toHaveCount(3);
    await expect(dialog.locator('option').filter({ hasText: voter.name })).toHaveCount(0);
    await dialog.getByLabel('指認對象').selectOption(openSpy.player.id);
    if (!i) await capture(page, 'director-proxy');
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
    expect(
      /"(spyPlayerId|spies|votes|isSpy|reveal|hashes|submitted|pendingVotes|forceReveal|agents|regular)"\s*:/.test(
        text,
      ),
    ).toBe(false);
  }
  for (const tab of ['探員', '間諜']) {
    await button(publicPage, tab).click();
    await expect(publicContent).toContainText('已投票 4 / 8', { timeout: 12000 });
    const progress = publicContent.getByRole('progressbar', { name: '已投票' });
    await expect(progress).toHaveAttribute('aria-valuenow', '4');
    await expect(progress).toHaveAttribute('aria-valuemax', '8');
    await expect(publicContent.locator('button, input, table')).toHaveCount(0);
  }
  await button(publicPage, '逐副').click();
  await expect(publicPage.getByRole('columnheader', { name: 'BAM' })).toBeVisible();
  await fits(publicPage);
  await button(publicPage, '圈次與對戰').click();
  await match.locator('button.jungle-match-heading').click();
  await expect(matchDialog).toContainText('15 · #1');
  await button(publicPage, '關閉').click();
  await expect(match.locator('.jungle-spy')).toHaveCount(0);
  await fits(publicPage);
  await page.reload();
  await openAdmin(page);
  await button(page, '身分與指認').click();
  await button(page, '揭曉結果').click();
  await expect(dialog).toContainText('尚有 4 人未投票');
  await expect(button(page, '確認揭曉')).toHaveCount(0);
  expect(await answerConfirm(button(page, '例外強制揭曉'), false)).toBe(
    '例外強制揭曉\n已投票 4 / 8 人。未投票的 4 人視為棄權。揭曉後公開身分與指認，無法更改。',
  );
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '已投票 4 / 8 人' })).toBeVisible();
  await button(page, '揭曉結果').click();
  await answerConfirm(button(page, '例外強制揭曉'));
  await expect(phone.getByText('已揭曉結果')).toBeVisible({ timeout: 12000 });
  await expect(ballot).toHaveCount(0);
  const link = phone.getByRole('link', { name: '公開記分板' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveCSS('border-width', '0px');
  const popup = phone.waitForEvent('popup');
  await link.click();
  const scoresPage = await popup;
  await expect(scoresPage.locator('.jungle-players')).toBeVisible();
  expect(await scoresPage.evaluate(() => window.opener === null && !location.hash)).toBe(true);
  await scoresPage.close();
  await publicPage.goto(origin + '/?event=' + id + '&view=players');
  const rows = publicPage.locator('.jungle-players tbody tr');
  const votes = publicPage.getByRole('dialog');
  const agentTab = button(publicPage, '探員');
  const headings = publicPage.locator('.jungle-players th');
  await expect(headings).toHaveText(['名次', '姓名', '得分']);
  await expect(rows.first().locator('td').first()).toHaveCSS('font-family', /IBM Plex Sans/);
  await expect(rows.first().locator('td').first()).toHaveCSS('text-align', 'center');
  await expect(publicContent.locator('input, .jungle-heading, table svg')).toHaveCount(0);
  await expect(rows).toHaveCount(6);
  await expect(rows.locator('td:last-child')).toHaveText([
    '15+15 = 30',
    '15+15 = 30',
    '15+15 = 30',
    '10+15 = 25',
    '10',
    '10',
  ]);
  const totals = rows.locator('td:last-child b');
  await expect(totals.first()).toHaveCSS('font-family', /IBM Plex Sans/);
  await expect(totals.first()).toHaveCSS('font-variant-numeric', 'tabular-nums');
  const edges = await totals.evaluateAll((cells) =>
    cells.map((c) => c.getBoundingClientRect().right),
  );
  expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(1);
  if (page.viewportSize()!.width === 390) {
    const picker = await publicPage.locator('valet-theme-picker .launcher').boundingBox();
    expect(Math.max(...edges)).toBeLessThan(picker!.x);
  }
  await expect(publicPage.locator('.jungle')).not.toContainText(/各隊身分與投票揭曉|倍率|→/);
  await fits(publicPage);
  const correct = rows.filter({ hasText: closed.player.name });
  await expect(correct.locator('td')).toHaveText([
    '4',
    closed.player.name + ' ' + closed.team,
    '10+15 = 25',
  ]);
  await correct.click();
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
  await button(publicPage, '間諜').click();
  await expect(headings).toHaveText(['名次', '姓名', '得分']);
  await expect(rows).toHaveCount(2);
  await publicPage.reload();
  await expect(rows.last()).toHaveClass(/jungle-out/);
  await expect(rows.last().locator('td')).toHaveText([
    '—',
    openSpy.player.name + ' ' + openSpy.team,
    '0',
  ]);
  await expect(rows.first().locator('td')).toHaveText([
    '1',
    closedSpy.player.name + ' ' + closedSpy.team,
    '15×85% = 13',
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
  await button(publicPage, '圈次與對戰').click();
  const spies = [openSpy.player.name, closedSpy.player.name].sort();
  await expect(match.locator('.jungle-spy')).toHaveCount(2);
  expect((await match.locator('.jungle-spy').allTextContents()).sort()).toEqual(spies);
  const highlight = match.locator('.jungle-spy').first();
  await expect(highlight).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(highlight).toHaveCSS('font-weight', '400');
  await rooms.first().click();
  await expect(boardRows.first()).toHaveClass(/selected-result/);
  await expect(boardRows.locator('td[aria-pressed=true]')).toHaveAccessibleName(/南北合約/);
  await expect(boardRows.locator('.jungle-spy')).toHaveCount(0);
  await viewer.close();
});

test('match links select the round’s first shared board and director can still edit either room', async ({ page }) => {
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
      data: { revision, draftRevision: revision, input },
    });
    expect(response.ok()).toBe(true);
  }
  await direct({
    type: 'draw',
    names: jungleNames.slice(0, 20),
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
          tricks: a.matchId === view.projection.matches[0].id ? 7 : 8,
          lead: a.room === 'open' ? 'DA' : 'S9',
        },
      });
    }
  }
  await direct({ type: 'next' });
  const live: PublicEvent = await (await page.request.get('/api/events/' + id)).json();
  const [first, second] = view.projection.matches;
  const bye = live.projection.byes!.find((b) => b.round === 2)!;
  const name = (id: string) => view.participants.find(p => p.id === id)!.name;
  await page.goto('/?event=' + id);
  const matches = page.locator('.jungle-matches article:has(.jungle-room)');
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
  const tied = matches.last().locator('.jungle-match-score > span');
  await expect(tied).toHaveCount(2);
  const weight = await tied.first().evaluate((side) => getComputedStyle(side).fontWeight);
  await expect(tied.last()).toHaveCSS('font-weight', weight);
  await matches.last().getByRole('button', { name: '開室' }).click();
  const detail = page.locator('.board-results');
  const number = page.getByLabel('選擇牌號');
  await expect(number).toHaveValue('1');
  await expect(detail.locator('tbody tr')).toHaveCount(2);
  await expect(detail.locator('.selected-result')).toContainText(name(second.a));
  await expect(detail.locator('.selected-result')).toContainText('+120');
  await expect(detail).toContainText('+90');
  await number.selectOption('6');
  await page.reload();
  await expect(number).toHaveValue('6');
  await expect(detail).toContainText('+120');
  await button(page, '下一副').click();
  await expect(number).toHaveValue('7');
  await expect(detail.locator('.contract')).toHaveCount(0);
  await expect(detail.locator('.accent')).toHaveText(['—', '—']);
  await expect(page.getByLabel('裁判私下檢視此副牌型')).toBeVisible();
  await fits(page);

  await openAdmin(page);
  await button(page, '裁判更正成績').click();
  const select = async (team: string) => {
    const trigger = button(page, '選擇參賽者');
    await trigger.click();
    const menu = page.locator('.participant-options');
    await expect.poll(async () => (await menu.boundingBox())?.x).toBeCloseTo((await trigger.boundingBox())!.x, 0);
    await menu.locator('button').filter({ hasText: name(team) }).click();
  };
  await select(bye.participantId);
  await expect(page.locator('.jungle-boards')).toContainText('輪空');
  await button(page, '上一圈').click();
  await select(first.a);
  const rows = page.locator('.jungle-boards tbody tr');
  await expect(rows.first().locator('td')).toHaveText(['1', /♦.*A.*[+]90/, /♠.*9.*[+]90/, '2']);
  await button(page, '開室牌 1 更正').click();
  await expect(page.getByRole('radio', { name: '首引方塊' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '首引 A' })).toBeChecked();
  await page.getByRole('radio', { name: '超 1 墩，8 墩' }).click();
  await button(page, '儲存 1NT 北 +1 · +120').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(rows.first().locator('td')).toHaveText(['1', /[+]120/, /[+]90/, '5']);
});

test('director saves the Jungle schedule before generating deals and drawing teams', async ({ page }) => {
  const id = await addStage(page.request, origin, {
    name: '備牌測試 ' + randomUUID(), kind: 'teams', teamFormat: 'jungle',
    names: [], venue: '', date: '2026-12-28',
  });
  await page.goto('/?event=' + id);
  await openAdmin(page);
  await button(page, '賽程與牌局管理').click();
  const names = Array.from({ length: 8 }, (_, i) => '測試選手' + (i + 1));
  const roster = page.locator('textarea[name=names]');
  await roster.fill(names.slice(0, 7).join('\n'));
  const registration = page.waitForResponse(r => r.url().endsWith('/jungle') && r.request().method() === 'POST');
  await button(page, '儲存名單').click();
  expect((await (await registration).json()).links).toEqual({});
  await page.reload();
  await openAdmin(page);
  await button(page, '賽程與牌局管理').click();
  await expect(roster).toHaveValue(names.slice(0, 7).join('\n'));
  await button(page, '隨機分 4 人隊並暗抽間諜').click();
  await expect(page.getByText(/無法成隊/)).toBeVisible();
  await roster.fill(names.join('\n'));
  const panel = page.locator('.admin-panel');
  await panel.getByLabel('每圈副數').fill('12');
  await expect(button(page, '產生隨機牌局')).toBeDisabled();
  await button(page, '儲存賽程').click();
  await expect(panel).toContainText('共 36 副');
  await button(page, '產生隨機牌局').click();
  await expect(panel).toContainText('已產生 36 副牌');
  await button(page, '確認套用到本賽段').click();
  await expect(button(page, '牌型 PBN')).toBeEnabled();
  await button(page, '隨機分 4 人隊並暗抽間諜').click();
  await expect(page.getByText('分隊完成')).toBeVisible();
  await page.reload();
  await openAdmin(page);
  await button(page, '賽程與牌局管理').click();
  await expect(panel.getByLabel('每圈副數')).toBeDisabled();
  await expect(panel).toContainText('已匯入 1-36');
});

test('a random redeal expires open director and phone drafts for the same board', async ({ page, browser }) => {
  const id = await addStage(page.request, origin, {
    name: '換牌草稿測試 ' + randomUUID(),
    kind: 'teams',
    teamFormat: 'jungle',
    names: [],
    jungle: { totalRounds: 1, boardsPerRound: 1 },
    venue: '',
    date: '2026-12-28',
  });
  const admin = '/api/admin/club/' + id + '/jungle';
  const url = '/api/events/' + id;
  await disableHotReload(page);
  await page.goto('/?event=' + id);
  await openAdmin(page);
  await button(page, '賽程與牌局管理').click();
  await page.getByLabel('或貼上內容').fill(exportPbn({ boards: [predeals[0]] }));
  await button(page, '驗證並預覽').click();
  await button(page, '確認匯入').click();
  await expect(page.getByLabel('或貼上內容')).toHaveValue('');
  const names = Array.from({ length: 8 }, (_, i) => '測試選手' + (i + 1));
  await page.locator('textarea[name=names]').fill(names.join('\n'));
  const draw = page.waitForResponse(r => r.url().endsWith(admin) && r.request().method() === 'POST');
  await button(page, '隨機分 4 人隊並暗抽間諜').click();
  const { links } = await (await draw).json();
  await button(page, '圈次與裝置收分').click();
  await advance(page, '產生下一圈（瑞士配對）');
  await button(page, '裁判更正成績').click();
  await button(page, '開室牌 1 登分').click();

  const view: PublicEvent = await (await page.request.get(url)).json();
  const open = view.assignments.find(a => a.room === 'open')!;
  const players: JungleCard['player'][] = (await (await page.request.get(admin)).json()).players;
  const north = players.find(p => p.team === open.ns)!;
  const phone = await browser.newPage({
    baseURL: origin, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await phone.route('https://**/*', r => r.abort());
  await disableHotReload(phone);
  await phone.goto(links[north.id]);
  await button(phone, '牌 1').click();
  // Even a Pass with no opening lead must be tied to the original deal.
  for (const editor of [page, phone]) {
    const lead = editor.getByRole('radio', { name: '首引紅心' });
    const result = editor.getByRole('radio', { name: '剛好完成，7 墩' });
    await editor.getByRole('radio', { name: '1 階' }).click();
    await editor.getByRole('radio', { name: '北', exact: true }).click();
    await expect(lead).toBeDisabled();
    await expect(result).toBeDisabled();
    await editor.getByRole('radio', { name: '無將' }).click();
    await expect(result).toBeEnabled();
    await lead.click();
    await expect(lead).toBeChecked();
    await editor.getByRole('radio', { name: 'Pass', exact: true }).click();
    await expect(lead).not.toBeChecked();
    await expect(lead).toBeDisabled();
    await expect(button(editor, '儲存 Pass')).toBeEnabled();
  }

  const second = await page.context().newPage();
  await second.route('https://**/*', r => r.abort());
  await disableHotReload(second);
  await second.goto('/?event=' + id);
  await openAdmin(second);
  await button(second, '賽程與牌局管理').click();
  await button(second, '產生隨機牌局').click();
  await second.getByRole('checkbox', { name: /我確認替換已匯入/ }).check();
  const replaced = second.waitForResponse(r => r.url().endsWith(url) && r.request().method() === 'PATCH');
  await button(second, '確認套用到本賽段').click();
  expect((await replaced).ok()).toBe(true);
  await second.close();

  await phone.bringToFront();
  await expect(phone.locator('#club-score-editor')).toHaveCount(0, { timeout: 12000 });
  await button(phone, '牌 1').click();
  await expect(button(phone, '儲存這副成績')).toBeDisabled();
  await phone.close();
  await page.bringToFront();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('進度已變更', { timeout: 12000 });
  const save = page.getByRole('dialog').getByRole('button', { name: /^儲存/ });
  await expect(save).toHaveCount(0);
  await button(page, '關閉').click();
  await button(page, '開室牌 1 登分').click();
  await expect(save).toBeDisabled();
  await page.getByRole('radio', { name: 'Pass', exact: true }).click();
  await save.click();
  await expect(button(page, '開室牌 1 更正')).toContainText('Pass');
});

test('director voids both rooms, restores and re-enters scores, then reveals a full ballot', async ({
  page,
  browser,
}) => {
  const id = await addStage(page.request, origin, {
    name: '爭議牌測試 ' + randomUUID().slice(0, 4),
    kind: 'teams',
    teamFormat: 'jungle',
    names: [],
    venue: '',
    date: '2026-12-26',
  });
  const url = '/api/admin/club/' + id + '/jungle';
  async function direct(input: object) {
    const { revision } = await (await page.request.get(url)).json();
    const res = await page.request.post(url, {
      headers: { origin },
      data: { revision, draftRevision: revision, input },
    });
    expect(res.ok()).toBe(true);
    return res.json();
  }
  await direct({ type: 'schedule', totalRounds: 1, boardsPerRound: 2 });
  const { links } = await direct({
    type: 'draw',
    names: jungleNames.slice(0, 8),
  });
  await direct({ type: 'next' });
  const view: PublicEvent = await (await page.request.get('/api/events/' + id)).json();
  const [open, closed] = view.assignments;
  const players: JungleCard['player'][] = (await (await page.request.get(url)).json()).players;
  const north = players.find((p) => p.team === open.ns)!;
  // The disputed board has a real score in the open room and none in the closed room.
  for (const a of [open, closed]) {
    for (const board of a.boards) {
      if (a === closed && board === 1) continue;
      await direct({
        type: 'score',
        result: {
          assignmentId: a.id,
          board,
          level: 1,
          strain: 'NT',
          declarer: 'N',
          doubled: 1,
          tricks: a === open ? 8 : 7,
          lead: a === open ? 'SK' : 'DA',
        },
      });
    }
  }
  const viewer = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize(),
    isMobile: test.info().project.use.isMobile,
    hasTouch: test.info().project.use.hasTouch,
  });
  await viewer.route('https://**/*', (r) => r.abort());
  const phone = await viewer.newPage();
  const spectator = await viewer.newPage();
  await phone.goto(links[north.id]);
  const phoneRow = phone.locator('.jungle-result').first();
  await expect(phoneRow).toContainText('+120');
  await phoneRow.click();
  await button(phone, '更正').click();
  await expect(phone.locator('#club-score-editor')).toBeVisible();
  await page.goto('/?event=' + id);
  await openAdmin(page);
  await button(page, '身分與指認').click();
  const finish = button(page, '結束本圈並開放指認投票');
  await expect(finish).toBeDisabled();
  await button(page, '裁判更正成績').click();
  const modal = page.getByRole('dialog');
  const directorRow = page.locator('.jungle-boards tbody tr').first();
  async function cancel() {
    await button(page, '閉室牌 1 登分').click();
    const trigger = button(page, '取消爭議牌');
    const pass = modal.getByRole('radio', { name: 'Pass' });
    await pass.click();
    expect(await answerConfirm(trigger, false)).toBe(
      '第 1 圈 · 牌 1 · 取消爭議牌\n開室、閉室一併取消，雙方 BAM 均為 0 分。',
    );
    await expect(pass).toBeChecked();
    await answerConfirm(trigger);
    await expect(directorRow.locator('td')).toHaveText(['1', '取消', '取消', '0']);
    await button(page, '身分與指認').click();
    await expect(finish).toBeEnabled();
    await button(page, '裁判更正成績').click();
  }
  await cancel();
  await directorRow.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await capture(page, 'cancelled-director');
  await expect(phoneRow).toHaveText('牌 1取消', { timeout: 12000 });
  await expect(phone.locator('#club-score-editor')).toHaveCount(0);
  await phone.evaluate(() => window.scrollTo(0, 0));
  await capture(phone, 'cancelled-phone');
  await phoneRow.click();
  const phoneDetail = phone.getByRole('dialog');
  await expect(phoneDetail).toContainText('取消');
  await expect(phoneDetail).not.toContainText(/開室|閉室|更正|原始分|首引|Pass|淨差|BAM/);
  const publicUrl = '/?event=' + id + '&view=boards&board=1';
  await spectator.goto(publicUrl);
  const publicRow = spectator.locator('.board-results tbody tr').first();
  await expect(publicRow.locator('.accent')).toHaveText('—');
  await expect(publicRow.locator('.cancelled-contract')).toHaveCount(0);
  await expect(publicRow).not.toContainText(/Pass|更正|取消|120/);
  // A fresh director session must see the ruling and be able to undo it.
  await page.reload();
  await openAdmin(page);
  await button(page, '裁判更正成績').click();
  await button(page, '開室牌 1 已取消').click();
  await expect(modal).toContainText('已取消');
  await capture(page, 'director-restore');
  await button(page, '恢復取消前狀態').click();
  await expect(directorRow.locator('td')).toHaveText(['1', /[+]120/, '登分', '']);
  await button(page, '身分與指認').click();
  await expect(finish).toBeDisabled();
  await expect(phoneDetail).toContainText('+120', { timeout: 12000 });
  await expect(phoneDetail).toContainText(/♠.*K/);
  await button(phone, '關閉').click();
  await button(page, '裁判更正成績').click();
  await cancel();
  await direct({ type: 'finish' });
  const reviewed = phone.locator('.jungle-boards tbody tr').first();
  await expect(reviewed.locator('td')).toHaveText(['1', '取消', '取消', '0'], { timeout: 12000 });
  await expect(phone.locator('.jungle-ballot')).toHaveCount(0);
  await button(page, '身分與指認').click();
  await advance(page, '開放指認投票');
  await expect(page.getByText('已投票 0 / 8 人')).toBeVisible();
  await expect(publicRow.locator('.cancelled-contract')).toHaveCount(2, { timeout: 12000 });
  await expect(publicRow.locator('.accent')).toHaveText('0');
  await expect(publicRow).not.toContainText(/Pass|更正|復原|重新登記|120/);
  await capture(spectator, 'cancelled-boards');
  await expect(phone.locator('.jungle-seating')).toContainText('目前累積 BAM 5', { timeout: 12000 });
  await reviewed.click();
  await expect(phoneDetail).toHaveCount(0);

  await button(page, '裁判更正成績').click();
  await button(page, '開室牌 1 已取消').click();
  await expect(button(page, '恢復取消前狀態')).toHaveCount(0);
  await button(page, '重新登記').click();
  const pass = modal.getByRole('radio', { name: 'Pass' });
  await expect(pass).not.toBeChecked();
  await pass.click();
  await button(page, '下一步：閉室').click();
  await expect(pass).not.toBeChecked();
  // An unrelated vote must not discard the first room during re-entry.
  const revision = (await (await page.request.get(url)).json()).revision;
  await answerConfirm(phone.locator('.jungle-ballot button').first());
  await expect.poll(async () => Number(await page.locator('.admin-panel').getAttribute('data-revision')),
    { timeout: 12000 }).toBeGreaterThan(revision);
  const save = button(page, '儲存兩室成績 · +90');
  for (const name of ['1 階', '無將', '北', '剛好完成，7 墩'])
    await modal.getByRole('radio', { name, exact: true }).click();
  await expect(save).toBeDisabled();
  for (const name of ['首引梅花', '首引 A'])
    await modal.getByRole('radio', { name, exact: true }).click();
  await expect(publicRow.locator('.cancelled-contract')).toHaveCount(2);
  await save.click();
  await expect(directorRow.locator('td')).toHaveText(['1', /Pass/, /[+]90/, '0']);
  await expect(publicRow.locator('td')).toHaveText([/隊/, /Pass/, /−90/, '0'], {
    timeout: 12000,
  });
  await expect(reviewed.locator('td')).toHaveText(['1', /Pass/, /♣.*A.*[+]90/, '0'], { timeout: 12000 });

  // Another player's first vote invalidates the pending list before a forced reveal.
  const second = players.find((p) => p.id !== north.id)!;
  await phone.goto(links[second.id]);
  await expect(phone.locator('h1')).toContainText(second.name);
  await button(page, '身分與指認').click();
  await button(page, '揭曉結果').click();
  await expect(button(page, '例外強制揭曉')).toBeVisible();
  await answerConfirm(phone.locator('.jungle-ballot button').last());
  await expect(modal.getByRole('alert')).toContainText('進度已變更', { timeout: 12000 });
  await expect(button(page, '例外強制揭曉')).toHaveCount(0);
  await button(page, '關閉').click();
  for (const voter of players.filter((p) => p.id !== north.id && p.id !== second.id)) {
    const target = players.find((p) => p.team === voter.team && p.id !== voter.id)!;
    await direct({ type: 'proxy', playerId: voter.id, target: target.id });
  }
  await expect(page.getByText('已投票 8 / 8 人')).toBeVisible({ timeout: 12000 });
  expect(await answerConfirm(button(page, '揭曉結果'), false)).toBe(
    '揭曉結果\n已投票 8 / 8 人。揭曉後公開身分與指認，無法更改。',
  );
  await answerConfirm(button(page, '揭曉結果'));
  await expect(page.getByRole('heading', { name: '已揭曉結果' })).toBeVisible();
  await button(page, '裁判更正成績').click();
  await expect(directorRow).toBeVisible();
  await expect(directorRow.getByRole('button', { name: /登分|更正/ })).toHaveCount(0);
  await viewer.close();
});

async function predealShot(page: Page, name: string) {
  const dir = process.env.JUNGLE_SCREENSHOTS;
  await fits(page);
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready);
  const path = join(dir, name + '.png');
  if (name === 'blackout-mobile' || name === 'boards-mobile' || name === 'boards-deal-mobile') {
    // Capture through the last BAM row, with the floating theme button below it.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clip = await page.locator('.board-results').evaluate(el => ({
      x: 0, y: 0, width: innerWidth, height: Math.ceil(scrollY + el.getBoundingClientRect().bottom) + 12,
    }));
    await page.screenshot({ path, animations: 'disabled', fullPage: true, clip });
  } else {
    await page.screenshot({ path, animations: 'disabled' });
  }
}

async function enterContract(phone: Page, board: number, table: number) {
  const { level, strain, declarer, lead, tricks } = predealContract(board, table);
  const { dealer, vulnerability } = predeals[board - 1];
  const suits: Record<string, string> = { S: '黑桃', H: '紅心', D: '方塊', C: '梅花', NT: '無將' };
  const delta = tricks - level - 6;
  const result = delta === 0 ? '剛好完成' : `${delta > 0 ? '超' : '宕'} ${Math.abs(delta)} 墩`;
  await button(phone, '牌 ' + board).click();
  await expect(phone.locator('#club-score-editor h2')).toHaveText(
    `牌 ${board} · ${seatNames[dealer]}家發牌 · ${vulNames[vulnerability]}`,
  );
  for (const name of [
    level + ' 階', suits[strain], seatNames[declarer], result + '，' + tricks + ' 墩',
    '首引' + suits[lead[0]], '首引 ' + lead[1],
  ]) await phone.getByRole('radio', { name, exact: true }).click();
  await phone.getByRole('button', { name: /^儲存 / }).click();
  await expect(phone.locator('#club-score-editor')).toHaveCount(0);
}

test('Jungle Cup predeal across three Swiss rounds with native board comparison', async ({ page, browser }) => {
  test.setTimeout(360000);
  // Compiling a new route on the local Next dev server can reload other tabs
  // mid-entry. Keep application requests and live score polling intact.
  await disableHotReload(page);
  const desktop = { width: 1440, height: 1000 };
  await page.setViewportSize(desktop);
  const dialog = page.getByRole('dialog');
  await page.goto('/');
  await button(page, '建立賽事').click();
  await dialog.getByLabel('賽事名稱').fill('冬季叢林盃');
  await dialog.getByLabel('場館（選填）').fill('森林藝文中心');
  await dialog.getByRole('button', { name: '建立賽事' }).click();
  await button(page, '新增賽段').click();
  await button(page, '叢林盃').click();
  await dialog.getByLabel('新賽段名稱').fill('瑞士賽');
  await button(page, '建立賽段').click();
  await page.getByRole('link', { name: /瑞士賽/ }).click();
  await expect(page.getByText('尚未分隊')).toBeVisible({ timeout: 30000 });
  const id = new URL(page.url()).searchParams.get('event')!;
  const admin = '/api/admin/club/' + id + '/jungle';
  await openAdmin(page);
  await button(page, '賽程與牌局管理').click();
  await page.locator('textarea[name=names]').fill(predealNames.join('\n'));
  const draw = page.waitForResponse(r => r.url().endsWith(admin) && r.request().method() === 'POST');
  await button(page, '隨機分 4 人隊並暗抽間諜').click();
  const links: Record<string, string> = (await (await draw).json()).links;
  await button(page, '圈次與裝置收分').click();
  await expect(button(page, '個人連結')).toHaveCount(24);
  await button(page, '賽程與牌局管理').click();
  const panel = page.locator('.admin-panel');
  const pbn = exportPbn({ boards: predeals });
  await panel.locator('input[type=file][accept=".pbn"]').setInputFiles({
    name: '冬季叢林盃.pbn', mimeType: 'text/plain', buffer: Buffer.from(pbn),
  });
  await expect(panel.getByLabel('或貼上內容')).toHaveValue(pbn);
  await button(page, '驗證並預覽').click();
  await expect(panel).toContainText('本次新增 1-18');
  await predealShot(page, 'director-import');
  await button(page, '確認匯入').click();
  await expect(panel).toContainText('已匯入 1-18');
  await expect(button(page, '牌型 PBN')).toBeEnabled();
  await button(page, '圈次與裝置收分').click();

  const viewer = await browser.newContext({
    baseURL: origin, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await disableHotReload(viewer);
  await viewer.route('https://**/*', r => r.abort());
  const spectator = await viewer.newPage();
  const phone = await viewer.newPage();
  await phone.goto('/club/jungle?event=' + id);
  const visit = async (player: JungleCard['player']) => {
    await phone.evaluate(hash => { location.hash = hash; }, links[player.id].split('#')[1]);
    await expect(phone.locator('h1')).toContainText(player.name);
  };
  const url = '/api/events/' + id;
  const snapshot = async (): Promise<PublicEvent> => (await viewer.request.get(url)).json();
  async function checkHands(view: PublicEvent, published: number) {
    expect(view.boards).toHaveLength(18);
    expect(view.boards.filter(b => b.published)).toHaveLength(published);
    for (const b of view.boards) {
      const expected = predeals[b.number - 1];
      expect([b.dealer, b.vulnerability]).toEqual([expected.dealer, expected.vulnerability]);
      if (b.number > published) expect(b).not.toHaveProperty('deal');
      else for (const seat of ['N', 'E', 'S', 'W'] as const)
        expect(b.deal![seat].toSorted()).toEqual(expected.deal[seat].toSorted());
    }
    const download = await viewer.request.get(url + '/published.pbn');
    expect(download.status()).toBe(published ? 200 : 204);
    const exported = await download.text();
    expect(exported.match(/\[Deal "/g) ?? []).toHaveLength(published);
    if (published) expect(exported).toContain(exportPbn({ boards: predeals.slice(0, published) }));
  }
  const rows = spectator.locator('.board-results tbody tr');
  const number = spectator.getByLabel('選擇牌號');
  const deal = spectator.locator('.deal-explorer');
  const phoneRows = phone.locator('.jungle-result');
  let cards: JungleCard[] = [];
  await checkHands(await snapshot(), 0);

  for (const round of [1, 2, 3]) {
    const start = (round - 1) * 6;
    const numbers = Array.from({ length: 6 }, (_, index) => start + index + 1);
    await advance(page, '產生下一圈（瑞士配對）');
    await expect(page.getByRole('heading', { name: `第 ${round} 圈 · 收分中` })).toBeVisible();
    const stage = await snapshot();
    const tables = stage.assignments.filter(a => a.round === round);
    expect(tables).toHaveLength(6);
    await spectator.goto('/?event=' + id);
    await spectator.locator('.jungle-matches .jungle-room').first().click();
    await expect(number).toHaveValue(String(start + 1));
    await expect(rows).toHaveCount(3);
    await expect(rows.locator('.contract')).toHaveCount(0);
    await expect(deal).toHaveCount(0);

    // Use a North/South player's actual phone screen at every table. Private
    // links stay in memory; the public assignment contains no seat identities.
    cards = [];
    for (const link of Object.values(links)) {
      const response = await viewer.request.get('/api/club/' + id + '/jungle', {
        headers: { Authorization: 'Bearer ' + link.split('#')[1] },
      });
      expect(response.ok()).toBe(true);
      cards.push(await response.json());
    }
    for (const [index, assignment] of tables.entries()) {
      expect(assignment.boards).toEqual(numbers);
      const card = cards.find(c => c.table?.id === assignment.id && c.table.canScore)!;
      expect(card.table!.boards.map(b => b.displayNumber)).toEqual(numbers);
      await visit(card.player);
      await expect(phone.locator('.jungle-seating')).toContainText(`第 ${round} 圈`);
      await expect(phoneRows.locator('strong')).toHaveText(numbers.map(n => '牌 ' + n));
      await expect(phone.locator('main')).not.toContainText('洗牌');
      for (const n of numbers) {
        await enterContract(phone, n, index);
        if (n === 10 && index === 0) {
          await phone.evaluate(() => window.scrollTo(0, 0));
          await predealShot(phone, 'scoring-round2-mobile');
        }
      }
      await expect(phoneRows.locator('.contract')).toHaveCount(6);
      if (index === 1) {
        const partial = await snapshot();
        expect(Object.keys(partial.results)).toHaveLength(start * 6);
        await checkHands(partial, start);
      }
    }

    if (round === 3) await button(page, '身分與指認').click();
    const finish = round === 3 ? '結束本圈並開放指認投票' : '結束本圈並公開成績';
    await expect(button(page, finish)).toBeEnabled({ timeout: 15000 });
    const blackout = await snapshot();
    await checkHands(blackout, start);
    expect(Object.values(blackout.results).every(r => r.board <= start)).toBe(true);
    for (const m of blackout.projection.matches.filter(m => m.round === round)) {
      expect(m.bamBoards).toBeUndefined();
      expect([m.vpA, m.vpB]).toEqual([null, null]);
    }
    const progress = await viewer.request.get(url + '/progress');
    expect(progress.ok()).toBe(true);
    expect(await progress.text()).not.toMatch(/"(?:deal|lead|tricks|nsScore|bamBoards)":/);
    await spectator.reload();
    await expect(number).toHaveValue(String(start + 1));
    await expect(spectator.locator('.deal-panel')).toContainText('牌型尚未公開');
    await expect(rows.locator('.contract, .cancelled-contract')).toHaveCount(0);
    await expect(rows.locator('.accent')).toHaveText(['—', '—', '—']);
    if (round === 2) {
      const dashboard = spectator.locator('[aria-controls="event-dashboard"]');
      if (await dashboard.getAttribute('aria-expanded') === 'true') await dashboard.click();
      await predealShot(spectator, 'blackout-mobile');
      await button(page, '裁判更正成績').click();
      await button(page, '開室牌 8 更正').click();
      await expect(dialog).toContainText('第 2 圈 · 開室 · 牌 8');
      await expect(dialog.getByRole('radio', { name: '首引紅心' })).toBeChecked();
      await predealShot(page, 'director-scoring');
      const original = dialog.getByRole('radio', { name: '超 2 墩，12 墩' });
      const change = await original.isChecked() ? '超 1 墩，11 墩' : '超 2 墩，12 墩';
      await dialog.getByRole('radio', { name: change }).click();
      await dialog.getByRole('button', { name: /^儲存 / }).click();
      await expect(dialog).toHaveCount(0);
      await expect(button(page, '開室牌 8 更正')).toContainText(change.startsWith('超 1') ? '+450' : '+480');
      await expect(rows.locator('.contract')).toHaveCount(0);
      await button(page, '圈次與裝置收分').click();
    }
    await advance(page, finish);
    await expect(rows.locator('.contract')).toHaveCount(6, { timeout: 15000 });
    await expect(rows.locator('.accent')).toHaveText(Array(3).fill(/^[025]$/));
    const settled = await snapshot();
    expect(Object.keys(settled.results)).toHaveLength(round * 36);
    await checkHands(settled, start);
    await expect(deal).toHaveCount(0);

    if (round === 3) await button(page, '圈次與裝置收分').click();
    const hands = page.getByRole('group', { name: '牌型', exact: true });
    await expect(page.locator('.publication-panel .round-picker')).toHaveCount(0);
    await expect(hands.getByRole('button')).toHaveCount(3);
    const range = numbers[0] + '-' + numbers[5];
    await hands.getByRole('button', { name: range + ' · 隱藏中' }).click();
    await expect(hands).toContainText(range + ' · 已公開');
    await checkHands(await snapshot(), round * 6);
    await expect(deal).toBeVisible({ timeout: 15000 });
    await expect(rows.locator('.contract')).toHaveCount(6);
  }

  expect(openingLeadMismatches(await snapshot())).toEqual([]);
  await number.selectOption('10');
  await expect(deal.locator('.compact-dd')).toBeVisible({ timeout: 15000 });
  await expect(rows.locator('.contract')).toHaveCount(6);
  const dashboard = spectator.locator('[aria-controls="event-dashboard"]');
  if (await dashboard.getAttribute('aria-expanded') === 'true') await dashboard.click();
  const home = await rows.locator('.accent').allTextContents();
  expect(home.toSorted()).toEqual(['0', '2', '5']);
  await button(spectator, '改看客隊').click();
  await expect(rows.locator('.accent')).toHaveText(home.map(score => score === '0' ? '5' : score === '5' ? '0' : '2'));
  await button(spectator, '改看主隊').click();
  await expect(button(spectator, '改看客隊')).toBeVisible();
  await predealShot(spectator, 'boards-mobile');
  await rows.first().click();
  await expect(rows.first()).toHaveClass(/selected-result/);
  await expect(deal).toContainText('出牌');
  await predealShot(spectator, 'boards-deal-mobile');
  for (const theme of ['light', 'sepia', 'nord', 'dracula', 'forest']) {
    await button(spectator, '選擇外觀主題').click();
    await spectator.locator(`valet-theme-picker [data-choice="${theme}"]`).click();
    await button(spectator, '關閉外觀選單').click();
    await expect(spectator.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(deal).toBeVisible();
    const primary = await spectator.evaluate(() => getComputedStyle(document.documentElement).color);
    await expect(rows.locator('td.accent').first()).toHaveCSS('color', primary);
    await expect(rows.locator('td.accent').first()).toHaveCSS('font-weight', '600');
    await fits(spectator);
  }
  await spectator.setViewportSize({ ...desktop, height: 1200 });
  await spectator.evaluate(() => window.scrollTo(0, 0));
  await predealShot(spectator, 'boards-desktop');

  for (const card of cards) {
    await visit(card.player);
    const target = button(phone, card.teammates[0].name);
    await answerConfirm(target);
    await expect(target).toHaveAttribute('aria-pressed', 'true');
    await expect(target).toBeDisabled();
  }
  await button(page, '身分與指認').click();
  await expect(page.getByText('已投票 24 / 24 人')).toBeVisible({ timeout: 15000 });
  expect((await snapshot()).jungleCup?.reveal).toBeUndefined();
  await answerConfirm(button(page, '揭曉結果'));
  await expect(page.getByRole('heading', { name: '已揭曉結果' })).toBeVisible();
  await button(spectator, '探員').click();
  await expect(spectator.locator('.jungle-players tbody tr')).toHaveCount(18, { timeout: 15000 });
  await button(spectator, '間諜').click();
  await expect(spectator.locator('.jungle-players tbody tr')).toHaveCount(6);
  await viewer.close();
});
