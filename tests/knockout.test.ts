import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PublicEvent } from '../lib/model';
import { KnockoutView } from '../components/knockout-view';
import { matches, knockoutScore, segments, sourceTeam } from '../lib/knockout';
import { knockoutSlots, matchProgress, roundTitle } from '../lib/knockout-display';
import { knockoutAssignments } from '../lib/knockout-status';
import { matchRecords } from '../lib/match-records';
import { project } from '../lib/scoring';
import { audienceEvent, publicSnapshot } from '../lib/read-models/public-event';
import { canMutate } from '../lib/mutation-permissions';
import { isAgentAction } from '../lib/agent/commands';
import { apply, command, decide, fixture, pending, play, result } from './helpers/knockout';

test('seed permutations, automatic byes and ordered single elimination through 256 teams', () => {
  for (const count of [2, 3, 4, 5, 6, 7, 8, 9, 15, 17, 31, 33, 65, 100, 129, 256]) {
    const e = fixture(count);
    const ko = e.knockout!;
    const size = 2 ** Math.ceil(Math.log2(count));
    assert.deepEqual(
      ko.rounds.map((r) => r.size),
      Array.from({ length: Math.log2(size) }, (_, i) => size / 2 ** i),
    );
    assert.equal(matches(ko).length, size - 1);
    const byes = matches(ko).filter((m) => m.decision?.method === 'bye');
    assert.deepEqual(
      byes.map((m) => m.decision!.winner).sort(),
      e.participants
        .slice(0, size - count)
        .map((p) => p.id)
        .sort(),
    );
    assert.equal(segments(ko).length, count - 1);
    assert.equal(e.assignments.filter((a) => a.round === 1).length, 2 * (count - size / 2));
    assert.equal(project(e).byes?.length, 0);
    assert.ok(e.boards.every((b) => !b.deal.N.length));
  }
  const e = apply(pending(), {
    action: 'knockout-config',
    seeds: ['t4', 't2', 't1', 't3'],
    rounds: [{ segments: [10] }],
  });
  assert.deepEqual(
    e.assignments.filter((a) => a.room === 'open').map((a) => [a.ns, a.ew]),
    [
      ['t4', 't3'],
      ['t2', 't1'],
    ],
  );
  assert.equal(e.knockout!.rounds.length, 1, 'qualifier stops without a forced championship');
  assert.ok(matches(e.knockout!).every((m) => !m.place));
});

test('complete seeded field preserves roster identities, unequal segments, bronze and final ranks', () => {
  let e = fixture(7, [[2, 1], [1], [2, 3]], true);
  e.participants[0].players = '測試甲、測試乙';
  const roster = structuredClone(e.participants);
  for (const round of e.knockout!.rounds) {
    for (const m of round.matches) {
      if (m.decision?.method === 'bye') continue;
      const rows = knockoutAssignments(e, m.id);
      assert.equal(rows.length, round.segments.length * 2);
      assert.deepEqual(
        rows.filter((a) => a.room === 'open').map((a) => a.boards.length),
        round.segments,
      );
      e = decide(play(e, m.id), m.id);
    }
  }
  const ko = e.knockout!;
  const [semiA, semiB] = ko.rounds[1].matches;
  const [final, third] = ko.rounds[2].matches;
  assert.equal(sourceTeam(ko, final.a), semiA.decision!.winner);
  assert.equal(sourceTeam(ko, third.b), semiB.decision!.loser);
  assert.deepEqual(e.participants, roster);
  assert.equal(e.status, 'review');
  assert.deepEqual(
    project(e)
      .standings.map((p) => p.rank)
      .filter(Boolean)
      .sort(),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    e.boards.map((b) => b.displayNumber),
    [1, 2, 3, 1, 1, 2, 3, 4, 5],
  );
  assert.deepEqual([...new Set(e.assignments.map((a) => a.round))], [1, 2, 3, 4, 5]);
  assert.equal(apply(e, { action: 'settings', status: 'finished' }).status, 'finished');
});

