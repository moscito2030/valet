import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TableScoreReview } from '../components/table-score-review';
import { chicagoScore } from '../lib/chicago';
import { ChicagoMatches } from '../components/chicago-matches';
import { ChicagoTrend } from '../components/chicago-charts';
import { resultKey, type BridgeEvent, type ResultInput } from '../lib/model';
import { ChicagoPairResults } from '../components/chicago-pair-results';
import { ChicagoCardHeader, ChicagoSeating, chicagoCard } from '../app/club/chicago';
import type { OutboxEntry } from '../lib/club-outbox';
import ClubPage from '../app/club/page';
import { ClubAdmin } from '../components/club-admin';
import { CreateStageDialog } from '../components/event-dialogs';
import { ChicagoStandings } from '../components/chicago-standings';
import { ChicagoSettings, readChicagoConfig } from '../components/chicago-settings';
import { ChicagoChange, ChicagoDetail } from '../components/chicago-result';
import Scoreboard from '../components/scoreboard';
import { chicagoSchema } from '../lib/chicago-schema';
import { clubConfirmationKey, clubReviewVersion } from '../lib/club-confirmation';
import { audienceEvent, clubView } from '../lib/club-view';
import { applyMutation, createEvent } from '../lib/events';
import { publicTag, publicVersion } from '../lib/public-version';
import { eventProgress } from '../lib/round-progress';
import { contractScore, project, storedWithProjection } from '../lib/scoring';
import { localClubStatus } from '../lib/storage/club-status';
import { adminResponse } from '../lib/storage/normalized';
import { withRenderedView } from './helpers/render-view';

const fixture = (names = ['林甲 / 陳乙', '李丙 / 張丁', '王戊 / 吳己']) =>
  createEvent({
    name: '手洗測試',
    kind: 'pairs',
    gameMode: 'chicago',
    chicago: { baseDivisor: 40 },
    names,
    date: '2026-12-01',
    venue: '',
  });

function mockScoreboard(
  t: TestContext,
  read: () => { event: BridgeEvent; stageRevision?: number },
  director = true,
) {
  let admin = true;
  return t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') {
      if (options?.method === 'DELETE') admin = false;
      return Response.json({ admin, director: admin && director });
    }
    const { event, stageRevision } = read();
    const tag = publicTag(event.revision, event.competition?.revision, event.revision);
    if (url === '/api/events')
      return Response.json({ events: [{ id: event.id, status: event.status }] });
    if (url.includes('/progress?'))
      return Response.json({ ...eventProgress(event), snapshotTag: `"${tag}"` });
    if (url.endsWith('/standings/' + tag))
      return Response.json(audienceEvent(event), {
        headers: { 'X-Valet-Public-Version': publicVersion },
      });
    assert.ok(admin);
    if (url.endsWith('/status'))
      return Response.json(localClubStatus(event, null, null, stageRevision));
    assert.equal(url, '/api/admin/events/' + event.id);
    return adminResponse({ ...storedWithProjection(event, []), stageRevision }, director, null);
  });
}

function chicagoDetailRows() {
  return Array.from(document.querySelectorAll('dialog[open] .chicago-detail dl > div'), (row) =>
    Array.from(row.children, (cell) => cell.textContent!.trim()),
  );
}

test('Chicago detail defaults to north-south and reverses every amount and HCP total for east-west', async () => {
  const result = {
    level: 4, strain: 'H', doubled: 1, declarer: 'S', tricks: 11, nsScore: 450,
    hcp: { N: 12, E: 8, S: 14, W: 6 },
  } as const;
  const props = {
    number: 1, round: 4, base: 800, result, score: chicagoScore(result, 800), onClose() {},
  };
  await withRenderedView(async ({ render }) => {
    await render(createElement(ChicagoDetail, props));
    const dialog = document.querySelector('dialog[open]')!;
    assert.equal(dialog.querySelector('h2')!.textContent, '牌 1 · 第 4 圈');
    assert.ok(dialog.querySelector('button[aria-label="關閉"]'));
    assert.equal(dialog.querySelector('.chicago-deal')!.textContent, '北發牌 · 雙方無身價');
    const contract = dialog.querySelector('.contract[data-suit="H"]')!.textContent!;
    assert.match(contract, /^4.*南 \+1$/);
    assert.deepEqual(chicagoDetailRows(), [
      [contract, '+450'], ['IMP', '+10'], ['點力差 26：14', '+6'],
      ['我方收益', '+4'], ['800 × (+4)', '+3,200'],
    ]);
    assert.doesNotMatch(dialog.textContent!, /大牌點|單位差|南北|東西|結算|底注|原始分/);
    await render(createElement(ChicagoDetail, { ...props, ns: false }));
    assert.deepEqual(chicagoDetailRows(), [
      [contract, '−450'], ['IMP', '−10'], ['點力差 14：26', '−6'],
      ['我方收益', '−4'], ['800 × (−4)', '−3,200'],
    ]);
  });
});

