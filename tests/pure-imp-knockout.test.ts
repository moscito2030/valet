import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, command, decide, fixture, pbn, pending, play, result } from './helpers/knockout';
import { insertTestStage } from './helpers/insert-stage';
import { confirmScoredPbn } from './helpers/pbn';
import { createLocalRepository } from '../lib/storage/local';
import { createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
import { createTestDb } from './helpers/sql';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
import { tableDeviceKey, tableDevices } from '../lib/table-device';
import { clubView } from '../lib/club-view';
import { emptyOutbox, queueScore, reconcileOutbox } from '../lib/club-outbox';
import { clubReviewVersion } from '../lib/club-confirmation';
import { boardGroups } from '../lib/board-groups';
import { boardsStillInPlay } from '../lib/board-in-play';
import { boardPublicationItems, teamBoardPublication } from '../lib/board-publication';
import { displayedBoardNumber } from '../lib/board-navigation';
import { standardBoardMetadata } from '../lib/domain/board-factory';
import { exportPublicPbn } from '../lib/public-pbn';
import { exportPbn, exportResultsCsv, parsePbn, parseResultsCsv } from '../lib/imports';
import { publicSnapshot } from '../lib/read-models/public-event';
import { knockoutScore, sourceTeam } from '../lib/knockout';
import { project } from '../lib/scoring';
import { resultKey, type BridgeEvent, type PublicEvent } from '../lib/model';
import { roundProgress } from '../lib/round-progress';

const matchId = 'r1m1';
const replace = (seed: number) => ({
  action: 'knockout-replace',
  round: 1,
  matchId,
  sets: [{ dealSetId: 'r1', pbn: pbn([1, seed]) }],
});
const tokenHash = 'a'.repeat(64);
function enable(e: BridgeEvent) {
  e = apply(e, {
    action: 'club-config',
    mode: 'table',
    enabled: true,
    deviceKey: tableDeviceKey(e, e.assignments[0]),
    tokenHash,
  });
  return apply(e, { action: 'round-control', round: 1, phase: 'playing' });
}
function csv(event: BridgeEvent, slot: number, skip = 0) {
  const rows = event.assignments
    .filter((a) => a.round === slot)
    .flatMap((a) =>
      a.boards.map((n, i) =>
        [
          a.id,
          n,
          ...(a.room === 'open' && i === a.boards.length - 1
            ? [4, 'S', 1, 'N', 10]
            : [0, 'NT', 1, 'N', 0]),
          '',
        ].join(','),
      ),
    );
  return {
    action: 'results-import',
    csv: ['assignmentId,board,level,strain,doubled,declarer,tricks,lead', ...rows.slice(skip)].join(
      '\n',
    ),
  };
}

test('each deal set imports by display number, honors local dealer cycle, resets all flags on a changed hand', () => {
  let e = fixture(4, [[1, 2], [2]], true);
  assert.deepEqual(
    boardGroups(e.boards, 3).map((g) => g.map((b) => b.number)),
    [[1], [2, 3], [4, 5]],
  );
  assert.throws(() => apply(e, { action: 'pbn', pbn: pbn([1, 10]) }), /牌組/);
  for (const item of boardPublicationItems)
    e = apply(e, { action: 'board-publication', board: 4, item, published: true, confirmEarly: true });
  const load = { action: 'pbn', dealSetId: 'r2', pbn: pbn([1, 30], [2, 31]) };
  assert.throws(() => apply(e, { ...load, dealSetId: 'toString' }), /牌組/);
  assert.throws(() => apply(e, { ...load, pbn: pbn([3, 32]) }), /賽段外/);
  assert.throws(() => apply(e, { ...load, pbn: pbn([1, 30], [1, 31]) }), /重複/);
  assert.throws(
    () => apply(e, { ...load, pbn: load.pbn.replace('Dealer "N"', 'Dealer "W"') }),
    /標準不符/,
  );
  e = apply(e, load);
  assert.deepEqual(e.boards[3].deal, parsePbn(load.pbn)[0].deal);
  assert.equal(e.boards[0].deal.N.length, 0);
  assert.ok(
    boardPublicationItems.every((item) => !teamBoardPublication(e).isPublic(e.boards[3], item)),
  );
  for (const item of boardPublicationItems)
    e = apply(e, { action: 'board-publication', board: 4, item, published: true, confirmEarly: true });
  assert.deepEqual(apply(e, load).boards, e.boards);
  assert.throws(() => apply(e, { ...load, dealSetId: 'r1' }), /重複/);
  const edit = { ...load, pbn: pbn([1, 33]) };
  assert.throws(() => apply(e, edit), /確認替換/);
  e = apply(e, { ...edit, confirmOverwrite: true });
  assert.equal(e.boards[3].published, false);
  assert.equal(e.boards[3].publishedVp, false);
  assert.equal(e.boards[3].publishedContract, false);
  assert.equal(displayedBoardNumber(4, e), 1);
  assert.deepEqual(
    parsePbn(exportPbn(e)).map((b) => b.number),
    [1, 2],
  );

  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  e = play(e, 'r2m1');
  for (const item of boardPublicationItems)
    e = apply(e, { action: 'board-publication', board: 4, item, published: true, confirmEarly: true });
  const consent = confirmScoredPbn(() => apply(e, load), [1]); // internal board 4
  const saved = apply(e, { ...load, ...consent });
  assert.deepEqual(saved.results, e.results);
  assert.deepEqual(saved.boards[4], e.boards[4]);
  assert.deepEqual(saved.boards[3].deal, parsePbn(load.pbn)[0].deal);
  assert.equal(saved.boards[3].published, false);
  assert.equal(saved.boards[3].publishedVp, false);
  assert.equal(saved.boards[3].publishedContract, false);
  assert.match(saved.audit.at(-1)!.detail!, /牌組 r2 匯入牌號：1；.*保留成績：1/);
});

test('overtime follows only the match, preserves every reserved final and peer ID, hand, switch and score', () => {
  let e = fixture(4, [[4, 6], [16]], true);
  for (const id of ['r1', 'r2']) {
    const cards = e.knockout!.dealSets[id].map((n) => [e.boards[n - 1].displayNumber!, 100 + n]);
    e = apply(e, { action: 'pbn', dealSetId: id, pbn: pbn(...cards) });
  }
  e = apply(e, { action: 'board-publication', board: 11, published: true, confirmEarly: true });
  e = apply(e, {
    action: 'round-timing',
    round: 3,
    startAt: '2026-12-24T04:00:00.000Z',
    endAt: '2026-12-24T05:00:00.000Z',
  });
  const overtime = { action: 'knockout-overtime', matchId, boards: 2 };
  assert.throws(() => apply(e, overtime), /未收齊/);
  e = play(play(e, 'r1m2'), matchId, true);
  assert.throws(() => apply(e, { ...overtime, matchId: 'r1m2' }), /平手/);
  const before = structuredClone(e);
  for (const [index, start] of [undefined, 1, 28, undefined].entries()) {
    const expected = [11, 1, 28, 30][index];
    e = apply(e, { ...overtime, start });
    const set = matchId + '-o' + (index + 1);
    assert.deepEqual(
      e.boards.slice(-2).map((b) => b.displayNumber),
      [expected, expected + 1],
    );
    assert.equal(e.boards.at(-2)!.dealer, standardBoardMetadata(expected).dealer);
    assert.equal(e.boards.at(-2)!.vulnerability, standardBoardMetadata(expected).vulnerability);
    assert.equal(e.boards.at(-2)!.deal.N.length, 0);
    e = apply(e, { action: 'pbn', dealSetId: set, pbn: pbn([expected, 500 + index]) });
    e = play(e, matchId, index !== 3);
    assert.deepEqual(e.boards.slice(0, before.boards.length), before.boards);
    assert.deepEqual(e.assignments.slice(0, before.assignments.length), before.assignments);
    for (const [key, score] of Object.entries(before.results))
      assert.deepEqual(e.results[key], score);
  }
  e = decide(decide(e, matchId), 'r1m2');
  assert.deepEqual(e.assignments.at(-1)!.boards, before.knockout!.dealSets.r2);
  assert.equal(e.assignments.at(-1)!.round, 7);
  assert.deepEqual(e.roundTimes![7], before.roundTimes![3]);
  assert.ok(knockoutScore(e.knockout!.rounds[0].matches[0], project(e)).a > 0);
  assert.equal(e.boards[10].published, true);
  const edit = { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 990], [2, 102]) };
  const consent = confirmScoredPbn(() => apply(e, edit), [1]);
  const saved = apply(e, { ...edit, ...consent });
  assert.deepEqual(saved.boards[0].deal, parsePbn(edit.pbn)[0].deal);
  assert.deepEqual(saved.boards.slice(1), e.boards.slice(1));
  assert.deepEqual(saved.results, e.results);
  assert.deepEqual(saved.knockout, e.knockout);
  assert.deepEqual(saved.assignments, e.assignments);
  assert.deepEqual(saved.roundTimes, e.roundTimes);
});

