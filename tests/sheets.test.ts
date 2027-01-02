import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScoreSheet } from '../app/sheets/score-sheet';
import { Sheets } from '../app/sheets/sheets';
import { createEvent, makeBoard } from '../lib/events';
import { exportPbn, parseMovement } from '../lib/imports';
import { imps } from '../lib/imps';
import type { BridgeEvent } from '../lib/model';
import { sheetSchedule } from '../lib/read-models/sheets';
import { vp } from '../lib/scoring';
import { parseSheetRounds, sheetPages, supportsSheets } from '../lib/sheets';
import { apply, decide, fixture, pbn, play } from './helpers/knockout';
import { withRenderedView } from './helpers/render-view';

const teams = {
  name: '測試賽段',
  kind: 'teams' as const,
  date: '2027-01-02',
  venue: '',
  names: ['模擬甲', '模擬乙', '模擬丙', '模擬丁'],
};

function schedule(event: BridgeEvent) {
  return sheetSchedule({
    ...event,
    competition: { name: '星河測試盃', venue: '', id: 'example', revision: 1, hasStages: true },
  });
}
const boxes = (group: { number: number }[]) => group.map((b) => b.number);

test('sheet pickers use the public catalog, preserve links and fetch only the chosen stage', async (t) => {
  const league = { id: 'league', name: '初賽', kind: 'teams', rounds: 3 };
  const knockout = { ...league, id: 'ko', name: '決賽', teamFormat: 'knockout' };
  const stages = [
    { ...league, id: 'hidden', stageArchived: true },
    { ...league, id: 'empty', rounds: 0 },
    { ...league, id: 'pairs', kind: 'pairs' },
    { ...league, id: 'bam', teamMethod: 'bam' },
    { ...league, id: 'jungle', teamFormat: 'jungle' },
    league,
    knockout,
  ];
  const cup = { id: 'cup', name: '星河測試盃', stages };
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push(url);
    if (url === '/api/competitions') {
      assert.equal(options.credentials, 'omit');
      return Response.json({
        competitions: [
          { ...cup, id: 'archived', archived: true },
          { ...cup, id: 'unsupported', stages: stages.slice(0, -2) },
          cup,
        ],
      });
    }
    if (url === '/api/sheets/ko') return Response.json(schedule(fixture(4, [[1, 1], [2]], true)));
    const data = schedule(createEvent({ ...teams, rounds: 3, boardsPerRound: 2 }));
    return Response.json({ ...data, currentRound: 3, rounds: [data.rounds[0], data.rounds[2]] });
  });

  await withRenderedView(async ({ render, button }) => {
    Object.defineProperty(document, 'fonts', { value: { load: async () => [{}] } });
    Object.defineProperty(window.SVGElement.prototype, 'getComputedTextLength', {
      value: () => 100,
    });
    history.replaceState(null, '', '/sheets?event=ko&round=2');
    await render(createElement(Sheets, { event: 'ko', round: '2' }));
    const menus = () => document.querySelectorAll<HTMLSelectElement>('.no-print select');
    const change = (menu: HTMLSelectElement, value: string) =>
      act(async () => {
        menu.value = value;
        menu.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
    const [competition, stage, round] = menus();
    assert.deepEqual(
      Array.from(menus(), (s) => s.value),
      ['cup', 'ko', '2'],
    );
    assert.deepEqual(
      Array.from(competition.options, (o) => o.value),
      ['', 'cup'],
    );
    assert.deepEqual(
      Array.from(stage.options, (o) => o.value),
      ['league', 'ko'],
    );
    assert.equal(round.selectedOptions[0].text, '四強 · 第 2 節');
    assert.match(document.querySelector('.score-sheet')!.textContent!, /星河測試盃圈數2桌號/);

    await change(stage, 'league');
    assert.equal(location.search, '?event=league&round=3');
    assert.equal(round.value, '3');
    assert.equal(
      document.querySelector('.score-sheet')?.getAttribute('aria-label'),
      '計分紙，牌號 5, 6',
    );
    await change(round, '1');
    assert.equal(location.search, '?event=league&round=1');
    await act(async () => button('範圍')!.click());
    assert.equal(document.querySelectorAll('.score-sheet').length, 2);
    await change(menus()[3], '1');
    assert.equal(document.querySelectorAll('.score-sheet').length, 1);
    await act(async () => button('全部')!.click());
    assert.equal(document.querySelectorAll('.score-sheet').length, 2);
    await change(competition, '');
    assert.equal(location.search, '');
    assert.ok(document.querySelector('textarea'));
    assert.ok(stage.disabled && round.disabled);
    assert.deepEqual(requests, ['/api/competitions', '/api/sheets/ko', '/api/sheets/league']);
    await change(competition, 'cup');
    assert.equal(location.search, '?event=league&round=3');

    await render(createElement(Sheets, { key: 'hidden', event: 'hidden', round: '1' }));
    assert.equal(document.querySelector('[role=alert]')?.textContent, '找不到賽段');
    assert.ok(!requests.includes('/api/sheets/hidden'));
    assert.equal(document.querySelector('.score-sheet'), null);
  });
});