test('Chicago public tabs, trend highlighting and row navigation work across director sessions', async (t) => {
  const started = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  const partial = applyMutation(started, {
    action: 'results',
    reason: '測試',
    revision: started.event.revision,
    requestId: randomUUID(),
    results: [
      {
        assignmentId: 'r1t1',
        board: 1,
        level: 4,
        strain: 'H',
        doubled: 1,
        declarer: 'N',
        tricks: 10,
        lead: '',
        hcp: { N: 12, E: 8, S: 12, W: 8 },
      },
    ],
  });
  const { event } = applyMutation(partial, {
    action: 'club-finalize',
    round: 1,
    force: true,
    reason: '取消缺牌',
    requestId: randomUUID(),
    revision: partial.event.revision,
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = mockScoreboard(t, () => ({ event }));
  const progressReads = () =>
    requests.mock.calls.filter((call) => String(call.arguments[0]).includes('/progress?')).length;
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(Scoreboard));
    assert.equal(document.querySelector('[popovertarget="movement-information"] .stat-detail')!.textContent,
      `每圈 ${event.boardsPerRound} 副`);
    assert.match(document.querySelector('#movement-information')!.textContent!,
      /正資產，合計除以 40，向上取到 50 的倍數。雙方都沒有正資產時，底注為 0.*已開圈的底注維持原值。.*滿貫彩池.*資產無下限/);
    const standings = () => document.querySelector('.chicago-standings');
    assert.ok(standings()!.matches('.league-panel'));
    assert.ok(standings()!.querySelector('.panel-heading h3 + .search input'));
    assert.deepEqual(
      Array.from(
        standings()!.querySelectorAll('.pair-ranking-table thead th'),
        (th) => th.textContent,
      ),
      ['名次', '搭檔', '資產', '佔比'],
    );
    assert.equal(document.querySelector('.round-picker'), null);
    assert.deepEqual(
      Array.from(standings()!.querySelectorAll('.rank small'), (n) => n.textContent),
      ['—', '—', '—'],
    );
    assert.deepEqual(
      Array.from(standings()!.querySelectorAll('.big-score'), (n) => n.textContent),
      ['12,000', '10,000', '7,000'],
    );
    const panel = standings()!.closest('.panel')!;
    assert.ok(panel.nextElementSibling?.matches('.panel.chicago-trend'));
    assert.equal(panel.querySelector('.table-footer, .live-dot'), null);
    assert.doesNotMatch(document.body.textContent!, /即時更新排行榜|逐副更新|各桌收齊後更新/);
    const refresh = document.querySelector('.event-refresh-button')!;
    assert.equal(refresh.textContent, '更新');
    assert.equal(refresh.childElementCount, 0);
    assert.equal(refresh.hasAttribute('title'), false);
    await act(async () => t.mock.timers.tick(9999));
    assert.equal(progressReads(), 1);
    await act(async () => t.mock.timers.tick(1));
    assert.equal(progressReads(), 2);
    assert.equal(document.querySelectorAll('.chicago-series').length, 3);
    assert.equal(document.querySelectorAll('.chicago-bar').length, 3);
    const legend = document.querySelectorAll<HTMLButtonElement>('.chicago-legend button');
    await act(async () => legend[1].click());
    assert.equal(legend[1].getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('.chicago-series')!.getAttribute('opacity'), '0.14');
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.chicago-trend .button')!.click(),
    );
    assert.ok(document.querySelector('.chicago-trend [hidden]'));
    await act(async () =>
      document
        .querySelector<HTMLTableRowElement>('.chicago-standings tbody tr:nth-child(3)')!
        .click(),
    );
    assert.equal(new URLSearchParams(location.search).get('person'), 'p2');
    const results = document.querySelector('.chicago-pair')!;
    assert.equal(results.querySelector('.panel-heading h3')!.textContent, '搭檔成績');
    assert.ok(results.nextElementSibling?.matches('.panel.chicago-candles'));
    assert.match(document.querySelector('.participant-picker-trigger')!.textContent!, /李丙/);
    assert.equal(results.querySelector('tbody th, [colspan]'), null);
    assert.deepEqual(
      Array.from(results.querySelectorAll('thead th'), (n) => n.textContent),
      ['桌次', '牌號', '方向', '對手', '合約', '己方原始分', '變動'],
    );
    const [board, ...empty] = results.querySelectorAll<HTMLTableRowElement>('.chicago-board');
    assert.equal(empty.length, 3);
    assert.equal(board.cells[2].textContent, '東西');
    assert.match(board.querySelector('.opponent-name')!.textContent!, /林甲/);
    assert.equal(board.querySelector('.contract[data-suit="H"] small')!.textContent, '北 =');
    assert.equal(board.cells[5].textContent, '−420');
    assert.equal(board.querySelector('.chicago-loss')!.textContent, '−2,500');
    assert.doesNotMatch(board.textContent!, /莊|東西付南北|點力差|IMP/);
    for (const row of empty) {
      assert.deepEqual(
        Array.from(row.cells)
          .slice(4)
          .map((cell) => cell.textContent),
        ['取消', '—', '—'],
      );
      assert.equal(row.querySelector('[aria-haspopup="dialog"]'), null);
      await act(async () => row.click());
      assert.equal(document.querySelector('dialog[open]'), null);
    }
    await act(async () => board.querySelector<HTMLButtonElement>('.text-button')!.click());
    const dialog = document.querySelector('dialog[open]')!;
    assert.equal(
      dialog.querySelector('.contract')!.outerHTML,
      board.querySelector('.contract')!.outerHTML,
    );
    assert.deepEqual(chicagoDetailRows(), [
      [board.querySelector('.contract')!.textContent, '−420'], ['IMP', '−9'], ['點力差 16：24', '−4'],
      ['我方收益', '−5'], ['500 × (−5)', '−2,500'],
    ]);
    assert.equal(button('更正此副'), undefined);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="關閉"]')!.click());
    assert.equal(document.querySelectorAll('.chicago-candles .chicago-loss').length, 2);
    const trigger = results.querySelector<HTMLButtonElement>('.participant-picker-trigger')!;
    const options = results.querySelector<HTMLElement>('.participant-options')!;
    // Simulate the browser returning focus when the native popover closes.
    options.hidePopover = () => trigger.focus();
    await act(async () => options.querySelector('button')!.click());
    assert.equal(document.activeElement, trigger);
    assert.match(trigger.textContent!, /林甲/);
    assert.equal(results.querySelector('.player-raw-score')!.textContent, '+420');
    const roundsTab = document.querySelectorAll<HTMLButtonElement>('.mobile-tabs button')[1];
    await act(async () => roundsTab.click());
    assert.equal(new URLSearchParams(location.search).get('view'), 'rounds');
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 1 圈');
    assert.ok(document.querySelector('.round-picker > .icon-button[aria-label="下一圈"]'));
    assert.equal(document.querySelectorAll('.round-picker-grid button').length, event.rounds);
    const [match, bye] = document.querySelectorAll('.chicago-matches .match-card');
    assert.match(match.textContent!, /第 1 桌 · 底注 500/);
    assert.equal(match.querySelector('.chicago-stake')!.textContent, '南北 500 × (+5) = +2,500');
    assert.match(
      match.querySelector('.team-home')!.textContent!,
      /林甲.*南北 · 賽前 10,00012,000\+2,000/,
    );
    assert.match(
      match.querySelector('.team-away')!.textContent!,
      /李丙.*東西 · 賽前 10,0007,000−3,000/,
    );
    assert.match(bye.textContent!, /輪空.*王戊.*10,000/);
    assert.equal(bye.querySelector('.chicago-stake'), null);
    assert.equal(bye.querySelector('button.match-meta'), null);
    const heading = match.querySelector<HTMLButtonElement>('button.match-meta')!;
    assert.equal(heading.getAttribute('aria-haspopup'), 'dialog');
    assert.doesNotMatch(heading.textContent!, /〉/);
    await act(async () => heading.click());
    const table = document.querySelector('dialog[open]')!;
    assert.equal(table.querySelector('h2')!.textContent, '第 1 圈 · 第 1 桌');
    const [played, ...cancelled] = table.querySelectorAll<HTMLButtonElement>('button.chicago-board');
    assert.equal(played.querySelector('.chicago-raw-score')!.textContent, '+420');
    assert.equal(played.querySelector('.chicago-gain')!.textContent, '+2,500');
    assert.equal(cancelled.length, 3);
    assert.ok(cancelled.every(row => row.disabled && row.textContent?.includes('取消')));
    await act(async () => played.click());
    const detail = table.querySelector('dialog[open]')!;
    assert.equal(detail.querySelector('h2')!.textContent, '牌 1 · 第 1 圈');
    assert.deepEqual(chicagoDetailRows(), [
      [played.querySelector('.contract')!.textContent, '+420'], ['IMP', '+9'], ['點力差 24：16', '+4'],
      ['我方收益', '+5'], ['500 × (+5)', '+2,500'],
    ]);
    assert.equal(button('更正此副'), undefined);
    await act(async () => detail.querySelector<HTMLButtonElement>('[aria-label="關閉"]')!.click());
    assert.equal(table.querySelector('dialog'), null);
    assert.ok(table.isConnected);
    await act(async () => table.querySelector<HTMLButtonElement>('[aria-label="關閉"]')!.click());
    assert.equal(document.querySelector('dialog'), null);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="下一圈"]')!.click(),
    );
    assert.equal(new URLSearchParams(location.search).get('round'), '2');
    assert.match(document.querySelector('.chicago-matches')!.textContent!, /本圈賽程尚未公布/);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="上一圈"]')!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.match-card:last-child .match-team-link')!.click(),
    );
    assert.equal(new URLSearchParams(location.search).get('person'), 'p3');
    assert.match(document.querySelector('.chicago-pair')!.textContent!, /輪空/);
    assert.equal(document.querySelector('.chicago-pair table'), null);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
    assert.ok(document.querySelector('.admin-panel'));
    const tabs = document.querySelectorAll<HTMLButtonElement>('.mobile-tabs button');
    assert.deepEqual(
      Array.from(tabs, (tab) => tab.textContent),
      ['總排名', '圈次與對戰', '搭檔成績'],
    );
    await act(async () => tabs[0].click());
    assert.ok(standings());
    assert.equal(document.querySelector('.admin-panel'), null);
    assert.equal(document.querySelectorAll('.mobile-tabs button').length, 3);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.ok(button('賽事管理'));
    assert.ok(standings());
    assert.equal(document.querySelectorAll('.mobile-tabs button').length, 3);
  });
});