test('invalid seeding, stages, segment limits and paths are rejected before persistence', () => {
  const e = pending();
  const config = {
    action: 'knockout-config',
    seeds: ['t1', 't2', 't3', 't4'],
    rounds: [{ segments: [1] }],
  };
  for (const patch of [
    { seeds: ['t1', 't1', 't3', 't4'] },
    { seeds: ['t2', 't3', 't4'] },
    { seeds: ['t1', 't2', 't3', 'bad'] },
    { thirdPlace: true },
    { rounds: [] },
    { rounds: Array(3).fill({ segments: [1] }) },
    { rounds: [{ segments: [17] }] },
    { rounds: [{ segments: [2], independent: [3] }] },
    { rounds: [{ segments: Array(65).fill(16) }] },
  ])
    assert.throws(() => apply(e, { ...config, ...patch }));
  assert.throws(() => apply({ ...e, teamFormat: 'league' }, config), /純 IMP/);
  assert.throws(() => apply(fixture(), config), /尚未編排/);
  assert.equal(e.boards.length, 0);
});

test('carryover, separate adjustment, raw IMP, tie choices and confirmed score locks', () => {
  const matchId = 'r1m1';
  let e = fixture(2);
  assert.throws(() => decide(e, matchId), /尚未收齊/);
  assert.throws(() => apply(e, { action: 'knockout-carryover', matchId, a: 0.01, b: 0 }));
  e = play(e, matchId);
  const totals = () => knockoutScore(e.knockout!.rounds[0].matches[0], project(e));
  assert.equal(totals().rawA, 9);
  e = apply(e, { action: 'knockout-carryover', matchId, a: 0.1, b: 9.5 });
  assert.equal(totals().a, -0.4);
  assert.throws(() => apply(e, { action: 'knockout-decide', matchId, winner: 't1' }), /不符/);
  e = apply(e, { action: 'knockout-adjust', matchId, a: 0.4, b: 0 });
  assert.ok(totals().tied);
  assert.throws(() => decide(e, matchId), /平手/);
  e = apply(e, { action: 'knockout-decide', matchId, winner: 't2' });
  assert.equal(e.knockout!.rounds[0].matches[0].decision!.winner, 't2');
  const assignmentId = e.assignments[0].id;
  for (const edit of [
    { action: 'results', results: [result(assignmentId, 1)] },
    { action: 'clear-result', assignmentId, board: 1 },
    { action: 'knockout-adjust', matchId, a: 1, b: 0 },
    { action: 'knockout-carryover', matchId, a: 1, b: 0 },
  ])
    assert.throws(() => apply(e, edit), /已確認/);
  e = apply(e, { action: 'knockout-reopen', matchId });
  assert.equal(e.status, 'live');
  e = apply(e, { action: 'knockout-carryover', matchId, a: 0.5, b: 0 });
  assert.equal(totals().a, 9.9);
  assert.equal(totals().b, -9.9);
  e = decide(e, matchId);
  assert.equal(project(e).standings[0].rank, 1);
});

test('withdraw clears only unplayed dependent feeds, both bronze and final, and blocks at start even with no results', () => {
  let e = fixture(4, [[1], [1]], true);
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  const reopen = { action: 'knockout-reopen', matchId: 'r1m1' };
  const other = e.knockout!.rounds[0].matches[1];
  const original = structuredClone(e);
  e = apply(e, reopen);
  assert.equal(e.assignments.length, 4);
  assert.deepEqual(e.knockout!.rounds[0].matches[1], other);
  const final = e.knockout!.rounds[1].matches[0];
  assert.equal(sourceTeam(e.knockout!, final.a), undefined);
  assert.equal(sourceTeam(e.knockout!, final.b), other.decision!.winner);
  e = decide(e, 'r1m1');
  assert.deepEqual(e.assignments, original.assignments);
  assert.throws(() => apply(play(e, final.id), reopen), /已開打/);
  const started = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  assert.throws(() => apply(started, reopen), { code: 'knockout-started' });
  assert.throws(
    () => apply(apply(started, { action: 'round-control', round: 2, phase: 'break' }), reopen),
    /已開打/,
  );
});

