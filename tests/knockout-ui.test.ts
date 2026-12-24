import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { act, createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { withRenderedView } from './helpers/render-view';
import { apply, fixture, play, decide, pbn, pending, result } from './helpers/knockout';
import { audienceEvent } from '../lib/read-models/public-event';
import { project } from '../lib/scoring';
import { createEvent } from '../lib/events';
import { tableDeviceKey } from '../lib/table-device';
import { clubView } from '../lib/club-view';
import { queueScore, outboxKey, emptyOutbox, writeOutbox, readOutbox } from '../lib/club-outbox';
import { knockoutBoardGroups } from '../lib/knockout-display';
import { KnockoutPanel } from '../components/knockout-panel';
import { StandingsView } from '../components/scoreboard/StandingsView';
import { RoundsView } from '../components/scoreboard/RoundsView';
import { PlayersView } from '../components/scoreboard/PlayersView';
import { BoardsView } from '../components/scoreboard/BoardsView';
import { AdminPanel } from '../components/admin-panel';
import { exportResultsCsv } from '../lib/imports';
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
const standings = (e: BridgeEvent) => dom(createElement(StandingsView, props(e)));
const rounds = (e: BridgeEvent, round: number) =>
  dom(createElement(RoundsView, { ...props(e), round }));
const longName = '東區大專校院橋牌聯隊很長很長的繁體中文隊名';

for (const n of [4, 6, 8, 12]) {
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
      ['十六強', '八強', '四強', '決賽'].slice(-depth),
    );
    assert.match(rounds(e, 2).querySelector('.match-meta')!.textContent!, /牌號 5-10/);
    assert.match(rounds(e, 3).querySelector('.match-meta')!.textContent!, /牌號 1-8/);
    assert.equal(tree.querySelector('.winner-tick'), null);
  });
}

test('public bracket and round show receipts without an unpublished winner or advancing lineup', () => {
  let e = fixture(4, [[10], [16]], true);
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  const tree = standings(e);
  assert.equal(tree.querySelectorAll('.knockout-card[data-state="待公布"]').length, 2);
  assert.equal(tree.querySelectorAll('.winner-tick,.tree-podium').length, 0);
  assert.doesNotMatch(rounds(e, 2).textContent!, /Team |勝方/);
  assert.doesNotMatch(rounds(e, 1).textContent!, /勝方|未收齊/);
  assert.deepEqual(
    [...rounds(e, 1).querySelectorAll('.receipt-meter')].map((n) => n.textContent),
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
  assert.equal(rounds(e, 2).querySelectorAll('.won').length, 2);
  e = apply(e, { action: 'knockout-release', matchId: 'r1m1', published: false });
  assert.equal(standings(e).querySelector('.tree-podium'), null);
  assert.doesNotMatch(rounds(e, 2).textContent!, /勝方|Team 1|Team 4/);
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
  assert.equal(rows.querySelectorAll('tbody tr').length, 20);
  assert.equal(rows.querySelectorAll('.rank').length, 0);
  assert.equal(rows.querySelector('td.played-col')!.textContent, '1');
  assert.equal(rows.querySelector('.big-score .score-value')!.getAttribute('aria-label'), '—');
  e.boards.forEach((b) => {
    b.publishedVp = true;
  });
  assert.equal(
    standings(e).querySelector('.big-score .score-value')!.getAttribute('aria-label'),
    '10.00',
  );
});

test('team results follow the selected seats and keep unpublished round scores private', async () => {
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
  const values = '.team-round-results tbody .score-value';
  assert.deepEqual(scores(open.ns, values), Array(6).fill('—'));
  e.boards[0].publishedVp = true;
  assert.deepEqual(scores(open.ns, '.team-player-results > thead th'), [
    '牌號',
    '南北合約',
    '東西合約',
    'IMP',
  ]);
  assert.deepEqual(scores(open.ns, '.team-raw-score'), ['+420', '0']);
  assert.deepEqual(scores(open.ew, '.team-raw-score'), ['0', '-420']);
  assert.equal(scores(open.ns, values)[0], '+9');
  assert.equal(scores(open.ew, values)[0], '-9');
  assert.deepEqual(scores(open.ew, values).slice(2), Array(4).fill('—'));
  await withRenderedView(async ({ render }) => {
    await render(view(open.ew));
    const buttons = document.querySelectorAll<HTMLButtonElement>('.team-round-results button');
    assert.equal(buttons[0].getAttribute('aria-current'), 'step');
    await act(async () => buttons[1].click());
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
    await change('.ko-setup-heading select', '1');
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
    assert.match(rounds(event(), 2).textContent!, /加賽 1/);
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
    baseUpdatedAt: '',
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
      assert.equal(
        standings(current).querySelector('.knockout-stage h4 span')?.textContent,
        expected,
      );
      const schedule = rounds(current, 1);
      assert.equal(schedule.querySelector('select'), null);
      assert.equal(schedule.querySelector('.round-strip [aria-current]')?.textContent, segment);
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
      assert.equal(team.querySelector('.round-strip [aria-current]')?.textContent, segment);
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
