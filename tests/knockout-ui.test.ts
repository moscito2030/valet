import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { act, createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { withRenderedView } from './helpers/render-view';
import { command, apply, fixture, play, decide, pbn, pending, result } from './helpers/knockout';
import { audienceEvent } from '../lib/read-models/public-event';
import { project } from '../lib/scoring';
import { ReviewPublicationRequired } from '../lib/mutations/review-publication';
import { applyMutation, createEvent } from '../lib/events';
import { tableDeviceKey } from '../lib/table-device';
import { clubView } from '../lib/club-view';
import { localClubStatus } from '../lib/storage/club-status';
import { queueScore, outboxKey, emptyOutbox, writeOutbox, readOutbox } from '../lib/club-outbox';
import { knockoutPrintHtml } from '../lib/knockout-report';
import { knockoutBoardGroups } from '../lib/knockout-display';
import { KnockoutPanel } from '../components/knockout-panel';
import { StandingsView } from '../components/scoreboard/StandingsView';
import { RoundsView } from '../components/scoreboard/RoundsView';
import { PlayersView } from '../components/scoreboard/PlayersView';
import { BoardsView } from '../components/scoreboard/BoardsView';
import { AdminPanel } from '../components/admin-panel';
import { exportPbn, exportResultsCsv } from '../lib/imports';
import ClubPage from '../app/club/page';
import { reviewPublicationRequestSchema, type BridgeEvent } from '../lib/model';

const noop = () => {};
const dom = (element: ReactElement) => JSDOM.fragment(renderToStaticMarkup(element));
const props = (e: BridgeEvent) => ({
  event: audienceEvent(e),
  id: e.id,
  follow: '',
  query: '',
  setQuery: noop,
  setPerson: noop,
  setBoard: noop,
  setTab: noop,
  setSelectedResult: noop,
  setPlayerRound: noop,
  setRound: noop,
  toggleFollow: noop,
});
const standings = (e: BridgeEvent, selectedRound?: number) =>
  dom(createElement(StandingsView, { ...props(e), selectedRound }));
const rounds = (e: BridgeEvent, round: number) =>
  dom(createElement(RoundsView, { ...props(e), round }));
const longName = '東區大專校院橋牌聯隊很長很長的繁體中文隊名';

for (const n of [4, 6, 8, 12, 32]) {
  test(`${n}-team bracket preserves seed order, feeder rows, byes and unequal segments`, () => {
    const depth = Math.ceil(Math.log2(n));
    const e = fixture(
      n,
      Array.from({ length: depth }, (_, i) => (i ? [8] : [4, 6])),
      n === 8,
    );
    e.participants[0].name = longName;
    const tree = standings(e);
    assert.equal(tree.querySelectorAll('.knockout-stage').length, depth);
    assert.equal(tree.querySelectorAll('.knockout-card').length, 2 ** depth - 1 + Number(n === 8));
    assert.equal(tree.querySelectorAll('.knockout-card[data-state="輪空"]').length, 2 ** depth - n);
    assert.equal(tree.querySelectorAll('[data-place="3"]').length, Number(n === 8));
    assert.equal(tree.querySelector('.tree-name')!.textContent, longName);
    assert.equal(tree.querySelector('.tree-seed')!.textContent, '1');
    assert.deepEqual(
      [...tree.querySelectorAll('.knockout-stage h4 span')].map((node) => node.textContent),
      ['三十二強', '十六強', '八強', '四強', '決賽'].slice(-depth),
    );
    assert.match(
      standings(e, 2).querySelector('.knockout-card:not([data-state="輪空"]) .match-meta')!
        .textContent!,
      /牌號 5-10/,
    );
    assert.match(
      standings(e, 3).querySelector('.knockout-stage:nth-child(2) .match-meta')!.textContent!,
      /牌號 1-8/,
    );
    assert.equal(tree.querySelector('.winner-tick'), null);
  });
}

test('public bracket shows receipts without an unpublished winner or advancing lineup', () => {
  let e = fixture(4, [[10], [16]], true);
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  const tree = standings(e);
  assert.equal(tree.querySelectorAll('.knockout-card[data-state="待公布"]').length, 2);
  assert.equal(tree.querySelectorAll('.winner-tick,.tree-podium').length, 0);
  assert.doesNotMatch(tree.querySelector('.knockout-stage:last-child')!.textContent!, /Team |勝方/);
  assert.doesNotMatch(tree.textContent!, /勝方|未收齊/);
  assert.deepEqual(
    [...tree.querySelectorAll('.knockout-stage:first-child .match-bottom small:first-child')].map(
      (n) => n.textContent,
    ),
    ['已收 20 / 20 筆', '已收 20 / 20 筆'],
  );
  for (const id of ['r1m1', 'r1m2', 'r2m1', 'r2m2']) {
    if (id.startsWith('r2')) e = decide(play(e, id), id);
    e = apply(e, { action: 'knockout-release', matchId: id, published: true });
  }
  assert.deepEqual(
    [...standings(e).querySelectorAll('.tree-podium li span')].map((n) => n.textContent),
    ['冠軍', '亞軍', '季軍', '第四名'],
  );
  assert.equal(standings(e).querySelectorAll('.knockout-stage:last-child .won').length, 2);
  e = apply(e, { action: 'knockout-release', matchId: 'r1m1', published: false });
  assert.equal(standings(e).querySelector('.tree-podium'), null);
  assert.doesNotMatch(
    standings(e).querySelector('.knockout-stage:last-child')!.textContent!,
    /勝方|Team 1|Team 4/,
  );
});

test('open segment details follow publication of scores, carryover and the final decision', () =>
  withRenderedView(async ({ render }) => {
    const matchId = 'r1m1';
    let e = apply(play(fixture(2, [[1, 1]]), matchId), {
      action: 'knockout-carryover', matchId, a: 1.5, b: 0,
    });
    e = decide(e, matchId);
    const refresh = () => render(createElement(StandingsView, props(e)));
    const detail = () => document.querySelector('.knockout-match-summary')!;
    await refresh();
    await click('分節明細');
    assert.doesNotMatch(detail().textContent!, /帶分|勝方|\+/);
    for (const board of e.boards) board.publishedVp = true;
    await refresh();
    const labels = () => Array.from(detail().querySelectorAll('tbody th, tfoot th'), h => h.textContent);
    assert.deepEqual(labels(), ['第 1 節', '第 2 節', '合計']);
    assert.doesNotMatch(detail().textContent!, /帶分|勝方/);
    e = apply(e, { action: 'knockout-release', matchId, published: true });
    await refresh();
    assert.deepEqual(labels(), ['第 1 節', '第 2 節', '帶分', '合計']);
    const firstScores = [...detail().querySelectorAll('td:first-of-type .score-value')];
    assert.deepEqual(firstScores.map(n => n.getAttribute('aria-label')), ['+9', '+12', '+1.5', '+22.50']);
    assert.match(detail().textContent!, /勝方 Team 1/);
    e = apply(e, { action: 'knockout-release', matchId, published: false });
    await refresh();
    assert.doesNotMatch(detail().textContent!, /帶分|勝方|22\.5/);
  }));

for (const kind of ['teams', 'pairs'] as const) {
  test(`${kind} standings show a persistent search above the column headings`, () => {
    const e = createEvent({
      kind,
      name: '排名測試',
      venue: '',
      date: '2026-12-24',
      rounds: 3,
      boardsPerRound: 2,
      names: ['甲', '乙', '丙', '丁'],
    });
    const placeholder = kind === 'teams' ? '搜尋隊名、隊員或隊長…' : '搜尋姓名或搭檔…';
    e.currentRound = 2;
    e.roundPhase = 'playing';
    for (const status of ['live', 'review', 'finished'] as const) {
      e.status = status;
      const table = standings(e);
      assert.ok(table.querySelector('.league-panel > .panel-heading + .ranking-tables'));
      assert.equal(table.querySelectorAll('.search input').length, 1);
      assert.equal(table.querySelector('.panel-heading .search input')?.getAttribute('placeholder'), placeholder);
      assert.equal(table.querySelector('.panel-heading :is(h3, p, button), thead :is(button, input)'), null);
      assert.equal(table.querySelector('thead th:nth-child(2)')?.textContent, kind === 'teams' ? '隊伍' : '搭檔');
    }
    const filtered = dom(createElement(StandingsView, { ...props(e), query: '甲' }));
    const input = filtered.querySelector('.panel-heading .search input')!;
    assert.equal(input.getAttribute('value'), '甲');
    assert.match(input.getAttribute('aria-label')!, kind === 'teams' ? /隊員.*隊長/ : /姓名.*搭檔/);
    assert.equal(filtered.querySelectorAll('.ranking-table tbody tr').length, 1);
  });
}

test('team search includes players and captains', () => {
  const e = createEvent({
    kind: 'teams', name: '名單搜尋', venue: '', date: '2026-12-24',
    rounds: 3, boardsPerRound: 2, names: ['甲', '乙', '丙', '丁'],
  });
  Object.assign(e.participants[0], { players: '秋風、冬雪', captain: '夏雨' });
  for (const query of ['冬雪', '夏雨']) {
    const view = dom(createElement(StandingsView, { ...props(e), query }));
    assert.deepEqual([...view.querySelectorAll('.tournament-name')].map(n => n.textContent), ['甲']);
  }
});

test('double winner tables share one search above both directional headings', () => {
  const e = createEvent({
    kind: 'pairs', name: '雙冠軍', rankingMode: 'double', venue: '', date: '2026-12-24',
    boardsPerRound: 2, names: ['北甲', '北乙', '北丙', '東甲', '東乙', '東丙'],
  });
  const view = standings(e);
  assert.ok(view.querySelector('.league-panel > .panel-heading + .double-winner-tables'));
  assert.equal(view.querySelectorAll('input').length, 1);
  assert.equal(view.querySelector('.search input')?.getAttribute('placeholder'), '搜尋姓名或搭檔…');
  assert.equal(view.querySelector('caption, thead input, thead button'), null);
  assert.deepEqual(
    [...view.querySelectorAll('thead th:nth-child(2)')].map(b => b.textContent),
    ['南北搭檔', '東西搭檔'],
  );
  const filtered = dom(createElement(StandingsView, { ...props(e), query: '北甲' }));
  assert.equal(filtered.querySelector('.search input')?.getAttribute('value'), '北甲');
  assert.equal(filtered.querySelectorAll('.ranking-table tbody tr').length, 1);
});

test('standings cover empty stages and 20 teams with 19 scheduled rounds and private scores', () => {
  assert.match(standings(pending()).textContent!, /待設定/);
  const e = createEvent({
    kind: 'teams',
    name: '循環賽',
    venue: '',
    date: '2026-12-24',
    rounds: 19,
    boardsPerRound: 2,
    names: Array.from({ length: 20 }, (_, i) => (i ? '隊伍 ' + i : longName)),
  });
  assert.equal(standings(e).querySelector('.rank'), null);
  const picker = rounds(e, 15);
  assert.equal(picker.querySelector('.round-strip, select'), null);
  assert.equal(picker.querySelectorAll('.round-picker-grid button').length, 19);
  assert.equal(picker.querySelector('.round-picker [aria-current]')?.textContent, '15');
  for (const a of e.assignments.filter((a) => a.round === 1))
    for (const n of a.boards)
      e.results[a.id + ':' + n] = { ...result(a.id, n), nsScore: 0, updatedAt: e.updatedAt };
  const rows = standings(e);
  assert.equal(rows.querySelector('.panel-heading h3'), null);
  assert.equal(rows.querySelectorAll('tbody tr').length, 20);
  assert.equal(rows.querySelectorAll('.rank').length, 0);
  assert.deepEqual(
    [...rows.querySelectorAll('thead th')].map((th) => th.textContent),
    ['名次', '隊伍', '判罰', '累計 VP', ''],
  );
  assert.equal(rows.querySelector('.tournament-name')?.getAttribute('title'), longName);
  e.penalties = { t1: 12.5, t2: 0.25, t3: 2 };
  const hidden = audienceEvent(e);
  assert.equal(hidden.penalties?.t1, undefined);
  assert.equal(hidden.projection.standings.find(s => s.id === 't1')?.penalty, undefined);
  assert.equal(e.penalties.t1, 12.5);
  assert.equal(standings(e).querySelector('.penalty')?.textContent, '');
  assert.equal(rows.querySelector('.big-score .score-value')!.getAttribute('aria-label'), '—');
  e.boards.forEach((b) => {
    b.publishedVp = true;
  });
  assert.equal(
    standings(e).querySelector('.big-score .score-value')!.getAttribute('aria-label'),
    '10.00',
  );
  const card = rounds(e, 1).querySelector('.match-card')!;
  assert.equal(card.querySelector('.match-meta')?.textContent, '第 1 桌 已收齊');
  assert.equal(card.querySelector('.match-team-link strong')?.textContent, longName);
  assert.equal(card.querySelector('.match-team-link small')?.textContent, 'T1 / 10.00 VP / #1');
  assert.deepEqual([...card.querySelectorAll('.match-team b')].map(b => b.textContent), ['0', '0']);
  assert.match(card.querySelector('.match-bottom')!.textContent!, /VP.*本場成績/);
  assert.equal(rounds(e, 2).querySelector('.match-meta span')?.textContent, '已比對 0 / 2 副');
  const view = audienceEvent(e);
  const row = view.projection.standings.find((s) => s.id === 't1')!;
  assert.equal(view.penalties?.t1, 12.5);
  assert.equal(row.penalty, 12.5);
  assert.equal(row.score, -2.5);
  const published = standings(e);
  for (const [id, value] of [['t1', '−12.50'], ['t2', '−0.25'], ['t3', '−2.00']]) {
    const detail = published.querySelector(`#standing-${id}`)!;
    const cell = detail.closest('tr')!.querySelector('.penalty')!;
    assert.equal(cell.textContent, value);
    assert.equal(cell.querySelector('.compact-imp-fraction')?.textContent, value.slice(-2));
    assert.equal(detail.lastElementChild?.textContent, `判罰 ${value} VP`);
    assert.ok(detail.lastElementChild?.querySelector('.score-value'));
  }
  const filtered = dom(createElement(StandingsView, { ...props(e), query: 'T1' }));
  const team = filtered.querySelector('#standing-t1')!.closest('tr')!;
  assert.equal(team.querySelector('.big-score .score-value')?.getAttribute('aria-label'), '-2.50');
  assert.equal(filtered.querySelector('#standing-t2'), null);
  e.boards.forEach(b => { b.publishedVp = false; });
  assert.equal(audienceEvent(e).penalties?.t1, undefined);
  e.boards.forEach(b => { b.publishedVp = true; });
  e.penalties.t1 = 0;
  const zero = standings(e).querySelector('#standing-t1')!;
  assert.equal(zero.closest('tr')!.querySelector('.penalty')?.textContent, '');
  assert.doesNotMatch(zero.textContent!, /判罰/);
  assert.equal(audienceEvent(e).projection.standings[0].score, 10);
});

test('pairs keep directional headers and summaries below names with the shared live picker', () => {
  const e = createEvent({
    kind: 'pairs',
    name: '雙人賽',
    venue: '',
    date: '2026-12-24',
    rounds: 3,
    boardsPerRound: 2,
    names: ['甲', '乙', '丙', '丁'],
  });
  e.currentRound = 2;
  e.roundPhase = 'playing';
  const view = rounds(e, 2);
  assert.equal(view.querySelector('select, .round-strip'), null);
  assert.equal(view.querySelector('.round-picker [aria-controls]')?.textContent?.trim(), '第 2 圈');
  assert.ok(view.querySelector('.round-picker-grid [aria-current] [aria-label="進行中"]'));
  assert.deepEqual(
    [...view.querySelectorAll('th')].map((th) => th.textContent),
    ['桌號', '南北 NS', '東西 EW', '牌號', '完成'],
  );
  assert.match(view.querySelector('.round-pair-summary')!.textContent!, /^P\d+ \/ 50\.00% \/ #1$/);
  assert.equal(view.querySelector('.tournament-person'), null);
  assert.equal(standings(e).querySelector('.table-footer span')?.textContent, '手動更新');
  assert.equal(standings(e).querySelector('.penalty'), null);
  e.penalties = { p1: 1.5 };
  const row = standings(e).querySelector('#standing-p1')!.closest('tr')!;
  assert.equal(row.querySelector('.penalty')!.textContent, '−1.50');
  assert.match(row.querySelector('#standing-p1')!.textContent!, /判罰 −1\.50 百分點/);
  assert.equal(row.querySelector('.big-score .score-value')?.getAttribute('aria-label'), '48.50 %');
  e.penalties.p1 = 0;
  assert.equal(standings(e).querySelector('.penalty'), null);
});

test('Swiss counts only teams missing from this round, excluding a pending bye', () => {
  const stage = createEvent({
    kind: 'teams',
    name: '瑞士賽',
    venue: '',
    date: '2026-12-24',
    rounds: 2,
    boardsPerRound: 2,
    names: ['甲', '乙', '丙', '丁', '戊'],
  });
  const swiss = apply(stage, {
    action: 'swiss-config',
    mode: 'current',
    rounds: 2,
    boardsPerRound: 2,
    byeVp: 12,
  });
  const full = apply(swiss, { action: 'swiss-publish', round: 1, partial: false });
  assert.equal(
    standings(full).querySelector('.league-panel > .panel-heading input')?.getAttribute('placeholder'),
    '搜尋隊名、隊員或隊長…',
  );
  const notes = (e: BridgeEvent, round: number) =>
    [...rounds(e, round).querySelectorAll('.team-bye-note')].map((p) => p.textContent!);
  assert.deepEqual(notes(stage, 1).length, 1);
  const scheduled = notes(full, 1);
  assert.equal(scheduled.length, 1);
  assert.match(scheduled[0], /^戊：輪空/);
  assert.deepEqual(notes(full, 2), ['尚有 5 隊未排入本圈']);
  const partial = { ...full, assignments: full.assignments.filter((a) => a.table === 1) };
  assert.deepEqual(notes(partial, 1), ['尚有 2 隊未排入本圈', ...scheduled]);
});

test('knockout print preview labels IMP once and keeps long team names available', () => {
  const e = fixture(4, [[4], [4]], true);
  e.participants[0].name = longName;
  const report = JSDOM.fragment(knockoutPrintHtml(audienceEvent(e)));
  assert.match(report.querySelector('h1')!.textContent!, /對戰成績 \(IMP\)$/);
  const columns = [...report.querySelectorAll('thead th:nth-child(n+5)')];
  assert.ok(columns.some((th) => th.textContent === longName));
  for (const th of columns) assert.equal(th.getAttribute('title'), th.textContent);
});

test('bronze retains its own match and segment titles on every surface', () => {
  let e = apply(pending(), {
    action: 'knockout-config',
    seeds: ['t1', 't2', 't3', 't4'],
    rounds: [{ segments: [1] }, { segments: [2, 2], independent: true }],
    thirdPlace: true,
  });
  for (const matchId of ['r1m1', 'r1m2']) {
    e = apply(decide(play(e, matchId), matchId), {
      action: 'knockout-release',
      matchId,
      published: true,
    });
  }
  e.currentRound = 3;
  e.roundPhase = 'playing';
  e.club = { mode: 'table', enabled: true, confirmations: {}, tokens: {}, finalized: [] };
  const table = e.assignments.find((a) => a.round === 3 && a.table === 2)!;
  const segment = '季軍賽 · 第 2 節';
  for (const name of ['', '冠軍決戰']) {
    const current = apply(e, { action: 'knockout-round-name', round: 2, name });
    assert.equal(
      standings(current).querySelector('[data-place="3"] header strong')?.textContent,
      '季軍賽',
    );
    const bronze = standings(current, 3).querySelector('[data-place="3"]')!;
    assert.match(bronze.textContent!, /季軍賽.*第 2 桌.*第 2 節.*牌號 3, 4/);
    assert.doesNotMatch(bronze.textContent!, /決賽|冠軍決戰/);
    assert.equal(
      bronze.querySelector('.match-results-link')?.getAttribute('aria-label'),
      '季軍賽 · 分節明細',
    );
    assert.match(knockoutPrintHtml(audienceEvent(current)), /<h2>季軍賽 <small>/);
    assert.equal(clubView(current, tableDeviceKey(current, table)).segmentLabel, segment);
    assert.equal(
      knockoutBoardGroups(current.knockout!).find((g) => g.boards.includes(table.boards[0]))?.label,
      segment,
    );
    const team = dom(
      createElement(PlayersView, {
        ...props(current),
        person: table.ns,
        playerRound: 3,
        playerSort: 'board',
        setPlayerSort: noop,
        setTravellerSide: noop,
      }),
    );
    assert.equal(team.querySelector('select option[selected]')?.textContent, segment);
  }
});

test('team results retain open then closed order for both teams and a native round selector', async () => {
  let e = createEvent({
    kind: 'teams',
    name: '循環賽',
    venue: '',
    date: '2026-12-24',
    rounds: 3,
    boardsPerRound: 1,
    names: ['甲隊', '乙隊', '丙隊', '丁隊'],
  });
  const open = e.assignments.find((a) => a.round === 1 && a.room === 'open')!;
  const closed = e.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
  e = apply(e, { action: 'results', results: [result(open.id, 1, true), result(closed.id, 1)] });
  e.boards[0].publishedContract = true;
  const selected: number[] = [];
  const view = (person: string) =>
    createElement(PlayersView, {
      ...props(e),
      person,
      playerRound: 1,
      playerSort: 'board',
      setPlayerSort: noop,
      setPlayerRound: (round) => {
        selected.push(typeof round === 'function' ? round(1) : round);
      },
      setTravellerSide: noop,
    });
  const scores = (person: string, selector: string) =>
    [...dom(view(person)).querySelectorAll(selector)].map((node) => node.textContent);
  assert.deepEqual(scores(open.ns, '.team-player-results > thead th'), [
    '牌號',
    '公開',
    '關閉',
    'IMP',
  ]);
  assert.deepEqual(scores(open.ns, '.team-raw-score'), ['+420', '0']);
  assert.deepEqual(scores(open.ew, '.team-raw-score'), ['-420', '0']);
  assert.equal(dom(view(open.ns)).querySelector('.round-picker, .team-round-results'), null);
  await withRenderedView(async ({ render }) => {
    await render(view(open.ew));
    await change('[aria-label="選擇成績圈次"]', '2');
    assert.deepEqual(selected, [2]);
  });
});

test('a replacement has the right display number and position on traveller and player views', () => {
  let e = fixture(4, [[2], [1]]);
  e = apply(e, {
    action: 'knockout-replace',
    round: 1,
    matchId: 'r1m1',
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 102]) }],
  });
  const groups = knockoutBoardGroups(e.knockout!);
  assert.equal(groups.find((g) => g.boards.includes(2))?.label, '四強 · 共用');
  assert.deepEqual(
    groups.flatMap((group) => group.boards),
    [4, 2, 1, 3],
  );
  const traveller = dom(
    createElement(BoardsView, {
      ...props(e),
      board: 4,
      awayPerspective: false,
      director: false,
      previewDeal: async () => {},
      previewing: false,
      privateDeal: null,
      resultSelection: 0,
      resultSort: 'table',
      selectedResult: '',
      setAwayPerspective: noop,
      setPrivateDeal: noop,
      setResultSelection: noop,
      setResultSort: noop,
      setTravellerSide: noop,
      travellerSide: 'ns',
    }),
  );
  assert.match(traveller.querySelector('.board-stage')!.textContent!, /四強 · 第 1 場 · 牌號 1/);
  assert.equal(traveller.querySelector('option[value="4"]')?.textContent, '牌號 1');
  const player = dom(
    createElement(PlayersView, {
      ...props(e),
      person: 't1',
      playerRound: 1,
      playerSort: 'board',
      setPlayerSort: noop,
      setTravellerSide: noop,
    }),
  );
  assert.deepEqual(
    [...player.querySelectorAll('.team-player-results tbody tr td:first-child')].map((n) =>
      n.textContent?.trim(),
    ),
    ['1', '2'],
  );
});