test('Only the Chicago director tab follows provisional standings across table updates', async (t) => {
  const stage = createEvent({
    name: '手洗測試',
    kind: 'pairs',
    gameMode: 'chicago',
    date: '2026-12-01',
    venue: '',
    names: ['甲', '乙', '丙', '丁'],
    chicago: { baseDivisor: 40, liveStandings: true },
  });
  const started = applyMutation(storedWithProjection(stage, []), {
    action: 'chicago-next',
    reason: '測試',
    requestId: randomUUID(),
    revision: stage.revision,
  });
  const score = (board: number): ResultInput => ({
    assignmentId: 'r1t1',
    board,
    level: board === 1 ? 4 : 6,
    strain: board === 1 ? 'H' : 'NT',
    doubled: 1,
    declarer: 'N',
    tricks: board === 1 ? 10 : 12,
    lead: '',
    hcp: { N: 10, E: 10, S: 10, W: 10 },
  });
  let stored = applyMutation(started, {
    action: 'results',
    reason: '測試',
    requestId: randomUUID(),
    revision: started.event.revision,
    results: [score(3), score(1)],
  });
  const { id } = stage;
  let stageRevision = started.event.revision;
  mockScoreboard(t, () => ({ event: stored.event, stageRevision }));
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + id);
    Object.defineProperty(document, 'hidden', { value: false });
    await render(createElement(Scoreboard));
    const values = () =>
      Array.from(document.querySelectorAll('.chicago-ranking .big-score'), (el) => el.textContent);
    const published = Array(4).fill('9,500');
    const poll = () =>
      act(async () => {
        document.dispatchEvent(new window.Event('visibilitychange'));
      });
    const open = async () => {
      await act(async () => button('登入身分：裁判')!.click());
      await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
      assert.ok(button('裁判排行榜'));
      await act(async () => button('裁判排行榜')!.click());
    };
    assert.deepEqual(values(), published);
    await open();
    assert.match(
      document.querySelector('.admin-panel .chicago-standings')!.textContent!,
      /逐副更新/,
    );
    assert.equal(document.querySelector('dialog[open]'), null);
    assert.deepEqual(values(), ['21,000', '9,500', '9,500', '−2,000']);

    stored = applyMutation(stored, {
      action: 'chicago-config',
      chicago: chicagoSchema.parse({ ...stage.chicago, liveStandings: false }),
      reason: '測試',
      requestId: randomUUID(),
      revision: stored.event.revision,
    });
    stageRevision = stored.event.revision;
    await poll();
    assert.match(document.querySelector('.chicago-standings')!.textContent!, /各桌收齊後更新/);
    assert.deepEqual(values(), published);

    // A table write advances only the receipt revision. Reload the full ranking.
    stored = applyMutation(stored, {
      action: 'results',
      reason: '測試',
      requestId: randomUUID(),
      revision: stored.event.revision,
      results: [score(4), score(2)],
    });
    await poll();
    const complete = ['36,000', '9,500', '9,500', '−17,000'];
    assert.deepEqual(values(), complete);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.mobile-tabs button')!.click(),
    );
    assert.deepEqual(values(), published);
    assert.equal(button('裁判排行榜'), undefined);
    await open();
    assert.deepEqual(values(), complete);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.equal(document.querySelector('.admin-panel'), null);
    assert.deepEqual(values(), published);
    assert.doesNotMatch(Object.values(localStorage).join(''), /"score":(21000|-2000|36000|-17000)/);
  });
});

test('Chicago staff cannot open the director ranking', async (t) => {
  const event = fixture();
  mockScoreboard(t, () => ({ event }), false);
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    await act(async () => button('登入身分：賽務')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
    assert.ok(button('裁判更正成績'));
    assert.equal(button('裁判排行榜'), undefined);
    assert.equal(document.querySelector('.chicago-standings'), null);
  });
});

test('large Chicago losses keep the minus in the compact amount and full title', () => {
  const html = renderToStaticMarkup(createElement(ChicagoChange, { delta: -1_000_000_000 }));
  assert.match(html, /title="−1,000,000,000">−/);
});