test('a withdrawal skips only the bronze feed, a forfeit preserves eligibility, neither invents scores', () => {
  let e = fixture(4, [[1], [1]], true);
  const concede = { action: 'knockout-forfeit', matchId: 'r1m1', loser: 't1' };
  e = apply(e, { ...concede, withdraw: true });
  e = decide(play(e, 'r1m2'), 'r1m2');
  assert.equal(e.knockout!.rounds[1].matches[1].decision?.method, 'walkover');
  assert.equal(knockoutAssignments(e, 'r2m2').length, 0);
  assert.equal(Object.keys(e.results).length, 2);
  e = apply(e, { action: 'knockout-reopen', matchId: 'r1m1' });
  e = apply(e, { ...concede, withdraw: false });
  assert.equal(knockoutAssignments(e, 'r2m2')[0].ns, 't1');
  assert.equal(project(e).expected, 6);
});

test('live public matches expose only numeric adjustments, without notes or unreleased decisions', () => {
  const matchId = 'r1m1';
  let e = apply(fixture(4), { action: 'round-control', round: 1, phase: 'playing' });
  e = apply(e, { action: 'knockout-carryover', matchId, a: 0.1, b: 0 });
  e = apply(e, { action: 'knockout-adjust', matchId, a: 0, b: -0.15, reason: '私人判罰理由' });
  e = decide(play(e, matchId), matchId);
  const match = e.knockout!.rounds[0].matches[0];
  assert.ok(match.decision?.winner);
  // Extra fields on a stored amount must never reach the audience.
  Object.assign(match.carryover!, { note: '私人帶分備註' });
  Object.assign(match.adjustment!, { reason: '私人調整原因' });
  const view = audienceEvent(e);
  const visible = view.knockout!.rounds[0].matches[0];
  assert.deepEqual(visible.carryover, { a: 0.1, b: 0 });
  assert.deepEqual(visible.adjustment, { a: 0, b: -0.15 });
  assert.doesNotMatch(JSON.stringify(view), /私人|"audit"|"decision"|"winner":|"loser":/);
  assert.ok(view.boards.every((b) => !('deal' in b)));
  assert.deepEqual(view.results, {});
  assert.ok(view.projection.matches.every((s) => !s.completed));
  Object.assign(match.adjustment!, { b: '私人註記' });
  assert.equal(publicSnapshot(e).knockout!.rounds[0].matches[0].adjustment, undefined);
});