async function click(label: string, scope: ParentNode = document) {
  const button = Array.from(scope.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  );
  assert.ok(button && !button.disabled, label);
  await act(async () => button.click());
}
async function change(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    selector,
  )!;
  assert.ok(input, selector);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(
      new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    );
  });
}
async function directors(
  e: BridgeEvent,
  run: (event: () => BridgeEvent, refresh: () => Promise<void>) => Promise<void>,
) {
  await withRenderedView(async ({ render }) => {
    const refresh = () =>
      render(
        createElement(KnockoutPanel, {
          key: e.revision,
          event: { ...e, projection: project(e), canDirect: true },
          busy: false,
          save: async (payload) => {
            e = apply(e, payload);
            return true;
          },
        }),
      );
    await refresh();
    await run(() => e, refresh);
  });
}

test('director swaps seeds, previews byes and stops after one round', () =>
  directors(pending(6), async (event) => {
    await change('[aria-label="第 1 種子"]', 't6');
    await change('input[name="segments-0"]', '4+6');
    await change('input[name="name-0"]', '  第一輪  ');
    const previous = document.querySelector<HTMLButtonElement>(
      '.ko-setup-heading [aria-label="上一輪"]',
    )!;
    await act(async () => previous.click());
    await act(async () => previous.click());
    await change('[name="scope-0"]', 'select');
    await act(async () => document.querySelector<HTMLInputElement>('[name="tables-0"]')!.click());
    assert.equal(document.querySelectorAll('.seed-list small').length, 2);
    await click('建立 1 輪對戰表');
    const ko = event().knockout!;
    assert.equal(ko.rounds.length, 1);
    assert.equal(ko.rounds[0].name, '第一輪');
    assert.deepEqual(ko.rounds[0].segments, [4, 6]);
    assert.equal(ko.rounds[0].matches[0].decision?.winner, 't6');
    assert.equal(ko.rounds[0].matches[1].dealSet, 'r1m2');
  }));

