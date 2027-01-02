import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import test from 'node:test';
import { readyBoardGroups, reviewBoardGroups } from '../lib/board-publication-ready';
import { competitionUpdateSchema, createCompetition } from '../lib/competition-record';
import { clubReviewVersion } from '../lib/club-confirmation';
import { bracketStatus, bracketTotals } from '../lib/knockout-display';
import { matchStatus } from '../lib/match-status';
import { apply, command, decide, fixture as knockout, play as playMatch } from './helpers/knockout';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { mutationSchema, resultKey, type Assignment, type BridgeEvent, type InteractiveMutation, type Mutation, type StoredEvent } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { isCurrentSnapshotTag, publicVersion } from '../lib/public-version';
import { audienceEvent, publicSnapshot } from '../lib/read-models/public-event';
import { mergeEventProgress } from '../lib/round-progress';
import { resultPlaceholder } from '../lib/score-format';
import { canEstimateVp, project, teamMatchScores, vp } from '../lib/scoring';
import type { Sql } from '../lib/storage/neon';
import { createNormalizedRepository, readAdmin, readScoreboard } from '../lib/storage/normalized';
import { readProgress } from '../lib/storage/progress';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
import { tableDeviceKey } from '../lib/table-device';
import { createTestDb } from './helpers/sql';

const items = ['vp', 'contract', 'hands'] as const;
const timings = ['manual', 'round', 'board'] as const;
const manual = { vp: 'manual', contract: 'manual', hands: 'manual' } as const;

function fixture(kind: BridgeEvent['kind'] = 'teams', rounds = 1) {
  const event = createEvent({ name: 'Public timing', kind, names: ['A', 'B', 'C', 'D'],
    date: '2026-01-02', venue: '', rounds, boardsPerRound: 2 });
  delete event.publicTiming; // Legacy stage without explicit switches.
  event.currentRound = 1;
  event.roundPhase = 'playing';
  event.boards = event.boards.map(board => makeBoard(board.number));
  event.club = { enabled: true, mode: 'table', confirmations: {}, finalized: [],
    tokens: Object.fromEntries(event.assignments.filter(row => row.round === 1).map(row => [tableDeviceKey(event, row), row.id])) };
  return event;
}

function play(row: Assignment, board = row.boards[0]): Extract<Mutation, { action: 'club-play' }> {
  return { action: 'club-play', revision: 0, requestId: randomUUID(), reason: '收分',
    tokenHash: row.id, confirm: false, round: row.round,
    result: { assignmentId: row.id, board, level: 1, strain: 'NT', declarer: 'N',
      tricks: row.room === 'closed' ? 6 : 7, doubled: 1, lead: '' } };
}

function enter(event: BridgeEvent, row: Assignment, board: number) {
  event.results[resultKey(row.id, board)] = {
    ...play(row, board).result!, nsScore: row.room === 'closed' ? -50 : 90,
    status: 'played', updatedAt: event.updatedAt,
  };
}

function visible(snapshot: ReturnType<typeof publicSnapshot>, item: typeof items[number]) {
  if (item === 'vp') return snapshot.projection.matches.some(match => match.vpA !== null);
  if (item === 'contract') return Object.keys(snapshot.results).length > 0;
  return snapshot.boards.some(board => 'deal' in board);
}

function visibleInRound(snapshot: ReturnType<typeof publicSnapshot>, item: typeof items[number], round: number) {
  const assignments = snapshot.assignments.filter(row => row.round === round);
  const boards = new Set(assignments.flatMap(row => row.boards));
  if (item === 'vp') return snapshot.projection.matches.some(match => match.round === round && match.vpA !== null);
  if (item === 'contract') return Object.values(snapshot.results).some(result => boards.has(result.board));
  return snapshot.boards.some(board => boards.has(board.number) && 'deal' in board);
}

for (const timing of timings) for (const item of items) {
  test(`${item} public timing: ${timing}`, () => {
    const event = fixture('teams', 2);
    event.publicTiming = { ...manual, [item]: timing };
    const [last, ...earlier] = event.assignments.filter(row => row.round === 1).reverse();
    const boards = timing === 'board' ? [1] : [1, 2];
    for (const row of earlier) for (const board of boards) enter(event, row, board);
    if (timing !== 'board') for (const board of boards) enter(event, last, board);
    assert.equal(visible(publicSnapshot(event), item), false);
    if (timing === 'manual') event.boards.forEach(board => {
      board.publishedVp = item === 'vp';
      board.publishedContract = item === 'contract';
      board.published = item === 'hands';
    });
    if (timing === 'round') event.club!.finalized.push(1);
    if (timing === 'board') enter(event, last, 1);
    const snapshot = publicSnapshot(event, project(event));
    assert.equal(visible(snapshot, item), true);
    for (const other of items.filter(other => other !== item))
      assert.equal(visible(snapshot, other), false);
    assert.equal('publicTiming' in snapshot, false);
    assert.ok(snapshot.boards.every(board => !('publishedContract' in board) && !('publishedVp' in board)));
    if (timing === 'board') {
      if (item === 'contract') assert.ok(Object.values(snapshot.results).every(result => result.board === 1));
      if (item === 'hands') assert.deepEqual(snapshot.boards.map(board => 'deal' in board), [true, false, false, false]);
    }
  });
}

test('match status follows the selected round and both current room approvals', () => {
  let event = fixture('teams', 2);
  event.currentRound = 0;
  event.roundPhase = 'break';
  const status = (index = 0) => {
    const view = publicSnapshot(event);
    return matchStatus(view, view.projection.matches[index]);
  };
  assert.equal(status(), '尚未開始');
  event = apply(event, { action: 'round-control', round: 1, phase: 'playing' });
  const [open, closed] = event.assignments;
  open.seating = { recorderSeat: 'N' };
  assert.equal(status(), '已比對 0 / 2 副');
  assert.equal(status(2), '尚未開始');
  for (const board of open.boards) {
    event.boards[board - 1].publishedVp = true;
    for (const room of [open, closed]) enter(event, room, board);
    assert.equal(status(), `已比對 ${board} / 2 副`);
  }
  const tokenHash = 'a'.repeat(64);
  event.club!.tokens[tableDeviceKey(event, open)] = tokenHash;
  event = apply(event, { action: 'club-play', round: 1, tokenHash, confirm: true,
    reviewVersion: clubReviewVersion(event, open) });
  assert.equal(status(), '已比對 2 / 2 副');
  event = apply(event, { action: 'club-complete-table', round: 1, assignmentId: closed.id });
  assert.deepEqual(event.club!.finalized, []);
  assert.equal(status(), '已確認');
  assert.equal(status(1), '已比對 0 / 2 副');
  assert.doesNotMatch(JSON.stringify(publicSnapshot(event)), /reviewVersion|confirmations|forced|recorderSeat|tokens/);
  event = apply(event, { action: 'results', results: [{ ...play(open).result!, tricks: 8 }] });
  assert.equal(status(), '已比對 2 / 2 副');
});