test('a finished knockout still requires PBN confirmation for a forfeited final without scores', () => {
  let e = fixture(4, [[1], [3]]);
  const load = { action: 'pbn', dealSetId: 'r2', pbn: pbn([1, 50], [3, 52]) };
  e = apply(e, load);
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  e = apply(e, { action: 'knockout-forfeit', matchId: 'r2m1', loser: 't2', withdraw: false });
  e = apply(e, { action: 'settings', status: 'finished' });
  const before = structuredClone(e);
  const edit = { ...load, pbn: pbn([3, 52], [2, 51], [1, 53]) };
  const consent = confirmScoredPbn(() => apply(e, edit), [1, 2]);
  confirmScoredPbn(() => apply(e, { ...edit, confirmOverwrite: true }), [1, 2]);
  assert.deepEqual(e, before);

  const saved = apply(e, { ...edit, ...consent });
  assert.equal(saved.status, 'finished');
  assert.deepEqual(saved.results, before.results);
  assert.deepEqual(saved.knockout, before.knockout);
  assert.deepEqual(saved.assignments, before.assignments);
  assert.deepEqual(saved.boards[0], before.boards[0]);
  assert.deepEqual(saved.boards[3], before.boards[3]);
  assert.deepEqual(saved.boards.slice(1, 3).map(b => b.deal), parsePbn(pbn([1, 53], [2, 51])).map(b => b.deal));
  assert.equal(saved.audit.at(-1)?.replacements, undefined);
  assert.deepEqual(apply(saved, edit).boards, saved.boards);
});

