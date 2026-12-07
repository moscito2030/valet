import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import test from 'node:test';
import { readyBoardGroups, reviewBoardGroups } from '../lib/board-publication-ready';
import { competitionUpdateSchema, createCompetition } from '../lib/competition-record';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { mutationSchema, resultKey, type Assignment, type BridgeEvent, type Mutation } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { publicSnapshot } from '../lib/read-models/public-event';
import { project, teamMatchScores, vp } from '../lib/scoring';
import type { Sql } from '../lib/storage/neon';
import { createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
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

test('plain events retain progress and versioned standings cache headers', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const event = fixture('pairs');
  const repo = createNormalizedRepository(db.sql);
  const { event: saved } = await repo.insertEvent(event);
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
  assert.equal(cached.length, 2);
  for (const { projection } of cached) assert.equal('autoRefreshDisabled' in (projection as object), false);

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
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  let saved = await repo.insertEvent(event);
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
    [{ action: 'board-publication', board: 1, published: false }, [false, false, false], [false, false, false]],
  ] as const) {
    const before = publishes;
    saved = await repo.mutateEvent(id, mutationSchema.parse({ ...payload, revision: saved.event.revision,
      requestId: randomUUID(), reason: '公開時機測試' }));
    const receipt = await progress();
    assert.deepEqual(Object.keys(receipt).sort(), ['autoRefreshDisabled', 'collectionProgress', 'enteredBoards', 'receivedByParticipant', 'snapshotTag']);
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

test('only pending groups prompt for review publication and confirmation advances the public snapshot', async t => {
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
    await repo.insertEvent(event);
    for (const row of event.assignments.filter(row => row.round === 2)) {
      const tokenHash = event.club!.tokens[tableDeviceKey(event, row)];
      const card = await pollTablet(db.sql, id, tokenHash, null, false);
      assert.ok('reviewVersion' in card && card.reviewVersion);
      await submitTablet(db.sql, id, { action: 'club-play', round: 2, tokenHash,
        confirm: true, reviewVersion: card.reviewVersion, revision: 0, requestId: randomUUID(), reason: '平板確認' }, false);
    }
    const { event: saved } = await repo.getEvent(id);
    assert.deepEqual(saved.club?.finalized, [1, 2]);
    assert.equal(saved.status, 'live');
    const enterReview = mutationSchema.parse({ action: 'settings', status: 'review', revision: saved.revision,
      requestId: randomUUID(), reason: '進入覆核' });
    const prompt = { ...enterReview, reviewPublication: 'prompt' as const };
    const confirmed = { ...enterReview, reviewPublication: { publishGroups: [3] } };
    assert.equal(canMutate('admin', prompt), false);
    assert.equal(canMutate('admin', confirmed), false);
    assert.equal(canMutate('director', confirmed), true);
    const progress = () => readProgress(db.sql, id, null, false).then(response => response.json());
    const hiddenTag: string = (await progress()).snapshotTag;
    assert.deepEqual(reviewBoardGroups(saved).map(group => group.map(board => board.number)), [[3, 4]]);
    await assert.rejects(repo.mutateEvent(id, prompt), {
      status: 409, code: 'review-publication-required', groups: [[3, 4]],
    });
    await assert.rejects(repo.mutateEvent(id, { ...confirmed, revision: saved.revision - 1 }), {
      status: 409, code: 'stage-revision',
    });
    assert.equal((await repo.getEvent(id)).event.status, 'live');
    assert.equal((await progress()).snapshotTag, hiddenTag);
    const snapshotAt = async (tag: string) => (await readScoreboard(db.sql, id, null, false, tag.slice(1, -1))).json();
    const hidden = await snapshotAt(hiddenTag);
    assert.deepEqual(items.map(item => visibleInRound(hidden, item, 1)), [true, true, true]);
    assert.deepEqual(items.map(item => visibleInRound(hidden, item, 2)), [false, false, false]);

    let reviewed = await repo.mutateEvent(id, skip
      ? { ...enterReview, reviewPublication: { publishGroups: [] } } : confirmed);
    assert.equal(reviewed.event.status, 'review');
    let previousTag = hiddenTag;
    if (skip) {
      previousTag = (await progress()).snapshotTag;
      const stillHidden = await snapshotAt(previousTag);
      assert.deepEqual(items.map(item => visibleInRound(stillHidden, item, 2)), [false, false, false]);
      assert.deepEqual(reviewed.event.boards.slice(2), saved.boards.slice(2));
      const standalone = mutationSchema.parse({ action: 'review-publication', publishGroups: [3],
        revision: reviewed.event.revision, requestId: randomUUID(), reason: '公開全部成績與牌型' });
      assert.equal(canMutate('admin', standalone), false);
      reviewed = await repo.mutateEvent(id, standalone);
    }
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

test('board timing rebuilds lazily after the floor without projecting on tablet submits', async t => {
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
    await repo.insertEvent(event);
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
    assert.equal((await progress()).snapshotTag, old);
    assert.equal(publishes, before);
    await sql`UPDATE bridge_stages SET updated_at = now() - interval '31 seconds' WHERE id = ${id}`;
    const fresh = (await progress()).snapshotTag;
    if (timing === 'board') {
      assert.notEqual(fresh, old);
      assert.equal(publishes, before + 1);
      const snapshot = await (await readScoreboard(sql, id, null, false, fresh.slice(1, -1))).json();
      assert.equal(snapshot.projection.matches[0].provisional === true, rounds === 2);
      assert.equal(visible(snapshot, 'vp'), rounds === 2);
      assert.deepEqual(Object.keys(snapshot.results), []);
    } else {
      assert.equal(fresh, old);
      assert.equal(publishes, before);
    }
    await sql`UPDATE bridge_stages SET updated_at = now() - interval '31 seconds' WHERE id = ${id}`;
    assert.equal((await progress()).snapshotTag, fresh);
    assert.equal(publishes, before + Number(timing === 'board'));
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

test('unset team timing uses manual publication and legacy board flags', () => {
  const event = fixture();
  for (const row of event.assignments) for (const board of row.boards) enter(event, row, board);
  // This intentionally differs from master: results stay hidden until published by the director,
  // and the legacy round rule no longer gates manual publication.
  assert.deepEqual(publicSnapshot(event), publicSnapshot({ ...event, publicTiming: manual }));
  assert.deepEqual(items.map(item => visible(publicSnapshot(event), item)), [false, false, false]);
  event.boards.forEach(board => { board.published = true; });
  assert.deepEqual(publicSnapshot(event), publicSnapshot({ ...event, publicTiming: manual }));
  assert.deepEqual(items.map(item => visible(publicSnapshot(event), item)), [true, true, true]);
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
    const { event: saved } = await repo.insertEvent(event);
    const tag = async () => (await (await readProgress(db.sql, event.id, null, false)).json()).snapshotTag;
    const before = await tag();
    await repo.mutateEvent(event.id, mutationSchema.parse({ action: 'results', revision: saved.revision,
      requestId: randomUUID(), reason: '更正成績',
      results: [{ ...play(assignment).result!, tricks: 8 }] }));
    assert.equal((await tag()) !== before, rebuild);
  }
});