for (const mode of ['absent', 'disabled']) {
  test(`director finalization confirms every match with club collection ${mode}`, () => {
    const event = fixture();
    if (mode === 'absent') delete event.club;
    else event.club!.enabled = false;
    for (const board of event.boards) board.publishedVp = true;
    const scored = apply(event, {
      action: 'results',
      results: event.assignments.flatMap(row => row.boards.map(board => play(row, board).result!)),
    });
    const review = publicSnapshot(scored);
    assert.equal(review.status, 'review');
    assert.ok(review.projection.matches.every(match => matchStatus(review, match) === '已比對 2 / 2 副'));
    const final = publicSnapshot(apply(scored, { action: 'settings', status: 'finished' }));
    assert.ok(final.projection.matches.every(match => matchStatus(final, match) === '已確認'));
  });
}

test('direct scoring starts just the affected round even before collection opens', () => {
  const event = fixture('teams', 2);
  event.currentRound = 0;
  event.roundPhase = 'break';
  const row = event.assignments.find(a => a.round === 2)!;
  enter(event, row, row.boards[0]);
  const view = publicSnapshot(event);
  assert.deepEqual(view.results, {});
  assert.equal(matchStatus(view, view.projection.matches[0]), '尚未開始');
  assert.equal(matchStatus(view, view.projection.matches[2]), '已比對 0 / 2 副');
});

test('interleaved cards start by viewed round and require both rounds to settle', () => {
  const stage = createEvent({ name: '交錯測試', kind: 'teams', names: ['A', 'B', 'C'],
    date: '2027-01-02', venue: '', rounds: 3, boardsPerRound: 1 });
  const event = apply(stage, { action: 'movement-plan', plan: 'team-interleaved-3', rounds: 4, boardsPerRound: 1 });
  const first = event.assignments.find(a => a.round === 1)!;
  const status = (round: number) => {
    const view = publicSnapshot(event);
    return matchStatus(view, view.projection.matches.find(m => m.id === first.matchId)!, round);
  };
  event.currentRound = 1;
  event.club = { mode: 'table', enabled: true, tokens: {}, confirmations: {}, finalized: [1] };
  assert.equal(status(1), '已比對 0 / 1 副');
  assert.equal(status(2), '尚未開始');
  event.currentRound = 2;
  event.club.finalized.push(2);
  assert.equal(status(1), '已確認');
  assert.equal(status(2), '已確認');
});

test('knockout status follows the segment until the decision is released or the stage ends', () => {
  let event = knockout(2, [[2]]);
  const status = () => {
    const view = publicSnapshot(event);
    const match = view.knockout!.rounds[0].matches[0];
    return bracketStatus(view, match, bracketTotals(match, view.projection, 1).current);
  };
  assert.equal(status(), '尚未開始');
  event = apply(event, { action: 'round-control', round: 1, phase: 'playing' });
  assert.equal(status(), '已比對 0 / 2 副');
  event = playMatch(event, 'r1m1');
  for (const board of event.boards) board.publishedVp = true;
  assert.equal(status(), '已比對 2 / 2 副');
  event.club = { mode: 'table', enabled: true, tokens: {}, confirmations: {}, finalized: [],
    publishedAssignments: event.assignments.map(a => a.id) };
  assert.equal(status(), '已確認');
  event = decide(event, 'r1m1');
  assert.equal(status(), '已確認');
  event = apply(event, { action: 'knockout-release', matchId: 'r1m1', published: true });
  assert.equal(status(), '已結束');
  event = apply(event, { action: 'knockout-release', matchId: 'r1m1', published: false });
  event.status = 'finished';
  assert.equal(status(), '已結束');
});

test('tablet approvals and corrections refresh match status while scores stay private', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  const event = fixture();
  const [open, closed] = event.assignments;
  for (const row of [open, closed]) for (const board of row.boards) enter(event, row, board);
  await insertTestStage(repo, event);
  let tag: string | null = null;
  async function check(expected: string) {
    const progress = await (await readProgress(db.sql, event.id, null, false)).json();
    const response = await readScoreboard(db.sql, event.id, tag, false);
    assert.equal(response.status, 200);
    tag = response.headers.get('etag');
    assert.equal(tag, progress.snapshotTag);
    const view = await response.json();
    assert.deepEqual(view.results, {});
    assert.equal(matchStatus(view, view.projection.matches[0]), expected);
  }
  await check('已比對 0 / 2 副');
  for (const row of [open, closed]) {
    await submitTablet(db.sql, event.id, { ...play(row), result: undefined, confirm: true,
      reviewVersion: clubReviewVersion(event, row) }, false);
    await check(row === open ? '已比對 0 / 2 副' : '已確認');
  }
  const current = await repo.getEvent(event.id);
  await repo.mutateEvent(event.id, command(current.event, {
    action: 'results', results: [{ ...play(open).result!, tricks: 8 }],
  }));
  await check('已比對 0 / 2 副');
});

test('explicit timings act independently', () => {
  const event = fixture('teams', 2);
  event.publicTiming = { vp: 'board', contract: 'manual', hands: 'round' };
  for (const row of event.assignments.filter(row => row.round === 1)) enter(event, row, 1);
  const before = publicSnapshot(event);
  assert.deepEqual(items.map(item => visible(before, item)), [true, false, false]);
  event.publicTiming.contract = 'board';
  assert.deepEqual(items.map(item => visible(publicSnapshot(event), item)), [true, true, false]);
  event.club!.finalized.push(1);
  assert.deepEqual(items.map(item => visible(publicSnapshot(event), item)), [true, true, true]);
});

test('room receipts distinguish missing, withheld and published contracts without exposing scores', () => {
  const event = fixture();
  const [open, closed] = event.assignments;
  const key = resultKey(open.id, 1);
  enter(event, open, 1);
  const hidden = audienceEvent(event);
  assert.deepEqual(hidden.hasResult, { [key]: true });
  assert.equal(resultPlaceholder(hidden.hasResult?.[key]), '未公開');
  assert.equal(resultPlaceholder(hidden.hasResult?.[resultKey(closed.id, 1)]), '待收分');
  assert.deepEqual(hidden.results, {});
  assert.doesNotMatch(JSON.stringify(hidden), /"nsScore"|"level"|"strain"|"declarer"|"tricks"|"lead"/);
  event.boards[0].publishedContract = true;
  const released = audienceEvent(event);
  assert.deepEqual(released.results[key], event.results[key]);
});

