import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ClubPage from '../app/club/page';
import { clubView } from '../lib/club-view';
import { createEvent } from '../lib/events';
import { mutationSchema, resultKey, resultSchema, seatingSubmission, type Kind, type ResultInput } from '../lib/model';
import { contractScore } from '../lib/scoring';
import { createLocalRepository } from '../lib/storage/local';
import { tableDeviceKey } from '../lib/table-device';
import { seatTable } from '../lib/table-seating';
import { loadRoute } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { apply } from './helpers/knockout';

const js = readFileSync('public/club-legacy.js', 'utf8');
const html = readFileSync('public/club-legacy.html', 'utf8');
const css = readFileSync('public/club-legacy.css', 'utf8');
const markup = renderToStaticMarkup(createElement(ClubPage));
const inline = new JSDOM(markup).window.document.querySelector('script')!.textContent!;
const token = 'a'.repeat(64);
const id = 'legacy-test';
const endpoint = '/api/club/' + id;
const origin = 'https://valet.test';

test('both scripts parse as ES5, with no modern API calls or unsupported layout features', () => {
  // A lower output target alone can accept and transform modern syntax.
  const { parse } = require('next/dist/compiled/acorn');
  for (const source of [js, inline]) {
    parse(source, { ecmaVersion: 5 });
    assert.doesNotMatch(source, /\b(fetch|randomUUID|composedPath|customElements|attachShadow|URLSearchParams|forEach|padStart|replaceAll|flat|flatMap|at|includes|BigInt)\b/);
    assert.doesNotMatch(source, /Object\.(entries|values|fromEntries)\b|\bAbortController\s*\(/);
  }
  // Only the detector may check for the presence of these features.
  assert.doesNotMatch(js, /\b(AbortController|fromEntries|globalThis|Promise|Function)\b/);
  assert.doesNotMatch(css, /\b(grid|gap|inset)\b|\d+dvh|:has\(|\b(min|max|clamp)\(/);
  assert.match(html, /src="\/club-legacy\.js"/);
  assert.match(html, /href="\/club-legacy\.css"/);
  assert.ok(markup.indexOf(inline) < markup.indexOf('正在讀取'));
});

test('the SSR detector only replaces incompatible browsers and keeps the entire link', () => {
  for (const missing of ['noModule', 'AbortController', 'Promise', 'finally', 'globalThis', 'fromEntries', 'syntax', '']) {
    const replaced: string[] = [];
    const context = {
      window: { AbortController: true, Promise: true, globalThis: true },
      document: { createElement: () => missing === 'noModule' ? {} : { noModule: false } },
      location: { search: '?x=1&event=a%2Fb', hash: '#fragment', replace: (url: string) => replaced.push(url) },
    };
    const setup = missing === 'fromEntries' ? 'delete Object.fromEntries;'
      : missing === 'finally' ? 'delete Promise.prototype.finally;'
      : missing === 'syntax' ? 'Function = function () { throw new SyntaxError(); };'
      : 'delete window[' + JSON.stringify(missing) + '];';
    runInNewContext(setup + inline, context);
    assert.deepEqual(replaced, missing ? ['/club-legacy.html?x=1&event=a%2Fb#fragment'] : [], missing);
  }
});

test('modern /club markup hydrates in place with just the normal card request', async t => {
  const dom = new JSDOM('<div id="root">' + markup + '</div>', { url: origin + '/club?event=' + id + '#' + token });
  const { window } = dom;
  const globals = { window, document: window.document, location: window.location,
    localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(seated()));
  const warnings = t.mock.method(console, 'error', () => {});
  const container = window.document.getElementById('root')!;
  const initial = container.querySelector('main');
  const errors: unknown[] = [];
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(container, createElement(ClubPage), { onRecoverableError: e => errors.push(e) });
    });
    assert.equal(container.querySelector('main'), initial);
    assert.match(container.textContent!, /更改入座/);
    assert.deepEqual(errors, []);
    assert.deepEqual(warnings.mock.calls.map(call => call.arguments), []);
    assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [endpoint]);
  } finally {
    await act(async () => root?.unmount());
    window.close();
  }
});

class MockXHR {
  method = '';
  url = '';
  headers = new Headers();
  timeout = 0;
  status = 0;
  responseText = '';
  body?: string;
  aborted = false;
  onload!: () => void;
  onerror!: () => void;
  ontimeout!: () => void;
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
  abort() { this.aborted = true; }
  respond(data: unknown, status = 200) {
    this.status = status;
    this.responseText = JSON.stringify(data);
    this.onload();
  }
  json() { return JSON.parse(this.body!); }
}