test('Chicago stage dialog and director controls use club defaults and exclude duplicate options', async () => {
  const checkStandingsNote = () => {
    const label = document.querySelector('[name=liveStandings]')!.closest('label')!;
    assert.equal(label.textContent, '即時更新排行榜（僅裁判）');
    assert.equal(label.nextElementSibling?.textContent, '開啟後逐副計入，關閉時等各桌收齊。');
  };
  await withRenderedView(async ({ render }) => {
    await render(
      createElement(CreateStageDialog, {
        competition: { name: '測試', id: 'demo', venue: '', hasStages: false, revision: 1 },
        onCreated: async () => {},
        onClose: () => {},
        onRefresh: async () => {},
      }),
    );
    const mode = document.querySelector('select')!;
    await act(async () => {
      mode.value = 'chicago';
      mode.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const form = new FormData(document.querySelector('form')!);
    assert.deepEqual(readChicagoConfig(form).data, chicagoSchema.parse({}));
    assert.equal(form.get('baseDivisor'), '80');
    form.set('initialBankroll', '');
    assert.equal(readChicagoConfig(form).success, false);
    form.set('initialBankroll', '0');
    assert.equal(readChicagoConfig(form).success, true);
    form.set('baseDivisor', '0');
    assert.equal(readChicagoConfig(form).success, false);
    assert.deepEqual(
      Array.from(document.querySelectorAll('.chicago-fields .field'), el => el.firstChild!.textContent),
      ['初始資產', '底注除數', '最小賭注', '單副單位上限', '圈數', '每圈副數'],
    );
    checkStandingsNote();
    assert.doesNotMatch(document.body.textContent!, /CrossIMP|Double Winner/);
  });
  const stage = fixture();
  const admin = (event: typeof stage) =>
    renderToStaticMarkup(
      createElement(ClubAdmin, {
        event: { ...event, canDirect: true, projection: project(event) },
        save: async () => true,
        reload: async () => ({ ...event, projection: project(event) }),
      }),
    );
  assert.match(admin(stage), /產生下一圈（瑞士配對）/);
  const playing = applyMutation(storedWithProjection(stage, []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  }).event;
  assert.match(admin(playing), /待處理 1 桌/);
  assert.match(admin(playing), /輪空 · 王戊/);
  await withRenderedView(async ({ render, button }) => {
    let saved: Record<string, unknown> | undefined;
    const settings = (section: 'scoring' | 'schedule' | 'standings') =>
      createElement(ChicagoSettings, {
        section,
        event: { ...playing, canDirect: true, projection: project(playing) },
        busy: false,
        save: async (payload) => {
          saved = payload;
          return true;
        },
      });
    await render(settings('scoring'));
    assert.equal(document.querySelectorAll('.chicago-fields input[readonly]').length, 4);
    assert.equal(document.querySelector('[name=liveStandings]'), null);
    await render(settings('schedule'));
    assert.equal(document.querySelectorAll('.chicago-fields input[readonly]').length, 2);
    assert.equal(button('儲存賽程'), undefined);
    await render(settings('standings'));
    assert.equal(document.querySelector('.chicago-fields'), null);
    checkStandingsNote();
    await act(async () =>
      document.querySelector<HTMLInputElement>('[name=liveStandings]')!.click(),
    );
    await act(async () => button('儲存排行榜設定')!.click());
    assert.equal(saved?.action, 'chicago-config');
    assert.deepEqual(saved.chicago, chicagoSchema.parse({ baseDivisor: 40, liveStandings: true }));
  });
});

test('Chicago pairing waits for confirmation and warns about locking scoring on the first round', async (t) => {
  const stage = fixture();
  const event = { ...stage, canDirect: true, projection: project(stage) };
  const save = t.mock.fn(async (_payload: Record<string, unknown>) => true);
  await withRenderedView(async ({ render, button }) => {
    let accept = false;
    const confirm = t.mock.method(window, 'confirm', () => accept);
    const props = { event, save, reload: async () => event };
    const pair = () => button('產生下一圈（瑞士配對）')!.click();
    await render(createElement(ClubAdmin, { ...props, disabled: true }));
    await act(pair);
    assert.equal(confirm.mock.callCount(), 0);
    await render(createElement(ClubAdmin, props));
    await act(pair);
    assert.equal(confirm.mock.calls[0].arguments[0], '產生第 1 圈配對？\n配對後立即開始收分，無法撤回。計分設定將鎖定。');
    assert.equal(document.querySelector('dialog[open]'), null);
    assert.equal(save.mock.callCount(), 0);

    accept = true;
    await act(pair);
    assert.equal(save.mock.callCount(), 1);
    assert.equal(save.mock.calls[0].arguments[0].action, 'chicago-next');

    const next = { ...event, revision: event.revision + 1, currentRound: 1, club: { ...event.club!, finalized: [1] } };
    await render(createElement(ClubAdmin, { ...props, event: next }));
    await act(pair);
    assert.equal(confirm.mock.calls[2].arguments[0], '產生第 2 圈配對？\n配對後立即開始收分，無法撤回。');
    assert.equal(save.mock.callCount(), 2);
  });
});

function chicagoHcpCross() {
  const group = document.querySelector('fieldset.hcp-fields')!;
  assert.equal(group.querySelector('legend')!.textContent, '四家大牌點（必填）');
  const cross = group.querySelector('.hcp-cross');
  assert.ok(cross);
  assert.equal(cross.children.length, 4);
  const field = (seat: string, name: string) => {
    const label = cross.querySelector(`:scope > label.field.hcp-${seat}`)!;
    assert.equal(label.textContent, name);
    const input = label.querySelector('input')!;
    assert.equal(input.getAttribute('aria-label'), `${name}家大牌點`);
    assert.ok(input.matches('[type="number"][inputmode="numeric"][min="0"][max="40"][step="1"][required]'));
    return input;
  };
  return {
    N: field('N', '北'), W: field('W', '西'), E: field('E', '東'), S: field('S', '南'),
    total: group.querySelector('[aria-live="polite"]')!,
  };
}

async function setHcp(input: HTMLInputElement, value: number | '') {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      String(value),
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('Chicago card opens empty rows for entry and saved rows for details and versioned correction', async (t) => {
  let stored = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  let scores = 0;
  let pair = 'p1';
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => {
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.seating) stored.event.assignments[0].seating = { ns: { swapped: false } };
      else {
        assert.equal(body.baseVersion, scores);
        scores++;
        stored = applyMutation(stored, {
          action: 'results',
          results: [body.result],
          reason: '測試',
          revision: stored.event.revision,
          requestId: body.requestId,
        });
      }
      return Response.json({ ok: true });
    }
    return Response.json(
      clubView(stored.event, pair, undefined, { [resultKey('r1t1', 1)]: scores }),
    );
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '/club?event=test#fixture');
    await render(createElement(ClubPage));
    assert.match(document.body.textContent!, /第 1 桌.*第 1 圈 · 底注 500/s);
    assert.doesNotMatch(document.body.textContent!, /牌號/);
    const matchup = () =>
      Array.from(document.querySelectorAll('.chicago-seating > div'), (side) => side.textContent);
    assert.deepEqual(matchup(), ['南北林甲 / 陳乙9,500', '東西李丙 / 張丁9,500']);
    assert.equal(
      document.querySelector<HTMLElement>('.chicago-seating [aria-current] strong')!.title,
      '林甲 / 陳乙',
    );
    await act(async () => button('入座完成')!.click());
    const links = Array.from(document.links).filter((link) =>
      link.textContent?.includes('公開記分板'),
    );
    assert.equal(links.length, 1);
    assert.equal(button('公開記分板'), undefined);
    const [scoreboard] = links;
    assert.ok(scoreboard.matches('.club-page > .club-footer-links:last-child > a'));
    assert.equal(document.querySelector('header a[href="/manual/players.html"]'), null);
    const manual = scoreboard.nextElementSibling as HTMLAnchorElement;
    assert.equal(manual.textContent, '收分操作手冊↗\uFE0E');
    assert.equal(manual.getAttribute('href'), '/manual/players.html');
    assert.equal(manual.target, '_blank');
    assert.equal(manual.rel, 'noopener noreferrer');
    assert.equal(scoreboard.getAttribute('href'), `/?event=${stored.event.id}&view=standings`);
    assert.equal(scoreboard.target, '_blank');
    assert.equal(scoreboard.rel, 'noopener noreferrer');
    const boards = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('.chicago-boards .chicago-board'));
    const card = document.querySelector('.chicago-scorecard')!;
    const heading = card.querySelector('.chicago-heading')!.textContent!;
    assert.match(heading, /^第 1 圈 · 第 1 桌\s*底注 500\s*彩池 1,000$/);
    assert.deepEqual(
      Array.from(card.querySelectorAll('.chicago-matchup > div'), (side) => side.textContent),
      ['南北 · 我方林甲 / 陳乙', '東西李丙 / 張丁'],
    );
    assert.ok(card.querySelector('.chicago-matchup + .chicago-boards'));
    assert.doesNotMatch(
      document.body.textContent!,
      /牌號|未收分|尚未輸入|待輸入完成|即時更新排行榜|各桌收齊後更新/,
    );
    assert.deepEqual(
      boards().map((row) => row.textContent),
      ['牌 1—', '牌 2—', '牌 3—', '牌 4—'],
    );
    assert.ok(boards().every((row) => row.matches('.is-empty') && row.querySelector('svg')));
    assert.equal(new Set(boards().map((row) => row.className)).size, 1);
    await act(async () => boards()[3].click());
    assert.match(document.querySelector('dialog[open]')!.textContent!, /牌 4 · /);
    await act(async () => button('取消輸入')!.click());
    assert.equal(document.querySelector('dialog[open]'), null);
    await act(async () => boards()[0].click());
    assert.ok(document.querySelector('dialog[open] #club-score-editor'));
    assert.equal(document.querySelectorAll('#club-score-editor .contract-entry button:enabled').length, 8);
    await act(async () => button('Pass')!.click());
    const save = () => document.querySelector<HTMLButtonElement>('#club-score-editor .button.primary')!;
    assert.equal(save().textContent, '儲存 Pass');
    assert.ok(save().disabled);
    const fields = chicagoHcpCross();
    await setHcp(fields.N, 12);
    await setHcp(fields.W, 7);
    await setHcp(fields.E, 8);
    await setHcp(fields.S, 11);
    assert.match(fields.total.textContent!, /38 點.*還差 2/);
    assert.ok(fields.total.classList.contains('error-text'));
    assert.ok(save().disabled);
    assert.equal(scores, 0);
    await setHcp(fields.W, 9);
    assert.equal(fields.total.textContent, '合計 40 點');
    assert.equal(save().disabled, false);
    await act(async () => save().click());
    assert.equal(scores, 1);
    assert.match(boards()[0].textContent!, /牌 1Pass原始分0損益−1,500/);
    assert.equal(boards()[0].querySelector('svg'), null);
    assert.equal(boards()[0].getAttribute('aria-haspopup'), 'dialog');
    assert.equal(card.querySelector('.chicago-heading')!.textContent, heading);
    assert.equal(card.querySelector('.chicago-total, .chicago-subtotal'), null);
    assert.equal(card.querySelectorAll('.is-empty svg').length, 3);
    assert.equal(button('更正'), undefined);
    await act(async () => boards()[0].click());
    assert.deepEqual(chicagoDetailRows(), [
      ['Pass', '0'], ['IMP', '0'], ['點力差 23：17', '+3'],
      ['我方收益', '−3'], ['500 × (−3)', '−1,500'],
    ]);
    await act(async () => button('更正此副')!.click());
    assert.ok(button('取消更正')?.closest('.modal-heading'));
    const { N, W, E, S } = chicagoHcpCross();
    assert.deepEqual([N.value, W.value, E.value, S.value], ['12', '9', '8', '11']);
    await setHcp(N, 14);
    await setHcp(E, 6);
    for (const label of ['1 階', '無將', '北', '剛好完成，7 墩']) {
      const chip = document.querySelector<HTMLButtonElement>(
        `#club-score-editor [aria-label="${label}"]`,
      );
      await act(async () => chip!.click());
    }
    assert.equal(save().textContent, '儲存 1NT 北 = · +90');
    assert.equal(document.querySelector('.club-score-preview'), null);
    await act(async () => save().click());
    assert.equal(scores, 2);
    assert.equal(boards()[0].querySelector('.chicago-raw-score')!.textContent, '+90');
    assert.equal(boards()[0].querySelector('.chicago-loss')!.textContent, '−1,000');
    assert.doesNotMatch(boards()[0].textContent!, /南北|東西/);
    assert.equal(document.querySelector('dialog[open]'), null);
    await act(async () => button('更改入座')!.click());
    assert.deepEqual(matchup(), ['南北林甲 / 陳乙8,500', '東西李丙 / 張丁10,500']);
    await act(async () => button('入座完成')!.click());
    assert.deepEqual(
      Array.from(
        document.querySelectorAll('.chicago-standings tbody td:last-child'),
        (cell) => cell.textContent,
      ),
      ['+500', '−', '−1,500'],
    );
    assert.doesNotMatch(document.body.textContent!, /北南|明手|\b(NS|EW)\b/);
  });
  pair = 'p2';
  stored.event.assignments[0].seating!.ew = { swapped: false };
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '/club?event=test#fixture');
    await render(createElement(ClubPage));
    const [saved, empty] = document.querySelectorAll<HTMLButtonElement>(
      '.chicago-boards .chicago-board',
    );
    assert.equal(
      document.querySelector('.chicago-matchup [aria-current] small')!.textContent,
      '東西 · 我方',
    );
    assert.ok(empty.disabled);
    assert.equal(empty.querySelector('svg'), null);
    assert.equal(empty.children[1].textContent, '');
    assert.equal(empty.children[2].textContent, '—');
    assert.equal(saved.querySelector('.chicago-raw-score')!.textContent, '−90');
    assert.equal(saved.querySelector('.chicago-gain')!.textContent, '+1,000');
    assert.doesNotMatch(saved.textContent!, /南北|東西/);
    await act(async () => saved.click());
    assert.deepEqual(chicagoDetailRows(), [
      ['1NT 北 =', '−90'], ['IMP', '−3'], ['點力差 15：25', '−5'],
      ['我方收益', '+2'], ['500 × (+2)', '+1,000'],
    ]);
    assert.equal(button('更正此副'), undefined);
  });
});