test('ordinary PBN preserves scores after confirmation, single-match replay archives both originals and only scores the replay', () => {
  let e = fixture(4, [[2], [1]]);
  e = apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 40], [2, 41]) });
  e = play(play(e, matchId), 'r1m2');
  const before = structuredClone(e);
  const replacement = replace(42);
  const edit = { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 42]), confirmOverwrite: true };
  const confirmedImport = apply(e, { ...edit, ...confirmScoredPbn(() => apply(e, edit), [1]) });
  assert.deepEqual(confirmedImport.boards[0].deal, parsePbn(edit.pbn)[0].deal);
  assert.deepEqual(confirmedImport.results, before.results);
  assert.deepEqual(confirmedImport.assignments, before.assignments);
  assert.throws(() => apply(e, replace(40)), /重複/);
  const confirmed = decide(e, matchId);
  assert.throws(() => apply(confirmed, replacement), /已確認/);
  assert.throws(() => apply(confirmed, { ...replacement, matchId: undefined }), /已確認/);
  e = apply(apply(confirmed, { action: 'knockout-reopen', matchId }), replacement);
  assert.deepEqual(
    e.assignments.map((a) => a.boards),
    [
      [4, 2],
      [4, 2],
      [1, 2],
      [1, 2],
    ],
  );
  assert.deepEqual(e.boards.slice(0, 3), before.boards);
  assert.deepEqual(e.boards.at(-1)!.deal, parsePbn(replacement.sets[0].pbn)[0].deal);
  assert.deepEqual(e.knockout!.dealSets.r1m1, [4, 2]);
  assert.equal(e.audit.at(-1)!.changes?.length, 2);
  assert.deepEqual(e.audit.at(-1)!.replacements![0].before, before.boards[0]);
  assert.equal(roundProgress(e).received, 6);
  assert.equal(roundProgress(e).expected, 8);
  assert.equal(project(e).matches[0].completed, 1);
  assert.deepEqual(project(e).matches[1], project(before).matches[1]);
  assert.throws(() => decide(e, matchId), /未收齊/);
  assert.throws(
    () => apply(e, { action: 'results', results: [result(e.assignments[0].id, 1)] }),
    /賽程/,
  );
  e = play(e, matchId, true);
  assert.equal(project(e).matches[0].marginA, 12, 'only vulnerable board two scores');
  assert.equal(roundProgress(e).received, 8);
  assert.doesNotMatch(
    JSON.stringify(publicSnapshot(e)),
    /replacements|私人原因|updatedAt.*nsScore/,
  );
  for (const item of boardPublicationItems)
    e = apply(e, { action: 'board-publication', board: 4, item, published: true, confirmEarly: true });
  assert.ok('deal' in publicSnapshot(e).boards.at(-1)!);
  e = apply(e, { ...replacement, sets: [{ dealSetId: matchId, pbn: pbn([1, 43]) }] });
  const next = e.boards.at(-1)!;
  assert.ok(boardPublicationItems.every((item) => !teamBoardPublication(e).isPublic(next, item)));
  assert.ok(!('deal' in publicSnapshot(e).boards.at(-1)!));
  assert.equal(e.audit.at(-1)!.replacements![0].before.published, true);
  assert.equal(next.number, 5);
  assert.equal(next.displayNumber, 1);
});

