import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eventStatus } from '../lib/agent/api';
import { boardGroups } from '../lib/board-groups';
import { boardsStillInPlay } from '../lib/board-in-play';
import { boardPublicationItems, teamBoardPublication } from '../lib/board-publication';
import { readyBoardGroups, reviewBoardGroups } from '../lib/board-publication-ready';
import { selectDealSheetBoards } from '../lib/deal-sheet-boards';
import { generateDealerBoards } from '../lib/dealer-source';
import { discussionPublished } from '../lib/discussion';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { exportPbn, parsePbn } from '../lib/imports';
import { mutationSchema, resultKey, type BridgeEvent, type Result } from '../lib/model';
import { applyMutation } from '../lib/mutations/apply';
import { presentBoards, publicBoards } from '../lib/public-event';
import { exportPublicPbn } from '../lib/public-pbn';
import { randomDeals } from '../lib/random-deals';
import { audienceEvent, publicSnapshot } from '../lib/read-models/public-event';
import { storedWithProjection } from '../lib/scoring';
import { interleavedAssignments } from '../lib/team-movement';

function update(event: BridgeEvent, payload: object) {
  return applyMutation(storedWithProjection(event, []), mutationSchema.parse({
    ...payload, revision: event.revision, requestId: randomUUID(), reason: '測試自動公開',
  })).event;
}

function fixture(count = 4, knockout = false, legs = 1) {
  const e = createEvent({
    name: '逐圈公開', kind: 'teams', names: Array.from({length: count}, (_, i) => String(i + 1)),
    ...(!knockout && {rounds:3,boardsPerRound:2}), date: '2026-12-21', venue: '',
    teamFormat: knockout ? 'knockout' : 'league',
  });
  if (knockout) {
    const configured = update(e,{action:'knockout-config',seeds:e.participants.map(p=>p.id),
      rounds:Array.from({length:Math.ceil(Math.log2(count))},()=>({segments:Array(legs).fill(2)}))});
    for (const board of configured.boards) board.deal = makeBoard(board.number).deal;
    return configured;
  }
  return update(e, {action: 'pbn', pbn: exportPbn({boards: e.boards.map(b => makeBoard(b.number))})});
}

function score(e: BridgeEvent, round: number, status: Result['status'] = 'played', only?: number) {
  for (const a of e.assignments.filter(a => a.round === round)) {
    for (const board of a.boards) {
      if (only !== undefined && board !== only) continue;
      e.results[resultKey(a.id, board)] = {
        assignmentId: a.id, board, status, lead: 'CK', level: 3, strain: 'NT', doubled: 1,
        declarer: 'N', tricks: 9, nsScore: a.room === 'open' ? 400 : -50, updatedAt: e.updatedAt,
      };
    }
  }
}

function checkVisibility(e: BridgeEvent, expected: number[]) {
  const snapshot = publicSnapshot(e);
  for (const boards of [snapshot.boards, audienceEvent(e).boards, publicBoards(e), presentBoards(e)]) {
    assert.deepEqual(boards.filter(b => b.published).map(b => b.number), expected);
    assert.deepEqual(boards.filter(b => 'deal' in b).map(b => b.number), expected);
  }
  assert.deepEqual(eventStatus(e).publishedBoards, expected);
  assert.deepEqual(selectDealSheetBoards(e).pages.flat().filter(b => !b.unpublished).map(b => b.number), expected);
  const pbn = exportPublicPbn(e);
  assert.deepEqual(pbn ? parsePbn(pbn).map(b => b.number) : [], expected);
  assert.deepEqual(e.boards.filter(b => discussionPublished(e, b.number)).map(b => b.number), expected);
  assert.ok(Object.values(snapshot.results).every(r => expected.includes(r.board)));
  if (!expected.length) {
    assert.deepEqual(snapshot.results, {});
    assert.ok(snapshot.projection.standings.every(s => s.score === null));
    assert.ok(snapshot.projection.matches.every(m => m.vpA === null && m.vpB === null && !m.bamBoards));
    assert.ok(snapshot.projection.byes?.every(b => !b.awarded && b.vp === null));
    assert.doesNotMatch(JSON.stringify(snapshot), /"deal":|"lead":|"nsScore":/);
  }
}