test('board IMPs and team totals include only boards counted in the displayed VP even when contracts are hidden', () => {
  const event = fixture('teams', 2);
  const rows = event.assignments.filter(a => a.round === 1);
  const first = rows.filter(a => a.matchId === rows[0].matchId);
  for (const a of rows) enter(event, a, 1);
  for (const a of first) enter(event, a, 2);
  const held = publicSnapshot(event).projection.matches[0];
  assert.deepEqual([held.vpA, held.vpB, held.marginA, held.marginB], [null, null, 0, 0]);
  assert.equal(held.runningImps, undefined);
  assert.equal(held.boardImps, undefined);

  event.publicTiming = { ...manual, vp: 'board' };
  const snapshot = publicSnapshot(event);
  const match = snapshot.projection.matches[0];
  assert.deepEqual([match.vpA, match.vpB], [vp(4, 2), vp(-4, 2)]);
  assert.deepEqual([match.marginA, match.marginB], [4, -4]);
  assert.deepEqual(match.runningImps, [4, 0]);
  assert.deepEqual(match.boardImps, { 1: [4, -4] });
  assert.deepEqual(snapshot.results, {});
  assert.doesNotMatch(JSON.stringify(snapshot), /"nsScore"|"strain"|"tricks"|"lead"/);

  event.publicTiming = { ...manual };
  event.boards[0].publishedVp = true;
  const estimated = publicSnapshot(event).projection.matches[0];
  assert.ok(canEstimateVp(estimated));
  assert.deepEqual(estimated.runningImps, [4, 0]);
  assert.deepEqual(estimated.boardImps, { 1: [4, -4] });
  event.boards[1].publishedVp = true;
  const complete = publicSnapshot(event).projection.matches[0];
  assert.deepEqual([complete.vpA, complete.vpB], [vp(8, 2), vp(-8, 2)]);
  assert.deepEqual(complete.runningImps, [8, 0]);
  assert.deepEqual(complete.boardImps, { 1: [4, -4], 2: [4, -4] });
  event.boards.forEach(b => { b.publishedVp = false; b.publishedContract = true; });
  const contractsOnly = publicSnapshot(event).projection.matches[0];
  assert.equal(contractsOnly.runningImps, undefined);
  assert.equal(contractsOnly.boardImps, undefined);
});

for (const timing of ['round', 'board'] as const) for (const [item, flag] of [
  ['vp', 'publishedVp'], ['contract', 'publishedContract'], ['hands', 'published'],
] as const) {
  test(`last scheduled round ${timing} timing waits for its own ${item} flag`, () => {
    const event = fixture('teams', 2);
    event.rounds = 3;
    event.publicTiming = { vp: timing, contract: timing, hands: timing };
    for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
    event.club!.finalized.push(1, 2);
    const snapshot = publicSnapshot(event);
    assert.ok(visibleInRound(snapshot, item, 1));
    assert.equal(visibleInRound(snapshot, item, 2), false);

    const finalBoards = event.boards.filter(board => board.number >= 3);
    if (item !== 'hands') finalBoards.forEach(board => { board.published = true; });
    assert.equal(visibleInRound(publicSnapshot(event), item, 2), false);
    for (const board of finalBoards) {
      Object.assign(board, { publishedVp: true, publishedContract: true, published: true });
      delete board[flag];
    }
    assert.deepEqual(reviewBoardGroups(event).map(group => group.map(board => board.number)), [[3, 4]]);
    finalBoards.forEach(board => { board[flag] = true; });
    assert.ok(visibleInRound(publicSnapshot(event), item, 2));
    assert.deepEqual(reviewBoardGroups(event), []);
  });
}

test('a board shared across rounds still requires its last-round flags', () => {
  const event = fixture('teams', 2);
  event.publicTiming = { vp: 'board', contract: 'board', hands: 'board' };
  for (const row of event.assignments) {
    row.boards = row.round === 2 ? [1, 4] : [1, 2];
    for (const board of row.boards) enter(event, row, board);
  }
  event.club!.finalized.push(1, 2);
  const snapshot = publicSnapshot(event);
  assert.deepEqual([...new Set(Object.values(snapshot.results).map(result => result.board))], [2]);
  assert.equal('deal' in snapshot.boards[0], false);
  assert.ok(snapshot.projection.matches.filter(match => match.round === 1).every(match => match.completed === 1));
});

test('public BAM standings rank a real zero ahead of hidden BAM totals', () => {
  const event = fixture();
  event.teamMethod = 'bam';
  event.bam = { win: 3, draw: 1, loss: 0 };
  const first = event.assignments[0].matchId;
  for (const row of event.assignments.filter(a => a.matchId === first))
    for (const board of row.boards) enter(event, row, board);
  for (const board of event.boards) board.publishedVp = true;
  const snapshot = publicSnapshot(event);
  const check = (projection: typeof snapshot.projection) => {
    assert.deepEqual(projection.standings.map(s => [s.score, s.rank]), [[6, 1], [0, 2], [null, 3], [null, 3]]);
    const settled = projection.matches.find(m => m.id === first)!;
    assert.deepEqual([settled.bamA, settled.bamB], [6, 0]);
    const pending = projection.matches.find(m => m.id !== first)!;
    assert.deepEqual([pending.bamA, pending.bamB], [null, null]);
  };
  check(JSON.parse(JSON.stringify(snapshot)).projection);
});

test('manual VP publication controls imported provisional scores and standings', () => {
  const event = fixture('teams', 2);
  const first = event.assignments[0];
  event.provisionalVp = { [first.matchId]: { vp: [14, 6] } };
  const boards = event.boards.filter(board => first.boards.includes(board.number));

  function check(shown: boolean) {
    const { matches, standings } = publicSnapshot(event).projection;
    const match = matches.find(row => row.id === first.matchId)!;
    assert.equal(match.runningImps, undefined);
    assert.equal(match.boardImps, undefined);
    assert.deepEqual([match.vpA, match.vpB, match.provisional],
      shown ? [14, 6, true] : [null, null, undefined]);
    for (const [id, score] of [[match.a, 14], [match.b, 6]] as const) {
      const row = standings.find(row => row.id === id)!;
      assert.deepEqual([row.score, row.provisional], shown ? [score, true] : [null, undefined]);
    }
  }

  check(false);
  event.publicTiming = { ...manual };
  check(false);
  for (const board of boards) board.published = true;
  check(false);
  boards[0].publishedVp = true;
  check(false);
  for (const board of boards) board.publishedVp = true;
  check(true);
  for (const board of boards) board.publishedVp = false;
  check(false);

  // Automatic timing preserves imported VP before the last round.
  for (const vp of ['round', 'board'] as const) {
    event.publicTiming = { ...manual, vp };
    check(true);
  }
});