test('director enters tenth IMP, adjustment, decision, publication and withdrawal through audited commands', () =>
  directors(play(fixture(4), 'r1m1'), async (event, refresh) => {
    await click('帶分');
    await change('input[name="a"]', '1.3');
    await click('確認帶分');
    await refresh();
    assert.equal(event().knockout!.rounds[0].matches[0].carryover?.a, 1.3);
    assert.match(document.querySelector('.ko-side b')!.textContent!, /\+10.3 IMP/);
    await click('調整 IMP');
    await change('input[name="b"]', '0.25');
    await change('input[name="reason"]', '裁判更正');
    await click('確認調整 IMP');
    await refresh();
    assert.equal(event().knockout!.rounds[0].matches[0].adjustment?.b, 0.25);
    await click('確認勝方 · Team 1');
    await refresh();
    assert.equal(standings(event()).querySelector('.winner-tick'), null);
    await click('公開勝負');
    await refresh();
    assert.equal(standings(event()).querySelector('.won .tree-name')?.textContent, 'Team 1');
    await click('撤銷勝負確認');
    await change('dialog input[name="reason"]', '查核成績');
    await click('撤銷勝負確認', document.querySelector('dialog')!);
    assert.equal(event().knockout!.rounds[0].matches[0].decision, undefined);
  }));