test('an unreleased decision is absent from standings, downstream assignments, progress and HTML', () => {
  let e = fixture(4, [[1], [1]], true);
  e.participants[0].name = '<b>Alpha</b>';
  for (const matchId of ['r1m1', 'r1m2', 'r2m1', 'r2m2']) {
    e = play(e, matchId);
    e = apply(e, { action: 'knockout-carryover', matchId, a: 0.5, b: 0 });
    e = apply(e, { action: 'knockout-adjust', matchId, a: 0, b: -0.15 });
    e = decide(e, matchId);
  }
  const view = audienceEvent(e);
  assert.equal(view.assignments.length, 4);
  assert.equal(view.projection.matches.length, 2);
  assert.ok(view.projection.standings.every((s) => !s.rank && s.total === 1));
  assert.deepEqual(Object.values(view.receivedByParticipant!), [1, 1, 1, 1]);
  assert.equal(matchRecords({ ...e, projection: project(e) }).reduce((n, r) => n + r.win, 0), 4);
  assert.ok(matchRecords(view).every((row) => row.win === 0 && row.loss === 0));
  assert.doesNotMatch(JSON.stringify(view), /"decision"|私人原因|r2m1-s1o/);
  assert.doesNotMatch(JSON.stringify(view.knockout!.rounds[1]), /"carryover"|"adjustment"/);
  const html = renderToStaticMarkup(createElement(KnockoutView, { event: view }));
  assert.doesNotMatch(html, /勝方|未收齊|私人原因/);
  assert.ok(html.includes('四強') && html.indexOf('四強') < html.indexOf('決賽'));
  const release = (matchId: string, published = true) =>
    (e = apply(e, { action: 'knockout-release', matchId, published }));
  release('r2m1');
  release('r1m1');
  assert.equal(publicSnapshot(e).assignments.length, 4);
  assert.doesNotMatch(JSON.stringify(publicSnapshot(e).knockout!.rounds[1]), /"carryover"|"adjustment"/);
  release('r1m2');
  const visible = audienceEvent(e);
  assert.equal(visible.assignments.length, 8);
  assert.ok(visible.knockout!.rounds[1].matches.every((m) => m.carryover && m.adjustment));
  assert.equal(visible.projection.standings[0].rank, 1);
  const visibleHtml = renderToStaticMarkup(createElement(KnockoutView, { event: visible }));
  assert.match(visibleHtml, /勝方/);
  assert.doesNotMatch(visibleHtml, /<b>Alpha|私人原因/);
  release('r1m1', false);
  assert.ok(publicSnapshot(e).projection.standings.every((s) => !s.rank));
  assert.doesNotMatch(JSON.stringify(publicSnapshot(e).knockout!.rounds[1]), /"carryover"|"adjustment"/);
});

test('strict director-only actions never enter the agent allowlist', () => {
  const e = fixture(2);
  const matchId = 'r1m1';
  for (const payload of [
    { action: 'knockout-config', seeds: ['t1', 't2'], rounds: [{ segments: [1] }] },
    { action: 'knockout-round-name', round: 1, name: '總決賽' },
    { action: 'knockout-carryover', matchId, a: 0.1, b: 0.5 },
    { action: 'knockout-adjust', matchId, a: -2, b: 0 },
    { action: 'knockout-overtime', matchId, boards: 1, start: 1 },
    { action: 'knockout-decide', matchId },
    { action: 'knockout-replace', round: 1, sets: [{ dealSetId: 'r1', pbn: 'test' }] },
    { action: 'knockout-release', matchId, published: true },
    { action: 'knockout-reopen', matchId },
    { action: 'knockout-forfeit', matchId, loser: 't1', withdraw: false },
  ]) {
    const mutation = command(e, payload);
    assert.ok(canMutate('director', mutation));
    assert.equal(canMutate('admin', mutation), false);
    assert.equal(canMutate(null, mutation), false);
    assert.equal(isAgentAction(mutation.action), false);
    assert.throws(() => command(e, { ...payload, reason: ' ' }));
    assert.throws(() => command(e, { ...payload, unknown: true }));
  }
});

test('receipt counts include both rooms, independently of cancellation and private score visibility', () => {
  let e = fixture(4, [[10]]);
  const a = e.assignments[0];
  e = apply(e, { action: 'ruling', assignmentId: a.id, board: 1, cancelled: true });
  assert.equal(project(e).matches[0].completed, 0);
  assert.deepEqual(audienceEvent(e).receivedByParticipant, {});
  e = play(play(e, 'r1m1'), 'r1m2');
  const view = audienceEvent(e);
  assert.equal(view.collectionProgress!.received, 40);
  assert.equal(view.collectionProgress!.expected, 40);
  assert.deepEqual(view.results, {});
  const html = renderToStaticMarkup(createElement(KnockoutView, { event: view }));
  assert.equal(html.match(/已比對 0 \/ 10 副/g)?.length, 2);
  assert.doesNotMatch(html, /已收 20|已收齊/);
  assert.doesNotMatch(html, /未收齊|勝方/);
});