test('imported provisional VP cannot bypass last-round automatic publication flags', () => {
  const event = fixture('teams', 2);
  event.publicTiming = { ...manual, vp: 'round' };
  const last = event.assignments.find(row => row.round === 2)!;
  event.provisionalVp = { [last.matchId]: { vp: [14, 6] } };
  assert.equal(visibleInRound(publicSnapshot(event), 'vp', 2), false);
  for (const board of event.boards.filter(board => last.boards.includes(board.number))) board.publishedVp = true;
  assert.ok(visibleInRound(publicSnapshot(event), 'vp', 2));
});

test('board timing awards partial VP using the full match size and leaves the secondary untouched', () => {
  const event = fixture();
  for (const row of event.assignments) enter(event, row, 1);
  const legacy = teamMatchScores(event).matches[0];
  assert.equal(legacy.completed, 1);
  assert.deepEqual([legacy.vpA, legacy.vpB], [null, null]);
  const live = project({ ...event, publicTiming: { ...manual, vp: 'board' } });
  const match = live.matches[0];
  assert.deepEqual([match.vpA, match.vpB, match.provisional],
    [vp(legacy.marginA, 2), vp(legacy.marginB, 2), true]);
  assert.ok(live.standings.every(row => row.secondary === 0 && row.provisional));
  for (const row of event.assignments) enter(event, row, 2);
  assert.deepEqual(project({ ...event, publicTiming: { ...manual, vp: 'board' } }), project(event));
});

const progressCache = 'public, s-maxage=5, stale-while-revalidate=10';
const immutable = 'public, max-age=31536000, s-maxage=86400, immutable';

test('legacy team caches are reprojected once per version without writes or old cache hits', async t => {
  const db = await createTestDb();
  t.after(db.close);
  let loads = 0;
  const sql: Sql = (strings, ...values) => {
    assert.match(strings[0], /^SELECT/);
    return db.sql(strings, ...values);
  };
  sql.transaction = queries => {
    loads++;
    for (const query of queries) assert.match(query.text, /^(SELECT|SET TRANSACTION)/);
    return db.sql.transaction!(queries);
  };
  for (const timing of ['manual', 'board'] as const) {
    const event = fixture('teams', 2);
    const { id } = event;
    event.teamMethod = 'bam';
    event.publicTiming = { ...manual, vp: timing };
    for (const board of event.boards) board.published = true;
    for (const row of event.assignments.filter(a => a.round === 1))
      for (const board of timing === 'board' ? [1] : row.boards) enter(event, row, board);
    const repo = createNormalizedRepository(db.sql);
    const saved = await insertTestStage(repo, event);
    const legacy = publicSnapshot({ ...event, boards: event.boards.map(b => ({
      ...b, publishedContract: true, publishedVp: true,
    })) });
    for (const match of legacy.projection.matches) {
      delete match.bamBoards;
      if (match.provisional) match.vpA = 19;
    }
    assert.ok(visible(legacy, 'contract') && visible(legacy, 'vp'));
    const [{ data_version }] = await db.sql`UPDATE bridge_projection_cache SET projection = ${JSON.stringify(legacy)}::jsonb
      WHERE event_id = ${id} AND audience = 'public' RETURNING data_version`;
    const [{ revision }] = await db.sql`SELECT revision FROM bridge_competitions WHERE id = ${saved.event.parentEventId}`;
    const old = `${data_version}.${revision}`;
    const oldProgress = `"${data_version}.${old}"`;
    const progress = await readProgress(sql, id, oldProgress, false);
    assert.equal(progress.status, 200);
    const { snapshotTag } = await progress.json();
    assert.equal(isCurrentSnapshotTag(`"${old}"`), false);
    assert.ok(isCurrentSnapshotTag(snapshotTag));
    assert.equal(snapshotTag, `"${publicVersion}.${old}"`);
    assert.equal(progress.headers.get('etag'), `"${data_version}.${publicVersion}.${old}"`);
    assert.equal((await readProgress(sql, id, progress.headers.get('etag'), false)).status, 304);
    const before = loads;
    const response = await readScoreboard(sql, id, `"${old}"`, false);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('etag'), snapshotTag);
    const expected = publicSnapshot(event);
    for (const result of [response, await readScoreboard(sql, id, null, false, old),
      await readScoreboard(sql, id, null, false, snapshotTag.slice(1, -1))]) {
      assert.equal(result.headers.get('X-Valet-Public-Version'), publicVersion);
      const body = await result.json();
      assert.deepEqual(body.results, {});
      assert.deepEqual(body.projection, JSON.parse(JSON.stringify(expected.projection)));
    }
    assert.equal((await readScoreboard(sql, id, null, false, old)).headers.get('cache-control'), 'no-store');
    assert.equal((await readScoreboard(sql, id, null, false, snapshotTag.slice(1, -1))).headers.get('cache-control'), immutable);
    assert.equal((await readScoreboard(sql, id, snapshotTag, false)).status, 304);
    assert.equal(loads, before + 1);
  }
});

test('plain events retain progress and versioned standings cache headers', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const event = fixture('pairs');
  const repo = createNormalizedRepository(db.sql);
  const { event: saved } = await insertTestStage(repo, event);
  const command = mutationSchema.parse({ action: 'public-timing', ...manual, vp: 'board',
    revision: saved.revision, requestId: randomUUID(), reason: '設定公開時機' });
  assert.equal(canMutate('director', command), true);
  assert.equal(canMutate('admin', command), false);
  await assert.rejects(repo.mutateEvent(event.id, command), /只有隊制賽/);

  const progress = await readProgress(db.sql, event.id, null, false);
  assert.equal(progress.status, 200);
  assert.equal(progress.headers.get('cache-control'), progressCache);
  const tag = (await progress.json()).snapshotTag.slice(1, -1);
  const unchanged = await readProgress(db.sql, event.id, progress.headers.get('etag'), false);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get('etag'), progress.headers.get('etag'));
  assert.equal(unchanged.headers.get('cache-control'), progressCache);
  assert.equal((await readScoreboard(db.sql, event.id, null, false, tag)).headers.get('cache-control'), immutable);
  assert.equal((await readScoreboard(db.sql, event.id, null, false, '0.0')).headers.get('cache-control'), 'no-store');
});