test('tied match creates overtime with a local starting number, leaving other matches intact', () =>
  directors(play(fixture(4), 'r1m1', true), async (event) => {
    await click('加賽');
    await change('[name="boards"]', '2');
    await change('[name="start"]', '1');
    await click('確認加賽');
    assert.deepEqual(
      event().boards.map((b) => b.displayNumber),
      [1, 1, 1, 2],
    );
    assert.match(standings(event(), 2).textContent!, /加賽 1/);
  }));

for (const whole of [true, false]) {
  test(whole ? 'director replaces an entire round' : 'director forks only one table', () =>
    directors(play(play(fixture(4), 'r1m1'), 'r1m2'), async (event) => {
      await click(whole ? '整輪換牌' : '單場換牌');
      await change('dialog textarea', pbn([1, 122]));
      await change('dialog input[name="reason"]', '牌型外洩');
      const expected = whole ? 4 : 2;
      assert.ok(document.querySelector('dialog')?.textContent?.includes(`原成績 ${expected} 筆`));
      await click('確認換牌並開放重打');
      assert.equal(Object.keys(event().results).length, 4 - expected);
      assert.equal(event().knockout!.rounds[0].matches[0].dealSet, whole ? 'r1' : 'r1m1');
    }),
  );
}

test('tablet retains old offline entry separately, shows local numbers, and only opens the replacement', async (t) => {
  const e = fixture(2, [[2]]);
  e.currentRound = 1;
  e.roundPhase = 'playing';
  e.club = { mode: 'table', enabled: true, confirmations: {}, tokens: {}, finalized: [] };
  const a = e.assignments[0];
  const key = tableDeviceKey(e, a);
  const before = clubView(e, key);
  const item = {
    confirm: false as const,
    requestId: randomUUID(),
    round: 1,
    baseVersion: 0,
    result: result(a.id, 1, true),
  };
  const queued = queueScore(emptyOutbox(), before, item, null);
  for (const seat of e.assignments)
    for (const board of seat.boards)
      e.results[seat.id + ':' + board] = {
        ...result(seat.id, board),
        nsScore: 0,
        updatedAt: e.updatedAt,
      };
  e.club.finalized = [1];
  const next = apply(e, {
    action: 'knockout-replace',
    round: 1,
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 42]) }],
  });
  const view = clubView(next, key);
  const methods: string[] = [];
  const posted: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_: string, init?: RequestInit) => {
    methods.push(init?.method ?? 'GET');
    if (init?.method === 'POST') {
      const { result } = JSON.parse(String(init.body));
      posted.push(result.board);
      return Response.json({ ok: true });
    }
    return Response.json(view);
  });
  await withRenderedView(async ({ render }) => {
    history.replaceState(null, '', '/club?event=' + e.id + '#local-fixture');
    assert.ok(writeOutbox(outboxKey(before), queued));
    await render(createElement(ClubPage));
    assert.equal(document.querySelector('.club-segment .tournament-name')?.textContent, '決賽');
    assert.equal(document.querySelectorAll('.club-matchup .tournament-name').length, 2);
    assert.doesNotMatch(document.querySelector('.club-section')!.textContent!, /輸入：|確認：/);
    assert.match(
      document.querySelector('.club-section h2')!.textContent!,
      /決賽 · 第 1 節 · 牌號 1, 2/,
    );
    const cells = document.querySelectorAll('.club-board-result');
    assert.match(cells[0].textContent!, /牌 1/);
    assert.equal(cells[0].querySelector('button')!.disabled, false);
    assert.equal(cells[1].querySelector('button')!.disabled, true);
    assert.match(document.querySelector('.club-substitution')!.textContent!, /牌號 1/);
    assert.deepEqual(methods, ['GET']);
    await click('已核對，清除舊紀錄');
    assert.equal(readOutbox(outboxKey(view))!.replacedScores?.length ?? 0, 0);
    await click('輸入', cells[0]);
    assert.match(document.querySelector('#club-score-editor h2')!.textContent!, /牌 1 ·/);
    assert.equal(document.querySelector('.club-substitution'), null);
    await click('Pass');
    await click('儲存這副成績');
    assert.deepEqual(posted, [3]);
  });
});
test('director uses the same panel for scoped PBN import, tablet settings, mixed receipts, decisions and release', async (t) => {
  let e = fixture(4, [[10], [16]]);
  e.currentRound = 1;
  e.roundPhase = 'playing';
  e.club = { enabled: true, mode: 'table', confirmations: {}, finalized: [], tokens: {} };
  const a = e.assignments[0];
  e.results[a.id + ':1'] = { ...result(a.id, 1, true), updatedAt: e.updatedAt, nsScore: 420 };
  const actions: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      assert.equal(url, '/api/events/' + e.id);
      const { reviewPublication, ...payload } = reviewPublicationRequestSchema.parse(
        JSON.parse(String(init.body)),
      );
      assert.equal(reviewPublication, 'prompt');
      assert.equal(payload.revision, e.revision);
      actions.push(String(payload.action));
      e = apply(e, payload);
    } else assert.equal(url, '/api/admin/events/' + e.id);
    return Response.json({ ...e, canDirect: true, projection: project(e) });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(AdminPanel, { eventId: e.id, onSaved: noop }));
    assert.equal(document.querySelector('.admin-tabs .selected')?.textContent, '淘汰賽');
    const workflow = document.querySelector('.round-workflow')!;
    assert.equal(workflow.querySelector('h4'), null);
    assert.match(workflow.textContent!, /已收 1 \/ 40 筆/);
    await click('平板連結與收分設定');
    assert.match(document.querySelector('dialog')!.textContent!, /同桌跨輪沿用/);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('dialog button[aria-label="關閉"]')!.click(),
    );
    await click('備牌與 PBN');
    await change('select:has(option[value="r2"])', 'r2');
    await change('textarea', pbn([1, 28]));
    await click('驗證並預覽');
    assert.match(document.querySelector('.admin-content')!.textContent!, /本次新增 1(?!1)/);
    await click('確認匯入');
    assert.equal(
      e.boards[10].deal.N.length,
      13,
      document.querySelector('[role="alert"]')?.textContent ?? 'PBN',
    );
    assert.equal(e.boards[0].deal.N.length, 0);
    const csvEvent = play(play(e, 'r1m1'), 'r1m2');
    delete csvEvent.results[a.id + ':1'];
    await click('成績 CSV');
    await change('textarea', exportResultsCsv(csvEvent));
    await click('驗證並預覽');
    await click('確認匯入');
    assert.equal(Object.keys(e.results).length, 40);
    assert.ok(e.club?.finalized.includes(1));
    assert.equal(
      document.querySelectorAll('.ko-match-data .match-status[data-state="待確認"]').length,
      2,
    );
    assert.equal(document.querySelector('.ko-match-data .badge'), null);
    await click('確認勝方 · Team 1');
    await click('公開勝負');
    await click('確認勝方 · Team 2');
    assert.deepEqual(actions, [
      'pbn',
      'results-import',
      'knockout-decide',
      'knockout-release',
      'knockout-decide',
    ]);
    assert.equal(button('提前結束')?.disabled, true);
    assert.equal(
      document.querySelector<HTMLButtonElement>('button[aria-label="開始決賽"]')?.disabled,
      false,
    );
    assert.equal(document.querySelector('.admin-tabs .selected')?.textContent, '淘汰賽');
  });
});