test('whole round replacement is atomic across independent sets, keeps unrelated rounds, rejects partial selections', () => {
  let e = apply(pending(6), {
    action: 'knockout-config',
    seeds: ['t1', 't2', 't3', 't4', 't5', 't6'],
    rounds: [
      { segments: [2], independent: true },
      { segments: [1], independent: [2] },
      { segments: [1] },
    ],
  });
  const first = e.knockout!.rounds[0].matches.filter((m) => !m.decision);
  assert.equal(first.length, 2);
  assert.equal(new Set(e.knockout!.rounds[1].matches.map((m) => m.dealSet)).size, 2);
  for (const m of first) e = play(e, m.id);
  const before = e.boards.slice(4);
  const sets = first.map((m, i) => ({ dealSetId: m.dealSet, pbn: pbn([1, 40 + i]) }));
  const all = { action: 'knockout-replace', round: 1, sets };
  assert.throws(() => apply(e, { ...all, sets: sets.slice(1) }), /每個牌組/);
  assert.throws(
    () => apply(e, { ...all, sets: [sets[0], { ...sets[1], pbn: pbn([2, 55]) }] }),
    /相同牌號/,
  );
  e = apply(e, all);
  assert.deepEqual(
    e.boards.filter((b) => before.some((old) => old.number === b.number)),
    before,
  );
  assert.equal(e.audit.at(-1)!.changes!.length, 4);
  assert.equal(e.audit.at(-1)!.replacements!.length, 2);
  assert.equal(Object.keys(e.results).length, 4);
  assert.equal(new Set(e.assignments.map((a) => a.boards[0])).size, 2);
  assert.ok(e.boards.every((b) => !b.published));
});

test('a shared whole-round replay resets publication and automatic release waits for every actual use', () => {
  let e = fixture(4, [[1], [1]]);
  e = play(play(e, matchId), 'r1m2');
  e = apply(e, { ...replace(51), matchId: undefined });
  assert.equal(e.audit.at(-1)!.changes!.length, 4);
  assert.equal(e.boards.length, 2);
  assert.deepEqual(
    e.assignments.map((a) => a.boards),
    [[3], [3], [3], [3]],
  );
  e = apply(e, { action: 'public-timing', hands: 'board', contract: 'board', vp: 'board' });
  e = play(e, matchId);
  assert.equal(publicSnapshot(e).boards.at(-1)!.published, false);
  e = play(e, 'r1m2');
  assert.equal(
    publicSnapshot(e).boards.at(-1)!.published,
    false,
    'last scheduled slot requires confirmation',
  );
  e = decide(decide(e, matchId), 'r1m2');
  assert.equal(publicSnapshot(e).boards.at(-1)!.published, true);
  assert.match(exportPublicPbn(e), /Board "1"/);
  assert.match(exportPublicPbn(e), /BridgeboardGroup "r1-s1-b3"/);
});

test('knockout tablets flag a director correction only in the room awaiting a new review', () => {
  let e = enable(fixture(2, [[2]]));
  const [table, other] = e.assignments;
  const view = () => clubView(e, tableDeviceKey(e, table));
  const confirm = () => apply(e, { action: 'club-play', tokenHash, round: 1, confirm: true, reviewVersion: view().reviewVersion });
  e = apply(e, { action: 'results', results: table.boards.map(b => result(table.id, b)) });
  e = confirm();
  e = apply(e, { action: 'results', results: [result(table.id, table.boards[1], true)] });
  assert.deepEqual(view().boards.filter(b => b.corrected).map(b => b.number), [table.boards[1]]);
  assert.ok(!clubView(e, tableDeviceKey(e, other)).boards.some(b => b.corrected));
  e = confirm();
  assert.ok(!view().boards.some(b => b.corrected));
});

test('replacing a cleared deal after a revoked review leaves the other scores editable', () => {
  let e = enable(fixture(2, [[2]]));
  const table = e.assignments[0];
  e = apply(e, { action: 'results', results: table.boards.map(b => result(table.id, b)) });
  e = apply(e, {
    action: 'club-play', tokenHash, round: 1, confirm: true,
    reviewVersion: clubView(e, tableDeviceKey(e, table)).reviewVersion,
  });
  e = apply(e, { action: 'clear-result', assignmentId: table.id, board: 1 });
  e = apply(e, replace(42));
  assert.ok(!e.assignments[0].lockedBoards?.includes(2));
  e = apply(e, { action: 'club-play', tokenHash, round: 1, confirm: false, result: result(table.id, 2, true) });
  assert.equal(e.results[resultKey(table.id, 2)].level, 4);
});

test('a segment import accepts matching unconfirmed tablet scores without rewriting them', () => {
  let e = enable(fixture(4, [[4, 4], [4]]));
  const batch = csv(e, 1);
  const table = e.assignments[0];
  for (const result of parseResultsCsv(batch.csv).filter((r) => r.assignmentId === table.id))
    e = apply(e, { action: 'club-play', tokenHash, round: 1, confirm: false, result });

  const omitted = apply(e, csv(e, 1, table.boards.length));
  assert.equal(Object.keys(omitted.club!.confirmations).length, 3);
  assert.deepEqual(omitted.club!.finalized, []);
  assert.deepEqual(apply(omitted, batch).club!.finalized, [1]);

  e = apply(e, batch);
  assert.equal(Object.keys(e.club!.confirmations).length, 4);
  assert.equal(e.audit.at(-1)!.changes!.length, 12);
  assert.deepEqual(e.club!.finalized, [1]);
  assert.equal(apply(e, { action: 'round-control', round: 2, phase: 'playing' }).currentRound, 2);
});