function chicagoWithPasses() {
  const started = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  return applyMutation(started, {
    action: 'results',
    results: [4, 3, 2, 1].map((board) => ({
      assignmentId: 'r1t1',
      board,
      level: 0,
      strain: 'NT' as const,
      declarer: 'N' as const,
      tricks: 0,
      doubled: 1 as const,
      lead: '',
      hcp: { N: 19, E: 2, S: 18, W: 1 },
    })),
    reason: '測試',
    revision: started.event.revision,
    requestId: randomUUID(),
  }).event;
}

test('Chicago director corrections show each seat on the HCP cross and require 40 points even on Pass', async (t) => {
  const event = chicagoWithPasses();
  mockScoreboard(t, () => ({ event }));
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
    await act(async () => button('裁判更正成績')!.click());
    const { N, W, E, S, total } = chicagoHcpCross();
    assert.deepEqual([N.value, W.value, E.value, S.value], ['19', '1', '2', '18']);
    const save = button('儲存 Pass')!;
    const form = save.form!;
    assert.equal(form.querySelector('.score-preview'), null);
    assert.equal(form.querySelectorAll('.lead-ranks button').length, 13);
    assert.equal(form.querySelector('.contract-lead button:enabled'), null);
    assert.match(form.textContent!, /首引（選填）.*更正原因.*目前紀錄：Pass.*清除此副成績，回到未收分/s);
    assert.equal(save.disabled, false);
    await setHcp(W, 2);
    assert.match(total.textContent!, /41 點.*超出 1/);
    assert.ok(save.disabled);
    await setHcp(E, '');
    await setHcp(W, 3);
    assert.match(total.textContent!, /請填齊四家大牌點.*目前 40 點/);
    assert.ok(save.disabled);
    await setHcp(E, 0);
    assert.equal(total.textContent, '合計 40 點');
    assert.equal(save.disabled, false);
    const chip = (label: string) => form.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    for (const label of ['4 階', '紅心']) await act(async () => chip(label).click());
    assert.ok(chip('超 1 墩，11 墩').disabled && chip('首引方塊').disabled);
    for (const label of ['南', '首引方塊', '首引 T', '超 1 墩，11 墩']) await act(async () => chip(label).click());
    assert.equal(chip('首引 T').getAttribute('aria-checked'), 'true');
    assert.equal(save.textContent, '儲存 4♥︎ 南 +1 · +450');
    assert.equal(save.disabled, false);
  });
});

test('整圈結算後才在南北、東西各自的方位旁列彩金，總計與本圈增減一致', async () => {
  const event = chicagoWithPasses();
  const table = event.assignments[0];
  for (const board of event.boards) {
    const result = event.results[resultKey(table.id, board.number)];
    result.level = 6;
    result.tricks = 12;
    result.declarer = board.number === 2 ? 'W' : 'N';
    result.hcp = { N: 10, E: 10, S: 10, W: 10 };
    result.nsScore = contractScore(result, board.vulnerability);
  }
  await withRenderedView(async ({ render }) => {
    const header = async (pair: string) => {
      const view = clubView(event, pair);
      await render(createElement(ChicagoCardHeader, { view, card: chicagoCard(view), pending: false }));
    };
    await header('p2');
    assert.match(document.querySelector('.chicago-heading')!.textContent!, /彩池 1,000.*總計 −15,000/);
    assert.doesNotMatch(document.body.textContent!, /彩金/);
    event.club!.finalized = [1];
    await header('p2');
    assert.match(document.querySelector('.chicago-heading')!.textContent!, /彩池 0.*總計 −14,750/);
    const labels = () => Array.from(document.querySelectorAll('.chicago-matchup small'), el => el.textContent);
    assert.deepEqual(labels(), ['南北 · 彩金 +750', '東西 · 我方 · 彩金 +250']);
    await header('p1');
    assert.deepEqual(labels(), ['南北 · 我方 · 彩金 +750', '東西 · 彩金 +250']);
    assert.equal(document.querySelector('.chicago-total')!.textContent, '總計 +14,750');
    assert.match(JSON.stringify(clubView(event, 'p2').standings), /"1":-14750/);
  });
});