test('manual ranges retain order and separate rounds, including all standard board metadata', () => {
  const { rounds } = parseSheetRounds(' 9, 1, 3 - 4, 6–7, 10~12\n1-16');
  assert.deepEqual(boxes(rounds[0].groups[0]), [9, 1, 3, 4, 6, 7, 10, 11, 12]);
  const full = rounds[1].groups[0];
  assert.equal(full.map((b) => b.dealer).join(''), 'NESWNESWNESWNESW');
  assert.equal(
    full.map((b) => b.vulnerability).join(' '),
    'None NS EW All NS EW All None EW All None NS All None NS EW',
  );
  assert.equal(parseSheetRounds('').rounds.length, 0);
  for (const bad of [
    ' ',
    '7-1',
    '3,3',
    '4, 3-5',
    '1,,2',
    '1-21',
    '0',
    '-1',
    '1.5',
    '1-',
    '01,1',
    '1-1000000000',
  ]) {
    const result = parseSheetRounds('1-6\n' + bad);
    assert.match(result.error!, /^第 2 行/);
    assert.deepEqual(result.rounds, []);
  }
});

test('the 11-round schedule wraps at 30, within a round at 32, and preserves repeated boxes', () => {
  const event = createEvent({ ...teams, rounds: 11, boardsPerRound: 6 });
  const at = (maxBoardNumber: number) =>
    schedule(apply(event, { action: 'settings', status: 'live', maxBoardNumber })).rounds;
  const rounds = at(30);
  assert.deepEqual(
    rounds.map((r) => r.groups.map(boxes)),
    Array.from({ length: 11 }, (_, i) => [
      Array.from({ length: 6 }, (_, j) => (i % 5) * 6 + j + 1),
    ]),
  );
  assert.deepEqual(rounds[5].groups[0][0], { number: 1, dealer: 'N', vulnerability: 'None' });
  assert.deepEqual(
    sheetPages(rounds, 2).map((p) => p.round),
    Array.from({ length: 22 }, (_, i) => Math.floor(i / 2) + 1),
  );
  assert.deepEqual(boxes(at(0)[10].groups[0]), [61, 62, 63, 64, 65, 66]);
  assert.deepEqual(boxes(at(32)[5].groups[0]), [31, 32, 1, 2, 3, 4]);
  assert.deepEqual(boxes(at(4)[0].groups[0]), [1, 2, 3, 4, 1, 2]);
});