test('one tablet plus 39 imported rows settles without forced cancellations, same room token works in final', () => {
  let e = enable(fixture(4, [[10], [16]]));
  const old = e.assignments[0];
  const card = {
    action: 'club-play',
    tokenHash,
    round: 1,
    confirm: false,
    result: result(old.id, 1),
  };
  for (const a of e.assignments.slice(1))
    assert.throws(() => apply(e, { ...card, result: result(a.id, 1) }), /本收分卡/);
  e = apply(e, card);
  e = apply(e, csv(e, 1, 1));
  assert.equal(roundProgress(e).received, 40);
  assert.deepEqual(e.club!.finalized, [1]);
  assert.equal(e.roundPhase, 'break');
  assert.equal(e.audit.at(-1)!.changes!.length, 39);
  assert.ok(Object.values(e.results).every((r) => r.status !== 'cancelled'));
  e = decide(decide(e, matchId), 'r1m2');
  const key = tableDeviceKey(e, old);
  assert.equal(clubView(e, key).tableGuide, null);
  e = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  const view = clubView(e, key);
  assert.equal(view.boards[0].displayNumber, 1);
  assert.equal(view.boards[0].number, 11);
  assert.equal(view.boards.length, 16);
  assert.throws(() => apply(e, card), /不開放/);
  assert.throws(() => apply(e, { ...card, round: 2 }), /本收分卡/);
  e = apply(e, { ...card, round: 2, result: result(view.assignment!.id, 11) });
  assert.ok(e.results[resultKey(view.assignment!.id, 11)]);
});

test('local and PGlite replay, stale tablets, decisions, review and finalization use the same durable boundaries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'valet-bracket-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await createTestDb();
  t.after(db.close);
  for (const sql of [undefined, db.sql]) {
    const repo = sql ? createNormalizedRepository(sql) : createLocalRepository(dir);
    let { event: e } = await insertTestStage(repo, enable(fixture(2, [[2]])));
    const id = e.id;
    const submit = async (payload: object) => {
      const stored = await repo.mutateEvent(id, command(e, payload));
      e = stored.event;
    };
    await submit(csv(e, 1));
    assert.deepEqual(e.club!.finalized, [1]);
    const old = e.assignments[0];
    const reviewVersion = clubReviewVersion(e, old);
    await submit(replace(90));
    const read = (await repo.getEvent(id)).event;
    assert.deepEqual(read.knockout, e.knockout);
    assert.equal(read.audit.at(-1)!.changes!.filter((c) => c.before && !c.after).length, 2);
    assert.equal(read.audit.at(-1)!.replacements![0].before.number, 1);
    assert.equal(Object.keys(read.results).length, 2);
    assert.deepEqual(e.club!.finalized, []);
    await submit({ action: 'round-control', round: 1, phase: 'playing' });
    const card = {
      action: 'club-play',
      tokenHash,
      round: 1,
      confirm: false,
      result: result(old.id, 1),
    };
    const tablet = async (payload: object) => {
      const mutation = command(e, payload);
      if (mutation.action !== 'club-play') throw new Error('Invalid test card');
      if (mutation.result) {
        const { assignmentId, board } = mutation.result;
        const { scoreVersions } = await repo.getEvent(id);
        mutation.revision = scoreVersions?.[resultKey(assignmentId, board)] ?? 0;
      }
      if (sql) await submitTablet(sql, id, mutation, false);
      else await repo.mutateEvent(id, mutation);
      e = (await repo.getEvent(id)).event;
    };
    await assert.rejects(tablet(card), /本收分卡/);
    assert.deepEqual(read.assignments[0].lockedBoards, [2]);
    await assert.rejects(tablet({ ...card, result: result(old.id, 2) }), /已結算/);
    await assert.rejects(tablet({ ...card, result: result(e.assignments[1].id, 3) }), /本收分卡/);
    if (sql) {
      const v = await pollTablet(sql, id, tokenHash, null, false);
      assert.ok('boards' in v);
      assert.deepEqual(
        v.boards.map((b) => [b.number, b.displayNumber]),
        [
          [3, 1],
          [2, 2],
        ],
      );
    }
    await tablet({ ...card, result: result(old.id, 3, true) });
    await assert.rejects(
      tablet({ ...card, confirm: true, result: undefined, reviewVersion }),
      /重新檢查/,
    );
    await submit({ action: 'results', results: [result(e.assignments[1].id, 3)] });
    await submit({ action: 'knockout-decide', matchId });
    assert.equal(e.status, 'review');
    assert.equal(project(e).standings[0].rank, 1);
    if (sql) {
      const hidden = await (await readScoreboard(sql, id, null, false)).json();
      assert.ok(hidden.projection.standings.every((r: { rank: number }) => !r.rank));
    }
    await submit({ action: 'review-publication', publishGroups: [2, 3] });
    assert.equal(publicSnapshot(e).knockout!.rounds[0].matches[0].decision?.winner, 't1');
    await submit({ action: 'settings', status: 'finished' });
    await assert.rejects(submit({ action: 'knockout-reopen', matchId }), /定案/);
    assert.equal((await repo.getEvent(id)).event.status, 'finished');
  }
});