test('確認前收分卡計入底注與本桌每副損益', async (t) => {
  const event = chicagoWithPasses();
  event.assignments[0].seating = { ns: { swapped: false } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(clubView(event, 'p1')));
  await withRenderedView(async ({ render }) => {
    history.replaceState(null, '', '/club?event=test#fixture');
    await render(createElement(ClubPage));
    const rows = document.querySelectorAll<HTMLTableRowElement>('.chicago-standings tbody tr');
    assert.deepEqual(
      Array.from(rows, (row) => [row.cells[2].textContent, row.cells[4].textContent]),
      [
        ['39,500', '+29,500'],
        ['10,000', '−'],
        ['−20,500', '−30,500'],
      ],
    );
    assert.ok(rows[2].matches('[aria-current]'));
  });
});

test('Chicago director table review uses read-only scorecard rows and opens north-south details', async (t) => {
  const stage = chicagoWithPasses();
  const table = stage.assignments[0];
  const [first, , third, fourth] = table.boards.map(n => resultKey(table.id, n));
  const results = stage.results;
  results[third].status = 'cancelled';
  delete results[fourth];
  stage.club!.confirmations[clubConfirmationKey(stage, table)] = {
    at: stage.updatedAt, forced: false, previousReviewVersion: clubReviewVersion(stage, table),
  };
  results[first] = {
    ...results[first], level: 4, strain: 'H', declarer: 'S', tricks: 11, lead: 'DT',
    hcp: { N: 12, E: 8, S: 14, W: 6 }, nsScore: 450,
  };
  const event = { ...stage, canDirect: true, projection: project(stage) };
  const save = t.mock.fn(async () => true);
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(ClubAdmin, { event, save, reload: async () => event }));
    await act(async () => button('待處理 1 桌')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.club-progress-trigger')!.click());
    const review = document.querySelector('.table-score-review')!;
    assert.equal(review.closest('dialog')!.querySelector('h2')!.textContent, '第 1 圈 · 第 1 桌 成績核對');
    assert.deepEqual(Array.from(review.querySelectorAll('.table-score-review-name'), el => el.textContent),
      [table.ns, table.ew].map(id => stage.participants.find(p => p.id === id)!.name));
    assert.match(review.textContent!, /本桌尚未確認/);
    assert.doesNotMatch(review.textContent!, /第 1 副|首引|大牌點|南北 IMP|付東西|付南北|點力差/);
    assert.equal(review.querySelector('.table-score-review-board, .table-score-review-scores, .chicago-payment'), null);
    const rows = review.querySelectorAll<HTMLButtonElement>('.chicago-boards .club-board-result > .chicago-board');
    assert.equal(rows.length, 4);
    assert.equal(review.querySelectorAll('[data-corrected]').length, 1);
    assert.ok(rows[0].parentElement!.hasAttribute('data-corrected'));
    assert.equal(rows[0].querySelector('.chicago-raw-score')!.textContent, '+450');
    assert.equal(rows[0].querySelector('.chicago-gain')!.textContent, '+2,000');
    assert.equal(rows[1].querySelector('.contract')!.textContent, 'Pass');
    assert.equal(rows[1].querySelector('.chicago-raw-score')!.textContent, '0');
    assert.equal(rows[1].querySelector('.chicago-loss')!.textContent, '−7,500');
    assert.equal(rows[2].textContent, '牌 3取消');
    assert.equal(rows[3].textContent, '牌 4—');
    assert.ok(rows[2].disabled && rows[3].disabled);
    assert.equal(rows[3].querySelector('svg'), null);
    await act(async () => rows[0].click());
    const detail = review.querySelector('dialog[open]')!;
    assert.equal(detail.querySelector('h2')!.textContent, '牌 1 · 第 1 圈');
    assert.deepEqual(chicagoDetailRows(), [
      [rows[0].querySelector('.contract')!.textContent!, '+450'], ['IMP', '+10'], ['點力差 26：14', '+6'],
      ['我方收益', '+4'], ['500 × (+4)', '+2,000'],
    ]);
    assert.equal(button('更正此副'), undefined);
    await act(async () => { detail.dispatchEvent(new window.Event('cancel', { cancelable: true })); });
    assert.ok(review.isConnected);
    assert.equal(review.querySelector('dialog'), null);
    await act(async () => rows[1].click());
    assert.equal(chicagoDetailRows()[0][0], 'Pass');
    await act(async () => review.querySelector<HTMLButtonElement>('dialog button[aria-label="關閉"]')!.click());
    assert.ok(review.isConnected);
    assert.ok(button('取消本桌未登分牌局並確認成績'));
    assert.equal(save.mock.callCount(), 0);
  });
});

test('芝加哥收分卡、裁判核對與觀眾明細顯示全額輸贏，資產與總計含彩池繳款', async (t) => {
  const event = chicagoWithPasses();
  await withRenderedView(async ({ render }) => {
    await render(createElement(TableScoreReview, {
      event: { ...event, canDirect: true, projection: project(event) },
      assignment: event.assignments[0],
    }));
    const rows = document.querySelectorAll<HTMLButtonElement>('.table-score-review .chicago-board');
    assert.deepEqual(Array.from(rows, row => row.querySelector('strong')!.textContent),
      Array(4).fill('−7,500'));
    assert.equal(rows[3].querySelector('strong')!.className, 'chicago-loss');
    await act(async () => rows[2].click());
    assert.deepEqual(chicagoDetailRows(), [
      ['Pass', '0'], ['IMP', '0'], ['點力差 37：3', '+17'],
      ['我方收益', '−15'], ['500 × (−15)', '−7,500'],
    ]);
  });
  const hidden = audienceEvent(event);
  const matches = (view: typeof hidden) =>
    renderToStaticMarkup(
      createElement(ChicagoMatches, {
        event: view,
        round: 1,
        onPair: () => {},
      }),
    );
  const pair = (view: typeof hidden) =>
    createElement(ChicagoPairResults, {
      event: view,
      person: 'p1',
      picker: null,
      opponent: (id) => id,
    });
  assert.match(matches(hidden), /第 1 桌 · 底注 500.*4 \/ 4 副/);
  assert.doesNotMatch(matches(hidden), /賽前|暫計|IMP|10,000|7,500|30,000|chicago-stake|chicago-board|aria-haspopup="dialog"/);
  const pending = renderToStaticMarkup(pair(hidden));
  assert.match(pending, /本圈尚未結算/);
  assert.doesNotMatch(pending, /chicago-board|chicago-candles|30,000|7,500/);
  const settled = audienceEvent(
    applyMutation(storedWithProjection(event, []), {
      action: 'club-finalize',
      round: 1,
      force: true,
      reason: '比對結算',
      requestId: randomUUID(),
      revision: event.revision,
    }).event,
  );
  assert.match(matches(settled), /南北 500 × \(−60\) = .*−30,000/);
  await withRenderedView(async ({ render }) => {
    await render(pair(settled));
    const rows = document.querySelectorAll<HTMLTableRowElement>('.chicago-board');
    assert.deepEqual(
      Array.from(rows, (row) => row.cells[6].textContent),
      Array(4).fill('−7,500'),
    );
    assert.deepEqual(
      Array.from(document.querySelectorAll('.chicago-ohlc dd'), (el) => el.textContent),
      ['10,000', '10,000', '−20,500', '−20,500'],
    );
    await act(async () => rows[2].click());
    assert.deepEqual(chicagoDetailRows(), [
      ['Pass', '0'], ['IMP', '0'], ['點力差 37：3', '+17'],
      ['我方收益', '−15'], ['500 × (−15)', '−7,500'],
    ]);
  });
  event.assignments[0].seating = { ew: { swapped: false } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(clubView(event, 'p2')));
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '/club?event=test#fixture');
    await render(createElement(ClubPage));
    assert.doesNotMatch(document.querySelector('.chicago-scorecard')!.textContent!, /\d+\s*\/\s*\d+\s*副/);
    assert.equal(document.querySelector('.chicago-board svg'), null);
    assert.equal(document.querySelector('.chicago-total')!.textContent, '總計 +29,500');
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('button.chicago-board'));
    assert.deepEqual(
      rows.map((row) => row.querySelector('strong')!.textContent),
      Array(4).fill('+7,500'),
    );
    assert.equal(button('確認並鎖定')!.disabled, false);
    assert.ok(button('確認並鎖定')!.matches('.chicago-scorecard > .club-review:last-child .button.primary'));
    assert.doesNotMatch(document.body.textContent!, /本圈確認|請核對上方全部成績/);
    assert.equal(document.querySelector('.club-team-page, .club-team-review, .club-board-meta'), null);
    await act(async () => rows[2].click());
    assert.deepEqual(chicagoDetailRows(), [
      ['Pass', '0'], ['IMP', '0'], ['點力差 3：37', '−17'],
      ['我方收益', '+15'], ['500 × (+15)', '+7,500'],
    ]);
    assert.equal(button('更正此副'), undefined);
  });
});