test('approved PBN metadata and no-vulnerability minibridge use the actual board slots', () => {
  const event = createEvent({ ...teams, rounds: 1, boardsPerRound: 4 });
  const imported = apply(event, {
    action: 'pbn',
    confirmNonstandard: true,
    pbn: exportPbn({ boards: [{ ...makeBoard(1), dealer: 'W', vulnerability: 'All' }] }),
  });
  const { rounds, competitionName } = schedule(imported);
  assert.equal(competitionName, '星河測試盃');
  assert.deepEqual(rounds[0].groups[0][0], { number: 1, dealer: 'W', vulnerability: 'All' });
  const mini = createEvent({ ...teams, gameMode: 'minibridge', rounds: 1, boardsPerRound: 4 });
  assert.ok(schedule(mini).rounds[0].groups[0].every((b) => b.vulnerability === 'None'));
});

test('CSV and interleaved groups preserve order and share identical copies only within the same round', () => {
  const event = createEvent({ ...teams, rounds: 2, boardsPerRound: 3 });
  event.assignments = parseMovement(
    [
      'round,table,room,ns,ew,boards',
      '1,A,open,t1,t2,5;2;3',
      '1,A,closed,t2,t1,5;2;3',
      '1,B,open,t3,t4,4;1;6',
      '1,B,closed,t4,t3,4;1;6',
    ].join('\n'),
    event,
  );
  assert.deepEqual(
    sheetPages(schedule(event).rounds, 2).map((p) => boxes(p.boards)),
    [
      [5, 2, 3],
      [5, 2, 3],
      [4, 1, 6],
      [4, 1, 6],
    ],
  );
  for (const size of [3, 5]) {
    const seed = createEvent({
      ...teams,
      names: Array.from({ length: size * 2 }, (_, i) => '模擬隊' + i),
    });
    const ring = apply(seed, {
      action: 'movement-plan',
      plan: 'team-interleaved-' + size,
      rounds: size - 1,
      boardsPerRound: 2,
    });
    const { rounds } = schedule(ring);
    assert.equal(rounds.length, size - 1);
    assert.ok(rounds.every((r) => r.groups.length === size && r.vpBoards === 2));
  }
});

test('Swiss includes unpublished rounds without opponents', () => {
  const event = apply(createEvent(teams), {
    action: 'swiss-config',
    mode: 'current',
    rounds: 3,
    boardsPerRound: 2,
    byeVp: 12,
  });
  assert.equal(event.assignments.length, 0);
  const expected = schedule(event);
  assert.deepEqual(
    expected.rounds.map((r) => r.groups.map(boxes)),
    [[[1, 2]], [[3, 4]], [[5, 6]]],
  );
  assert.deepEqual(
    schedule(apply(event, { action: 'swiss-publish', round: 1, partial: false })),
    expected,
  );
});

test('knockout uses segments, replacements and overtime before finalists are known, with no VP', () => {
  const event = fixture(
    4,
    [
      [2, 1],
      [1, 3],
    ],
    true,
  );
  const replaced = apply(event, {
    action: 'knockout-replace',
    round: 1,
    matchId: 'r1m1',
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 102]) }],
  });
  const extra = apply(play(replaced, 'r1m1', true), {
    action: 'knockout-overtime',
    matchId: 'r1m1',
    boards: 2,
    start: 41,
  });
  const { format, rounds } = schedule(extra);
  assert.equal(format, 'knockout');
  assert.deepEqual(
    rounds.map((r) => r.label),
    ['四強 · 第 1 節', '四強 · 第 2 節', '四強 · 加賽 1', '決賽 · 第 1 節', '決賽 · 第 2 節'],
  );
  assert.deepEqual(
    rounds.map((r) => r.groups.map(boxes)),
    [[[1, 2]], [[3]], [[41, 42]], [[1]], [[2, 3, 4]]],
  );
  for (const page of sheetPages(rounds, 1)) {
    const svg = renderToStaticMarkup(createElement(ScoreSheet, page));
    assert.match(svg, /IMP 換算/);
    assert.match(svg, /本場結算/);
    assert.doesNotMatch(svg, /VP/);
  }
  const finals = schedule(
    fixture(
      4,
      [
        [12, 12, 12],
        [16, 16, 16],
      ],
      true,
    ),
  );
  assert.deepEqual(
    sheetPages(finals.rounds, 1).map((p) => p.boards.length),
    [12, 12, 12, 16, 16, 16],
  );
});