test('competition auto-refresh edits invalidate public progress for pairs and teams', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const { competition } = await repo.insertCompetition(createCompetition({ name: 'Viewer updates' }));
  const pairs = fixture('pairs'), teams = fixture('teams');
  await repo.insertStage(competition.id, pairs, competition.revision);
  await repo.insertStage(competition.id, teams, competition.revision + 1);

  const previous = await Promise.all([pairs, teams].map(async ({ id }) => {
    const response = await readProgress(sql, id, null, false);
    const body = await response.json();
    assert.equal(body.autoRefreshDisabled, false);
    return { id, etag: response.headers.get('etag'), tag: body.snapshotTag };
  }));
  const root = (await repo.getCompetition(competition.id)).competition;
  const patch = competitionUpdateSchema.parse({
    name: root.name, venue: root.venue, revision: root.revision,
    requestId: randomUUID(), disableAutoRefresh: true,
  });
  const updated = await repo.mutateCompetition(root.id, patch);
  assert.equal(updated.competition.revision, root.revision + 1);
  const persisted = (await repo.getCompetition(root.id)).competition;
  assert.equal(persisted.disableAutoRefresh, true);
  assert.equal(persisted.revision, updated.competition.revision);
  assert.equal((await repo.mutateCompetition(root.id, patch)).competition.revision, persisted.revision);

  for (const { id, etag, tag } of previous) {
    const response = await readProgress(sql, id, etag, false);
    assert.equal(response.status, 200);
    assert.notEqual(response.headers.get('etag'), etag);
    const body = await response.json();
    assert.equal(body.autoRefreshDisabled, true);
    assert.notEqual(body.snapshotTag, tag);
    const standings = await (await readScoreboard(sql, id, null, false, body.snapshotTag.slice(1, -1))).json();
    assert.equal('autoRefreshDisabled' in standings, false);
    assert.equal('disableAutoRefresh' in standings.competition, false);
  }
  const cached = await sql`SELECT projection FROM bridge_projection_cache WHERE audience = 'progress'`;
  assert.equal(cached.length, 0, 'progress reads never persist a cache entry');

  await repo.mutateCompetition(root.id, competitionUpdateSchema.parse({
    ...patch, revision: persisted.revision, requestId: randomUUID(), disableAutoRefresh: false,
  }));
  for (const { id } of previous) {
    assert.equal((await (await readProgress(sql, id, null, false)).json()).autoRefreshDisabled, false);
  }
});

test('stage timing and board-group commands publish once and invalidate the previous standings URL', async t => {
  const db = await createTestDb();
  t.after(db.close);
  let publishes = 0;
  const sql: Sql = (strings, ...values) => db.sql(strings, ...values);
  sql.transaction = queries => {
    publishes += queries.filter(query => query.text.startsWith('WITH published AS')).length;
    return db.sql.transaction!(queries);
  };
  const repo = createNormalizedRepository(sql);
  const event = fixture(), id = event.id;
  event.status = 'finished';
  event.club!.finalized = [1];
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  let saved = await insertTestStage(repo, event);
  const progress = () => readProgress(sql, id, null, false).then(response => response.json());
  let tag = (await progress()).snapshotTag.slice(1, -1);
  for (const [payload, shown, flags] of [
    [{ action: 'public-timing', vp: 'board', contract: 'board', hands: 'board' }, [false, false, false], [undefined, undefined, undefined]],
    [{ action: 'board-publication', board: 1, item: 'vp', published: true }, [true, false, false], [undefined, true, undefined]],
    [{ action: 'board-publication', board: 1, item: 'vp', published: false }, [false, false, false], [undefined, false, undefined]],
    [{ action: 'public-timing', ...manual }, [false, false, false], [undefined, false, undefined]],
    [{ action: 'board-publication', board: 1, item: 'vp', published: true }, [true, false, false], [undefined, true, undefined]],
    [{ action: 'board-publication', board: 1, item: 'vp', published: false }, [false, false, false], [undefined, false, undefined]],
    [{ action: 'board-publication', board: 1, item: 'contract', published: true }, [false, true, false], [undefined, false, true]],
    [{ action: 'board-publication', board: 1, item: 'contract', published: false }, [false, false, false], [undefined, false, false]],
    [{ action: 'board-publication', board: 1, item: 'hands', published: true }, [false, false, true], [true, false, false]],
    [{ action: 'board-publication', board: 1, item: 'contract', published: true }, [false, true, true], [true, false, true]],
    [{ action: 'board-publication', board: 1, item: 'vp', published: true }, [true, true, true], [true, true, true]],
    [{ action: 'board-publication', board: 1, published: false }, [true, true, false], [false, true, true]],
  ] as const) {
    const before = publishes;
    saved = await repo.mutateEvent(id, mutationSchema.parse({ ...payload, revision: saved.event.revision,
      requestId: randomUUID(), reason: '公開時機測試' }));
    const receipt = await progress();
    assert.deepEqual(Object.keys(receipt).sort(), ['autoRefreshDisabled', 'collectionProgress', 'enteredBoards', 'hasResult', 'receivedByParticipant', 'resultCounts', 'snapshotTag']);
    const next = receipt.snapshotTag.slice(1, -1);
    assert.notEqual(next, tag);
    assert.equal(publishes, before + 1);
    assert.equal((await readScoreboard(sql, id, null, false, tag)).headers.get('cache-control'), 'no-store');
    const fresh = await readScoreboard(sql, id, null, false, next);
    assert.equal(fresh.headers.get('cache-control'), immutable);
    const snapshot = await fresh.json();
    assert.deepEqual(items.map(item => visible(snapshot, item)), shown);
    const { event: reloaded } = await repo.getEvent(id, false, false);
    for (const board of reloaded.boards)
      assert.deepEqual([board.published, board.publishedVp, board.publishedContract], flags);
    tag = next;
  }
  assert.deepEqual((await repo.getEvent(id, false, false)).event.publicTiming, manual);
});