test('physical devices include a table unused until a seeded bye advances, with no access until assigned', () => {
  let e = fixture(3);
  const seats = tableDevices(e);
  assert.equal(seats.length, 4);
  const future = seats.find((d) => !e.assignments.some((a) => tableDeviceKey(e, a) === d.key))!;
  e = apply(e, {
    action: 'club-config',
    mode: 'table',
    enabled: true,
    deviceKey: future.key,
    tokenHash,
  });
  e = apply(e, { action: 'round-control', round: 1, phase: 'playing' });
  assert.equal(clubView(e, future.key).assignment, undefined);
  assert.throws(
    () =>
      apply(e, {
        action: 'club-play',
        tokenHash,
        round: 1,
        result: result(e.assignments[0].id, 1),
        confirm: false,
      }),
    /尚無/,
  );
  e = decide(play(e, 'r1m2'), 'r1m2');
  e = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  const tablet = clubView(e, future.key);
  assert.deepEqual(tablet.knockout, {
    round: 2,
    matchId: 'r2m1',
    segmentId: 'r2m1-s1',
    overtime: false,
  });
  assert.ok(tablet.assignment);
});

test('forfeit settles a mixed slot without inventing missing results', () => {
  let e = enable(fixture(4, [[1]]));
  e = decide(play(e, matchId), matchId);
  assert.deepEqual(e.club!.finalized, []);
  e = apply(e, { action: 'knockout-forfeit', matchId: 'r1m2', loser: 't2', withdraw: false });
  assert.deepEqual(e.club!.finalized, [1]);
  assert.equal(e.status, 'review');
  assert.equal(Object.keys(e.results).length, 2);
});

test('C1 a bronze withdrawal preserves the scored semifinal, pairing and public final', async (t) => {
  let e = fixture(4, [[1], [1]], true);
  e = apply(e, { action: 'pbn', dealSetId: 'r2', pbn: pbn([1, 35]) });
  e = apply(e, { action: 'public-timing', hands: 'board', contract: 'board', vp: 'board' });
  for (const id of ['r1m1', 'r1m2']) e = decide(play(e, id), id);
  e = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  e = decide(play(e, 'r2m1'), 'r2m1');

  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  const { event } = await insertTestStage(repo, e);
  await repo.mutateEvent(
    event.id,
    command(event, { action: 'knockout-forfeit', matchId: 'r2m2', loser: 't4', withdraw: true }),
  );
  const { event: review } = await repo.getEvent(event.id);
  assert.deepEqual(review.knockout!.rounds[0], e.knockout!.rounds[0]);
  await repo.mutateEvent(event.id, command(review, { action: 'review-publication', publishGroups: [2] }));

  const view: PublicEvent = await (await readScoreboard(db.sql, event.id, null, false)).json();
  const ko = view.knockout!;
  const [final, bronze] = ko.rounds[1].matches;
  assert.equal(ko.rounds[0].matches[0].decision?.method, 'score');
  assert.equal(bronze.decision?.method, 'withdrawal');
  assert.deepEqual([sourceTeam(ko, bronze.a), sourceTeam(ko, bronze.b)], ['t4', 't3']);
  assert.deepEqual(view.projection.standings.map((row) => row.rank), [1, 2, 3, 4]);
  assert.equal(Object.keys(view.results).length, 6);
  assert.equal(knockoutScore(final, view.projection).a, 9);
  assert.deepEqual(view.boards[1].deal, e.boards[1].deal);
  assert.doesNotMatch(JSON.stringify(view), /裁判私人原因/);
});

test('a director can replay an earlier segment and advance past settled slots without unlocking peers', () => {
  let e = enable(fixture(4, [[1, 1], [1]]));
  e = apply(e, csv(e, 1));
  e = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  e = apply(e, csv(e, 2));
  e = decide(e, 'r1m2');
  const peer = e.assignments[2];
  const key = tableDeviceKey(e, peer);
  const peerResult = e.results[resultKey(peer.id, 1)];
  e = apply(e, replace(414));
  assert.deepEqual(e.club!.finalized, [2]);
  e = apply(e, { action: 'round-control', round: 1, phase: 'playing' });
  assert.ok(clubView(e, key).locked);
  assert.deepEqual(e.results[resultKey(peer.id, 1)], peerResult);
  e = decide(play(e, matchId), matchId);
  e = apply(e, { action: 'round-control', round: 3, phase: 'playing' });
  assert.equal(e.currentRound, 3);
});