test('director edits and clears the same round name on bracket, rounds, board, team and tablet', async () => {
  const e = fixture(2, [[2, 2]]);
  e.currentRound = 1;
  e.roundPhase = 'playing';
  e.club = { mode: 'table', enabled: true, confirmations: {}, tokens: {}, finalized: [] };
  await directors(e, async (event, refresh) => {
    for (const [input, expected] of [
      [' 冠軍決戰 ', '冠軍決戰'],
      ['  ', '決賽'],
    ]) {
      await click('修改名稱');
      await change('.ko-command input[name="name"]', input);
      await click('儲存輪次名稱');
      await refresh();
      const current = event();
      const segment = expected + ' · 第 1 節';
      assert.ok(document.querySelector('.ko-round h4')!.textContent!.includes(expected));
      assert.equal(document.querySelector('.ko-round h4 .tournament-name')?.getAttribute('title'), expected);
      assert.equal(document.querySelector('.ko-match-data strong')?.textContent, '第 1 桌');
      assert.equal(
        standings(current).querySelector('.knockout-stage h4 span')?.textContent,
        expected,
      );
      assert.match(standings(current, 1).querySelector('.match-meta')!.textContent!, /第 1 節/);
      const team = dom(
        createElement(PlayersView, {
          ...props(current),
          person: 't1',
          playerRound: 1,
          playerSort: 'board',
          setPlayerSort: noop,
          setTravellerSide: noop,
        }),
      );
      assert.equal(team.querySelector('select option[selected]')?.textContent, segment);
      const board = dom(
        createElement(BoardsView, {
          ...props(current),
          board: 1,
          awayPerspective: false,
          director: false,
          previewDeal: async () => {},
          previewing: false,
          privateDeal: null,
          resultSelection: 0,
          resultSort: 'table',
          selectedResult: '',
          setAwayPerspective: noop,
          setPrivateDeal: noop,
          setResultSelection: noop,
          setResultSort: noop,
          setTravellerSide: noop,
          travellerSide: 'ns',
        }),
      );
      assert.ok(board.querySelector('.board-stage')?.textContent?.includes(segment));
      const device = tableDeviceKey(current, current.assignments[0]);
      assert.equal(clubView(current, device).segmentLabel, segment);
    }
  });
});