test('overtime enforces the player path limit before committing a new set', () => {
  const e = fixture(2, [Array(64).fill(16)]);
  for (const table of e.assignments) {
    for (const board of table.boards) {
      e.results[table.id + ':' + board] = {
        ...result(table.id, board),
        nsScore: 0,
        updatedAt: e.updatedAt,
      };
    }
  }
  assert.throws(
    () => apply(e, { action: 'knockout-overtime', matchId: 'r1m1', boards: 1 }),
    /1024/,
  );
  assert.equal(e.boards.length, 1024);
  assert.deepEqual(Object.keys(e.knockout!.dealSets), ['r1']);
});

test('bronze match: 25 receipts, 11 published boards, 12 scored boards; publishing the last comparison reconciles IMP', () => {
  let e = fixture(4, [[10], [8, 8]], true);
  for (const matchId of ['r1m1', 'r1m2']) {
    e = decide(play(e, matchId), matchId);
    e = apply(e, { action: 'knockout-release', matchId, published: true });
  }
  const bronze = e.knockout!.rounds[1].matches[1];
  for (const a of knockoutAssignments(e, bronze.id)) {
    const open = a.room === 'open';
    for (const n of a.boards) {
      const board = e.boards[n - 1];
      const number = board.displayNumber!;
      if (number > (open ? 13 : 12)) continue;
      board.publishedVp = number <= 11;
      const nsScore =
        number === 12 ? (open ? 130 : 150) : open && (number === 1 || number === 9) ? 420 : 0;
      e.results[a.id + ':' + n] = { ...result(a.id, n), nsScore, updatedAt: e.updatedAt };
    }
  }
  const score = (view: PublicEvent) => {
    const m = view.knockout!.rounds[1].matches[1];
    const { received, expected } = matchProgress(view, m);
    assert.deepEqual([received, expected], [25, 32]);
    const { a, b, counted } = knockoutScore(m, view.projection);
    return [a, b, counted];
  };
  const director = { ...e, projection: project(e) };
  assert.deepEqual(score(director), [17, -17, 12]);
  assert.deepEqual(score(audienceEvent(e)), [18, -18, 11]);
  e.boards[21].publishedVp = true;
  assert.deepEqual(score(audienceEvent(e)), score(director));
  assert.deepEqual(audienceEvent(e).results, {}, 'publishing IMP never publishes contracts');
});

test('round names are optional, escaped, stable across overtime, and independent of the schedule', () => {
  let e = apply(pending(), {
    action: 'knockout-config',
    seeds: ['t1', 't2', 't3', 't4'],
    rounds: [
      { segments: [1], name: '  複賽  ' },
      { segments: [2, 3], name: '　 ' },
    ],
    thirdPlace: true,
  });
  assert.equal(e.knockout!.rounds[0].name, '複賽');
  assert.equal(e.knockout!.rounds[1].name, undefined);
  assert.equal(roundTitle({ size: 8, name: '  ' }), '八強');
  e = apply(play(e, 'r1m1', true), { action: 'knockout-overtime', matchId: 'r1m1', boards: 1 });
  const rename = { action: 'knockout-round-name', round: 2, name: ' <總決賽> ' };
  assert.throws(() => apply(e, { ...rename, round: 3 }), /找不到淘汰輪次/);
  const renamed = apply(e, rename);
  assert.deepEqual(renamed.assignments, e.assignments);
  assert.deepEqual(renamed.boards, e.boards);
  assert.deepEqual(renamed.results, e.results);
  assert.deepEqual(
    knockoutSlots(renamed.knockout!).map((s) => s.label),
    ['複賽', '複賽 · 第 1 場 · 加賽 1', '<總決賽> · 第 1 節', '<總決賽> · 第 2 節'],
  );
  const html = renderToStaticMarkup(createElement(KnockoutView, { event: audienceEvent(renamed) }));
  assert.match(html, /&lt;總決賽&gt;/);
  assert.doesNotMatch(html, /<總決賽>/);
  for (const name of [' ', '', '　']) {
    const cleared = apply(renamed, { ...rename, name });
    assert.deepEqual(cleared.knockout, e.knockout);
    assert.equal(roundTitle(cleared.knockout!.rounds[1]), '決賽');
  }
});