test('retired hands cannot be re-imported and a substitute is a separate publication group', () => {
  let e = fixture(2, [[2]]);
  e = apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 22], [2, 23]) });
  e = apply(e, replace(24));
  assert.throws(
    () => apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 22]), confirmOverwrite: true }),
    /洩題/,
  );
  e = apply(e, { action: 'board-publication', item: 'hands', board: 2, published: true, confirmEarly: true });
  assert.equal(teamBoardPublication(e).isPublic(e.boards.at(-1)!, 'hands'), false);
});

test('M1 locked shared hands stay public during a single-match tablet replay', () => {
  let e = enable(apply(fixture(4, [[2, 2], [1]]), {
    action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 30], [2, 31], [3, 32], [4, 33]),
  }));
  e = apply(e, csv(e, 1));
  e = apply(e, { action: 'round-control', round: 2, phase: 'playing' });
  e = apply(e, csv(e, 2));
  assert.equal(Object.keys(e.results).length, 16);
  const publish = { action: 'board-publication', item: 'hands', board: 2, published: true };
  e = apply(apply(e, publish), { ...publish, board: 3 });
  const hands = () =>
    publicSnapshot(e).boards.map((b) => 'deal' in b ? Object.values(b.deal).flat().length : 0);
  assert.deepEqual(hands(), [52, 52, 52, 52, 0]);
  e = apply(e, replace(34));
  assert.deepEqual(e.club!.finalized, [2]);
  assert.equal(Object.keys(e.results).length, 14);
  assert.deepEqual(e.assignments.slice(0, 2).map((a) => a.lockedBoards), [[2], [2]]);
  assert.deepEqual(hands(), [52, 52, 52, 52, 0, 0]);
  assert.deepEqual([...boardsStillInPlay(e)].sort(), [5, 6]);
  assert.deepEqual(parsePbn(exportPublicPbn(e)).map((b) => b.number), [1, 2, 3, 4]);
  e = apply(e, { action: 'round-control', round: 1, phase: 'playing' });
  e = apply(e, publish);
  assert.deepEqual(hands(), [52, 52, 52, 52, 0, 0]);

  // A lock without its saved result no longer prevents tablet input.
  const cleared = apply(e, { action: 'clear-result', assignmentId: e.assignments[0].id, board: 2 });
  assert.throws(() => apply(cleared, publish), /洩題/);
  assert.ok(!publicSnapshot(cleared).boards[1].published);
  delete e.assignments[1].lockedBoards;
  assert.throws(() => apply(e, publish), /洩題/);
});

test('B2 the three remaining quarterfinals require early consent until all finish', () => {
  let e = fixture(8, [[2], [1], [1]]);
  e = apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 30], [2, 31]) });
  e = play(apply(e, replace(32)), 'r1m2');
  const publish = { action: 'board-publication', item: 'hands', board: 1, published: true };
  assert.throws(() => apply(e, publish), /洩題/);
  e = play(play(e, 'r1m3'), 'r1m4');
  e = apply(e, publish);
  const view = publicSnapshot(e);
  assert.ok('deal' in view.boards[0]);
  assert.equal(view.boards[0].deal.N.length, 13);
  assert.ok(!('deal' in view.boards[1]));
  assert.throws(() => apply(e, { ...publish, board: 2 }), /洩題/);
  e = apply(play(e, 'r1m1'), { ...publish, board: 2 });
  assert.ok('deal' in publicSnapshot(e).boards[1]);
});

test('B2 replacing every board for one match still protects the remaining shared set', () => {
  let e = fixture(8, [[1], [1], [1]]);
  e = apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 30]) });
  e = play(apply(e, replace(32)), 'r1m2');
  assert.throws(() => apply(e, {
    action: 'board-publication', item: 'hands', board: 1, published: true,
  }), /洩題/);
  e.boards[0].published = true;
  assert.ok(!('deal' in publicSnapshot(e).boards[0]));
});