test('final and bronze overtime keep their own names and boards without table numbers', () => {
  let event = fixture(4, [[1], [1]], true);
  for (const id of ['r1m1', 'r1m2']) event = decide(play(event, id), id);
  for (const [matchId, start] of [
    ['r2m1', 41],
    ['r2m2', 51],
  ] as const) {
    event = apply(play(event, matchId, true), {
      action: 'knockout-overtime',
      matchId,
      boards: 2,
      start,
    });
  }
  const overtime = (e: BridgeEvent) =>
    schedule(e)
      .rounds.slice(2)
      .map((r) => [r.label, boxes(r.groups[0])]);
  assert.deepEqual(overtime(event), [
    ['決賽 · 加賽 1', [41, 42]],
    ['季軍賽 · 加賽 1', [51, 52]],
  ]);
  const renamed = apply(event, { action: 'knockout-round-name', round: 2, name: '總決賽' });
  assert.deepEqual(overtime(renamed), [
    ['總決賽 · 加賽 1', [41, 42]],
    ['季軍賽 · 加賽 1', [51, 52]],
  ]);
});

test('every printed IMP interval and all 953 VP rows match Valet, including two-page copies', () => {
  let total = 0;
  for (let n = 1; n <= 20; n++) {
    const { rounds } = parseSheetRounds('1-' + n);
    const pages = sheetPages(rounds, 2);
    assert.deepEqual(
      pages.map((p) => p.part),
      n > 16 ? [1, 2, 1, 2] : [0, 0],
    );
    if (n > 16) {
      assert.equal(pages[0].boards.length, n - 6);
      assert.equal(pages[1].boards[0].number, n - 5);
      const first = renderToStaticMarkup(createElement(ScoreSheet, pages[0]));
      assert.match(first, /1 \/ 2/);
      assert.match(first, /IMP 換算/);
      assert.doesNotMatch(first, /VP 換算|本場結算/);
    }
    const svg = JSDOM.fragment(renderToStaticMarkup(createElement(ScoreSheet, pages.at(-1)!)));
    const section = (title: string) =>
      Array.from(svg.querySelectorAll('svg > g')).find((g) => g.textContent!.startsWith(title))!;
    const intervals = Array.from(section('IMP 換算').querySelectorAll('g'), (g) =>
      g.textContent!.replace('差數IMP', ''),
    );
    const printed = Array.from(
      section('VP 換算 · ' + n + ' 副').querySelectorAll('g > g'),
      (g) => g.textContent,
    );
    const expected = [];
    for (let i = 0; ; i++) {
      const win = vp(i, n);
      expected.push(i + (win === 20 ? '+' : '') + win.toFixed(2) + ':' + vp(-i, n).toFixed(2));
      if (win === 20) break;
    }
    assert.deepEqual(printed, expected);
    total += printed.length;
    if (n === 1) {
      const ranges = [];
      for (let i = 0; i <= 4000; i += 10) {
        if (i && imps(i) === imps(i - 10)) continue;
        let hi = i;
        while (hi < 4000 && imps(hi + 10) === imps(i)) hi += 10;
        ranges.push(i + (i === 4000 ? '+' : '–' + hi) + imps(i));
      }
      assert.equal(ranges.length, 25);
      assert.equal(intervals.join(''), ranges.join(''));
    }
  }
  assert.equal(total, 953);
});

test('only supported and unarchived stages supply sheets', () => {
  const event = createEvent(teams);
  assert.ok(supportsSheets(event));
  for (const variant of [
    { kind: 'pairs' as const },
    { teamFormat: 'jungle' as const },
    { teamMethod: 'bam' as const },
    { stageArchived: true },
  ])
    assert.throws(() => schedule({ ...event, ...variant }), /找不到賽段/);
});