function browser(t: TestContext, randomFallback = false, lease = '') {
  const dom = new JSDOM(html, { url: origin + '/club-legacy.html?x=1&event=legacy%2Dtest#' + token, runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const { document } = window;
  const requests: MockXHR[] = [];
  let poll: (() => void) | undefined;
  Object.assign(window, {
    XMLHttpRequest: class extends MockXHR {
      send(body: string | null) {
        this.body = body ?? undefined;
        requests.push(this);
      }
    },
    setInterval(callback: () => void, ms: number) { assert.equal(ms, 10_000); poll = callback; return 1; },
    clearInterval() { poll = undefined; },
    scrollTo() {},
    confirm: () => true,
  });
  if (randomFallback) Object.defineProperty(window, 'crypto', { value: undefined });
  window.eval(readFileSync('public/tablet-device.js', 'utf8'));
  const redirects: string[] = [];
  window.Function('location', js)({
    search: window.location.search, hash: window.location.hash + (lease ? '.' + lease : ''),
    replace: (url: string) => redirects.push(url),
  });
  function take(method = 'GET', url = endpoint) {
    const req = requests.shift();
    assert.ok(req, 'expected ' + method + ' ' + url + ' in ' + document.body.textContent);
    assert.equal(req.method, method);
    assert.equal(req.url, url);
    assert.equal(req.headers.get('authorization'), 'Bearer ' + token);
    assert.equal(req.timeout, 20_000);
    if (method === 'POST') assert.equal(req.headers.get('content-type'), 'application/json');
    return req;
  }
  function find(name: string) {
    return Array.from(document.querySelectorAll('button')).find(b =>
      b.textContent === name || b.getAttribute('aria-label') === name);
  }
  function click(...names: string[]) {
    for (const name of names) {
      const button = find(name);
      assert.ok(button && !button.disabled, 'expected enabled ' + name + ' in ' + document.body.textContent);
      button.click();
    }
  }
  function row(number: number) {
    const node = Array.from(document.querySelectorAll<HTMLElement>('.board')).find(
      e => e.querySelector('.number')?.textContent === '牌 ' + number);
    assert.ok(node, 'missing board ' + number);
    return node;
  }
  function save() {
    const button = document.querySelector<HTMLButtonElement>('#save')!;
    assert.equal(button.disabled, false, document.body.textContent!);
    button.click();
    button.click();
    assert.equal(requests.length, 1);
    return take('POST');
  }
  return {
    document, window, take, find, click, row, save, requests, redirects,
    text: () => document.body.textContent!, tick: () => poll?.(), stopped: () => !poll,
  };
}

function fixture(kind: Kind = 'teams', count = 3) {
  const e = createEvent({
    name: '收分卡測試', kind, venue: '', date: '2026-01-01', rounds: 2, boardsPerRound: count,
    names: Array.from({ length: kind === 'teams' ? 10 : 4 }, (_, i) =>
      kind === 'teams' ? '測試隊' + i : '甲' + i + '/乙' + i),
  }, id);
  const table = tableDeviceKey(e, e.assignments[0]);
  e.club = {
    enabled: true, mode: 'table', finalized: [], confirmations: {},
    tokens: { [table]: createHash('sha256').update(token).digest('hex') },
  };
  e.currentRound = 1;
  e.roundPhase = 'playing';
  return { e, table };
}

test('ten unnamed teams through the actual GET, seatingSubmission, POST bodySchema, review and next round', async t => {
  const { e } = fixture();
  const folder = await mkdtemp(path.join(tmpdir(), 'valet-legacy-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(path.join(folder, 'events.json'), '[]');
  const repo = createLocalRepository(folder);
  await insertTestStage(repo, e);
  const route = loadRoute(t, repo, null);
  const ui = browser(t);
  async function handle(xhr: MockXHR) {
    const headers = new Headers(xhr.headers);
    headers.set('host', 'valet.test');
    headers.set('origin', origin);
    const request = new Request(origin + xhr.url, { method: xhr.method, headers, body: xhr.body });
    const response = await (xhr.method === 'GET' ? route.GET : route.POST)(request, { params: Promise.resolve({ id }) });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body.error));
    xhr.respond(body);
    return body;
  }
  const read = () => handle(ui.take());
  const first = await read();
  assert.equal(ui.document.querySelector('header h1')?.textContent, first.deviceLabel);
  assert.equal(ui.document.querySelector('header p')?.textContent, first.name + ' · 第 1 圈 · 牌號 1-3');
  assert.ok(ui.document.querySelector('.seating[aria-label="入座"]'));
  assert.equal(ui.document.querySelectorAll('.seat').length, 4);
  assert.equal(ui.text().match(/未登記/g)?.length, 4);
  assert.equal(ui.find('請點選負責輸入的人')?.disabled, true);
  ui.click('北家 未登記，指定為輸入者', '入座完成');
  const seat = ui.take('POST');
  assert.deepEqual(seatingSubmission.parse(seat.json()), {
    requestId: seat.json().requestId, round: 1, revision: first.seating.revision,
    assignmentId: first.assignment.id, recorderSeat: 'N',
    seating: { players: { N: null, S: null, E: null, W: null } },
  });
  await handle(seat);
  let card = await read();
  assert.match(ui.text(), /第 1 桌 · 開室/);
  assert.equal(ui.document.querySelector('.meta')!.textContent, '南北原始分');
  const ids = new Set([seat.json().requestId]);
  async function storeResult(expected: ResultInput) {
    const xhr = ui.save();
    const body = xhr.json();
    assert.deepEqual(resultSchema.parse(body.result), expected);
    assert.equal(body.round, 1);
    assert.equal(body.confirm, false);
    assert.equal(body.baseVersion, card.boards[expected.board - 1].scoreVersion);
    ids.add(body.requestId);
    await handle(xhr);
    card = await read();
    assert.doesNotMatch(JSON.stringify(card), /recorderName/);
    const row = card.boards[expected.board - 1];
    assert.equal(row.result.nsScore, contractScore(expected, row.vulnerability));
  }
  const base = { assignmentId: first.assignment.id, miniBridge: false, lead: '' };
  ui.row(1).click();
  ui.click('取消輸入');
  ui.row(1).click();
  ui.click('4 階', '紅心', '北', '賭倍（DBL）', '−1', '首引 T');
  assert.ok(ui.document.querySelector<HTMLButtonElement>('#save')!.disabled);
  ui.click('首引梅花');
  assert.match(ui.text(), /儲存 4♥︎x 北 −1 · −100/);
  await storeResult({ ...base, board: 1, level: 4, strain: 'H', declarer: 'N', doubled: 2, tricks: 9, lead: 'CT' });
  assert.match(ui.row(1).textContent!, /4♥︎x 北 −1 \/ ♣︎T.*−100/);
  ui.row(2).click();
  ui.click('3 階', '無將', '東', '+1');
  await storeResult({ ...base, board: 2, level: 3, strain: 'NT', declarer: 'E', doubled: 1, tricks: 10 });
  ui.row(3).click();
  ui.click('Pass');
  await storeResult({ ...base, board: 3, level: 0, strain: 'NT', declarer: 'N', doubled: 1, tricks: 0 });
  assert.match(ui.row(3).textContent!, /Pass已收分0/);
  assert.equal(ui.row(1).tagName, 'DIV');
  ui.click('有誤，返回更正');
  ui.row(2).click();
  ui.click('取消更正');
  ui.row(2).click();
  ui.click('再賭倍（RDBL）', '=');
  await storeResult({ ...base, board: 2, level: 3, strain: 'NT', declarer: 'E', doubled: 4, tricks: 9 });
  ui.window.confirm = () => false;
  ui.click('確認並鎖定');
  assert.equal(ui.requests.length, 0);
  ui.window.confirm = () => true;
  ui.click('確認並鎖定');
  const lock = ui.take('POST');
  ids.add(lock.json().requestId);
  assert.equal(ids.size, 6);
  assert.deepEqual(lock.json(), {
    requestId: lock.json().requestId, round: 1, confirm: true,
    reviewVersion: card.reviewVersion, localRevision: card.localRevision,
  });
  assert.match(lock.body!, /-100/);
  assert.doesNotMatch(lock.body!, /−100/);
  await handle(lock);
  card = await read();
  assert.ok(card.locked);
  assert.equal(ui.document.querySelector('.team-match-summary'), null);
  assert.match(ui.text(), /已鎖定，更正請找裁判/);
  const guide = ui.document.querySelector('.club-departures')!;
  assert.ok(guide.nextElementSibling?.querySelector('.board'));
  assert.deepEqual([...guide.children].map(row => row.textContent), [
    '下一圈 · 第 2 圈',
    '南北 T1「測試隊0」 → 第 1 桌 vs T9「測試隊8」',
    '東西 T10「測試隊9」 → 第 2 桌 vs T8「測試隊7」',
  ]);
  assert.ok(!ui.find('確認並鎖定') && !ui.find('更改入座'));
  for (const action of [
    { action: 'club-finalize', round: 1, force: true },
    { action: 'round-control', round: 2, phase: 'playing' },
  ]) {
    const { event } = await repo.getEvent(id);
    await repo.mutateEvent(id, mutationSchema.parse({
      ...action, requestId: randomUUID(), revision: event.revision, reason: '換圈測試',
    }), true);
  }
  ui.tick();
  const second = await read();
  assert.equal(second.round, 2);
  assert.match(ui.text(), /第 2 圈/);
  assert.match(ui.text(), /請點選負責輸入的人/);
  assert.doesNotMatch(ui.text(), /已鎖定/);
});

test('team roster excludes other rooms, allows a partial lineup, reselect and recorder changes', t => {
  const { e, table } = fixture();
  const a = e.assignments[0];
  const other = e.assignments[1];
  e.participants.find(p => p.id === a.ns)!.players = '測甲、測乙、測丙、測丁、測己';
  e.participants.find(p => p.id === a.ew)!.players = '測戊';
  other.playerNames = { E: '測甲' };
  const ui = browser(t, true);
  ui.take().respond({ ...clubView(e, table), v: '1.1' });
  assert.equal(ui.find('測甲第 1 桌 · 閉室')?.disabled, true);
  ui.click('測乙', '測丙', '北家 測乙，指定為輸入者', '測戊', '南北重選');
  assert.equal(ui.find('取消南北重選'), undefined);
  assert.ok(ui.document.querySelector('.lineup .row > span.middle[aria-hidden="true"]'));
  assert.equal(ui.document.querySelectorAll('.roster.three button').length, 5);
  ui.click('測丙', '測乙');
  assert.ok(ui.find('南北重選'));
  assert.ok(ui.find('南家 測乙，輸入者'));
  ui.tick();
  // Another room can change its lineup without bumping this tablet's version.
  other.playerNames.W = '測乙';
  ui.take().respond({ ...clubView(e, table), v: '1.1' });
  assert.ok(ui.find('請選南北上場的人')?.disabled);
  ui.click('測丁', '東家 測戊，指定為輸入者', '入座完成');
  const body = seatingSubmission.parse(ui.take('POST').json());
  assert.equal(body.recorderSeat, 'E');
  assert.deepEqual(body.seating, { players: { N: 2, S: 3, E: 0, W: null } });
  assert.match(body.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]/);
});

test('pairs tablet retries with the recorder at entry even after another seating change', t => {
  const { e, table } = fixture('pairs', 1);
  const ui = browser(t);
  const a = e.assignments[0];
  ui.take().respond(clubView(e, table));
  ui.click('北家 甲0，指定為輸入者', '南北對調', '東西對調', '入座完成');
  const seating = ui.take('POST');
  const tablet = seatingSubmission.parse(seating.json());
  assert.deepEqual(tablet.seating, { swapped: { ns: true, ew: true } });
  assert.equal(tablet.recorderSeat, 'S');
  seatTable(e, a, tablet);
  seating.respond({ ok: true });
  ui.take().respond(clubView(e, table));
  ui.row(1).click();
  ui.click('Pass');
  ui.save().onerror();
  a.seating!.recorderSeat = 'N';
  ui.tick();
  ui.take().respond(clubView(e, table));
  ui.click('重試');
  const { baseVersion, ...play } = ui.take('POST').json();
  const stored = apply(e, { ...play, action: 'club-play', tokenHash: e.club!.tokens[table] });
  assert.equal(stored.results[resultKey(a.id, 1)].recorderName, '甲0');
  assert.doesNotMatch(JSON.stringify(clubView(stored, table)), /recorderName/);
});

test('individual links seat only their own side and enforce roles', t => {
  const { e } = fixture('pairs', 1);
  const a = e.assignments[0];
  e.club!.mode = 'pair';
  for (const side of ['ns', 'ew'] as const) {
    const phone = browser(t);
    const get = () => clubView(e, a[side]);
    phone.take().respond(get());
    assert.equal(phone.document.querySelectorAll('.seat').length, 2);
    phone.click(side === 'ns' ? '南北對調' : '東西對調', '入座完成');
    const post = phone.take('POST');
    const body = seatingSubmission.parse(post.json());
    assert.deepEqual(body.seating, { swap: true });
    assert.equal('recorderSeat' in body, false);
    post.respond({ ok: true });
    a.seating = { [side]: { swapped: true } };
    const card = get();
    phone.take().respond(card);
    assert.equal(phone.row(1).tagName, side === 'ns' ? 'BUTTON' : 'DIV');
    assert.doesNotMatch(phone.text(), /\d+\s*\/\s*\d+\s*副/);
    assert.ok(!phone.find('確認並鎖定'));
    const result = { ...resultSchema.parse({
      assignmentId: a.id, board: 1, level: 1, strain: 'NT', doubled: 1, declarer: 'W', tricks: 7,
    }), nsScore: -90, updatedAt: 'test' };
    phone.tick();
    phone.take().respond({ ...card, boards: [{ ...card.boards[0], result }], reviewVersion: 'checked' });
    if (side === 'ns') {
      assert.match(phone.text(), /待對方確認/);
      assert.ok(!phone.find('確認並鎖定'));
      phone.click('更改入座', '取消更改');
    } else {
      assert.match(phone.row(1).textContent!, /−90\+90/);
      phone.click('確認並鎖定');
      const lock = phone.take('POST').json();
      assert.deepEqual(lock, { requestId: lock.requestId, confirm: true, round: 1, reviewVersion: 'checked' });
    }
  }
});

function seated(kind: Kind = 'teams') {
  const { e, table } = fixture(kind);
  e.assignments[0].seating = { recorderSeat: 'N' };
  return { ...clubView(e, table), v: '1+2' };
}

test('舊版隊制平板只在可登分的未填牌列顯示鉛筆', t => {
  const ui = browser(t);
  const view = { ...seated(), v: '' };
  view.assignment!.lockedBoards = [2];
  ui.take().respond(view);
  const pencil = ui.row(1).querySelector('.description svg[aria-hidden="true"]');
  assert.equal(pencil?.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(pencil.querySelector('path'));
  assert.equal(ui.row(2).querySelector('svg'), null);
  ui.tick();
  ui.take().respond({ ...view, phase: 'break' });
  assert.equal(ui.document.querySelector('.board svg'), null);
});

test('舊版收分卡在載入、收分與換圈時都沒有主站連結或頁尾導覽列', t => {
  const ui = browser(t);
  assert.equal(ui.document.querySelector('a, nav'), null);
  const view = { ...seated(), v: '' };
  ui.take().respond(view);
  assert.ok(ui.find('更改入座'));
  assert.equal(ui.document.querySelector('a, nav'), null);
  ui.tick();
  ui.take().respond({ ...view, phase: 'break', tableGuide: { kind: 'pending' } });
  assert.match(ui.text(), /等待本桌下一圈安排/);
  assert.equal(ui.document.querySelector('a, nav'), null);
});

test('version poll, conflict, mandatory readback and stale edit protection', t => {
  const ui = browser(t);
  const view = seated();
  const url = endpoint + '?v=1%2B2';
  ui.take().respond(view);
  ui.row(1).click();
  ui.click('Pass');
  ui.tick();
  ui.take('GET', url).respond({ unchanged: true });
  ui.tick();
  const delayed = ui.take('GET', url);
  const write = ui.save();
  assert.equal(delayed.aborted, true);
  write.respond({ error: '本桌成績已更新', code: 'stage-revision' }, 409);
  assert.match(ui.text(), /本桌成績已更新/);
  ui.take().ontimeout();
  assert.ok(!ui.find('確認並鎖定'));
  ui.click('重試');
  view.boards[0].result = { ...write.json().result, nsScore: 0, updatedAt: 'test' };
  view.boards[0].scoreVersion = 23;
  ui.take().respond(view);
  delayed.respond({ ...view, boards: [] });
  assert.match(ui.text(), /請重新核對最新收分卡/);
  assert.match(ui.row(1).textContent!, /Pass/);
  ui.row(1).click();
  const edit = ui.save();
  assert.equal(edit.json().baseVersion, 23);
  edit.respond({ error: '請核對合約' }, 400);
  assert.match(ui.text(), /請核對合約/);
  ui.tick();
  const cleared = seated();
  cleared.boards[0].scoreVersion = 24;
  ui.take('GET', url).respond(cleared);
  assert.ok(!ui.find('儲存 Pass'));
  assert.match(ui.text(), /已載入最新收分卡/);
  ui.row(1).click();
  ui.click('Pass');
  ui.tick();
  ui.take('GET', url).respond({ ...view, round: 2, roundLabel: '2', phase: 'break' });
  assert.match(ui.text(), /圈間休息/);
  assert.equal(ui.row(1).tagName, 'DIV');
  assert.ok(!ui.find('儲存 Pass'));
});

test('shared pair card does not prompt for scores during a retry', t => {
  const ui = browser(t);
  ui.take().respond(seated('pairs'));
  ui.row(1).click();
  ui.click('Pass');
  ui.save().onerror();
  assert.match(ui.text(), /連線中斷/);
  assert.doesNotMatch(ui.text(), /請輸入本圈成績/);
  ui.click('重試');
  assert.doesNotMatch(ui.text(), /請輸入本圈成績/);
  ui.take('POST').respond({ ok: true });
});

test('network retry uses the original request ID, no duplicate writes or polling after denial', t => {
  const ui = browser(t);
  ui.take().ontimeout();
  assert.match(ui.text(), /連線逾時/);
  assert.equal(ui.document.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
  ui.click('重試');
  ui.take().respond(seated());
  assert.equal(ui.document.querySelector('a[href="/t"]'), null);
  ui.row(1).click();
  ui.click('Pass');
  const first = ui.save();
  first.onerror();
  assert.match(ui.text(), /連線中斷/);
  assert.doesNotMatch(ui.text(), /請輸入本圈成績/);
  ui.click('重試');
  assert.doesNotMatch(ui.text(), /請輸入本圈成績/);
  const retry = ui.take('POST');
  assert.equal(first.body, retry.body);
  retry.respond({ error: '收分已關閉' }, 403);
  assert.ok(ui.stopped());
  assert.match(ui.text(), /收分已關閉/);
  assert.ok(!ui.find('重試') && !ui.find('儲存 Pass'));
  for (const status of [401, 403, 404]) {
    const card = browser(t);
    card.take().respond({ error: '無效連結 <b>測試</b>' }, status);
    assert.ok(card.stopped());
    assert.match(card.text(), /無效連結 <b>測試<\/b>/);
    assert.equal(card.document.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
    card.tick();
    assert.equal(card.requests.length, 0);
  }
});

test('readback distinguishes a lost receipt from a subsequent correction', t => {
  const ui = browser(t);
  const view = seated();
  ui.take().respond(view);
  ui.row(1).click();
  ui.click('Pass');
  const write = ui.save();
  write.ontimeout();
  view.boards[0].result = { ...write.json().result, nsScore: 0, updatedAt: 'receipt' };
  view.boards[0].scoreVersion++;
  ui.tick();
  ui.take('GET', endpoint + '?v=1%2B2').respond(view);
  assert.match(ui.text(), /成績已儲存/);
  assert.ok(!ui.find('重試'));
  ui.row(1).click();
  ui.click('1 階', '無將', '東', '=');
  ui.save().ontimeout();
  ui.click('重試');
  ui.take('POST').respond({ ok: true });
  ui.take().respond(view);
  assert.match(ui.text(), /請核對最新收分卡/);
  assert.doesNotMatch(ui.text(), /成績已儲存/);
  assert.match(ui.row(1).textContent!, /Pass/);
});

test('舊版在首次查詢報名前剛配成搭檔，立即用原連結讀收分卡', t => {
  const ui = browser(t);
  ui.take().respond({ code: 'club-link-invalid' }, 403);
  const check = ui.take('GET', endpoint + '/registration');
  assert.equal(check.headers.get('X-Valet-Club-Entry'), 'legacy');
  check.respond({ status: 'pair', v: '3.p1' });
  ui.take().respond(seated('pairs'));
  assert.equal(ui.document.querySelector('#messages')!.textContent, '');
  assert.ok(ui.row(1));
});

test('舊版只輪詢報名狀態，提示不重複，連結撤銷即停止', t => {
  const ui = browser(t);
  ui.take().respond({ code: 'club-link-invalid' }, 403);
  ui.take('GET', endpoint + '/registration').respond({ status: 'desk', v: '2.m1' });
  const hint = '請用手機掃碼報名，或請裁判代辦';
  assert.equal(ui.text().trim(), hint);
  ui.tick();
  ui.take('GET', endpoint + '/registration?v=2.m1').respond({ unchanged: true });
  assert.equal(ui.text().trim(), hint);
  ui.tick();
  ui.take('GET', endpoint + '/registration?v=2.m1').respond({ code: 'club-link-invalid' }, 403);
  assert.ok(ui.stopped());
  assert.doesNotMatch(ui.text(), /請用手機掃碼報名/);
  assert.equal(ui.document.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
});

for (const gameMode of ['bridge', 'minibridge', 'chicago'] as const)
  test(`舊版 ${gameMode} 未登錄位子只提示一次，同卡輪詢到已登錄後恢復等待畫面`, t => {
    const event = createEvent({
      name: '位子測試', kind: 'pairs', gameMode, venue: '', date: '2026-12-29', names: [], seatCount: 4,
    }, id);
    const ui = browser(t);
    const hint = '請用手機掃描位子卡登錄姓名，或請裁判代填';
    ui.take().respond({ ...clubView(event, 'p1'), v: '1' });
    assert.equal(ui.document.querySelector('#messages .notice')?.textContent, hint);
    assert.equal(ui.document.querySelector('#card')!.childElementCount, 0);
    ui.tick();
    ui.take('GET', endpoint + '?v=1').respond({ unchanged: true });
    assert.equal(ui.text().trim(), hint);
    assert.equal(ui.document.querySelector('button, input, form'), null);
    event.participants.push({ id: 'p1', name: '測試甲 / 測試乙', players: '' });
    ui.tick();
    ui.take('GET', endpoint + '?v=1').respond(clubView(event, 'p1'));
    assert.equal(ui.document.querySelector('#messages')!.textContent, '');
    assert.match(ui.text(), /測試甲 \/ 測試乙 · 尚未開始/);
    assert.equal(ui.document.querySelector('button, input, form'), null);
  });

test('舊版兩室鎖定才在最後一副下顯示雙方 IMP 與 VP，不平衡裁定沿用淨差與負號', t => {
  const ui = browser(t);
  const { e, table } = fixture('teams', 1);
  const [open, closed] = e.assignments;
  const result = { assignmentId: open.id, board: 1, level: 3, strain: 'NT', declarer: 'N', doubled: 1, tricks: 9, lead: '' };
  const scores = apply(e, { action: 'results', results: [result, { ...result, assignmentId: closed.id }] });
  const event = apply(scores, { action: 'split-contract', assignmentId: open.id, board: 1,
    contracts: { ns: { ...result, tricks: 8 }, ew: { ...result, tricks: 10 } } });
  event.club!.finalized = [1];
  const view = clubView(event, table);
  ui.take().respond(view);
  const footer = ui.document.querySelector('.board + .team-match-summary')!;
  assert.deepEqual([...footer.children].map(line => [...line.children].map(el => el.textContent)), [
    ['', 'T1', 'T10'], ['IMP 淨差', '−10', '−1'], ['換算 VP', ...view.matchTotals![1].scores],
  ]);
});

test('舊版雙人賽鎖定後，輪詢更新下一圈桌次和對手，換向也不指定方位', t => {
  const ui = browser(t);
  const { e, table } = fixture('pairs');
  e.club!.finalized = [1];
  e.roundPhase = 'break';
  const rows = () => [...ui.document.querySelectorAll('.club-departures p')].map(p => p.textContent);
  ui.take().respond(clubView({ ...e, assignments: e.assignments.filter(a => a.round === 1) }, table));
  assert.ok(ui.document.querySelector('.club-departures + .panel .board'));
  assert.deepEqual(rows(), ['南北 P1「甲0/乙0」 → 桌次待公布', '東西 P4「甲3/乙3」 → 桌次待公布']);
  ui.tick();
  ui.take().respond(clubView(e, table));
  assert.deepEqual(rows(), [
    '南北 P1「甲0/乙0」 → 第 1 桌 vs P3「甲2/乙2」',
    '東西 P4「甲3/乙3」 → 第 2 桌 vs P2「甲1/乙1」',
  ]);
  assert.equal(ui.document.querySelector('.guide'), null);
});

test('waiting and inactive views do not permit scoring and stop polling only when finished', t => {
  const ui = browser(t);
  const view = { ...seated(), v: '', assignment: null, boards: [] };
  ui.take().respond({ ...view, round: 0 });
  assert.match(ui.text(), /等待裁判開放下一圈/);
  ui.tick();
  ui.take().respond({ ...view, tableGuide: { kind: 'pending' } });
  assert.match(ui.text(), /等待本桌下一圈安排/);
  ui.tick();
  ui.take().respond({ ...seated(), v: '', status: 'review', tableGuide: { kind: 'complete' } });
  assert.equal(ui.document.querySelector('.club-departures')?.textContent, '本賽段結束');
  assert.ok(ui.document.querySelector('.club-departures + .panel .board'));
  assert.equal(ui.row(1).tagName, 'DIV');
  ui.tick();
  ui.take().respond({ ...view, status: 'finished' });
  assert.match(ui.text(), /賽事已結束/);
  assert.ok(ui.stopped());
});

test('legacy contract buttons open in stages and retain later choices until Pass', t => {
  for (const [first, second] of [['紅心', '北'], ['北', '紅心']]) {
    const ui = browser(t);
    ui.take().respond(seated());
    ui.row(1).click();
    const enabled = () => ui.document.querySelectorAll('.field button:enabled').length;
    assert.equal(enabled(), 8);
    ui.click('3 階');
    assert.equal(enabled(), 8 + 5 + 4 + 2);
    ui.click('賭倍（DBL）', first);
    for (const name of ['更宕的結果', '=', '更超的結果', '首引梅花', '首引 A', '清除首引']) {
      assert.equal(ui.find(name)?.disabled, true, name);
    }
    ui.click(second, '首引 A', '首引梅花', '=', '7 階');
    for (const name of ['紅心', '北', '賭倍（DBL）', '−4', '首引梅花', '首引 A']) {
      assert.equal(ui.find(name)?.getAttribute('aria-pressed'), 'true', name);
    }
    ui.click('Pass');
    assert.equal(enabled(), 8);
    assert.equal(ui.find('儲存 Pass')?.disabled, false);
    assert.equal(ui.document.querySelectorAll('.field [aria-pressed=true]').length, 1);
    ui.click('3 階');
    for (const name of ['紅心', '北', '賭倍（DBL）']) {
      assert.equal(ui.find(name)?.getAttribute('aria-pressed'), 'true', name);
    }
    for (const name of ['=', '首引梅花', '首引 A']) {
      assert.equal(ui.find(name)?.getAttribute('aria-pressed'), 'false', name);
    }
  }
});

test('display numbers, extreme deltas, changing levels, clearing a lead, and East-West scoring', t => {
  const ui = browser(t);
  const view = seated();
  view.seating!.recorderSeat = 'E';
  view.boards[0].number = 33;
  view.boards[1].displayNumber = 18;
  view.assignment!.boards[0] = 33;
  ui.take().respond(view);
  assert.equal(ui.document.querySelector('.meta')!.textContent, '南北原始分東西原始分');
  ui.row(1).click();
  ui.click('1 階', '梅花', '西', '更超的結果', '+6');
  assert.ok(!ui.find('+7'));
  ui.click('7 階', '紅心');
  assert.ok(!ui.find('更超的結果') && !ui.find('+1'));
  assert.equal(ui.find('=')?.getAttribute('aria-pressed'), 'true');
  assert.equal(ui.document.querySelector<HTMLButtonElement>('#save')!.disabled, false);
  ui.click('賭倍（DBL）', '再賭倍（RDBL）', '更宕的結果', '更宕的結果', '更宕的結果', '−13');
  assert.ok(!ui.find('−14') && !ui.find('更宕的結果'));
  ui.click('首引 A', '清除首引');
  assert.match(ui.text(), /儲存 7♥︎xx 西 −13 · −7000/);
  const write = ui.save();
  const result = resultSchema.parse(write.json().result);
  assert.equal(result.board, 33);
  assert.equal(result.doubled, 4);
  assert.equal(result.tricks, 0);
  assert.equal(result.lead, '');
  assert.equal(contractScore(result, 'None'), 7000);
  write.respond({ ok: true });
  view.boards[0].result = { ...result, nsScore: 7000, updatedAt: 'test' };
  ui.take().respond(view);
  assert.match(ui.row(1).textContent!, /\+7000−7000/);
  assert.equal(ui.row(1).querySelector('svg'), null);
  assert.ok(ui.row(18).querySelector('.description svg'));
  ui.row(18).click();
  ui.click('2 階', '方塊', '南', '賭倍（DBL）', '賭倍（DBL）', '首引紅心', '首引 2', 'Pass');
  assert.ok(ui.find('首引 2')?.disabled);
  const pass = resultSchema.parse(ui.save().json().result);
  assert.equal(pass.board, 2);
  assert.equal(pass.level, 0);
  assert.equal(pass.strain, 'D');
  assert.equal(pass.declarer, 'S');
  assert.equal(pass.doubled, 1);
  assert.equal(pass.tricks, 0);
  assert.equal(pass.lead, '');
});

test('cancelled, adjusted, split and locked boards cannot be edited, confirmation conflicts reload', t => {
  const ui = browser(t);
  const { e, table } = fixture('teams', 4);
  e.assignments[0].seating = { recorderSeat: 'W' };
  e.assignments[0].lockedBoards = [4];
  for (const board of e.assignments[0].boards) {
    const assignmentId = e.assignments[0].id;
    e.results[resultKey(assignmentId, board)] = {
      board, assignmentId, level: 1, strain: 'NT',
      doubled: 1, declarer: 'N', tricks: 7, lead: '10S', nsScore: 90, updatedAt: 'now',
    };
  }
  const view = clubView(e, table);
  const [cancel, adjust, split] = view.boards;
  cancel.result!.status = 'cancelled';
  adjust.result!.status = 'adjusted';
  adjust.result!.adjusted = { ns: 'A+', ew: 'A−' };
  split.result!.split = { ns: { ...split.result! }, ew: { ...split.result!, lead: 'S 10', nsScore: 120, tricks: 8 } };
  view.boards[3].result!.lead = 'Ｓ１０';
  ui.take().respond(view);
  const checkSplit = () => {
    const fork = ui.row(3).querySelector('.split-contracts > svg:first-child')!;
    assert.equal(fork.querySelector('path')?.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(fork.getAttribute('aria-hidden'), 'true');
    assert.equal(fork.getAttribute('stroke'), 'currentColor');
    assert.deepEqual([...ui.row(3).querySelectorAll('.split-contract')].map(line => line.textContent), [
      '南北 1NT 北 = / ♠︎T', '東西 1NT 北 +1 / ♠︎T',
    ]);
    assert.deepEqual([...ui.row(3).querySelectorAll('.score')].map(el => el.textContent), ['+90*', '−120*']);
    assert.equal(ui.row(4).querySelector('svg'), null);
  };
  checkSplit();
  ui.click('有誤，返回更正');
  assert.equal(ui.document.querySelectorAll('button.board').length, 0);
  assert.match(ui.row(1).textContent!, /取消/);
  assert.match(ui.row(2).textContent!, /調整分 南北 A\+ \/ 東西 A−/);
  checkSplit();
  assert.equal(ui.row(3).querySelector('.status')?.textContent, '已收分');
  assert.match(ui.row(4).textContent!, /♠︎T/);
  assert.match(ui.row(4).textContent!, /已鎖定/);
  ui.click('返回核對', '確認並鎖定');
  ui.take('POST').respond({ code: 'club-review-version', error: '座位已更新' }, 409);
  ui.take().respond({ ...view, reviewVersion: 'changed' });
  assert.match(ui.text(), /座位已更新/);
  ui.click('確認並鎖定');
  const confirm = ui.take('POST');
  assert.equal(confirm.json().reviewVersion, 'changed');
  confirm.respond({ code: 'club-settle-failed', error: '本桌已確認，但本圈結算失敗。' }, 503);
  assert.ok(!ui.find('確認並鎖定'));
  ui.click('重試結算');
  assert.equal(ui.take('POST').body, confirm.body);
});

test('MiniBridge limits contracts and Chicago requires 40 HCP even on Pass', t => {
  function input(ui: ReturnType<typeof browser>, seat: string, value: number) {
    const field = ui.document.querySelector<HTMLInputElement>('[aria-label="' + seat + '家大牌點"]')!;
    field.value = String(value);
    field.dispatchEvent(new ui.window.Event('input'));
  }
  const mini = browser(t);
  const view = seated();
  view.boards[0].hcp = { N: 13, E: 7, S: 10, W: 10 };
  mini.take().respond({ ...view, gameMode: 'minibridge' });
  mini.row(1).click();
  assert.ok(!mini.find('Pass') && !mini.find('賭倍（DBL）'));
  mini.click('3NT');
  assert.ok(mini.find('=')?.disabled && mini.find('首引黑桃')?.disabled);
  mini.click('南', '=');
  assert.match(mini.text(), /莊家應為北家/);
  mini.click('北');
  input(mini, '北', 12);
  assert.ok(mini.document.querySelector<HTMLButtonElement>('#save')!.disabled);
  input(mini, '北', 13);
  const r = resultSchema.parse(mini.save().json().result);
  assert.deepEqual(r.hcp, { N: 13 });
  assert.equal(r.miniBridge, true);
  const chicago = browser(t);
  const card = seated('pairs');
  chicago.take().respond({ ...card, assignment: { ...card.assignment, base: 250 }, gameMode: 'chicago', pot: 1000 });
  assert.match(chicago.text(), /底注 250 · 彩池 1,000/);
  assert.doesNotMatch(chicago.text(), /彩金|\d+\s*\/\s*\d+\s*副/);
  chicago.click('更改入座');
  assert.equal(chicago.document.querySelector('header p')?.textContent, card.name + ' · 第 1 圈 · 底注 250');
  chicago.click('取消更改');
  chicago.row(1).click();
  chicago.click('Pass');
  for (const seat of ['北', '東', '南', '西']) input(chicago, seat, 9);
  assert.match(chicago.text(), /還差 4 點/);
  assert.ok(chicago.find('儲存 Pass')?.disabled);
  input(chicago, '西', 13);
  assert.deepEqual(resultSchema.parse(chicago.save().json().result).hcp, { N: 9, S: 9, E: 9, W: 13 });
});

test('舊版芝加哥收分卡在結算後標出得獎方的彩金', t => {
  const ui = browser(t);
  const view = seated();
  ui.take().respond({
    ...view, gameMode: 'chicago', finalized: true, pot: 0,
    assignment: { ...view.assignment, base: 250 }, jackpots: { [view.assignment!.ew]: 1000 },
  });
  assert.match(ui.text(), /底注 250 · 彩池 0/);
  const sides = ui.document.querySelectorAll('.matchup .team');
  assert.doesNotMatch(sides[0].textContent!, /彩金/);
  assert.match(sides[1].textContent!, /東西.*彩金 \+1,000/);
  assert.match(ui.text(), /本圈已結算/);
});

test('legacy reload keeps retrying through outages and returns only on confirmed retirement', t => {
  const ui = browser(t, false, randomUUID());
  ui.take().onerror();
  ui.tick();
  ui.take().respond({ error: '暫時無法處理' }, 503);
  assert.deepEqual(ui.redirects, []);
  ui.tick();
  ui.take().respond({ error: '已被裁判退掉', code: 'tablet-revoked' }, 403);
  assert.deepEqual(ui.redirects, ['/t-legacy.html#retired']);
  assert.equal(ui.document.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
});

test('legacy retirement stores the displayed board and score separately from any replay queue', t => {
  for (const duringPost of [true, false]) {
    const ui = browser(t);
    const lease = randomUUID();
    const view = seated();
    view.boards[0].displayNumber = 17;
    ui.take().respond({ ...view, lease, roundLabel: '1-2' });
    ui.row(17).click();
    ui.click('Pass');
    const post = ui.save();
    assert.equal(post.headers.get('x-valet-lease'), lease);
    assert.equal(post.json().result.board, 1);
    const denied = { error: '已被裁判退掉', code: 'tablet-revoked' };
    if (duringPost) post.respond(denied, 403);
    else {
      post.onerror();
      ui.tick();
      ui.take('GET', endpoint + '?v=1%2B2').respond(denied, 403);
    }
    assert.ok(ui.stopped());
    assert.deepEqual(ui.redirects, ['/t-legacy.html#retired']);
    assert.doesNotMatch(ui.text(), /牌 17|Pass/);
    const storage = ui.window.localStorage;
    const key = 'valet:tablet-review:' + lease + ':' + post.json().requestId;
    assert.equal(storage.getItem(key), '第 1 桌 · 開室 · 第 1-2 圈 · 牌 17 · Pass');
    assert.equal(Object.keys(storage).some(k => k.startsWith('valet:club-outbox:')), false);
    assert.ok(!ui.find('重試') && !ui.find('儲存 Pass'));
    ui.tick();
    assert.equal(ui.requests.length, 0);
  }
});

test('legacy retirement keeps the only copy visible if storage has become unavailable', t => {
  const ui = browser(t);
  ui.take().respond({ ...seated(), lease: randomUUID() });
  ui.row(1).click();
  ui.click('Pass');
  const post = ui.save();
  ui.window.Storage.prototype.setItem = () => { throw new Error('storage disabled'); };
  post.respond({ error: '已被裁判退掉', code: 'tablet-revoked' }, 403);
  assert.deepEqual(ui.redirects, []);
  assert.match(ui.text(), /已被裁判退掉.*停止補送.*牌 1 · Pass/s);
  assert.equal(ui.document.querySelector('a[href="/t"]')?.getAttribute('target'), '_blank');
  assert.ok(ui.find('已核對，返回登錄頁'));
});