async function withDirector(
  t: TestContext,
  e: BridgeEvent,
  run: (read: () => BridgeEvent) => Promise<void>,
) {
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/admin/club/')) return new Response(null, { status: 304 });
    if (init?.method === 'PATCH') {
      assert.equal(url, '/api/events/' + e.id);
      const { reviewPublication, ...body } = reviewPublicationRequestSchema.parse(
        JSON.parse(String(init.body)),
      );
      try {
        e = applyMutation(
          { event: e, requests: [], projection: project(e) },
          {
            ...command(e, body),
            reviewPublication,
          },
        ).event;
      } catch (error) {
        if (!(error instanceof ReviewPublicationRequired)) throw error;
        return Response.json({ ...error, reviewPublicationGroups: error.groups }, { status: 409 });
      }
    } else assert.equal(url, '/api/admin/events/' + e.id);
    return Response.json({ ...e, canDirect: true, projection: project(e) });
  });
  await withRenderedView(async ({ render }) => {
    await render(createElement(AdminPanel, { eventId: e.id, onSaved: noop }));
    await run(() => e);
  });
}

test('B1 correction follows its table when overtime moves the semifinal', async (t) => {
  let e = fixture(8);
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  await withDirector(t, play(e, 'r1m3', true), async (read) => {
    const step = async (label: string) =>
      act(async () => {
        document.querySelector<HTMLButtonElement>(`.round-picker [aria-label="${label}"]`)!.click();
      });
    const title = () => document.querySelector('.round-picker-trigger')!.textContent;
    const table = () => document.querySelector<HTMLSelectElement>('form select')!.value;
    await click('裁判更正成績');
    await step('下一節');
    assert.equal(table(), 'r2m1-s1o');
    await click('淘汰賽');
    await click('加賽');
    await change('[name="boards"]', '1');
    await change('[name="start"]', '1');
    await click('確認加賽');
    await click('裁判更正成績');
    const after = [title(), table()];
    if (title() === '四強') await step('上一節');
    assert.equal(title(), '八強 · 第 3 場 · 加賽 1');
    assert.equal(table(), 'r1m3-o1o');
    await click('Pass');
    await click('提交成績');
    assert.deepEqual(
      Object.values(read().results)
        .slice(-1)
        .map((r) => r.assignmentId),
      ['r1m3-o1o'],
    );
    assert.deepEqual(after, ['四強', 'r2m1-s1o']);
    assert.equal(read().knockout!.rounds[1].matches[0].started, undefined);
    assert.doesNotThrow(() => apply(read(), { action: 'knockout-reopen', matchId: 'r1m1' }));
  });
});