test('only pending groups remain after tablet settlement and review publication advances the public snapshot', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  for (const skip of [false, true]) {
    const event = fixture('teams', 2), id = event.id;
    event.currentRound = 2;
    event.club!.finalized.push(1);
    event.publicTiming = skip ? { vp: 'board', contract: 'round', hands: 'manual' }
      : { vp: 'round', contract: 'round', hands: 'round' };
    for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
    if (skip) event.boards.slice(0, 2).forEach(board => { board.published = true; });
    await insertTestStage(repo, event);
    for (const row of event.assignments.filter(row => row.round === 2)) {
      const tokenHash = event.club!.tokens[tableDeviceKey(event, row)];
      const card = await pollTablet(db.sql, id, tokenHash, null, false);
      assert.ok('reviewVersion' in card && card.reviewVersion);
      await submitTablet(db.sql, id, { action: 'club-play', round: 2, tokenHash,
        confirm: true, reviewVersion: card.reviewVersion, revision: 0, requestId: randomUUID(), reason: '平板確認' }, false);
    }
    const { event: saved } = await repo.getEvent(id);
    assert.deepEqual(saved.club?.finalized, [1, 2]);
    assert.equal(saved.status, 'review');
    const confirmed = mutationSchema.parse({ action: 'review-publication', publishGroups: [3],
      revision: saved.revision, requestId: randomUUID(), reason: '公開全部成績與牌型' });
    assert.equal(canMutate('admin', confirmed), false);
    assert.equal(canMutate('director', confirmed), true);
    const progress = () => readProgress(db.sql, id, null, false).then(response => response.json());
    const hiddenTag: string = (await progress()).snapshotTag;
    assert.deepEqual(reviewBoardGroups(saved).map(group => group.map(board => board.number)), [[3, 4]]);
    await assert.rejects(repo.mutateEvent(id, { ...confirmed, revision: saved.revision - 1 }), {
      status: 409, code: 'stage-revision',
    });
    assert.equal((await repo.getEvent(id)).event.status, 'review');
    assert.equal((await progress()).snapshotTag, hiddenTag);
    const snapshotAt = async (tag: string) => (await readScoreboard(db.sql, id, null, false, tag.slice(1, -1))).json();
    const hidden = await snapshotAt(hiddenTag);
    assert.deepEqual(items.map(item => visibleInRound(hidden, item, 1)), [true, true, true]);
    assert.deepEqual(items.map(item => visibleInRound(hidden, item, 2)), [false, false, false]);

    let previousTag = hiddenTag;
    if (skip) {
      // The director can defer publication and keep editing display settings.
      const updated = await repo.mutateEvent(id, mutationSchema.parse({
        action: 'settings', status: 'review', revision: saved.revision, requestId: randomUUID(),
        reason: '調整更新頻率', audienceRefreshSeconds: 60,
      }));
      previousTag = (await progress()).snapshotTag;
      const stillHidden = await snapshotAt(previousTag);
      assert.deepEqual(items.map(item => visibleInRound(stillHidden, item, 2)), [false, false, false]);
      assert.deepEqual(updated.event.boards.slice(2), saved.boards.slice(2));
      confirmed.revision = updated.event.revision;
    }
    const reviewed = await repo.mutateEvent(id, confirmed);
    assert.equal(reviewed.event.status, 'review');
    assert.deepEqual(reviewed.event.boards.slice(0, 2), saved.boards.slice(0, 2));
    for (const board of reviewed.event.boards.slice(2))
      assert.deepEqual([board.publishedVp, board.publishedContract, board.published], [true, true, true]);
    assert.deepEqual(reviewBoardGroups(reviewed.event), []);
    const publishedTag: string = (await progress()).snapshotTag;
    assert.notEqual(publishedTag, previousTag);
    assert.equal((await readScoreboard(db.sql, id, null, false, previousTag.slice(1, -1))).headers.get('cache-control'), 'no-store');
    assert.deepEqual(items.map(item => visibleInRound(publicSnapshot(reviewed.event), item, 2)), [true, true, true]);
    const published = await snapshotAt(publishedTag);
    assert.deepEqual(items.map(item => visibleInRound(published, item, 2)), [true, true, true]);
  }
});

test('the next-round publication path cannot publish auto-timed last-round hands', () => {
  const event = fixture('teams', 2);
  event.publicTiming = { ...manual, hands: 'round' };
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  event.club!.finalized.push(1, 2);
  assert.deepEqual(readyBoardGroups(event).map(group => group.map(board => board.number)), [[1, 2]]);
});

test('board timing rebuilds lazily by assignment version without projecting on tablet submits', async t => {
  const db = await createTestDb();
  t.after(db.close);
  let publishes = 0;
  const sql: Sql = (strings, ...values) => db.sql(strings, ...values);
  sql.transaction = queries => {
    publishes += queries.filter(query => query.text.startsWith('WITH published AS')).length;
    return db.sql.transaction!(queries);
  };
  const repo = createNormalizedRepository(sql);
  for (const [timing, rounds] of [['board', 2], ['board', 1], ['manual', 1], [undefined, 1]] as const) {
    const event = fixture('teams', rounds), id = event.id;
    const assignments = event.assignments.filter(row => row.round === 1);
    if (timing) event.publicTiming = { ...manual, vp: timing };
    await insertTestStage(repo, event);
    const progress = () => readProgress(sql, id, null, false).then(response => response.json());
    const old = (await progress()).snapshotTag;
    const before = publishes;
    if (timing === 'board') {
      const session = new Session();
      session.connect();
      try {
        await session.post('Profiler.enable');
        await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
        for (const row of assignments) await submitTablet(sql, id, play(row), false);
        const { result } = await session.post('Profiler.takePreciseCoverage');
        const calls = result.flatMap(script => script.url.endsWith('/lib/scoring.ts') ? script.functions : [])
          .filter(fn => fn.functionName === 'project' &&
            fn.ranges[0].endOffset - fn.ranges[0].startOffset === project.toString().length)
          .reduce((n, fn) => n + fn.ranges[0].count, 0);
        assert.equal(calls, 0);
      } finally {
        session.disconnect();
      }
    } else for (const row of assignments) await submitTablet(sql, id, play(row), false);
    const receipt = await progress();
    const immediate = receipt.snapshotTag;
    const snapshot = await (await readScoreboard(sql, id, null, false)).json();
    const view = mergeEventProgress(snapshot, receipt);
    assert.deepEqual(view.hasResult, Object.fromEntries(assignments.map(a => [resultKey(a.id, 1), true])));
    assert.deepEqual(view.results, {});
    assert.doesNotMatch(JSON.stringify(receipt), /"nsScore"|"strain"|"tricks"|"lead"/);
    assert.equal(publishes, before);
    await sql`UPDATE bridge_stages SET updated_at = now() - interval '31 seconds' WHERE id = ${id}`;
    let fresh = (await progress()).snapshotTag;
    assert.equal(fresh, immediate);
    if (timing === 'board') {
      assert.notEqual(fresh, old);
      assert.equal(publishes, before);
      const snapshot = await (await readScoreboard(sql, id, null, false, fresh.slice(1, -1))).json();
      assert.equal(snapshot.projection.matches[0].provisional === true, rounds === 2);
      assert.equal(visible(snapshot, 'vp'), rounds === 2);
      assert.deepEqual(snapshot.projection.matches[0].boardImps, rounds === 2 ? { 1: [4, -4] } : undefined);
      assert.deepEqual(Object.keys(snapshot.results), []);
      await submitTablet(sql, id, play(assignments[0], assignments[0].boards[1]), false);
      const previous = fresh;
      fresh = (await progress()).snapshotTag;
      assert.notEqual(fresh, previous);
      assert.equal((await readScoreboard(sql, id, previous, false)).status, 200);
      assert.equal((await readScoreboard(sql, id, fresh, false)).status, 304);
    } else {
      assert.equal(fresh, old);
      assert.equal(publishes, before);
    }
    await sql`UPDATE bridge_stages SET updated_at = now() - interval '31 seconds' WHERE id = ${id}`;
    assert.equal((await progress()).snapshotTag, fresh);
    assert.equal(publishes, before);
  }
});

const golden: { event: BridgeEvent; expected: Record<string, unknown> }[] =
  JSON.parse(readFileSync(new URL('./fixtures/public-pairs-master-golden.json', import.meta.url), 'utf8'));