test('B2/B3 PGlite keeps forked imports and publication scoped across reloads', async (t) => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  let { event: e } = await insertTestStage(repo, fixture(4, [[2], [1]]));
  const submit = async (payload: object) => {
    await repo.mutateEvent(e.id, command(e, payload));
    e = (await repo.getEvent(e.id)).event;
  };
  await submit({ action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 30], [2, 31]) });
  await submit(replace(32));
  const original = e.boards[1];
  const edit = { action: 'pbn', dealSetId: 'r1m1', pbn: pbn([2, 33]), confirmOverwrite: true };
  await assert.rejects(submit(edit), /共用/);
  assert.deepEqual((await repo.getEvent(e.id)).event.boards[1], original);
  await submit({ ...edit, confirmShared: true });
  assert.notDeepEqual(e.boards[1].deal, original.deal);
  assert.match(e.audit.at(-1)!.detail!, /第 2 場 · 牌號 2/);
  const scores = play(e, 'r1m2');
  await submit({ action: 'results-import', csv: exportResultsCsv(scores) });
  const publish = { action: 'board-publication', board: 1, item: 'hands', published: true };
  await submit(publish);
  await assert.rejects(submit({ ...publish, board: 2 }), /洩題/);
  const view = await (await readScoreboard(db.sql, e.id, null, false)).json();
  assert.equal(view.boards[0].deal.N.length, 13);
  assert.equal(view.boards[1].deal, undefined);
  // Re-read even a previously cached v5 response that included the shared hand.
  view.boards[1].deal = e.boards[1].deal;
  view.boards[1].published = true;
  await db.sql`UPDATE bridge_projection_cache SET projection =
    ${JSON.stringify({ ...view, publicVersion: 'v5' })}::jsonb
    WHERE event_id = ${e.id} AND audience = 'public'`;
  const rebuilt = await (await readScoreboard(db.sql, e.id, null, false)).json();
  assert.equal(rebuilt.boards[1].deal, undefined);
  const fork = { ...edit, pbn: pbn([2, 35]), confirmShared: true };
  const consent = confirmScoredPbn(() => apply(e, fork), [2]);
  await assert.rejects(submit({ ...fork, ...consent, confirmShared: false }), /共用/);
  await assert.rejects(submit({ ...fork, ...consent, dealSetId: 'r1' }), /2 已有成績/);
  const before = e.results;
  await submit({ ...fork, ...consent });
  assert.deepEqual(e.results, before);
  assert.deepEqual(e.boards[1].deal, parsePbn(fork.pbn)[0].deal);
  assert.ok(!('deal' in publicSnapshot(e).boards[1]));
});

test('clearing a locked shared deal reopens just that score and invalidates public hands on replay', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'valet-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await createTestDb();
  t.after(db.close);
  for (const sql of [undefined, db.sql]) await t.test(sql ? 'PGlite' : 'local', async () => {
    const repo = sql ? createNormalizedRepository(sql) : createLocalRepository(dir);
    let e = enable(apply(fixture(4, [[2], [1]]), {
      action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 30], [2, 31]),
    }));
    e = apply(e, csv(e, 1));
    e = apply(e, { action: 'board-publication', item: 'hands', board: 2, published: true, confirmEarly: true });
    e = apply(apply(e, replace(34)), { action: 'round-control', round: 1, phase: 'playing' });
    const { event } = await insertTestStage(repo, e);
    const { id } = event;
    const table = event.assignments[0];
    async function card() {
      if (sql) {
        const view = await pollTablet(sql, id, tokenHash, null, false);
        assert.ok('boards' in view);
        return view;
      }
      const saved = await repo.getEvent(id);
      return clubView(saved.event, tableDeviceKey(event, table), undefined, saved.scoreVersions, saved.tableIdentities);
    }
    const play = { action: 'club-play', round: 1, tokenHash, confirm: false, result: result(table.id, 2) };
    async function send(revision: number) {
      const mutation = command(event, { ...play, revision });
      assert.ok(mutation.action === 'club-play');
      if (sql) await submitTablet(sql, id, mutation, false);
      else await repo.mutateEvent(id, mutation);
    }
    const locked = await card();
    assert.deepEqual(locked.assignment!.lockedBoards, [2]);
    const old = locked.boards.find(b => b.number === 2)!.scoreVersion;
    await repo.mutateEvent(id, command(event, { action: 'clear-result', assignmentId: table.id, board: 2 }), true);
    const view = await card();
    const baseVersion = view.boards.find(b => b.number === 2)!.scoreVersion;
    assert.ok(baseVersion > old);
    await assert.rejects(send(old), { status: 409, code: 'stage-revision' });
    const before = sql && await readScoreboard(sql, id, null, false);
    const hidden = before ? await before.json() : publicSnapshot((await repo.getEvent(id)).event);
    assert.equal(hidden.boards[1].published, false);
    assert.ok(!view.assignment!.lockedBoards?.includes(2));
    const box = queueScore(emptyOutbox(), view, {
      requestId: crypto.randomUUID(), round: 1, confirm: false, result: play.result, baseVersion,
    }, null);
    assert.equal(reconcileOutbox(box, view).box.entries[0]?.state, 'pending');
    await send(baseVersion);
    const after = sql && await readScoreboard(sql, id, before!.headers.get('etag'), false);
    if (after) assert.equal(after.status, 200);
    const visible = after ? await after.json() : publicSnapshot((await repo.getEvent(id)).event);
    assert.equal(visible.boards[1].deal.N.length, 13);
    assert.equal(visible.boards[3].published, false);
    const restored = await card();
    assert.deepEqual(restored.assignment!.lockedBoards, [2]);
    assert.ok(reconcileOutbox(box, restored).delivered);
    await assert.rejects(send(restored.boards.find(b => b.number === 2)!.scoreVersion), /已結算/);
  });
});