function partiallyReplaced() {
  const e = apply(fixture(4, [[2], [1]]), {
    action: 'pbn',
    dealSetId: 'r1',
    pbn: pbn([1, 80], [2, 81]),
  });
  return apply(e, {
    action: 'knockout-replace',
    round: 1,
    matchId: 'r1m1',
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 82]) }],
  });
}

test('B2 manual hands separate private boards from shared boards still in play', async (t) => {
  await withDirector(t, play(partiallyReplaced(), 'r1m2'), async (read) => {
    await click('牌局公開');
    const grid = () => document.querySelectorAll('.publication-grid')[2];
    const cards = (n: number) => {
      const board = audienceEvent(read()).boards.find((b) => b.number === n)!;
      return 'deal' in board ? Object.values(board.deal).flat().length : 0;
    };
    const toggle = [...grid().querySelectorAll('button')].find((b) =>
      b.textContent?.includes('第 2 場'),
    )!;
    assert.equal(cards(2), 0);
    await act(async () => toggle.click());
    assert.equal(cards(1), 52);
    assert.equal(cards(2), 0);
    assert.match(toggle.textContent!, /第 2 場 · 1 ·/);
    const shared = [...grid().querySelectorAll('button')].find((b) =>
      b.textContent?.includes('共用'),
    )!;
    assert.ok(shared.disabled);
    const publish = { action: 'board-publication', board: 2, item: 'hands', published: true };
    assert.throws(() => apply(read(), publish), /共用/);
    assert.ok(apply(play(read(), 'r1m1'), publish).boards.find((b) => b.number === 2)!.published);
  });
});

test('B3 scoped PBN warns and requires separate consent for the other match', async (t) => {
  await withDirector(t, partiallyReplaced(), async (read) => {
    const text = pbn([2, 88]);
    const before = read().boards[1].deal;
    await click('備牌與 PBN');
    await change('select:has(option[value="r1m1"])', 'r1m1');
    await change('textarea', text);
    await click('驗證並預覽');
    const preview = document.querySelector('.pbn-review')!;
    assert.match(preview.textContent!, /待替換 2/);
    const checks = preview.querySelectorAll('input');
    await act(async () => checks[0].click());
    const submit = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === '確認匯入',
    )!;
    if (!submit.disabled) await act(async () => submit.click());
    assert.deepEqual(
      read().boards[1].deal,
      before,
      'ordinary overwrite must not change the other match',
    );
    assert.match(preview.textContent!, /四強 · 第 2 場/);
    assert.match(preview.textContent!, /共用/);
    assert.ok(submit.disabled);
    assert.throws(
      () => apply(read(), { action: 'pbn', dealSetId: 'r1m1', pbn: text, confirmOverwrite: true }),
      /共用/,
    );
    await act(async () => checks[1].click());
    await click('確認匯入');
    assert.notDeepEqual(read().boards[1].deal, before);
    assert.deepEqual(read().knockout!.dealSets.r1, [1, 2]);
    assert.deepEqual(read().knockout!.dealSets.r1m1, [4, 2]);
  });
});

test('B4 director returns tablets to an earlier replacement without cancelling it', async (t) => {
  let e = fixture(4, [[2, 2], [1]]);
  e.club = { enabled: true, mode: 'table', confirmations: {}, finalized: [], tokens: {} };
  for (const round of [1, 2]) {
    e = apply(e, { action: 'round-control', round, phase: 'playing' });
    const rows = e.assignments
      .filter((a) => a.round === round)
      .flatMap((a) => a.boards.map((n) => result(a.id, n, a.room === 'open')));
    const scored = apply(e, { action: 'results', results: rows });
    e = apply(e, { action: 'results-import', csv: exportResultsCsv(scored) });
  }
  assert.deepEqual(e.club!.finalized, [1, 2]);
  e = apply(e, {
    action: 'knockout-replace',
    round: 1,
    matchId: 'r1m1',
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 82]) }],
  });
  const key = tableDeviceKey(e, e.assignments[0]);
  await withDirector(t, e, async (read) => {
    assert.equal(read().currentRound, 2);
    assert.ok(clubView(read(), key).locked);
    await click('回到本節重打');
    assert.equal(read().currentRound, 1);
    assert.equal(read().roundPhase, 'playing');
    const view = clubView(read(), key);
    assert.equal(view.locked, false);
    assert.deepEqual(view.assignment?.lockedBoards, [2]);
    assert.deepEqual(view.assignment?.boards, [6, 2]);
    assert.deepEqual(read().results, e.results);
    assert.deepEqual(read().club!.finalized, [2]);
    assert.ok(clubView(read(), tableDeviceKey(e, e.assignments[2])).locked);
  });
});