test('Chicago seating keeps north-south first and all balances neutral, including negative and zero', async () => {
  const { event } = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  const view = clubView(event, 'p2');
  const name = '測試選手甲甲甲 / 測試選手乙乙乙';
  view.names!.ew = name;
  const ew = view.standings!.find((row) => row.id === 'p2')!;
  ew.score = -1300;
  await withRenderedView(async ({ render }) => {
    const match = () => render(createElement(ChicagoSeating, { view, side: 'ew' }));
    await match();
    const columns = document.querySelectorAll('.chicago-seating > div');
    assert.ok(columns[0].matches('.team-away'));
    assert.ok(columns[1].matches('.team-home[aria-current]'));
    assert.equal(columns[0].querySelector('b')!.textContent, '9,500');
    assert.equal(columns[1].querySelector('strong')!.title, name);
    assert.equal(columns[1].querySelector('b')!.textContent, '−1,300');
    const colored = () =>
      document.querySelector('.chicago-seating :is(.chicago-gain, .chicago-loss, .chicago-flat)');
    assert.equal(colored(), null);
    ew.score = 0;
    await match();
    assert.equal(columns[1].querySelector('b')!.textContent, '0');
    assert.equal(colored(), null);
  });
});

test('Chicago ranks use the last published table and preserve the club delta', async () => {
  await withRenderedView(async ({ render }) => {
    const rows = project(fixture()).standings;
    Object.assign(rows[0], { rank: 1, score: 10000, roundDeltas: { 2: 6000 } });
    Object.assign(rows[1], { rank: 2, score: 0, roundDeltas: { 2: -6000 } });
    Object.assign(rows[2], { rank: 3, score: -500, roundDeltas: { 2: 0, 3: 0 } });
    await render(createElement(ChicagoStandings, { rows, current: 3 }));
    assert.equal(document.querySelector('.round-picker'), null);
    assert.deepEqual(
      Array.from(document.querySelectorAll('.rank'), (n) => n.textContent),
      ['1▲1', '2▼1', '3—'],
    );
    assert.equal(document.querySelector('.rank .chicago-gain')!.textContent, '▲1');
    assert.equal(document.querySelector('.rank .chicago-loss')!.textContent, '▼1');
    assert.equal(document.querySelectorAll('.chicago-bar').length, 1);
    assert.match(document.querySelector('tbody tr')!.textContent!, /10,000100.0%/);
    assert.match(document.querySelector('.chicago-bankrupt')!.textContent!, /破產.*−500—/);
    await render(createElement(ChicagoStandings, { rows, current: 2, eventId: 'club' }));
    assert.equal(document.querySelector('thead th:last-child')!.textContent, '本圈');
    assert.equal(document.querySelector('.rank small'), null);
    assert.equal(document.querySelector('tbody td.chicago-gain')!.textContent, '+6,000');
  });
});

test('Chicago compares tied ranks across a round even for a pair on a bye', async () => {
  const [a, b, c] = project(fixture()).standings;
  const rows = [
    { ...a, score: 12000, rank: 1, roundDeltas: { 1: 0, 2: 2000 } },
    { ...b, score: 10000, rank: 2, roundDeltas: { 1: 0, 2: 0 } },
    { ...c, score: 8000, rank: 3, roundDeltas: { 1: 0, 2: -2000 } },
  ];
  await withRenderedView(async ({ render }) => {
    await render(createElement(ChicagoStandings, { rows, current: 2 }));
    const ranks = () => Array.from(document.querySelectorAll('.rank'), (n) => n.textContent);
    assert.deepEqual(ranks(), ['1—', '2▼1', '3▼2']);
    const search = document.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        c.id,
      );
      search.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    assert.deepEqual(ranks(), ['3▼2']);
    assert.equal(document.querySelector('.chicago-share-value')!.textContent, '26.7%');
  });
});

test('Chicago plots keep all scheduled positions when results arrive and leave future rounds empty', async () => {
  const event = audienceEvent(fixture());
  event.rounds = 8;
  const rows = event.projection.standings;
  rows[0].roundDeltas = { 1: 500, 3: -120000 };
  await withRenderedView(async ({ render }) => {
    const axis = () =>
      Array.from(document.querySelectorAll('.chicago-plot > text'), (label) => ({
        label: label.textContent,
        x: label.getAttribute('x'),
      }));
    const labels = Array.from({ length: event.rounds }, (_, i) => String(i + 1));
    const trend = (current: number) =>
      render(
        createElement(ChicagoTrend, {
          rows,
          current,
          initial: 10000,
          totalRounds: event.rounds,
        }),
      );
    await trend(1);
    const initial = axis();
    assert.deepEqual(
      initial.map((t) => t.label),
      labels,
    );
    assert.equal(document.querySelectorAll('.chicago-series circle').length, 2 * rows.length);
    await trend(2);
    assert.equal(document.querySelectorAll('.chicago-series circle').length, 2 * rows.length);
    await trend(3);
    assert.deepEqual(axis(), initial);
    assert.equal(document.querySelectorAll('.chicago-series circle').length, 4 * rows.length);
    const pair = (currentRound: number) =>
      render(
        createElement(ChicagoPairResults, {
          event: { ...event, currentRound },
          person: 'p1',
          picker: null,
          opponent: (id) => id,
        }),
      );
    await pair(1);
    const candles = axis();
    assert.deepEqual(
      candles.map((t) => t.label),
      labels,
    );
    assert.equal(document.querySelectorAll('.pair-chart-candle').length, 1);
    assert.equal(document.querySelector('.pair-chart-wick')!.getAttribute('x1'), candles[0].x);
    await pair(5);
    assert.deepEqual(axis(), candles);
    assert.equal(document.querySelectorAll('.pair-chart-candle').length, 5);
    assert.equal(document.querySelector('.chicago-candles .pair-score-chart-heading'), null);
  });
});