for (const timing of ['round', 'board'] as const) {
  const automatic = { vp: timing, contract: timing, hands: timing };
  for (const mode of ['current', 'delayed'] as const) {
    test(`A01: ${mode} Swiss with preloaded PBN and ${timing} timing, including an explicit bye`, () => {
      let e = update(fixture(5), {action: 'swiss-config', rounds: 3, boardsPerRound: 2, mode, byeVp: 12});
      e = update(e, { action: 'public-timing', ...automatic });
      assert.deepEqual([...boardsStillInPlay(e)], [1, 2, 3, 4, 5, 6]);
      checkVisibility(e, []);
      e = update(e, {action: 'swiss-publish', round: 1, partial: false});
      assert.ok(e.swiss!.publications[0].bye);
      e = update(e, {action: 'round-control', round: 1, phase: 'playing'});
      checkVisibility(e, []);
      if (mode === 'delayed') e = update(e, {action: 'swiss-publish', round: 2, partial: false});
      score(e, 1);
      // The last scheduled round still needs the director's independent flags.
      if (mode === 'current') {
        checkVisibility(e, []);
        e = update(e, {action: 'swiss-publish', round: 2, partial: false});
      }
      checkVisibility(e, [1, 2]);
      assert.equal(publicSnapshot(e).projection.byes![0].vp, 12);
      assert.deepEqual(readyBoardGroups(e), []);
      assert.deepEqual(reviewBoardGroups(e), []);
      assert.throws(() => update(e, {action: 'round-control', round: 2, phase: 'playing', publishGroups: [5]}),
        /牌群尚未全部完成/);
      const noBye = structuredClone(e);
      delete noBye.swiss!.publications[0].bye;
      checkVisibility(noBye, []);
      const partial = structuredClone(e);
      partial.assignments = partial.assignments.filter(a => a.matchId !== e.assignments[0].matchId);
      checkVisibility(partial, []);
      const missingRoom = structuredClone(e);
      missingRoom.assignments.splice(1, 1);
      checkVisibility(missingRoom, []);
      const wrongRound = structuredClone(e);
      wrongRound.results = {};
      for (const a of wrongRound.assignments.filter(a => a.round === 1)) a.boards = [5, 6];
      score(wrongRound, 1);
      checkVisibility(wrongRound, []);
      e = update(e, {action: 'round-control', round: 2, phase: 'playing'});
      score(e, 2);
      checkVisibility(e, [1, 2]);
      e = update(e, {action: 'swiss-publish', round: 3, partial: false});
      checkVisibility(e, [1, 2, 3, 4]);
    });
  }

  test(`${timing}: unstarted, missing, partially paired, cancelled and reserved boards cannot release hands`, () => {
    const e = fixture();
    e.publicTiming = automatic;
    e.currentRound = 0;
    for (const b of e.boards) Object.assign(b, {published: true, publishedContract: true, publishedVp: true});
    checkVisibility(e, []);
    score(e, 1);
    checkVisibility(e, []);
    e.currentRound = 1;
    checkVisibility(e, [1, 2]);
    const partial = structuredClone(e);
    partial.assignments.splice(0, 2);
    checkVisibility(partial, []);
    const orphan = structuredClone(e);
    orphan.assignments = [];
    checkVisibility(orphan, []);
    const stale = structuredClone(e);
    stale.results = {};
    stale.club = { enabled: true, finalized: [1, 2, 3], confirmations: {}, tokens: {} };
    checkVisibility(stale, []);
    for (const status of ['cancelled', 'average', 'adjusted'] as const) {
      score(stale, 1, status);
      const hidden = publicSnapshot(stale);
      assert.ok(hidden.boards.every(b => !b.published && !('deal' in b)));
      assert.deepEqual(hidden.results, {});
      assert.equal(exportPublicPbn(stale), '');
    }
    e.boards.push({ ...makeBoard(99), published: true });
    assert.ok(boardsStillInPlay(e).has(99));
    for (const item of boardPublicationItems)
      assert.equal(teamBoardPublication(e).isPublic(e.boards.at(-1)!, item), false);
    checkVisibility(e, [1, 2]);
  });

  test(`${timing}: a provisional match award supplies no board results, hands or contracts`, () => {
    const e = fixture();
    e.publicTiming = automatic;
    e.currentRound = 1;
    e.provisionalVp = Object.fromEntries(e.assignments.map(a => [a.matchId, {vp: [14, 6]}]));
    const pub = publicSnapshot(e);
    assert.ok(pub.boards.every(b => !b.published && !('deal' in b)));
    assert.deepEqual(pub.results, {});
    assert.ok(pub.projection.matches.filter(m => m.round > 1).every(m => m.vpA === null));
    assert.ok(pub.projection.matches.every(m => m.completed === 0));
    assert.equal(exportPublicPbn(e), '');
    assert.ok(selectDealSheetBoards(e).pages.flat().every(b => b.unpublished));
  });

  test(`${timing}: old duplicate hands stay private across serials until every use has been played`, () => {
    const e = fixture();
    e.publicTiming = automatic;
    e.currentRound = 1;
    e.boards[2].deal = structuredClone(e.boards[0].deal);
    e.boards[2].deal.N.reverse();
    const before = structuredClone(e.boards);
    score(e, 1);
    checkVisibility(e, [2]);
    const unpaired = structuredClone(e);
    unpaired.assignments = unpaired.assignments.filter(a => a.round !== 2);
    checkVisibility(unpaired, [2]);
    e.currentRound = 2;
    score(e, 2);
    checkVisibility(e, [1, 2, 3, 4]);
    assert.deepEqual(e.boards, before);
    const manual = update(unpaired, {action: 'public-timing', ...automatic, hands: 'manual'});
    manual.boards[0].published = true;
    assert.ok('deal' in publicSnapshot(manual).boards[0]);
  });

  test(`${timing}: knockout reservations, a missing concurrent match and a walkover are not played boards`, () => {
    let e = fixture(4, true);
    e.publicTiming = automatic;
    checkVisibility(e, []);
    e.currentRound = 1;
    for (const b of e.boards) Object.assign(b, {published: true, publishedContract: true, publishedVp: true});
    checkVisibility(e, []);
    const incomplete = structuredClone(e);
    incomplete.assignments = incomplete.assignments.filter(a => a.table !== 2);
    score(incomplete, 1);
    checkVisibility(incomplete, []);
    const mismatched = structuredClone(e);
    mismatched.assignments[0].ew = 't2';
    score(mismatched, 1);
    checkVisibility(mismatched, []);
    const played = structuredClone(e);
    score(played, 1);
    checkVisibility(played, [1, 2]);
    for (const matchId of ['r1m1', 'r1m2']) {
      e = update(e, {action: 'knockout-forfeit', matchId, loser: e.assignments.find(a=>a.matchId===matchId+'-s1')!.ns, withdraw: false});
    }
    checkVisibility(e, []);
  });

  for (const withdraw of [false, true]) {
    test(`${timing}: knockout ${withdraw ? 'withdrawal' : 'forfeit'} keeps the completed first leg public`, () => {
      let e = fixture(2, true, 2);
      e = update(e, { action: 'public-timing', ...automatic });
      e = update(e, { action: 'round-control', round: 1, phase: 'playing' });
      score(e, 1);
      const before = publicSnapshot(e);
      checkVisibility(e, [1, 2]);
      assert.equal(Object.keys(before.results).length, 4);
      const first = before.projection.matches.find(m => m.round === 1)!;
      assert.equal(first.completed, 2);
      assert.ok(first.hasComparedScore && first.impsA > 0);

      // Even old switches on the final group cannot release an unplayed leg.
      for (const b of e.boards.slice(2)) Object.assign(b, { published: true, publishedVp: true, publishedContract: true });
      const decision = { action: 'knockout-forfeit', matchId: 'r1m1', loser: 't1', withdraw };
      const early = structuredClone(e);
      score(early, 2);
      checkVisibility(update(early, decision), [1, 2]);
      e = update(e, decision);
      const after = publicSnapshot(e);
      checkVisibility(e, [1, 2]);
      assert.deepEqual(after.results, before.results);
      assert.deepEqual(after.projection.matches, before.projection.matches);
      assert.equal(after.projection.received, 4);
      assert.equal(after.projection.expected, 8, 'unreleased forfeits remain hidden');
      const released = update(e,{action:'knockout-release',matchId:'r1m1',published:true});
      assert.equal(publicSnapshot(released).projection.expected,4);
      for (const b of e.boards.slice(2)) for (const item of boardPublicationItems)
        assert.equal(teamBoardPublication(e).isPublic(b, item), false);
    });
  }

  test(`${timing}: a walkover exempts missing rooms but still needs a real comparison to release hands`, () => {
    let e = fixture(4, true);
    e.publicTiming = automatic;
    e.currentRound = 1;
    for (const b of e.boards) Object.assign(b, { published: true, publishedVp: true, publishedContract: true });
    score(e, 1);
    for (const a of e.assignments) {
      if (a.matchId === 'r1m1-s1') {
        delete e.results[resultKey(a.id, 1)];
        if (a.room === 'closed') delete e.results[resultKey(a.id, 2)];
      } else {
        delete e.results[resultKey(a.id, 2)];
      }
    }
    for (const matchId of ['r1m1', 'r1m2']) {
      e = update(e, { action: 'knockout-forfeit', matchId, loser: e.assignments.find(a=>a.matchId===matchId+'-s1')!.ns, withdraw: false });
    }
    checkVisibility(e, [1]);
    assert.equal(Object.keys(publicSnapshot(e).results).length, 2);
  });

  test(`${timing}: interleaved two-room comparison waits for both rounds`, () => {
    const e = fixture(3);
    e.rounds = 4;
    e.teamMovement = 'interleaved';
    e.assignments = interleavedAssignments(e, 3);
    e.publicTiming = automatic;
    e.boards = Array.from({ length: 12 }, (_, i) => makeBoard(i + 1));
    score(e, 1);
    checkVisibility(e, []);
    score(e, 2);
    checkVisibility(e, [1, 2, 3, 4, 5, 6]);
    assert.ok(Object.keys(publicSnapshot(e).results).length > 0);
  });

  test(`${timing}: director can confirm and retract played hands in a final group containing cancelled boards`, () => {
    let e = fixture();
    e.publicTiming = automatic;
    e.currentRound = 3;
    score(e, 3, 'played', 5);
    score(e, 3, 'cancelled', 6);
    const groups = teamBoardPublication(e).flagGroups(e.boards.slice(4), 'hands');
    assert.deepEqual(groups.map(g => g.map(b => b.number)), [[5], [6]]);
    const publish = {action: 'board-publication', item: 'hands', published: true};
    assert.throws(() => update(e, {...publish, board: 6}), /尚未符合自動公開條件/);
    e = update(e, {...publish, board: 5});
    assert.equal(e.boards[4].published, true);
    assert.ok(!e.boards[5].published);
    checkVisibility(e, [5]);
    e = update(e, {...publish, board: 5, published: false});
    checkVisibility(e, []);
  });
}