for (const { event, expected } of golden) {
  test(`master public snapshot equivalence: ${event.id}`, () => {
    // E4 moved enteredBoards, receivedByParticipant and collectionProgress to /progress.
    // E7 combines those fields with the held snapshot on the client.
    const { enteredBoards, receivedByParticipant, collectionProgress, ...snapshot } = expected;
    const current = publicSnapshot(event);
    assert.deepEqual(JSON.parse(JSON.stringify(current)), snapshot);
    assert.deepEqual(publicSnapshot({ ...event, publicTiming: { vp: 'board', contract: 'manual', hands: 'round' } }), current);
  });
}

test('unset team timing uses independent manual publication flags', () => {
  const event = fixture();
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  // 2026-12-18: even for legacy events, unset contract and VP flags no longer inherit hands.
  for (const [flags, expected] of [
    [{}, [false, false, false]],
    [{ published: true }, [false, false, true]],
    [{ publishedContract: true }, [false, true, false]],
    [{ publishedVp: true }, [true, false, false]],
  ] as const) {
    const next = { ...event, boards: event.boards.map(board => ({ ...board, ...flags })) };
    const snapshot = publicSnapshot(next);
    assert.deepEqual(snapshot, publicSnapshot({ ...next, publicTiming: manual }));
    assert.deepEqual(items.map(item => visible(snapshot, item)), expected);
  }
});

test('public timing requires all three items', () => {
  for (const item of items) {
    const { [item]: omitted, ...remaining } = manual;
    assert.equal(mutationSchema.safeParse({ action: 'public-timing', ...remaining,
      revision: 1, requestId: randomUUID(), reason: '設定公開時機' }).success, false);
  }
});

test('director corrections rebuild only for eligible team publication items', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  for (const [timing, flags, finalized, rounds, rebuild] of [
    [undefined, {}, false, 1, false],
    [undefined, { publishedVp: true }, false, 1, true],
    [undefined, { publishedContract: true }, false, 1, true],
    [undefined, { published: true, publishedVp: false, publishedContract: false }, false, 1, true],
    [{ ...manual, contract: 'round' }, {}, true, 2, true],
    [{ ...manual, contract: 'round' }, {}, true, 1, false],
    [{ ...manual, contract: 'board' }, {}, false, 2, false],
    [{ ...manual, contract: 'board' }, { publishedContract: true }, false, 1, true],
  ] as const) {
    const event = fixture('teams', rounds);
    event.status = 'review';
    if (timing) event.publicTiming = timing;
    Object.assign(event.boards[0], flags);
    if (finalized) event.club!.finalized.push(1);
    const assignment = event.assignments[0];
    for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
    const { event: saved } = await insertTestStage(repo, event);
    const tag = async () => (await (await readProgress(db.sql, event.id, null, false)).json()).snapshotTag;
    const before = await tag();
    await repo.mutateEvent(event.id, mutationSchema.parse({ action: 'results', revision: saved.revision,
      requestId: randomUUID(), reason: '更正成績',
      results: [{ ...play(assignment).result!, tricks: 8 }] }));
    const after = await tag();
    // Board timing can advance the live suffix without publishing a stored snapshot.
    assert.equal(after.split('.')[1] !== before.split('.')[1], rebuild);
    assert.equal(after !== before, rebuild || timing?.contract === 'board');
  }
});

test('team manual publication switches stay independent when toggled in different sequences', async () => {
  const { applyMutation } = await import('../lib/mutations/apply');
  const { project } = await import('../lib/scoring');
  const event = fixture();
  event.publicTiming = { ...manual };
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  let state: StoredEvent = { event, projection: project(event), requests: [] };
  const order = [['vp', true], ['contract', true], ['hands', true], ['vp', false], ['contract', false],
    ['hands', false], ['hands', true], ['contract', true], ['vp', true], ['hands', false],
    ['vp', false], ['contract', false]] as const;
  const expected = { vp: false, contract: false, hands: false };
  for (const [item, published] of order) {
    state = applyMutation(state, mutationSchema.parse({ action: 'board-publication', board: 1, item, published, confirmEarly: true,
      revision: state.event.revision, requestId: randomUUID(), reason: '三開關獨立測試' }) as InteractiveMutation);
    expected[item] = published;
    const snapshot = publicSnapshot(state.event);
    assert.deepEqual(items.map(i => visible(snapshot, i)), [expected.vp, expected.contract, expected.hands],
      `${item} -> ${published}`);
    for (const board of state.event.boards) {
      assert.equal(board.publishedVp === true, expected.vp);
      assert.equal(board.publishedContract === true, expected.contract);
      assert.equal(board.published === true, expected.hands);
    }
  }
});

test('board publication follows shared versions across warm and cold workers', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const worker = (): Sql => Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => db.sql(strings, ...values),
    { transaction: db.sql.transaction });
  for (const legacy of [false, true]) {
    const a = worker(), b = worker();
    const event = fixture('teams', 2), id = event.id;
    event.publicTiming = { ...manual, contract: 'board' };
    await insertTestStage(createNormalizedRepository(db.sql), event);
    await db.sql`UPDATE bridge_stages SET public_version = 10, updated_at = now() WHERE id = ${id}`;
    await db.sql`UPDATE bridge_assignments SET version = 10 WHERE event_id = ${id}`;
    await db.sql`UPDATE bridge_projection_cache SET data_version = 10,
      projection = CASE WHEN ${legacy} THEN projection - 'publicVersion' ELSE projection END
      WHERE event_id = ${id} AND audience = 'public'`;
    const base = (await (await readProgress(a, id, null, false)).json()).snapshotTag;
    const standings = (sql: Sql, tag: string) => readScoreboard(sql, id, null, false, tag.slice(1, -1));
    const initial = await standings(a, base);
    assert.equal(initial.headers.get('cache-control'), immutable);
    assert.deepEqual((await initial.json()).results, {});
    const rows = event.assignments.filter(row => row.round === 1);
    for (const row of rows.slice(0, -1)) await submitTablet(db.sql, id, play(row), false);
    await db.sql`UPDATE bridge_assignments SET version = 11 WHERE event_id = ${id}`;
    const first = await readProgress(a, id, null, false);
    const tag11 = (await first.json()).snapshotTag;
    assert.equal(tag11, base.slice(0, -1) + '.11"');
    const partial = await (await standings(a, tag11)).json();
    assert.equal(partial.revision, 11);
    assert.deepEqual(partial.results, {});
    const last = rows.at(-1)!;
    await submitTablet(db.sql, id, play(last), false);
    await db.sql`UPDATE bridge_assignments SET version = 12 WHERE event_id = ${id} AND assignment_id = ${last.id}`;
    const tag12 = base.slice(0, -1) + '.12"';
    let expected;
    for (const sql of [b, a, b]) {
      const progress = await readProgress(sql, id, first.headers.get('etag'), false);
      assert.equal(progress.status, 200);
      assert.equal((await progress.json()).snapshotTag, tag12);
      const other = sql === a ? b : a;
      assert.equal((await readProgress(other, id, progress.headers.get('etag'), false)).status, 304);
      const current = await readScoreboard(other, id, tag11, false);
      assert.equal(current.status, 200);
      assert.equal(current.headers.get('etag'), tag12);
      assert.equal((await readScoreboard(sql, id, tag12, false)).status, 304);
      const response = await standings(sql, tag12);
      assert.equal(response.headers.get('cache-control'), immutable);
      const snapshot = await response.json();
      assert.equal(snapshot.revision, 12);
      assert.equal(Object.keys(snapshot.results).length, rows.length);
      expected ??= snapshot;
      assert.deepEqual(snapshot, expected);
      assert.deepEqual(await current.json(), expected);
      for (const old of [base, tag11]) {
        const stale = await standings(sql, old);
        assert.equal(stale.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await stale.json(), expected);
        assert.equal((await readScoreboard(sql, id, old, false)).status, 200);
      }
    }
  }
});