test('Chicago match headings multiply the stake by summed HCP-adjusted units', async () => {
  const event = audienceEvent(fixture(['甲', '乙', '丙', '丁']));
  const pass = (south: number) => ({
    level: 0, strain: 'NT', tricks: 0, declarer: 'N', doubled: 1, nsScore: 0,
    hcp: { N: 10, E: 10, S: south, W: 20 - south },
  } as const);
  const table = { table: 1, ns: 'p1', ew: 'p2' };
  event.currentRound = 2;
  event.chicagoTables = [
    { ...table, round: 1, base: 800, boards: [pass(13), pass(14)] },
    { table: 2, ns: 'p3', ew: 'p4', round: 1, base: 500, boards: [pass(10), pass(9)] },
    { ...table, round: 2, base: 550, boards: [pass(9), pass(7)] },
    { table: 2, ns: 'p3', ew: 'p4', round: 2, base: 400, boards: [pass(8), pass(14)] },
  ];
  await withRenderedView(async ({ render }) => {
    const heading = async (round: number) => {
      await render(createElement(ChicagoMatches, { event, round, onPair: () => {} }));
      return document.querySelector('.chicago-stake')!.textContent;
    };
    assert.equal(await heading(1), '南北 800 × (−7) = −5,600');
    assert.equal(await heading(2), '南北 550 × (+4) = +2,200');
    await act(async () => document.querySelectorAll<HTMLButtonElement>('button.match-meta')[1].click());
    assert.equal(document.querySelector('dialog h2')!.textContent, '第 2 圈 · 第 2 桌');
    const rows = document.querySelectorAll<HTMLButtonElement>('dialog .chicago-board');
    assert.equal(rows.length, 2);
    await act(async () => rows[1].click());
    assert.equal(document.querySelector('dialog dialog h2')!.textContent, '牌 2 · 第 2 圈');
    assert.deepEqual(chicagoDetailRows().at(-1), ['400 × (−4)', '−1,600']);
    await heading(1);
    assert.equal(document.querySelector('dialog'), null);
  });
});

test('Chicago distinguishes an empty round, a flat result and a zero stake', async () => {
  const event = audienceEvent(fixture());
  const pass = {
    level: 0,
    strain: 'NT' as const,
    tricks: 0,
    declarer: 'N' as const,
    doubled: 1 as const,
    nsScore: 0,
    hcp: { N: 11, E: 10, S: 10, W: 9 },
  };
  const table = { table: 1, ns: 'p1', ew: 'p2', base: 250 };
  event.currentRound = 3;
  event.chicagoTables = [
    { ...table, round: 1, boards: [pass, { ...pass, hcp: { N: 9, E: 10, S: 10, W: 11 } }] },
    { ...table, round: 2, base: 0, boards: [pass, 'cancelled'] },
    { ...table, round: 3, received: 0, total: 2 },
  ];
  await withRenderedView(async ({ render }) => {
    const matches = (round: number) =>
      render(createElement(ChicagoMatches, { event, round, onPair: () => {} }));
    await matches(1);
    assert.equal(document.querySelector('.chicago-stake')!.textContent, '南北 250 × (0) = 0');
    await matches(2);
    assert.equal(document.querySelector('.chicago-stake')!.textContent, '南北 0 × (−1) = 0');
    await matches(3);
    assert.equal(document.querySelector('.chicago-stake'), null);
    assert.match(document.querySelector('.match-meta')!.textContent!, /底注 250.*0 \/ 2 副/);
    assert.doesNotMatch(document.body.textContent!, /賽前|10,000|暫計/);
    event.chicagoTables![2] = { ...table, round: 3, boards: ['cancelled', 'cancelled'] };
    await matches(3);
    assert.match(document.querySelector('.match-meta')!.textContent!, /取消/);
    assert.equal(document.querySelector('.team-home b span')!.textContent, '9,500');
    assert.equal(document.querySelector('.team-home b small')!.textContent, '−250');
  });
});

test('Chicago chart selects each of six rounds with independent local board numbers', async () => {
  const event = audienceEvent(fixture());
  event.currentRound = 6;
  const pass = {
    level: 0,
    strain: 'NT' as const,
    tricks: 0,
    declarer: 'N' as const,
    doubled: 1 as const,
    nsScore: 0,
    hcp: { N: 11, E: 10, S: 10, W: 9 },
  };
  event.chicagoTables = Array.from({ length: 6 }, (_, i) => ({
    round: i + 1,
    table: 1,
    ns: 'p1',
    ew: 'p2',
    base: 100,
    boards: [pass, 'cancelled', pass, i === 5 ? null : pass],
  }));
  await withRenderedView(async ({ render }) => {
    await render(
      createElement(ChicagoPairResults, {
        event,
        person: 'p1',
        picker: null,
        opponent: (id) => id,
      }),
    );
    const candles = document.querySelectorAll<SVGGElement>('.pair-chart-candle');
    assert.equal(candles.length, 6);
    assert.equal(document.querySelectorAll('.chicago-round .chicago-board').length, 24);
    assert.equal(document.querySelectorAll('.chicago-round .even-round').length, 12);
    assert.equal(document.querySelector('.chicago-round th, .chicago-stake'), null);
    assert.equal(document.querySelectorAll('.chicago-round tr').length, 24);
    assert.deepEqual(
      Array.from(
        document.querySelectorAll('.chicago-round:last-child .chicago-board td:nth-child(2)'),
        (e) => e.textContent,
      ),
      ['1', '2', '3', '4'],
    );
    const values = () =>
      Array.from(document.querySelectorAll('.chicago-ohlc dd'), (d) => d.textContent);
    assert.deepEqual(values(), ['8,000', '8,000', '7,700', '7,700']);
    await act(async () => {
      candles[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(values(), ['10,000', '10,000', '9,600', '9,600']);
    await act(async () => {
      candles[1].dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    assert.deepEqual(values(), ['9,600', '9,600', '9,200', '9,200']);
    assert.equal(
      document.querySelector('.chicago-round[data-active="true"]')?.getAttribute('aria-label'),
      '第 2 圈',
    );
  });
});

test('Club totals replace pending corrections only once and use server values during conflicts', () => {
  const stage = applyMutation(storedWithProjection({ ...fixture(), boardsPerRound: 1 }, []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  const result = {
    assignmentId: 'r1t1',
    board: 1,
    level: 4,
    strain: 'H' as const,
    tricks: 10,
    declarer: 'N' as const,
    doubled: 1 as const,
    lead: '',
    hcp: { N: 12, E: 8, S: 12, W: 8 },
  };
  const { event } = applyMutation(stage, {
    action: 'results',
    reason: '測試',
    revision: stage.event.revision,
    requestId: randomUUID(),
    results: [result],
  });
  for (const liveStandings of [true, false]) {
    const view = clubView({ ...event, chicago: { ...event.chicago!, liveStandings } }, 'p2');
    const guide = renderToStaticMarkup(createElement(ChicagoSeating, { view, side: 'ew' }));
    assert.match(guide, /南北.*林甲.*12,000.*aria-current="true".*東西.*李丙.*7,000/);
    const card = chicagoCard(view);
    assert.equal(card.nsDelta, 2500);
    assert.equal(card.ns, false);
    assert.match(
      renderToStaticMarkup(createElement(ChicagoCardHeader, { view, card, pending: false })),
      /總計.*chicago-loss.*−3,000/,
    );
    const correction: OutboxEntry = {
      state: 'pending',
      createdAt: 0,
      ns: 'p1',
      ew: 'p2',
      table: '1',
      room: 'pairs',
      roundLabel: '1',
      submission: {
        requestId: randomUUID(),
        round: 1,
        baseVersion: 1,
        confirm: false,
        result: { ...result, level: 0, tricks: 0 },
      },
    };
    const pending = chicagoCard(view, [correction]);
    assert.equal(pending.played, 1);
    assert.equal(pending.nsDelta, -2000);
    assert.deepEqual(pending.standings.map((r) => r.score), [11500, 10000, 7500]);
    assert.deepEqual(card.standings.map((r) => r.score), [12000, 10000, 7000]);
    assert.match(
      renderToStaticMarkup(
        createElement(ChicagoCardHeader, { view, card: pending, pending: true }),
      ),
      /總計含待送.*chicago-gain.*\+1,500/,
    );
    assert.equal(chicagoCard(view, [{ ...correction, state: 'conflict' }]).nsDelta, 2500);
  }
});