test('director round timing waits for the whole round while board timing needs every use of the selected board', () => {
  const e = fixture();
  e.publicTiming = {vp: 'board', contract: 'board', hands: 'round'};
  score(e, 1, 'played', 1);
  const partial = publicSnapshot(e);
  assert.ok(partial.projection.matches[0].provisional);
  assert.equal(Object.keys(partial.results).length, 4);
  assert.ok(partial.boards.every(b => !b.published));
  const key = resultKey(e.assignments[0].id, 1);
  delete e.results[key];
  checkVisibility(e, []);
  score(e, 1);
  checkVisibility(e, [1, 2]);
});

test('manual flags can release a future deal early without releasing contracts or VP, even without pairings', () => {
  let e = update(fixture(), {action: 'swiss-config', rounds: 3, boardsPerRound: 2, mode: 'current', byeVp: 12});
  assert.deepEqual(teamBoardPublication(e).timing, {vp: 'manual', contract: 'manual', hands: 'manual'});
  e = update(e, {action: 'board-publication', board: 5, item: 'hands', published: true});
  const manual = publicSnapshot(e);
  assert.deepEqual(manual.boards.filter(b => 'deal' in b).map(b => b.number), [5, 6]);
  assert.ok(e.boards.every(b => !b.publishedVp && !b.publishedContract));
  e = update(e, {action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'round'});
  checkVisibility(e, []);
});