test('B5 review previews every winner, advancement and place including the pending decision', async (t) => {
  let e = fixture(4, [[1], [1]], true);
  for (const id of ['r1m1', 'r1m2', 'r2m1']) e = decide(play(e, id), id);
  await withDirector(t, play(e, 'r2m2'), async (read) => {
    await click('確認勝方 · Team 4');
    const dialog = document.querySelector('dialog')!.textContent!;
    assert.ok(audienceEvent(read()).projection.standings.every((row) => row.rank === 0));
    await click('公開並進入覆核');
    const published = audienceEvent(read());
    assert.equal(
      published.knockout!.rounds.flatMap((r) => r.matches).filter((m) => m.decision?.published)
        .length,
      4,
    );
    assert.deepEqual(
      published.projection.standings.map((row) => row.rank),
      [1, 2, 4, 3],
    );
    assert.doesNotMatch(dialog, /勝方須另外公布/);
    assert.match(dialog, /四強 · 第 1 場.*Team 1.*晉級.*決賽/);
    assert.match(dialog, /四強 · 第 2 場.*Team 2.*晉級.*決賽/);
    assert.match(dialog, /季軍賽.*Team 4/);
    for (const [place, id] of [
      ['冠軍', 1],
      ['亞軍', 2],
      ['季軍', 4],
      ['第四名', 3],
    ])
      assert.ok(dialog.includes(place + ' · Team ' + id), dialog);
  });
});

test('replacement draft follows the current draw through a score poll, then submits the refreshed revision', async t => {
  let e = fixture(4, [[2], [1]]);
  const writes: Record<string, unknown>[] = [];
  const reload = Promise.withResolvers<Response>();
  let refreshing = false;
  const snapshot = () => Response.json({ ...e, canDirect: true, projection: project(e) });
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url.includes('/status')) return Response.json(localClubStatus(e));
    if (init?.method === 'PATCH') {
      const { reviewPublication, ...payload } = reviewPublicationRequestSchema.parse(
        JSON.parse(String(init.body)),
      );
      writes.push(payload);
      e = applyMutation(
        { event: e, requests: [], projection: project(e) },
        { ...command(e, payload), reviewPublication },
      ).event;
      return snapshot();
    }
    return refreshing ? reload.promise : snapshot();
  });
  await withRenderedView(async ({ render }) => {
    Object.defineProperty(document, 'hidden', { value: false });
    await render(createElement(AdminPanel, { eventId: e.id, onSaved: noop }));
    await click('單場換牌');
    const text = pbn([1, 51]);
    await change('dialog textarea', text);
    await change('dialog input[name=reason]', '需更換');
    const submit = () => document.querySelector<HTMLButtonElement>('dialog .ko-command button.primary')!;
    assert.ok(!submit().disabled);
    e = apply(e, { action: 'results', results: [result(e.assignments[2].id, 1)] });
    const revision = e.revision;
    refreshing = true;
    await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
    assert.ok(submit().disabled);
    await act(async () => reload.resolve(snapshot()));
    assert.equal(document.querySelector<HTMLTextAreaElement>('dialog textarea')?.value, text);
    assert.equal(document.querySelector<HTMLInputElement>('dialog input[name=reason]')?.value, '需更換');
    assert.equal(writes.length, 0);
    await click('確認換牌並開放重打');
    assert.equal(writes[0].revision, revision);
    assert.equal(writes[0].round, 1);
    assert.equal(writes[0].matchId, 'r1m1');
    assert.ok(!document.querySelector('dialog'));
    assert.deepEqual(e.knockout!.dealSets.r1m1, [4, 2]);
    assert.equal(Object.keys(e.results).length, 1);
  });
});

for (const [scenario, changes, keep] of [
  ['only the dealer changes', { dealer: 'W' }, false],
  ['only the vulnerability changes', { vulnerability: 'NS' }, false],
  ['the board is unchanged', {}, true],
] as const) {
  test(`replacement draft after PBN reimport when ${scenario}`, () =>
    withRenderedView(async ({ render, button }) => {
      const load = { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 50]) };
      const initial = apply(fixture(2), load);
      const writes: Record<string, unknown>[] = [];
      const refresh = (e: BridgeEvent) => render(createElement(KnockoutPanel, {
        event: { ...e, projection: project(e), canDirect: true },
        busy: false,
        save: async payload => { writes.push(payload); return true; },
      }));
      await refresh(initial);
      await click('單場換牌');
      const text = pbn([1, 51]);
      await change('dialog textarea', text);
      await change('dialog input[name=reason]', '需更換');
      const submit = () => button('確認換牌並開放重打');
      assert.equal(submit()?.disabled, false);

      const board = { ...initial.boards[0], ...changes };
      const updated = apply(initial, {
        ...load, pbn: exportPbn({ boards: [board] }), confirmOverwrite: true, confirmNonstandard: true,
      });
      assert.ok(updated.revision > initial.revision);
      assert.deepEqual(updated.boards[0], board);
      await refresh(updated);
      await act(async () => submit()?.click());
      assert.equal(writes.length, keep ? 1 : 0);
      if (keep) {
        assert.deepEqual(writes[0].sets, [{ dealSetId: 'r1', pbn: text }]);
        assert.equal(writes[0].reason, '需更換');
      } else {
        assert.ok(!document.querySelector('dialog'));
      }
    }));
}

test('whole-round replacement refreshes the affected count and cannot carry consent across a reload', async () => {
  let e = fixture(4, [[2], [1]]);
  const table = e.assignments[0];
  e.participants.find(p => p.id === table.ns)!.players = '甲、乙';
  await withRenderedView(async ({ render }) => {
    const refresh = () => render(createElement(KnockoutPanel, {
      event: { ...e, projection: project(e), canDirect: true },
      busy: false,
      save: async () => assert.fail('background refresh must never submit'),
    }));
    await refresh();
    await click('整輪換牌');
    const text = pbn([1, 55]).replace('Dealer "N"', 'Dealer "W"');
    await change('dialog textarea', text);
    await change('dialog input[name=reason]', '重打理由');
    const consent = () => document.querySelector<HTMLInputElement>('dialog [name=nonstandard]')!;
    await act(async () => consent().click());
    assert.ok(consent().checked);
    assert.match(document.querySelector('dialog')!.textContent!, /原成績 0 筆/);
    e = apply(e, { action: 'results', results: [result(table.id, 1)] });
    await refresh();
    assert.equal(document.querySelector<HTMLTextAreaElement>('dialog textarea')?.value, text);
    assert.match(document.querySelector('dialog')!.textContent!, /原成績 1 筆/);
    assert.equal(consent().checked, false);
    e = apply(e, {
      action: 'table-lineup', assignmentId: table.id, playerNames: { N: '乙', E: '', S: '', W: '' },
    });
    await refresh();
    assert.ok(!document.querySelector('dialog'));
    await click('整輪換牌');
    assert.equal(document.querySelector<HTMLTextAreaElement>('dialog textarea')?.value, '');
    assert.equal(document.querySelector<HTMLInputElement>('dialog input[name=reason]')?.value, '');
  });
});