test('admin ignores unmarked and outdated full BAM projections even after a legacy worker overwrites the cache', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const event = fixture('teams', 2), id = event.id;
  event.teamMethod = 'bam';
  event.publicTiming = { ...manual, vp: 'board' };
  for (const row of event.assignments.filter(row => row.round === 1)) enter(event, row, 1);
  const repo = createNormalizedRepository(sql);
  await insertTestStage(repo, event);
  const saved = (await repo.getEvent(id)).event;
  const old = `"${saved.revision}.${saved.competition!.revision}"`;
  const legacy = project(saved);
  assert.equal(legacy.matches[0].provisional, true);
  legacy.matches[0].vpA = 19;
  for (const fullVersion of [undefined, 'v3', 'v4']) {
    await sql`UPDATE bridge_projection_cache SET projection = ${JSON.stringify({ ...legacy, fullVersion })}::jsonb
      WHERE event_id = ${id} AND audience = 'full' AND data_version = ${saved.revision}`;
    const response = await readAdmin(sql, id, old, true);
    assert.equal(response.status, 200);
    const tag = response.headers.get('etag');
    assert.equal(tag, '"v7.' + old.slice(1));
    const body = await response.json();
    assert.equal(body.revision, saved.revision);
    assert.equal(body.projection.matches[0].vpA, legacy.matches[0].bamA);
    assert.equal((await readAdmin(sql, id, tag, true)).status, 304);
    const [cached] = await sql`SELECT projection->>'fullVersion' AS format FROM bridge_projection_cache
      WHERE event_id = ${id} AND audience = 'full'`;
    assert.equal(cached.format, 'v5');
  }
});

async function correctTablet(sql: Sql, event: BridgeEvent) {
  const row = event.assignments[0];
  const card = await pollTablet(sql, event.id, row.id, null, false);
  assert.ok('boards' in card);
  const correction = play(row);
  correction.result!.tricks = 10;
  correction.revision = card.boards[0].scoreVersion;
  await submitTablet(sql, event.id, correction, false);
}

test('F1 manual contracts and VP follow tablet corrections', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  for (const item of ['contract', 'vp'] as const) await t.test(item, async () => {
    const event = fixture('teams', 2), { id } = event;
    event.publicTiming = { ...manual, hands: item === 'vp' ? 'round' : 'manual' };
    for (const row of event.assignments.filter(a => a.round === 1))
      for (const board of row.boards) enter(event, row, board);
    const initial = await insertTestStage(repo, event);
    await repo.mutateEvent(id, mutationSchema.parse({ action: 'board-publication', board: 1,
      item, published: true, revision: initial.event.revision, requestId: randomUUID(), reason: '提前公開' }));
    const before = await readScoreboard(sql, id, null, false);
    const old = await before.json();
    await correctTablet(sql, event);
    const response = await readScoreboard(sql, id, before.headers.get('etag'), false);
    assert.equal(response.status, 200);
    const { snapshotTag } = await (await readProgress(sql, id, null, false)).json();
    assert.equal(response.headers.get('etag'), snapshotTag);
    const current = await response.json();
    const expected = publicSnapshot((await repo.getEvent(id)).event);
    const key = resultKey(event.assignments[0].id, 1);
    if (item === 'contract') {
      assert.equal(old.results[key].tricks, 7);
      assert.equal(current.results[key].tricks, 10);
      assert.equal(visible(current, 'vp'), false);
    } else {
      assert.deepEqual(current.results, {});
      assert.notEqual(current.projection.matches[0].vpA, old.projection.matches[0].vpA);
      assert.equal(current.projection.matches[0].vpA, expected.projection.matches[0].vpA);
    }
    const fixed = await readScoreboard(sql, id, null, false, snapshotTag.slice(1, -1));
    assert.equal(fixed.headers.get('cache-control'), immutable);
    assert.deepEqual(await fixed.json(), current);
  });
});

test('F2 penalty snapshot includes a tablet correction committed after its read', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const event = fixture('teams', 2), { id } = event;
  event.publicTiming = { ...manual, contract: 'board', vp: 'board' };
  for (const row of event.assignments.filter(a => a.round === 1)) enter(event, row, 1);
  const initial = await insertTestStage(repo, event);
  const delayed: Sql = (strings, ...values) => sql(strings, ...values);
  let corrected = false;
  delayed.transaction = async queries => {
    if (!corrected && queries[0].text.includes('pg_advisory_xact_lock')) {
      corrected = true;
      await correctTablet(sql, event);
    }
    return sql.transaction!(queries);
  };
  const participantId = event.assignments[0].ns;
  const saved = await createNormalizedRepository(delayed).mutateEvent(id, mutationSchema.parse({
    action: 'penalty', round: 1, participantId, amount: 3, requestId: randomUUID(),
    revision: initial.event.revision, reason: '判罰測試',
  }));
  const current = (await repo.getEvent(id)).event;
  const response = await readScoreboard(sql, id, null, false);
  const snapshot = await response.json();
  const key = resultKey(event.assignments[0].id, 1);
  assert.equal(saved.event.results[key].tricks, 10);
  assert.equal(current.results[key].tricks, 10);
  assert.equal(snapshot.revision, current.revision);
  assert.equal(snapshot.results[key].tricks, 10);
  assert.deepEqual(snapshot.penalties[participantId], [{ round: 1, amount: 3 }]);
  assert.equal(snapshot.projection.matches[0].vpA, publicSnapshot(current).projection.matches[0].vpA);
  assert.equal(response.headers.get('etag'), (await (await readProgress(sql, id, null, false)).json()).snapshotTag);
});