test('manual publication after round-robin (8) to Swiss (6) and a full untagged PBN stops at board 6', () => {
  let e = createEvent({
    name: '重排 Swiss', kind: 'teams', names: ['甲', '乙', '丙', '丁'], date: '2026-12-21', venue: '',
  });
  e = update(e, { action: 'movement-plan', plan: 'team-round-robin', rounds: 2, boardsPerRound: 8 });
  e = update(e, { action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 6, byeVp: 12 });
  const pbn = exportPbn({ boards: Array.from({ length: 18 }, (_, i) => makeBoard(i + 1)) });
  e = update(e, { action: 'pbn', pbn });
  e = update(e, { action: 'swiss-publish', round: 1, partial: false });
  e = update(e, { action: 'round-control', round: 1, phase: 'playing' });
  score(e, 1);
  e = update(e, { action: 'board-publication', board: 1, item: 'hands', published: true });
  checkVisibility(e, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(boardGroups(e.boards, e.boardsPerRound).map(group => group.map(b => b.number)), [
    [1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18],
  ]);
});

function legacyRoundRobin(event: BridgeEvent, rounds = 3) {
  const e = update(event, { action: 'movement-plan', plan: 'team-round-robin', rounds, boardsPerRound: 8 });
  // The old movement plan labelled every slot, including any existing deals.
  for (const b of e.boards) b.group = `Movement-${Math.ceil(b.number / e.boardsPerRound)}`;
  return e;
}

for (const source of [
  'legacy random deals', 'new random deals', 'untagged PBN and a reapplied movement', 'incremental PBN',
]) {
  test(`resizing legacy Movement groups from 8 to 6 after ${source} keeps round two private`, async () => {
    let e = legacyRoundRobin(createEvent({
      name: '六隊循環賽', kind: 'teams', names: ['甲', '乙', '丙', '丁', '戊', '己'], date: '2026-12-21', venue: '',
    }), source === 'incremental PBN' ? 2 : 3);
    if (source === 'legacy random deals') {
      // The generator carried the labels through PBN before explicitGroup existed.
      e.boards = parsePbn(exportPbn({ boards: randomDeals(e.boards) }));
      assert.equal(e.boards[7].group, 'Movement-1');
    } else if (source === 'new random deals') {
      const generated = await generateDealerBoards(e.boards, '', undefined, undefined, e);
      e = update(e, { action: 'pbn', pbn: exportPbn({ boards: generated }) });
    } else {
      e = update(e, { action: 'pbn', pbn: exportPbn({ boards: e.boards.map(b => makeBoard(b.number)) }) });
      e = legacyRoundRobin(e);
      if (source === 'incremental PBN') {
        // Fill the third round after upgrading. These slots now have implicit groups.
        e = update(e, { action: 'pbn', pbn: exportPbn({ boards: e.boards.slice(16).map(b => makeBoard(b.number)) }) });
      }
    }
    e = update(e, { action: 'movement-plan', plan: 'team-round-robin', rounds: 4, boardsPerRound: 6 });
    e = update(e, { action: 'round-control', round: 1, phase: 'playing' });
    score(e, 1);
    const first = [1, 2, 3, 4, 5, 6];
    const manual = update(e, { action: 'board-publication', board: 1, item: 'hands', published: true });
    checkVisibility(manual, first);
    assert.deepEqual(readyBoardGroups(e).map(group => group.map(b => b.number)), [first]);
  });
}

function eightBoardRounds() {
  return createEvent({
    name: '舊版牌組', kind: 'teams', names: ['甲', '乙', '丙', '丁'], date: '2026-12-21', venue: '',
    rounds: 2, boardsPerRound: 8,
  });
}

for (const schedule of [
  { action: 'movement-plan', plan: 'team-round-robin' },
  { action: 'swiss-config', mode: 'current', byeVp: 12 },
]) {
  test(`${schedule.action}: legacy Auto groups follow the new round size for manual and automatic publication`, () => {
    let e = eightBoardRounds();
    const boards = Array.from({ length: 18 }, (_, i) => makeBoard(i + 1));
    // The old full-file importer stored generated labels even on dealt boards.
    e = update(e, { action: 'pbn', pbn: exportPbn({ boards: boards.slice(0, 16) }) });
    for (const b of e.boards) b.group = `Auto-${Math.ceil(b.number / 8)}`;
    e = update(e, { ...schedule, rounds: 3, boardsPerRound: 6 });
    e = update(e, { action: 'pbn', pbn: exportPbn({ boards }) });
    if (e.swiss) e = update(e, { action: 'swiss-publish', round: 1, partial: false });
    e = update(e, { action: 'round-control', round: 1, phase: 'playing' });
    score(e, 1);
    const first = [1, 2, 3, 4, 5, 6];
    const manual = update(e, { action: 'board-publication', board: 1, item: 'hands', published: true });
    checkVisibility(manual, first);
    assert.deepEqual(boardGroups(e.boards, e.boardsPerRound).map(group => group.map(b => b.number)), [
      first, [7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18],
    ]);
    for (const timing of ['round', 'board']) {
      let auto = update(e, { action: 'public-timing', hands: timing, vp: timing, contract: timing });
      if (auto.swiss) {
        checkVisibility(auto, []);
        auto = update(auto, { action: 'swiss-publish', round: 2, partial: false });
      }
      checkVisibility(auto, first);
    }
  });
}

for (const prefix of ['Auto', 'Movement']) {
  test(`explicit PBN tags matching the entire legacy ${prefix} layout survive resizing and an untagged import`, () => {
    const event = eightBoardRounds();
    const tagged = event.boards.map(b => ({ ...makeBoard(b.number), group: `${prefix}-${Math.ceil(b.number / 8)}` }));
    // A tag also declares intent when the legacy deal and label already match.
    for (const boards of [event.boards, tagged]) {
      let e = update({ ...event, boards }, { action: 'pbn', pbn: exportPbn({ boards: tagged }) });
      e = update(e, { action: 'movement-plan', plan: 'team-round-robin', rounds: 3, boardsPerRound: 6 });
      e = update(e, { action: 'pbn', pbn: exportPbn({ boards: e.boards.map(b => makeBoard(b.number)) }) });
      assert.deepEqual(e.boards.slice(0, 16).map(b => b.group), tagged.map(b => b.group));
    }
  });
}

test('legacy PBN prefix collisions preserve custom groups when resizing', () => {
  const e = eightBoardRounds();
  // The old importer chose Auto_ because the file explicitly used Auto-1.
  e.boards = e.boards.map(({ number }) => ({
    ...makeBoard(number), group: [1, 9].includes(number) ? 'Auto-1' : `Auto_-${Math.ceil(number / 8)}`,
  })).reverse();
  const resized = update(e, { action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 6, byeVp: 12 });
  assert.deepEqual(boardGroups(resized.boards, 6).map(group => group.map(b => b.number)), [
    [1, 9], [2, 3, 4, 5, 6], [7, 8, 10, 11, 12], [13, 14, 15, 16, 17, 18],
  ]);
});

test('resizing a movement or switching to Swiss retains tagged groups and individual publication flags', () => {
  let e = createEvent({
    name: '保留牌組', kind: 'teams', names: ['甲', '乙', '丙', '丁'], date: '2026-12-21', venue: '',
  });
  const movement = { action: 'movement-plan', plan: 'team-round-robin', rounds: 2, boardsPerRound: 8 };
  e = update(e, movement);
  const tagged = [1, 2, 9, 10].map(n => ({ ...makeBoard(n), group: n % 2 ? 'Movement-1' : 'Heat_A' }));
  e = update(e, { action: 'pbn', pbn: exportPbn({ boards: tagged }) });
  // Older plans stored generated labels on all remaining empty slots.
  for (const b of e.boards) if (!b.deal.N.length) b.group = `Movement-${Math.ceil(b.number / 8)}`;
  e.publicTiming = { vp: 'board', contract: 'round', hands: 'manual' };
  Object.assign(e.boards[0], { published: true, publishedContract: false, publishedVp: true });
  Object.assign(e.boards[4], { published: false, publishedContract: true, publishedVp: false });
  const flags = (event: BridgeEvent) => event.boards.slice(0, 16).map(b => [b.published, b.publishedContract, b.publishedVp]);
  const before = flags(e);
  const resized = { rounds: 3, boardsPerRound: 6 };
  for (const command of [{ ...movement, ...resized }, { action: 'swiss-config', mode: 'current', byeVp: 12, ...resized }]) {
    let next = update(e, command);
    next = update(next, { action: 'pbn', pbn: exportPbn({ boards: next.boards.map(b => makeBoard(b.number)) }) });
    assert.deepEqual(next.publicTiming, e.publicTiming);
    assert.deepEqual(flags(next), before);
    assert.deepEqual(boardGroups(next.boards, 6).map(group => group.map(b => b.number)), [
      [1, 9], [2, 10], [3, 4, 5, 6], [7, 8, 11, 12], [13, 14, 15, 16, 17, 18],
    ]);
  }
});

test('untagged PBN on an already configured Swiss clears stale labels on empty reservations', () => {
  let e = createEvent({
    name: '既有 Swiss', kind: 'teams', names: ['甲', '乙', '丙', '丁'], date: '2026-12-21', venue: '',
  });
  e = update(e, { action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 6, byeVp: 12 });
  for (const b of e.boards.slice(0, 16)) b.group = `Movement-${Math.ceil(b.number / 8)}`;
  e = update(e, { action: 'pbn', pbn: exportPbn({ boards: e.boards.map(b => makeBoard(b.number)) }) });
  assert.deepEqual(boardGroups(e.boards, 6).map(group => group.map(b => b.number)), [
    [1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18],
  ]);
});

test('each of the 27 timing combinations ignores stale switches only for its automatic items', () => {
  const event = fixture();
  event.currentRound = 1;
  // A historical import can contain results for a future, not yet started round.
  score(event, 3);
  const modes = ['manual', 'board', 'round'] as const;
  for (const vp of modes) for (const contract of modes) for (const hands of modes) {
    event.publicTiming = { vp, contract, hands };
    for (let bits = 0; bits < 8; bits++) {
      const flags = { publishedVp: !!(bits & 1), publishedContract: !!(bits & 2), published: !!(bits & 4) };
      for (const board of event.boards) Object.assign(board, flags);
      const snapshot = publicSnapshot(event);
      const published = [
        snapshot.projection.matches.some(m => m.vpA != null),
        Object.keys(snapshot.results).length > 0,
        snapshot.boards.some(b => 'deal' in b),
      ];
      assert.deepEqual(published, [
        vp === 'manual' && flags.publishedVp,
        contract === 'manual' && flags.publishedContract,
        hands === 'manual' && flags.published,
      ], `${vp}/${contract}/${hands}, flags=${bits}`);
      assert.equal(selectDealSheetBoards(event).hasUnpublished, !published[2]);
      assert.equal(!!exportPublicPbn(event), published[2]);
    }
  }
});

for (const [plan, count] of [['howell-3-5', 5], ['mitchell', 9], ['mitchell-relay', 11]] as const) {
  test(`${plan}: sit-outs don't complete shared or unassigned boards in a pairs event`, () => {
    let e = createEvent({
      name: '雙人賽輪空', kind: 'pairs', names: Array.from({length: count}, (_, i) => String(i + 1)),
      rounds: 5, boardsPerRound: 2, date: '2026-12-21', venue: '',
    });
    e = update(e, { action: 'movement-plan', plan });
    assert.throws(() => update(e, { action: 'public-timing', vp: 'round', contract: 'board', hands: 'board' }),
      /只有隊制賽/);
    e = update(e, {action: 'pbn', pbn: exportPbn({boards: e.boards.map(b => makeBoard(b.number))})});
    e.boards.push(makeBoard(99));
    for (const b of e.boards) b.published = true;
    const uses = (n: number) => e.assignments.filter(a => a.boards.includes(n));
    const shared = e.boards.find(b => new Set(uses(b.number).map(a => a.round)).size > 1)!;
    assert.ok(shared);
    const first = Math.min(...uses(shared.number).map(a => a.round));
    for (let round = 1; round <= first; round++) score(e, round);
    const view = publicSnapshot(e);
    for (const n of [shared.number, 99]) {
      assert.equal('deal' in view.boards.find(b => b.number === n)!, false);
      assert.ok(!Object.values(view.results).some(r => r.board === n));
      assert.ok(selectDealSheetBoards(e).pages.flat().find(b => b.number === n)?.unpublished);
    }
    for (let round = first + 1; round <= e.rounds; round++) score(e, round);
    const final = publicSnapshot(e);
    assert.ok('deal' in final.boards.find(b => b.number === shared.number)!);
    assert.ok(!final.boards.find(b => b.number === 99)?.published);
    assert.equal(discussionPublished(e, 99), false);
    assert.deepEqual(parsePbn(exportPublicPbn(e)).map(b => b.number),
      e.boards.filter(b => uses(b.number).length).map(b => b.number));
  });
}
