import { act, createElement, useState } from 'react';
import JunglePhone from '../app/club/jungle/page';
import JungleAdmin from '../components/jungle/Admin';
import { directorJungleRoster } from '../lib/read-models/jungle-registration';
import Scoreboard from '../components/scoreboard';
import { withRenderedView } from './helpers/render-view';
import { publicTag, publicVersion } from '../lib/public-version';
import { eventProgress } from '../lib/round-progress';
import { renderToStaticMarkup } from 'react-dom/server';
import Individuals from '../components/jungle/Individuals';
import JungleView, { JungleBoards } from '../components/jungle/Scoreboard';
import { BoardsView } from '../components/scoreboard/BoardsView';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { createEvent } from '../lib/domain/event-factory';
import { junglePairs } from '../lib/domain/jungle';
import { jungleAdminInput, jungleRoster, jungleScoring, jungleSettings, type JungleAdminInput } from '../lib/jungle';
import { generateDealerBoards } from '../lib/dealer-source';
import { importedNumbers } from '../lib/pbn-import';
import { createSchema, mutationSchema, resultKey, type BridgeEvent } from '../lib/model';
import { applyMutation } from '../lib/mutations/apply';
import { audienceEvent, audienceScoring, publicSnapshot } from '../lib/read-models/public-event';
import { stageExport } from '../lib/read-models/club-registration';
import { jungleCard, jungleIdentity, comparison } from '../lib/read-models/jungle';
import { storedWithProjection } from '../lib/scoring';
import { makeBoard } from '../lib/domain/board-factory';
import { exportPbn, parseCsv } from '../lib/imports';
import { directorResultsCsv, directorStageData } from '../lib/director-exports';
import { exportPublicPbn } from '../lib/public-pbn';
import { discussionPublished } from '../lib/discussion';
import { jungleNames } from './helpers/jungle-names';
import { confirmScoredPbn } from './helpers/pbn';
import { teamScoringLabel } from '../lib/team-method';

const base = {
  kind: 'teams',
  teamFormat: 'jungle',
  name: '測試盃',
  venue: '',
  date: '2026-12-12',
  names: [],
} as const;
function command(event: BridgeEvent, input: JungleAdminInput) {
  return applyMutation(storedWithProjection(event, []), {
    action: 'jungle',
    requestId: randomUUID(),
    revision: event.revision,
    input,
    issueHash: randomUUID,
    reason: '測試',
  }).event;
}
function draw(n: number, settings = jungleSettings.parse({})) {
  return command(createEvent({ ...base, names: [], jungle: settings }), {
    type: 'draw',
    names: jungleNames.slice(0, n),
  });
}
function complete(event: BridgeEvent) {
  return command(collect(event), { type: 'finish' });
}
function collect(event: BridgeEvent) {
  const round = event.currentRound!;
  for (const a of event.assignments.filter((a) => a.round === round)) {
    const player = event.jungle!.players.find((p) => p.name === a.playerNames!.N)!;
    for (const board of a.boards) {
      event = applyMutation(storedWithProjection(event, []), {
        action: 'jungle-player',
        tokenHash: event.jungle!.hashes[player.id],
        requestId: randomUUID(),
        reason: '測試',
        revision: event.revision,
        input: {
          type: 'score',
          result: {
            assignmentId: a.id,
            board,
            level: 1,
            strain: 'NT',
            declarer: 'N',
            doubled: 1,
            lead: a.room === 'open' ? 'HT' : 'C7',
            tricks: a.room === 'open' ? 7 : 6,
          },
        },
      }).event;
    }
  }
  return event;
}

test('Jungle Cup validates the full settings and roster at the boundary', () => {
  assert.deepEqual(createEvent({ ...base, names: [] }).jungle?.settings, {
    totalRounds: 3,
    boardsPerRound: 6,
    winPoints: 5,
    tiePoints: 2,
    lossPoints: 0,
    correctAccusationBonus: 15,
    spyMultiplier0: 100,
    spyMultiplier1: 85,
    spyMultiplier2: 60,
    spyMultiplier3: 0,
  });
  const custom = createEvent({
    ...base, names: [], jungle: { winPoints: 8, tiePoints: 3, lossPoints: 1, correctAccusationBonus: 11 },
  });
  assert.equal(teamScoringLabel(custom), '趣味隊制賽 · BAM 8-3-1');
  assert.equal(custom.jungle!.settings.correctAccusationBonus, 11);
  for (const key of Object.keys(jungleSettings.parse({}))) {
    for (const v of [-1, 1.5, '5', key.startsWith('spy') ? 101 : 10001])
      assert.equal(createSchema.safeParse({ ...base, jungle: { [key]: v } }).success, false);
  }
  for (const jungle of [{ totalRounds: 0 }, { boardsPerRound: 0 }, { winPoints: 1 }, { lossPoints: 3 }])
    assert.equal(createSchema.safeParse({ ...base, jungle }).success, false);
  for (const kind of [
    { kind: 'pairs' },
    { gameMode: 'minibridge' },
    { gameMode: 'chicago' },
    { gameMode: 'chicago', kind: 'pairs' },
    { chicago: {} },
    { teamMethod: 'imp' },
    { names: jungleNames.slice(0, 2) },
    { rounds: 1, boardsPerRound: 2 },
  ])
    assert.equal(createSchema.safeParse({ ...base, ...kind }).success, false);
  for (const names of [
    [],
    jungleNames.slice(0, 3),
    [jungleNames[0], ...jungleNames.slice(0, 3)],
    jungleNames.slice(0, 5),
  ])
    assert.equal(jungleRoster.safeParse(names).success, false);
});

test('3 × 6 shared deals, Swiss avoids rematches, all partnerships and continuous board numbers', () => {
  let e = draw(16);
  assert.equal(e.boards.length, 18);
  assert.equal(e.maxBoardNumber, 0);
  assert.equal(e.boards.map(b => b.dealer).join(''), 'NESWNESWNESWNESWNE');
  assert.deepEqual(e.boards.map(b => b.vulnerability), [
    'None', 'NS', 'EW', 'All', 'NS', 'EW', 'All', 'None',
    'EW', 'All', 'None', 'NS', 'All', 'None', 'NS', 'EW', 'None', 'NS',
  ]);
  assert.equal(new Set(e.jungle!.players.map((p) => p.name)).size, 16);
  const partners = new Map<string, Set<string>>();
  const matches = new Set<string>();
  for (const team of e.participants) {
    const cup = e.jungle!;
    const members = cup.players.filter((p) => p.team === team.id);
    assert.equal(members.length, 4);
    assert.equal(members.filter((p) => jungleIdentity(cup, cup.hashes[p.id]).face === 'spy').length, 1);
  }
  for (let round = 1; round <= 3; round++) {
    e = command(e, { type: 'next' });
    assert.throws(() => command(e, { type: 'next' }));
    const rooms = e.assignments.filter((a) => a.round === round);
    const numbers = Array.from({ length: 6 }, (_, i) => (round - 1) * 6 + i + 1);
    assert.equal(rooms.length, 4);
    for (const open of rooms.filter((a) => a.room === 'open')) {
      const closed = rooms.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
      assert.deepEqual(open.boards, closed.boards);
      assert.equal(open.ns, closed.ew);
      assert.equal(open.ew, closed.ns);
      matches.add([open.ns, open.ew].sort().join('-'));
      assert.deepEqual(open.boards, numbers);
    }
    if (round === 2) {
      const scores = publicSnapshot(e).projection.standings;
      for (const a of rooms)
        assert.equal(scores.find((s) => s.id === a.ns)?.score, scores.find((s) => s.id === a.ew)?.score);
    }
    for (const p of e.jungle!.players) {
      const card = jungleCard(e, e.jungle!.hashes[p.id]);
      assert.deepEqual(card.table!.boards.map(b => b.displayNumber), numbers);
      const a = rooms.find((a) => a.id === card.table!.id)!;
      assert.equal(card.table?.ns, p.team === a.ns);
      const pair = card.table?.ns
        ? [a.playerNames!.N, a.playerNames!.S]
        : [a.playerNames!.E, a.playerNames!.W];
      assert.deepEqual(new Set(pair), new Set([card.partner, p.name]));
      if (!partners.has(p.id)) partners.set(p.id, new Set());
      partners.get(p.id)!.add(card.partner!);
    }
    e = complete(e);
    assert.equal(e.roundPhase, 'break');
  }
  assert.equal(matches.size, 6);
  assert.ok([...partners.values()].every((group) => group.size === 3));
  assert.equal(new Set(e.assignments.flatMap((a) => a.boards)).size, 18);
  assert.equal(Object.keys(publicSnapshot(e).results).length, 72);
  assert.equal(e.status, 'review');
  const result = Object.values(e.results)[0];
  for (const [diff, home, away] of [
    [1, 5, 0],
    [0, 2, 2],
    [-1, 0, 5],
  ]) {
    assert.deepEqual(comparison(e, { ...result, nsScore: diff }, { ...result, nsScore: 0 }), {
      diff,
      home,
      away,
    });
  }
});

test('Jungle saves scoring independently, exports both rooms and never exports ballots or personal links', () => {
  const settings = jungleScoring.parse({
    winPoints: 9, tiePoints: 4, lossPoints: 1, correctAccusationBonus: 21,
    spyMultiplier0: 99, spyMultiplier1: 82, spyMultiplier2: 58, spyMultiplier3: 7,
  });
  const names = Array.from({ length: 8 }, (_, i) => '選手' + (8 - i));
  const stage = createEvent({ ...base, names: [], jungle: { totalRounds: 1, boardsPerRound: 2 } });
  const registered = command(stage, { type: 'roster', names: names.slice(0, 7) });
  const scored = command(registered, { type: 'scoring', settings });
  assert.deepEqual(directorStageData(scored, scored.jungle).jungle?.roster, names.slice(0, 7));
  const drawn = command(scored, { type: 'draw', names });
  assert.equal(drawn.participants.length, 2);
  assert.deepEqual(drawn.jungle!.settings, { ...settings, totalRounds: 1, boardsPerRound: 2 });
  for (const team of drawn.participants) {
    const members = drawn.jungle!.players.filter(p => p.team === team.id);
    assert.equal(members.length, 4);
    assert.ok(members.some(p => p.id === drawn.jungle!.spies[team.id]));
  }
  let event = command(drawn, { type: 'next' });
  assert.ok(parseCsv(directorResultsCsv(event)).every(r => r.status === 'missing' && !r.nsBam));
  event = collect(event);
  event = command(event, { type: 'cancel', assignmentId: event.assignments[0].id, board: 2 });
  assert.ok(Object.values(event.results).every(r => r.recorderName));
  const csv = directorResultsCsv(event);
  assert.doesNotMatch(csv, /recorderName|選手/);
  const rows = parseCsv(csv);
  assert.deepEqual(rows.map(r => [r.round, r.table, r.room, r.board, r.status, r.nsBam, r.ewBam]), [
    ['1', '1', 'open', '1', 'played', '9', '1'], ['1', '1', 'open', '2', 'cancelled', '0', '0'],
    ['1', '1', 'closed', '1', 'played', '1', '9'], ['1', '1', 'closed', '2', 'cancelled', '0', '0'],
  ]);
  const voting = command(command(event, { type: 'open' }), { type: 'proxy', playerId: 'p1', target: 'p2' });
  for (const stage of [voting, command(voting, { type: 'reveal', forceReveal: true })]) {
    const before = structuredClone(stage);
    const json = JSON.stringify(directorStageData(stage, stage.jungle));
    assert.doesNotMatch(json, /private|hashes|spies|votes|voting|cards|reveal|tokens|audit|links|recorderName/);
    assert.equal(directorResultsCsv(stage), csv);
    assert.deepEqual(stage, before);
  }
});

test('saving a Jungle schedule resizes the deal inventory before dealing and drawing teams', async () => {
  const drawTeams = { type: 'draw', names: jungleNames.slice(0, 8) } as const;
  assert.equal(jungleAdminInput.safeParse({ ...drawTeams, settings: { boardsPerRound: 6 } }).success, false);
  assert.equal(jungleAdminInput.safeParse({ ...drawTeams, settings: { winPoints: 8 } }).success, false);
  const schedule = { type: 'schedule', totalRounds: 3, boardsPerRound: 12 } as const;
  for (const totalRounds of [1, 3]) {
    let e = command(createEvent({ ...base, names: [] }), { ...schedule, totalRounds });
    const count = totalRounds * 12;
    const reload = publicSnapshot(e);
    assert.equal(reload.jungleCup!.settings.totalRounds, totalRounds);
    assert.equal(reload.jungleCup!.settings.boardsPerRound, 12);
    assert.equal(reload.jungleCup!.playerCount, 0);
    assert.equal(e.byeVp, 24);
    const boards = await generateDealerBoards(reload.boards, '');
    assert.equal(boards.length, count);
    e = applyMutation(storedWithProjection(e, []), {
      action: 'pbn', pbn: exportPbn({ boards }), revision: e.revision, requestId: randomUUID(), reason: '測試',
    }).event;
    e = command(e, { type: 'scoring', settings: jungleScoring.parse({ tiePoints: 3 }) });
    const drawn = command(e, drawTeams);
    assert.deepEqual(drawn.boards, e.boards);
    assert.equal(importedNumbers(drawn.boards).length, count);
    assert.equal(drawn.byeVp, 36);
    assert.equal(command(drawn, { type: 'next' }).assignments[0].boards.length, 12);
    assert.throws(() => command(drawn, { ...schedule, boardsPerRound: 6 }), /已完成分隊/);
  }
});

test('expanding a prepared Jungle schedule retains deals and requires the missing boards before drawing', () => {
  let e = createEvent({ ...base, names: [] });
  const prepare = (boards: BridgeEvent['boards']) => applyMutation(storedWithProjection(e, []), {
    action: 'pbn', pbn: exportPbn({ boards: boards.map(b => makeBoard(b.number)) }),
    revision: e.revision, requestId: randomUUID(), reason: '測試',
  }).event;
  const drawTeams = { type: 'draw', names: jungleNames.slice(0, 8) } as const;
  e = prepare(e.boards);
  const prepared = e.boards;
  e = command(e, { type: 'schedule', totalRounds: 3, boardsPerRound: 12 });
  assert.deepEqual(e.boards.slice(0, 18), prepared);
  assert.throws(() => command(e, drawTeams), /補齊牌型.*19-36/);
  e = prepare(e.boards.slice(18));
  assert.equal(importedNumbers(command(e, drawTeams).boards).length, 36);
});

test('native PBN preflight and publication cannot override the round blackout', () => {
  let e = createEvent({ ...base, names: [] });
  const apply = (payload: object) => applyMutation(storedWithProjection(e, []), mutationSchema.parse({
    revision: e.revision, requestId: randomUUID(), reason: '牌型測試', ...payload,
  })).event;
  const boards = e.boards.map(b => makeBoard(b.number));
  const pbn = exportPbn({ boards });
  const release = { action: 'board-publication', board: 1, published: true, item: 'hands' };
  assert.throws(() => apply({
    action: 'pbn', pbn: pbn.replace('[Dealer "N"]', '[Dealer "E"]'), confirmNonstandard: true,
  }), /標準發牌者與身價/);
  e = apply({ action: 'pbn', pbn });
  const drawTeams = { type: 'draw', names: jungleNames.slice(0, 16) } as const;
  assert.throws(() => command(e, {
    type: 'schedule', totalRounds: 2, boardsPerRound: 6,
  }), /移除已匯入/);
  e = command(e, drawTeams);
  assert.equal(exportPbn(e), pbn);
  assert.throws(() => apply({ ...release, confirmEarly: true }), /結算後/);
  e = collect(command(e, { type: 'next' }));
  assert.throws(() => apply({ ...release, confirmEarly: true }), /結算後/);
  for (const item of ['vp', 'contract']) assert.throws(() => apply({ ...release, item }), /專屬入口/);
  assert.throws(() => apply({
    action: 'public-timing', vp: 'board', contract: 'board', hands: 'board',
  }), /專屬入口/);
  const flagged = structuredClone(e);
  for (const b of flagged.boards) b.published = b.publishedEarly = true;
  assert.ok(publicSnapshot(flagged).boards.every(b => !b.published && !('deal' in b)));
  assert.ok(audienceScoring(flagged).boards.every(b => !b.deal.N.length));
  assert.equal(exportPublicPbn(flagged), '');
  assert.equal(discussionPublished(flagged, 1), false);
  e = command(e, { type: 'finish' });
  assert.equal(Object.keys(publicSnapshot(e).results).length, 24);
  assert.ok(publicSnapshot(e).boards.every(b => !b.published && !('deal' in b)));
  // A PBN group may span both a settled round and an upcoming one.
  e.boards[0].group = e.boards[6].group = 'mixed';
  assert.throws(() => apply({ ...release, confirmEarly: true }), /結算後/);
  delete e.boards[0].group;
  delete e.boards[6].group;
  e = apply(release);
  e = collect(command(e, { type: 'next' }));
  const visible = publicSnapshot(e);
  assert.equal(Object.keys(visible.results).length, 24);
  assert.deepEqual(visible.boards.filter(b => 'deal' in b).map(b => b.number), [1, 2, 3, 4, 5, 6]);
  assert.equal(discussionPublished(e, 1), true);
  assert.equal(discussionPublished(e, 7), false);
  assert.throws(() => apply({ ...release, board: 7, confirmEarly: true }), /結算後/);
  assert.equal(exportPbn(e), pbn);
  const edit = { action: 'pbn', pbn: exportPbn({ boards: [1, 7].map(n =>
    ({ ...makeBoard(n), deal: makeBoard(n + 32).deal })) }) };
  const consent = confirmScoredPbn(() => apply(edit), [1, 7]);
  const updated = apply({ ...edit, ...consent });
  const snapshot = publicSnapshot(updated);
  assert.deepEqual(updated.results, e.results);
  assert.deepEqual(snapshot.results, visible.results);
  assert.ok('deal' in snapshot.boards[0]);
  assert.deepEqual(snapshot.boards[0].deal, updated.boards[0].deal);
  assert.ok(!('deal' in snapshot.boards[6]));
  e = apply({ ...release, published: false });
  assert.equal(exportPublicPbn(e), '');
  assert.equal(Object.keys(publicSnapshot(e).results).length, 24);
});

test('lowest eligible bye, cycling partnerships and team-only bye points; SQLite document round trip', () => {
  let e = draw(12, jungleSettings.parse({ totalRounds: 4, boardsPerRound: 3, tiePoints: 3 }));
  const first = new Map<string, string>();
  for (let round = 1; round <= 4; round++) {
    const previous = publicSnapshot(e).projection;
    e = command(e, { type: 'next' });
    const bye = publicSnapshot(e).projection.byes!.at(-1)!;
    assert.equal(bye.vp, null);
    if (round <= 3) {
      const eligible = previous.standings.filter(
        (s) => !previous.byes?.some((b) => b.participantId === s.id),
      );
      assert.equal(eligible.at(-1)?.score, eligible.find((s) => s.id === bye.participantId)?.score);
    }
    for (const p of e.jungle!.players) {
      const card = jungleCard(e, e.jungle!.hashes[p.id]);
      assert.equal(!card.table, bye.participantId === p.team);
      if (round === 1) first.set(p.id, card.partner!);
      if (round === 4) assert.equal(card.partner, first.get(p.id));
    }
    e = complete(e);
    assert.equal(publicSnapshot(e).projection.byes!.at(-1)!.vp, 9);
  }
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE stages (document TEXT NOT NULL CHECK(json_valid(document)))');
    db.prepare('INSERT INTO stages VALUES (?)').run(JSON.stringify(e));
    const row = db.prepare('SELECT document FROM stages').get()!;
    const read = JSON.parse(String(row.document));
    assert.deepEqual(read.jungle, e.jungle);
    e = command(read, { type: 'open' });
  } finally {
    db.close();
  }
  const view = publicSnapshot(command(e, { type: 'reveal', forceReveal: true }));
  const agents = view.jungleCup!.reveal!.agents;
  for (const spy of agents) {
    // The home team wins every board. Only away games give a spy opponent BAM.
    const awayGames = view.projection.matches.filter((m) => m.b === spy.team).length;
    assert.equal(spy.opponents, awayGames * 15);
    assert.equal(spy.score, awayGames * 15);
  }
  assert.equal(
    view.projection.standings.reduce((sum, team) => sum + team.score!, 0),
    4 * (15 + 9),
  );
  assert.equal(new Set(view.projection.byes!.slice(0, 3).map((b) => b.participantId)).size, 3);
});

test('individual standings, 0–3 votes, abstention, rounded multipliers and lock', () => {
  let e = draw(
    16,
    jungleSettings.parse({
      totalRounds: 1,
      boardsPerRound: 1,
      winPoints: 10,
      tiePoints: 4,
      lossPoints: 3,
      correctAccusationBonus: 15,
    }),
  );
  e = complete(command(e, { type: 'next' }));
  assert.throws(() => command(e, { type: 'reveal' }));
  assert.throws(() => command(e, { type: 'reveal', forceReveal: true }), /請先開放指認/);
  e = command(e, { type: 'open' });
  for (const [count, t] of e.participants.entries()) {
    const spy = e.jungle!.spies[t.id];
    const others = e.jungle!.players.filter((p) => p.team === t.id && p.id !== spy);
    for (const p of others.slice(0, count)) e = command(e, { type: 'proxy', playerId: p.id, target: spy });
    e = command(e, { type: 'proxy', playerId: spy, target: others[0].id });
  }
  assert.equal(publicSnapshot(e).jungleCup?.reveal, undefined);
  assert.throws(() => command(e, { type: 'reveal' }), /尚有 6 人未投票/);
  e = command(e, { type: 'reveal', forceReveal: true });
  const view = publicSnapshot(e);
  const { regular, agents, votes } = view.jungleCup!.reveal!;
  assert.equal(votes.filter((vote) => vote.target !== null).length, 10);
  assert.equal(regular.length, 12);
  assert.equal(regular.filter((p) => p.bonus === 15).length, 6);
  assert.equal(agents.at(-1)?.rank, 0);
  assert.equal(agents.at(-1)?.count, 3);
  const leaderboard = renderToStaticMarkup(
    createElement(Individuals, { event: audienceEvent(e), showSpies: true }),
  );
  assert.equal(leaderboard.match(/×/g)?.length, 2);
  assert.match(leaderboard, /class="jungle-out".*<b>0<\/b><\/td>/);
  for (const p of agents) {
    assert.equal(p.multiplier, [100, 85, 60, 0][p.count]);
    assert.equal(p.opponents, 13 - view.projection.standings.find((s) => s.id === p.team)!.score!);
    assert.equal(p.score, Math.round((p.opponents * p.multiplier) / 100));
    if (p.count === 1 || p.count === 2)
      assert.ok(leaderboard.includes(`${p.opponents}×${p.multiplier}% = </span><b>${p.score}</b>`));
    else assert.ok(leaderboard.includes(`<td class="jungle-number"><b>${p.score}</b></td>`));
  }
  for (const rows of [regular, agents]) assert.ok(rows.every((p, i) => !i || rows[i - 1].score >= p.score));
  assert.throws(() => command(e, { type: 'proxy', playerId: 'p1', target: 'p2' }));
});

test('cancelling a disputed board affects just that match, both rooms and both leaderboards', () => {
  const settings = jungleSettings.parse({ totalRounds: 1, boardsPerRound: 2, lossPoints: 1 });
  let e = collect(command(draw(16, settings), { type: 'next' }));
  const [open, closed, other] = e.assignments;
  const [board, kept] = open.boards;
  const cancel = { type: 'cancel', assignmentId: closed.id, board } as const;
  const restore = { ...cancel, type: 'restore' } as const;
  assert.equal(board, other.boards[0]);
  assert.throws(() => command(e, { ...cancel, board: 3 }), /桌次與牌號/);
  assert.throws(() => command(e, restore), /尚未取消/);
  e = command(e, cancel);
  assert.equal(e.audit.at(-1)!.changes!.length, 2);
  assert.throws(() => command(e, cancel), /已取消/);
  for (const room of [open, closed]) {
    const result = e.results[resultKey(room.id, board)];
    assert.equal(result.recorderName, room.playerNames!.N);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.lead, '');
    assert.equal(result.nsScore, 0);
  }
  const hidden = audienceEvent(e);
  assert.equal(hidden.collectionProgress.received, 8);
  assert.deepEqual(hidden.results, {});
  assert.ok(hidden.projection.matches.every((m) => m.vpA === null && !m.bamBoards));
  e = command(e, { type: 'open' });
  const view = publicSnapshot(e);
  assert.doesNotMatch(JSON.stringify(view), /recorderName/);
  const match = view.projection.matches.find((m) => m.id === open.matchId)!;
  assert.deepEqual(match.bamBoards, { [board]: [0, 0], [kept]: [5, 1] });
  assert.deepEqual([match.completed, match.vpA, match.vpB], [2, 5, 1]);
  assert.equal(view.projection.matches.find((m) => m.id === other.matchId)!.vpA, 10);
  for (const p of e.jungle!.players) {
    const card = jungleCard(e, e.jungle!.hashes[p.id]);
    if (![open.ns, open.ew].includes(p.team)) continue;
    const row = card.table!.boards[0];
    assert.equal(row.result.status, 'cancelled');
    assert.equal(row.peer!.status, 'cancelled');
    assert.deepEqual(row.comparison, { diff: 0, home: 0, away: 0 });
    assert.equal(card.totalBam, p.team === open.ns ? 5 : 1);
  }
  const restored = command(e, restore);
  assert.equal(restored.results[resultKey(open.id, board)].recorderName, open.playerNames!.N);
  assert.equal(restored.results[resultKey(open.id, board)].lead, 'HT');
  assert.equal(restored.results[resultKey(closed.id, board)].lead, 'C7');
  assert.equal(publicSnapshot(restored).projection.matches[0].vpA, 10);
  const spy = e.jungle!.spies[open.ew];
  const voter = e.jungle!.players.find((p) => p.team === open.ew && p.id !== spy)!;
  e = command(e, { type: 'proxy', playerId: voter.id, target: spy });
  e = command(e, { type: 'reveal', forceReveal: true });
  const { regular, agents } = publicSnapshot(e).jungleCup!.reveal!;
  assert.ok(regular.filter((p) => p.team === open.ns).every((p) => p.score === 5));
  assert.equal(regular.find((p) => p.name === voter.name)!.score, 16);
  const awaySpy = agents.find((p) => p.team === open.ew)!;
  assert.deepEqual([awaySpy.opponents, awaySpy.multiplier, awaySpy.score], [5, 85, 4]);
  assert.equal(agents.find((p) => p.team === open.ns)!.score, 1);
  assert.throws(() => command(e, restore), /已揭曉/);
  assert.throws(() => command(e, { ...cancel, board: kept }), /已揭曉/);
});

test('an entirely cancelled match settles from empty, publishes 0–0 and can be re-entered', () => {
  const settings = jungleSettings.parse({ totalRounds: 1, boardsPerRound: 1 });
  const first = command(draw(8, settings), { type: 'next' });
  const [open, closed] = first.assignments;
  const board = open.boards[0];
  const cancel = { type: 'cancel', assignmentId: open.id, board } as const;
  const restore = { ...cancel, type: 'restore' } as const;
  const cancelled = command(first, cancel);
  assert.equal(cancelled.audit.at(-1)?.detail, `${open.matchId} · 牌 1（兩室）`);
  assert.doesNotMatch(render(cancelled, 'boards'), /取消|BAM 合計|牌 1 明細/);
  const empty = command(cancelled, restore);
  assert.deepEqual(empty.results, {});
  assert.throws(() => command(empty, { type: 'finish' }), /尚未收齊/);
  const e = command(cancelled, { type: 'finish' });
  assert.equal(e.status, 'review');
  const view = publicSnapshot(e);
  const match = view.projection.matches[0];
  assert.deepEqual([match.completed, match.vpA, match.vpB], [1, 0, 0]);
  assert.deepEqual(match.bamBoards, { [board]: [0, 0] });
  assert.ok(view.projection.standings.every((s) => s.score === 0 && s.rank === 1));
  const table = render(e, 'boards');
  assert.equal(table.match(/>取消</g)?.length, 2);
  assert.match(table, /class="decimal-score">0</);
  assert.doesNotMatch(table, /Pass|1NT|BAM 合計/);
  const published = { ...e, boards: [{ ...e.boards[0], deal: makeBoard(board).deal, published: true }] };
  const selected = render(published, 'boards', board, { selectedResult: open.id });
  assert.match(selected, /TABLE RESULT.*class="your-contract"><span>取消<\/span>/);
  assert.doesNotMatch(selected, /PAR CONTRACT|Pass/);
  const admin = renderDirector(e);
  assert.match(admin, /開室牌 1 已取消/);
  assert.match(admin, /BAM 合計<\/td><td>0</);
  assert.doesNotMatch(render(e, 'rounds'), /未公開|0\/1/);
  assert.throws(() => command(e, restore), /重新登記/);
  const results = [open, closed].map((room) => ({
    assignmentId: room.id,
    board,
    level: 1,
    strain: 'NT' as const,
    doubled: 1 as const,
    declarer: 'N' as const,
    tricks: 7,
    lead: 'SK',
  }));
  assert.throws(() => command(e, { ...restore, results: [results[0], results[0]] }), /兩室/);
  assert.throws(() => command(e, { ...restore, results: [results[0], { ...results[1], lead: '' }] }), /首引/);
  const played = publicSnapshot(command(e, { ...restore, results }));
  assert.deepEqual(played.projection.matches[0].bamBoards, { [board]: [2, 2] });
  assert.ok(Object.values(played.results).every((r) => r.lead === 'SK' && r.nsScore === 90));
  const final = command(command(e, { type: 'open' }), { type: 'reveal', forceReveal: true });
  const { regular, agents } = publicSnapshot(final).jungleCup!.reveal!;
  assert.ok([...regular, ...agents].every((p) => p.score === 0));
});

test('one team receives a bye without fabricating a table', () => {
  const e = command(draw(4, jungleSettings.parse({ totalRounds: 1 })), { type: 'next' });
  assert.equal(e.status, 'review');
  e.boards[0] = { ...makeBoard(1), published: true };
  assert.ok(!('deal' in publicSnapshot(e).boards[0]));
  assert.equal(exportPublicPbn(e), '');
  assert.equal(publicSnapshot(e).projection.standings[0].score, 12);
  const voting = command(e, { type: 'open' });
  assert.throws(() => command(voting, { type: 'reveal' }), /尚有 4 人未投票/);
  const final = publicSnapshot(command(voting, { type: 'reveal', forceReveal: true }));
  const { regular, agents } = final.jungleCup!.reveal!;
  assert.ok(regular.every((p) => p.score === 12));
  assert.equal(agents[0].opponents, 0);
  assert.equal(agents[0].score, 0);
});

test('only a director can replace a submitted Jungle Cup vote', () => {
  const first = command(draw(8, jungleSettings.parse({ totalRounds: 1 })), { type: 'next' });
  let event = command(collect(first), { type: 'open' });
  const [voter, a, b] = event.jungle!.players.filter((p) => p.team === 't1');
  const submit = (target: string, previous: string | null) =>
    applyMutation(storedWithProjection(event, []), {
      action: 'jungle-player',
      tokenHash: event.jungle!.hashes[voter.id],
      requestId: randomUUID(),
      revision: event.revision,
      reason: '測試',
      input: { type: 'vote', target, previous },
    }).event;

  event = submit(a.id, null);
  assert.throws(() => submit(b.id, a.id), /指認已送出，無法更改/);
  assert.equal(event.jungle!.votes[voter.id], a.id);
  event = command(event, { type: 'proxy', playerId: voter.id, target: b.id });
  assert.throws(() => submit(a.id, null), /指認已送出，無法更改/);
  assert.equal(event.jungle!.votes[voter.id], b.id);
  assert.equal(publicSnapshot(event).jungleCup!.voted, 1);
});

test('phone confirms the chosen teammate, sends the displayed revision once and locks the ballot', async (t) => {
  const start = command(draw(4, jungleSettings.parse({ totalRounds: 1 })), { type: 'next' });
  const event = command(start, { type: 'open' });
  const card = jungleCard(event, event.jungle!.hashes.p1);
  const reply = Promise.withResolvers<Response>();
  const writes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'POST') return Response.json(card);
    writes.push(JSON.parse(String(options.body)));
    return reply.promise;
  });
  await withRenderedView(async ({ render }) => {
    Object.defineProperty(document, 'hidden', { value: false });
    history.replaceState(null, '', '?event=test#' + 'a'.repeat(64));
    const confirm = t.mock.method(window, 'confirm', () => false);
    await render(createElement(JunglePhone));
    const ballot = document.querySelector('.jungle-ballot')!;
    const [first, second] = ballot.querySelectorAll('button');
    await act(async () => first.click());
    assert.equal(confirm.mock.calls[0].arguments[0], `確定指認 ${card.teammates[0].name}？\n送出後無法更改。`);
    assert.equal(document.querySelector('dialog'), null);
    assert.deepEqual(writes, []);
    confirm.mock.mockImplementationOnce(() => true);
    await act(async () => second.click());
    const target = card.teammates[1].id;
    assert.deepEqual(writes, [{ revision: card.revision, input: { type: 'vote', target, previous: null } }]);
    assert.equal(ballot.querySelectorAll('button:disabled').length, 3);
    await act(async () => reply.resolve(Response.json({ ...card, revision: card.revision + 1, vote: target })));
    assert.equal(second.getAttribute('aria-pressed'), 'true');
    await act(async () => first.click());
    assert.equal(confirm.mock.callCount(), 2);
    assert.equal(writes.length, 1);
  });
});

function directorControls(t: TestContext) {
  Object.defineProperty(document, 'hidden', { value: false });
  const confirm = t.mock.method(window, 'confirm', () => false);
  const writes: { revision: number; draftRevision?: number; input: JungleAdminInput }[] = [];
  let event: BridgeEvent;
  type Sources = { snapshot?: BridgeEvent; standings?: BridgeEvent; progressRevision?: number };
  const refresh = t.mock.fn(async () => {});
  const save = t.mock.fn(async (_payload: Record<string, unknown>) => true);
  const showScores = t.mock.fn(() => {});
  const request = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method === 'POST') {
      const body = JSON.parse(String(options.body));
      writes.push(body);
      const links = body.input.type === 'issue' ? { [body.input.playerId]: '/club/jungle?event=test' } : {};
      return Response.json({ links, ...directorJungleRoster(event) });
    }
    const { players, spies, votes } = event.jungle!;
    const scoreVersions = Object.fromEntries(event.audit.flatMap(({ revision, changes }) =>
      changes?.map(({ key }) => [key, revision]) ?? []));
    return Response.json({
      ...directorJungleRoster(event), results: event.results, scoreVersions,
      players, spies, incomplete: [], submitted: Object.keys(votes),
    });
  });
  function Controls({
    section, snapshot = event, standings = event, progressRevision,
  }: Sources & { section: string }) {
    const [busy, setBusy] = useState(false);
    return createElement(JungleAdmin, {
      event: audienceEvent(standings), progressRevision, refresh, onAccessLost: noop, onSaved: noop, busy, setBusy, section,
      snapshot: { ...snapshot, canDirect: true, projection: storedWithProjection(snapshot, []).projection },
      reload: async () => ({ ...event, projection: storedWithProjection(event, []).projection }),
      setError: noop, save, showScores,
    });
  }
  const view = (next: BridgeEvent, section = 'club', sources: Sources = {}) => {
    event = next;
    return createElement(Controls, { section, ...sources });
  };
  return { view, confirm, writes, refresh, save, showScores, request };
}

test('Jungle corrections wait for the full score and keep the original draft revision on a same-board update', async (t) => {
  const start = command(draw(8), { type: 'next' });
  const room = start.assignments.find(a => a.room === 'open')!;
  const player = start.jungle!.players.find(p => p.name === room.playerNames!.N)!;
  const score = (event: BridgeEvent, tricks: number) => applyMutation(storedWithProjection(event, []), {
    action: 'jungle-player', tokenHash: event.jungle!.hashes[player.id],
    requestId: randomUUID(), revision: event.revision, reason: '測試',
    input: { type: 'score', result: {
      assignmentId: room.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, lead: 'HT', tricks,
    } },
  }).event;
  const first = score(start, 7);
  const second = score(first, 8);
  const third = score(second, 9);
  await withRenderedView(async ({ render, button }) => {
    const { view, writes } = directorControls(t);
    const cell = () => document.querySelector<HTMLButtonElement>('[aria-label="開室牌 1 更正"]');
    await render(view(first, 'score'));
    assert.match(cell()!.textContent!, /\+90/);
    await render(view(second, 'score', { snapshot: first }));
    assert.doesNotMatch(document.body.textContent!, /\+90/);
    assert.equal(document.querySelector('.jungle-boards button.contract-link'), null);
    await render(view(second, 'score'));
    assert.match(cell()!.textContent!, /\+120/);
    await act(async () => cell()!.click());
    assert.ok(button('儲存 1NT 北 +1 · +120'));

    await render(view(second, 'score', { progressRevision: third.revision }));
    assert.doesNotMatch(document.body.textContent!, /\+120/);
    await render(view(third, 'score', { snapshot: second }));
    assert.equal(button('儲存'), undefined);
    await render(view(third, 'score'));
    assert.match(document.querySelector('dialog [role="alert"]')!.textContent!, /進度已變更/);
    assert.equal(button('儲存'), undefined);
    assert.equal(writes.length, 0);
    await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label="關閉"]')!.click());
    await act(async () => cell()!.click());
    await act(async () => button('儲存 1NT 北 +2 · +150')!.click());
    assert.equal(writes.length, 1);
    assert.equal(writes[0].revision, third.revision);
    assert.equal(writes[0].draftRevision, third.revision);
    assert.ok(writes[0].input.type === 'score' && writes[0].input.result.tricks === 9);
  });
});

test('Jungle downloads wait for the saved roster and schedule before exporting the same revision', async (t) => {
  const names = Array.from({ length: 8 }, (_, i) => '選手' + (i + 1));
  const stage = createEvent({ ...base, names: [], jungle: { totalRounds: 2, boardsPerRound: 2 } });
  stage.boards[0] = makeBoard(1);
  const seven = command(stage, { type: 'roster', names: names.slice(0, 7) });
  const eight = command(seven, { type: 'roster', names });
  const expanded = command(eight, { type: 'schedule', totalRounds: 3, boardsPerRound: 2 });
  await withRenderedView(async ({ render, button }) => {
    const { view, request, writes } = directorControls(t);
    const downloads: Blob[] = [];
    t.mock.method(URL, 'createObjectURL', (blob: Blob) => { downloads.push(blob); return 'blob:test'; });
    t.mock.method(window.HTMLAnchorElement.prototype, 'click', () => {});
    const backup = () => button('賽段資料匯出')!;
    const checkPending = () => {
      assert.equal(document.querySelectorAll('.export-row button:disabled').length, 8);
      backup().click();
      assert.equal(downloads.length, 0);
    };
    const checkDownload = async (event: BridgeEvent) => {
      assert.equal(document.querySelectorAll('.export-row button:enabled').length, 8);
      backup().click();
      const file = JSON.parse(await downloads.shift()!.text());
      assert.equal(file.revision, event.revision);
      assert.deepEqual(file.jungle.roster, names);
      assert.deepEqual(file.jungle.settings, event.jungle!.settings);
      assert.equal(file.rounds, file.jungle.settings.totalRounds);
      assert.equal(file.boardsPerRound, file.jungle.settings.boardsPerRound);
      assert.equal(file.boards.length, file.rounds * file.boardsPerRound);
    };
    await render(view(seven, 'import'));
    assert.ok(!backup().disabled);
    document.querySelector<HTMLTextAreaElement>('textarea[name="names"]')!.value = names.join('\n');
    const reply = Promise.withResolvers<Response>();
    request.mock.mockImplementationOnce((_url: string, options: RequestInit) => {
      writes.push(JSON.parse(String(options.body)));
      return reply.promise;
    });
    await act(async () => button('儲存名單')!.click());
    assert.deepEqual(writes, [{ revision: seven.revision, input: { type: 'roster', names } }]);
    checkPending();
    await act(async () => reply.resolve(Response.json({ links: {}, ...directorJungleRoster(eight) })));
    await render(view(seven, 'import', { snapshot: eight, standings: eight }));
    checkPending();
    await render(view(eight, 'import'));
    await checkDownload(eight);
    await render(view(expanded, 'import', { standings: eight }));
    checkPending();
    await render(view(expanded, 'import'));
    await checkDownload(expanded);
  });
});

test('a remote Jungle draw replaces all eight unsaved scoring fields with the locked settings', async (t) => {
  const names = Array.from({ length: 8 }, (_, i) => '選手' + (i + 1));
  const settings = jungleScoring.parse({ correctAccusationBonus: 21, spyMultiplier3: 7 });
  const stage = createEvent({ ...base, names: [], jungle: settings });
  const registered = command(stage, { type: 'roster', names });
  const drawn = command(registered, { type: 'draw', names });
  await withRenderedView(async ({ render, button }) => {
    const { view, writes } = directorControls(t);
    const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>('.jungle-fields input'));
    await render(view(registered, 'publish'));
    assert.equal(fields().length, 8);
    for (const field of fields()) field.value = '11';
    await render(view(drawn, 'publish'));
    assert.equal(button('儲存計分設定'), undefined);
    assert.ok(fields().every(field => field.disabled));
    assert.deepEqual(Object.fromEntries(fields().map(field => [field.name, field.valueAsNumber])), settings);
    assert.equal(writes.length, 0);
  });
});

test('round checks open the selected room and board in the correction tab', async (t) => {
  const event = command(draw(16, jungleSettings.parse({ boardsPerRound: 2 })), { type: 'next' });
  const room = event.assignments.find(a => a.room === 'closed' && a.table === 2)!;
  event.boards[0] = makeBoard(1);
  const scored = command(event, { type: 'score', result: {
    assignmentId: room.id, board: 1, level: 1, strain: 'NT', declarer: 'W',
    doubled: 1, lead: event.boards[0].deal.S[0], tricks: 7,
  } });
  await withRenderedView(async ({ render, button }) => {
    const { view, showScores } = directorControls(t);
    for (const [index, number] of [2, 1].entries()) {
      await render(view(scored));
      const target = '第 1 圈 · 第 2 桌 · 閉室 · 牌 ' + number;
      await act(async () => button(target)!.click());
      assert.equal(showScores.mock.callCount(), index + 1);
      await render(view(scored, 'score'));
      assert.ok(document.querySelector('dialog[open]')?.textContent?.includes('第 1 圈 · 閉室 · 牌 ' + number));
      await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label="關閉"]')!.click());
    }
    const cancelled = command(scored, { type: 'cancel', assignmentId: room.id, board: 1 });
    await render(view(cancelled));
    assert.equal(button('第 2 桌 · 閉室 · 牌 1'), undefined);
    assert.doesNotMatch(document.body.textContent!, /首引不符/);
  });
});

test('round publication buttons target only the settled group and never publish on settlement', async (t) => {
  const event = command(draw(8, jungleSettings.parse({ boardsPerRound: 2 })), { type: 'next' });
  await withRenderedView(async ({ render, button }) => {
    const { view, save } = directorControls(t);
    await render(view(event));
    assert.ok(button('1, 2 · 未匯入')?.disabled);
    event.boards = event.boards.map(b => makeBoard(b.number));
    await render(view(event));
    assert.ok(button('1, 2 · 待結算')?.disabled);
    const settled = complete(event);
    await render(view(settled));
    assert.equal(save.mock.callCount(), 0);
    assert.ok(button('3, 4 · 待結算')?.disabled);
    await act(async () => button('1, 2 · 隱藏中')!.click());
    for (const b of settled.boards.slice(0, 2)) b.published = true;
    await render(view(settled));
    await act(async () => button('1, 2 · 已公開')!.click());
    assert.deepEqual(save.mock.calls.map(({ arguments: [payload] }) => {
      const { action, item, board, published } = payload;
      return { action, item, board, published };
    }), [true, false].map(published => ({ action: 'board-publication', item: 'hands', board: 1, published })));
  });
});

test('director uses native confirmations to reissue a link and advance, but keeps the private link dialog', async (t) => {
  const event = draw(8, jungleSettings.parse({ totalRounds: 2, boardsPerRound: 1 }));
  await withRenderedView(async ({ render, button }) => {
    const { view, confirm, writes, refresh } = directorControls(t);
    await render(view(event));
    const issue = () => act(async () => button('重發連結')!.click());
    await issue();
    assert.match(confirm.mock.calls[0].arguments[0] ?? '', /重新簽發後，這位選手的舊連結將立即失效/);
    assert.equal(document.querySelector('dialog'), null);
    assert.equal(writes.length, 0);
    const pending = Promise.withResolvers<void>();
    refresh.mock.mockImplementationOnce(() => pending.promise);
    confirm.mock.mockImplementationOnce(() => true);
    await issue();
    assert.deepEqual(writes.shift(), { revision: event.revision, input: { type: 'issue', playerId: 'p1' } });
    assert.ok(document.querySelector('dialog[open] input[readonly]'));
    await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label="關閉"]')!.click());
    assert.ok(button('重發連結')!.disabled);
    assert.ok(button('產生下一圈（瑞士配對）')!.disabled);
    await act(async () => pending.resolve());

    const first = collect(command(event, { type: 'next' }));
    const last = collect(command(first, { type: 'next' }));
    for (const [state, label, type] of [
      [event, '產生下一圈（瑞士配對）', 'next'],
      [first, '結束本圈並公開成績', 'finish'],
      [last, '結束本圈並開放指認投票', 'open'],
      [command(last, { type: 'finish' }), '開放指認投票', 'open'],
    ] as const) {
      await render(view(state, type === 'open' ? 'identity' : 'club'));
      await act(async () => button(label)!.click());
      assert.equal(confirm.mock.calls.at(-1)!.arguments[0], label);
      assert.equal(writes.length, 0);
      confirm.mock.mockImplementationOnce(() => true);
      await act(async () => button(label)!.click());
      assert.deepEqual(writes.shift(), { revision: state.revision, input: { type } });
    }
  });
});

test('dismissing a disputed board keeps the entry draft and confirming sends both versions', async (t) => {
  const event = command(draw(8), { type: 'next' });
  await withRenderedView(async ({ render, button }) => {
    const { view, confirm, writes } = directorControls(t);
    await render(view(event));
    assert.ok(button('結束本圈並公開成績')!.disabled);
    await render(view(event, 'score'));
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="開室牌 1 登分"]')!.click());
    await act(async () => button('Pass')!.click());
    await act(async () => button('取消爭議牌')!.click());
    assert.equal(confirm.mock.calls[0].arguments[0], '第 1 圈 · 牌 1 · 取消爭議牌\n開室、閉室一併取消，雙方 BAM 均為 0 分。');
    assert.equal(writes.length, 0);
    assert.equal(button('Pass')!.getAttribute('aria-checked'), 'true');
    const updated = { ...event, revision: event.revision + 1 };
    await render(view(updated, 'score', { snapshot: event }));
    assert.equal(button('Pass'), undefined);
    await render(view(updated, 'score'));
    assert.equal(button('Pass')!.getAttribute('aria-checked'), 'true');
    confirm.mock.mockImplementationOnce(() => true);
    await act(async () => button('取消爭議牌')!.click());
    assert.deepEqual(writes, [{
      revision: event.revision + 1, draftRevision: event.revision,
      input: { type: 'cancel', assignmentId: event.assignments[0].id, board: 1 },
    }]);
  });
});

test('pending ballots require the versioned list and proxy controls before native reveal confirmation', async (t) => {
  const start = command(draw(4, jungleSettings.parse({ totalRounds: 1 })), { type: 'next' });
  let event = command(start, { type: 'open' });
  await withRenderedView(async ({ render, button }) => {
    const { view, confirm, writes } = directorControls(t);
    const reveal = () => act(async () => button('揭曉結果')!.click());
    await render(view(event, 'identity'));
    await reveal();
    assert.equal(document.querySelectorAll('dialog[open] .jungle-row button').length, 4);
    assert.equal(confirm.mock.callCount(), 0);
    event = command(event, { type: 'proxy', playerId: 'p1', target: 'p2' });
    await render(view(event, 'identity'));
    assert.match(document.querySelector('dialog [role="alert"]')!.textContent!, /進度已變更/);
    assert.equal(button('例外強制揭曉'), undefined);
    await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label="關閉"]')!.click());
    await reveal();
    await act(async () => button('例外強制揭曉')!.click());
    assert.match(confirm.mock.calls[0].arguments[0] ?? '', /未投票的 3 人視為棄權/);
    assert.equal(writes.length, 0);
    await reveal();
    confirm.mock.mockImplementationOnce(() => true);
    await act(async () => button('例外強制揭曉')!.click());
    assert.deepEqual(writes.shift(), { revision: event.revision, input: { type: 'reveal', forceReveal: true } });

    for (const playerId of ['p2', 'p3', 'p4'])
      event = command(event, { type: 'proxy', playerId, target: 'p1' });
    await render(view(event, 'identity'));
    await reveal();
    assert.equal(confirm.mock.calls.at(-1)!.arguments[0], '揭曉結果\n已投票 4 / 4 人。揭曉後公開身分與指認，無法更改。');
    assert.equal(writes.length, 0);
    confirm.mock.mockImplementationOnce(() => true);
    await reveal();
    assert.deepEqual(writes, [{ revision: event.revision, input: { type: 'reveal', forceReveal: false } }]);
  });
});

test('a complete ballot remains private until the director reveals it', () => {
  let e = command(draw(8, jungleSettings.parse({ totalRounds: 1, boardsPerRound: 1 })), { type: 'next' });
  e = command(collect(e), { type: 'open' });
  const spy = e.jungle!.spies.t1;
  for (const player of e.jungle!.players.filter((p) => p.id !== spy)) {
    const target = e.jungle!.players.find((p) => p.team === player.team && p.id !== player.id)!;
    e = command(e, { type: 'proxy', playerId: player.id, target: target.id });
  }
  assert.throws(() => command(e, { type: 'reveal' }), /尚有 1 人未投票/);
  const target = e.jungle!.players.find((p) => p.team === 't1' && p.id !== spy)!;
  e = command(e, { type: 'proxy', playerId: spy, target: target.id });
  const cup = publicSnapshot(e).jungleCup!;
  assert.equal(cup.voted, cup.playerCount);
  assert.equal(cup.reveal, undefined);
  const revealed = command(e, { type: 'reveal' });
  assert.ok(publicSnapshot(revealed).jungleCup?.reveal);
  for (const stage of [e, revealed]) {
    const data = stageExport(stage);
    assert.deepEqual(data.jungle, { settings: stage.jungle!.settings });
    assert.doesNotMatch(JSON.stringify(data), /spies|votes|cards|hashes|registration|reveal|recoveryKey/i);
  }
});

test('published pairs hide seat order and private IDs, even after reveal', () => {
  let e = draw(20);
  for (let round = 1; round <= 3; round++) {
    e = command(e, { type: 'next' });
    checkPublicView(e);
    e = complete(e);
  }
  e = command(e, { type: 'open' });
  e = command(e, { type: 'proxy', playerId: 'p1', target: 'p2' });
  checkPublicView(e);
  checkPublicView(command(e, { type: 'reveal', forceReveal: true }));

  function checkPublicView(event: BridgeEvent) {
    const swapped = structuredClone(event);
    for (const a of swapped.assignments) {
      const { N, S, E, W } = a.playerNames!;
      a.playerNames = { N: S, S: N, E: W, W: E };
    }
    assert.deepEqual(audienceEvent(swapped), audienceEvent(event));
    const other = structuredClone(event);
    const cup = other.jungle!;
    // Rotate every team one place, keeping identities and votes attached to names.
    const ids = new Map<string, string>();
    for (const team of other.participants) {
      const members = cup.players.filter((p) => p.team === team.id);
      const names = members.map((p) => p.name);
      members.forEach((p, i) => {
        p.name = names[(i + 1) % 4];
        ids.set(members[(i + 1) % 4].id, p.id);
      });
      team.players = members.map((p) => p.name).join('、');
      cup.spies[team.id] = ids.get(cup.spies[team.id])!;
    }
    cup.votes = Object.fromEntries(
      Object.entries(cup.votes).map(([id, target]) => [ids.get(id)!, ids.get(target)!]),
    );
    for (const a of other.assignments) {
      const room = a.room;
      assert.ok(room !== 'pairs');
      const pair = (team: string) =>
        junglePairs(
          cup.players.filter((p) => p.team === team),
          a.round,
        )[room];
      const [N, S] = pair(a.ns),
        [E, W] = pair(a.ew);
      a.playerNames = { N: N.name, S: S.name, E: E.name, W: W.name };
      a.table = 3 - Number(a.table);
    }
    // Changing partnerships and table numbers changes only the approved table summary.
    const actual = audienceEvent(other);
    const expected = audienceEvent(event);
    assert.notDeepEqual(actual.jungleCup!.tables, expected.jungleCup!.tables);
    actual.jungleCup!.tables = expected.jungleCup!.tables;
    assert.deepEqual(actual, expected);
    assert.deepEqual(audienceScoring(other), audienceScoring(event));
  }
});

test('only finalized rounds contribute to totals, including byes and direct round changes', () => {
  let e = draw(12, jungleSettings.parse({ boardsPerRound: 2 }));
  for (let round = 1; round <= 3; round++) {
    if (e.currentRound !== round) e = command(e, { type: 'next' });
    assert.throws(() => command(e, { type: 'finish' }));
    assert.throws(() => command(e, { type: 'open' }));
    const previous = publicSnapshot(e);
    e = collect(e);
    assert.equal(e.roundPhase, 'playing');
    // Older stages used board timing with both flags set, even on the last round.
    e.publicTiming = { vp: 'board', contract: 'board', hands: 'manual' };
    const held = publicSnapshot(e);
    assert.deepEqual(held.results, previous.results);
    assert.deepEqual(held.projection, previous.projection);
    const checkTotals = (rounds: number) => {
      const view = publicSnapshot(e);
      assert.equal(
        view.projection.standings.reduce((sum, row) => sum + (row.score ?? 0), 0),
        rounds * 14,
      );
      for (const p of e.jungle!.players) {
        const card = jungleCard(e, e.jungle!.hashes[p.id]);
        assert.doesNotMatch(JSON.stringify(card), /recorderName/);
        assert.equal(
          card.totalBam,
          view.projection.standings.find((s) => s.id === p.team)!.score ?? undefined,
        );
        assert.ok(
          card.previous.every(
            (t) => t.round <= rounds && t.otherPairs && t.boards.every((b) => b.peer && b.comparison),
          ),
        );
        const published = card.round <= rounds;
        assert.equal(card.published, published);
        if (!card.table) assert.equal(card.byePoints, published ? 4 : undefined);
        else {
          const table = e.assignments.find((a) => a.id === card.table!.id)!;
          assert.equal('otherPairs' in card.table, published);
          assert.equal('roundBam' in card.table, published);
          if (published) {
            const peer = e.assignments.find((a) => a.matchId === table.matchId && a.id !== table.id)!;
            const { N, S, E, W } = peer.playerNames!;
            assert.deepEqual(card.table.otherPairs, {
              nsPair: [N, S].sort().join(' / '),
              ewPair: [E, W].sort().join(' / '),
            });
            if (card.previous.length < card.round - 1) assert.equal(card.byePoints, 4);
          }
          for (const b of card.table.boards) {
            assert.deepEqual(b.result && { ...b.result, recorderName: table.playerNames!.N },
              e.results[resultKey(table.id, b.number)]);
            assert.equal('peer' in b, published);
            assert.equal('comparison' in b, published);
          }
        }
      }
    };
    checkTotals(round - 1);
    e = command(e, { type: round === 1 ? 'finish' : round === 2 ? 'next' : 'open' });
    checkTotals(round);
    assert.equal(Object.keys(publicSnapshot(e).results).length, round * 4);
    assert.deepEqual(
      e.club?.finalized,
      Array.from({ length: round }, (_, i) => i + 1),
    );
  }
  assert.equal(e.status, 'review');
  assert.equal(e.jungle?.voting, true);
});

const noop = () => {};
function render(
  e: BridgeEvent,
  tab: 'boards' | 'rounds' | 'players' | 'spies',
  board = 1,
  { director = false, preview = false, selectedResult = '' } = {},
) {
  if (tab === 'boards') {
    return renderToStaticMarkup(createElement(BoardsView, {
      event: audienceEvent(e),
      board,
      director,
      privateDeal: preview ? { eventId: e.id, board: e.boards[board - 1], results: e.results, pairScores: {} } : null,
      previewing: false,
      previewDeal: async () => {},
      awayPerspective: false,
      selectedResult,
      resultSelection: 0,
      resultSort: 'table-asc',
      travellerSide: 'ns',
      setAwayPerspective: noop,
      setBoard: noop,
      setPrivateDeal: noop,
      setResultSelection: noop,
      setResultSort: noop,
      setSelectedResult: noop,
      setTravellerSide: noop,
    }));
  }
  return renderToStaticMarkup(
    createElement(JungleView, {
      event: audienceEvent(e),
      tab,
      round: 1,
      setRound: noop,
      onMatch: noop,
    }),
  );
}

function renderDirector(e: BridgeEvent) {
  const round = e.currentRound!;
  return renderToStaticMarkup(createElement(JungleBoards, {
    event: { ...audienceEvent(e), results: e.results },
    round,
    rounds: round,
    team: e.assignments.find(a => a.round === round)!.ns,
    setRound: noop,
    selectTeam: noop,
    onEdit: noop,
  }));
}

test('native traveller compares all tables while only directors can edit the match list', () => {
  let e = command(draw(16), { type: 'next' });
  e.boards[0] = { ...makeBoard(1), published: true };
  const selectedResult = e.assignments[0].id;
  const preview = { director: true, preview: true, selectedResult };
  const missing = render(e, 'boards', 1, preview);
  assert.match(missing, /TABLE RESULT.*選擇成績/);
  assert.doesNotMatch(missing, /PAR CONTRACT/);
  e = collect(e);
  assert.doesNotMatch(render(e, 'boards', 1, { preview: true }), /deal-explorer|分享本牌|裁判私下檢視|1NT/);
  const locked = render(e, 'boards', 1, { director: true });
  assert.match(locked, /裁判私下檢視此副牌型/);
  assert.doesNotMatch(locked, /deal-explorer|分享本牌|1NT/);
  const privateView = render(e, 'boards', 1, preview);
  assert.match(privateView, /裁判私下檢視 · .*TABLE RESULT.*NS Score/);
  assert.doesNotMatch(privateView, /分享本牌/);
  e = command(e, { type: 'next' });
  const published = render(e, 'boards');
  assert.match(published, /deal-explorer/);
  assert.match(published, /分享本牌/);
  assert.match(published, /Datum NS.*NS Datum .*4 桌有效結果/);
  assert.match(published, /Butler IMP（南北視角）.*Butler IMP（東西視角）/);
  assert.equal(published.match(/class="selectable-result"/g)?.length, 2);
  assert.equal(published.match(/class="decimal-score">5</g)?.length, 2);
  const next = render(e, 'boards', 7, { selectedResult });
  assert.equal(next.match(/class="selectable-result"/g)?.length, 2);
  const admin = renderDirector(e);
  assert.match(admin, /participant-picker-trigger/);
  assert.match(admin, /開室牌 7 登分/);
  assert.match(admin, /閉室牌 12 登分/);
  assert.doesNotMatch(admin, /開室牌 1 登分/);
  e = collect(e);
  assert.match(renderDirector(e), /開室牌 7 更正/);
  assert.doesNotMatch(render(e, 'boards', 7), /deal-explorer|分享本牌|1NT|更正/);
});

test('Jungle match score opens a read-only table and each room selects its own traveller result', async (t) => {
  const event = complete(command(draw(8), { type: 'next' }));
  const tag = publicTag(event.revision);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/session') return Response.json({ admin: false, director: false, storage: 'local' });
    if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: event.status }] });
    if (url.includes('/progress?'))
      return Response.json({ ...eventProgress(event), snapshotTag: `"${tag}"` });
    assert.ok(url.endsWith('/standings/' + tag));
    return Response.json(audienceEvent(event), { headers: { 'X-Valet-Public-Version': publicVersion } });
  });
  await withRenderedView(async ({ render }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    const tabs = document.querySelectorAll<HTMLButtonElement>('.mobile-tabs button');
    assert.deepEqual(Array.from(tabs, (b) => b.textContent), ['圈次與對戰', '逐副', '探員', '間諜']);
    assert.match(document.querySelector('#movement-information')!.textContent!, /「圈次與對戰」/);
    assert.equal(document.querySelector('#award-information')!.textContent, '給獎資訊探員前 10% 與最強間諜給小禮品');
    const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
    const heading = document.querySelector('.jungle-match-heading');
    assert.ok(heading);
    const before = location.search;
    await click('.jungle-match-heading');
    const dialog = document.querySelector('dialog[open]')!;
    assert.match(dialog.querySelector('.team-home')!.textContent!, /30 · #1/);
    assert.match(dialog.querySelector('.team-away')!.textContent!, /0 · #2/);
    assert.deepEqual(Array.from(dialog.querySelectorAll('thead th'), (th) => th.textContent),
      ['牌', '開室', '閉室', 'BAM']);
    assert.equal(dialog.querySelectorAll('.jungle-lineup').length, 2);
    assert.equal(dialog.querySelector('tbody button'), null);
    assert.doesNotMatch(dialog.textContent!, /淨差|發牌|身價/);
    const first = dialog.querySelector('tbody tr')!;
    assert.equal(first.querySelector('td')!.textContent, '1');
    assert.match(first.textContent!, /1NT 北 = \/ .*♥.*T.*1NT 北 −1 \/ .*♣.*7/);
    await click('dialog tbody tr td');
    assert.equal(document.querySelectorAll('dialog').length, 1);
    assert.equal(dialog.querySelectorAll('tbody tr').length, 6);
    assert.deepEqual(Array.from(dialog.querySelectorAll('tbody tr:first-child .team-raw-score'), (cell) => cell.textContent),
      ['+90', '−50']);
    assert.match(dialog.querySelector('tfoot')!.textContent!, /BAM 合計30/);
    assert.equal(dialog.querySelector('select, .round-picker, .participant-picker-trigger, .contract-link'), null);
    await click('dialog [aria-label="關閉"]');
    assert.equal(document.querySelector('dialog'), null);
    assert.equal(document.querySelector('.jungle-match-heading'), heading);
    assert.equal(location.search, before);
    for (const [room, side] of [['閉室', '東西'], ['開室', '南北']]) {
      await click(`.jungle-room[aria-label="${room}"]`);
      const params = new URLSearchParams(location.search);
      assert.equal(params.get('view'), 'boards');
      assert.equal(params.get('board'), '1');
      const selected = document.querySelector('.board-results td[aria-pressed="true"]');
      assert.ok(selected?.getAttribute('aria-label')?.includes(side + '合約'));
      await act(async () => tabs[0].click());
    }
  });
});

test('public SSR separates matches, boards and voting progress until reveal', () => {
  let e = collect(command(draw(8), { type: 'next' }));
  const partial = structuredClone(e);
  for (const a of partial.assignments) {
    const skip = a.room === 'open' ? [4, 5] : [3, 5];
    for (const n of skip) delete partial.results[resultKey(a.id, n)];
  }
  // Only boards 1, 2 and 6 have results in both rooms.
  assert.match(render(partial, 'rounds'), /已比對 3 \/ 6 副/);
  const rounds = render(e, 'rounds');
  assert.match(rounds, /未公開/);
  assert.match(rounds, /class="round-picker round-picker-flat"/);
  assert.match(rounds, /第 1 桌/);
  assert.doesNotMatch(rounds, /<thead>|累計|關閉|jungle-spy|winner/);
  assert.match(rounds, /已比對 6 \/ 6 副/);
  assert.doesNotMatch(rounds, /已確認|jungle-home|jungle-away/);
  const pairs = [...rounds.matchAll(/class="jungle-pair"[^>]*>([^<]+)</g)].map((m) => m[1]);
  const { tables } = publicSnapshot(e).jungleCup!;
  const open = tables[e.assignments.find((a) => a.room === 'open')!.id];
  const closed = tables[e.assignments.find((a) => a.room === 'closed')!.id];
  assert.deepEqual(
    pairs,
    [open.ns, open.ew, closed.ew, closed.ns].map((s) => s.replace('/', ' / ')),
  );
  for (const p of e.jungle!.players) assert.ok(rounds.includes(p.name));
  assert.doesNotMatch(rounds, /隊伍總排名|BAM|淨差|1NT|[+]90|累計 \d/);
  const hidden = render(e, 'boards');
  assert.match(hidden, /開閉兩室逐副比較/);
  assert.match(hidden, /<th>對戰<\/th><th>南北合約<\/th><th>東西合約<\/th><th>BAM<\/th>/);
  assert.match(hidden, /逐副合約與成績可在下方的單副成績表查詢。/);
  assert.doesNotMatch(hidden, /本圈結算後公開成績/);
  assert.equal(hidden.match(/<option /g)?.length, 18);
  assert.doesNotMatch(hidden, /裁判私下檢視|1NT|[+]90|BAM 合計|team-player-results|decimal-score/);
  e = command(e, { type: 'finish' });
  assert.doesNotMatch(render(e, 'rounds'), / · #/);
  assert.match(render(e, 'rounds'), /class="winner">30</);
  const split = structuredClone(e);
  split.assignments[1].table = 2;
  split.assignments.reverse();
  assert.match(render(split, 'rounds'), /開室第 1 桌.*閉室第 2 桌/);
  assert.match(render(e, 'rounds'), /已確認/);
  assert.doesNotMatch(render(e, 'rounds'), /淨差|1NT|已比對/);
  const shown = render(e, 'boards');
  assert.match(shown, /1NT/);
  assert.match(shown, /北 −1/);
  assert.match(shown, /選取第 1 桌南北合約/);
  assert.match(shown, /class="decimal-score">5</);
  assert.doesNotMatch(shown, /BAM 合計|更正|本圈結算後公開成績/);
  for (const p of e.jungle!.players) assert.ok(!shown.includes(p.name));
  for (let i = 2; i <= 3; i++) e = complete(command(e, { type: 'next' }));
  e = command(e, { type: 'open' });
  e = command(e, { type: 'proxy', playerId: 'p1', target: 'p2' });
  for (const tab of ['boards', 'rounds', 'players', 'spies'] as const) {
    const html = render(e, tab);
    assert.doesNotMatch(html, /private\d|間諜|指認|→|明手|北南|<details|<summary/);
    if (tab !== 'boards') assert.doesNotMatch(html, /\b(NS|EW)\b/);
  }
  assert.match(render(e, 'players'), /已投票 1 \/ 8 人/);
  assert.equal(render(e, 'players'), render(e, 'spies'));
  assert.doesNotMatch(render(e, 'rounds'), /jungle-spy/);
  e = command(e, { type: 'reveal', forceReveal: true });
  const revealed = render(e, 'rounds');
  for (const p of e.jungle!.players) {
    assert.equal(
      revealed.includes(`<span class="jungle-spy">${p.name}</span>`),
      p.id === e.jungle!.spies[p.team],
    );
  }
  for (const tab of ['players', 'spies'] as const) {
    const final = render(e, tab);
    assert.match(final, /<th>名次<\/th><th>姓名<\/th><th>得分<\/th>/);
    assert.equal(final.match(/aria-haspopup="dialog"/g)?.length, tab === 'players' ? 6 : 2);
    assert.doesNotMatch(final, /private\d|各隊身分與投票揭曉|→|倍率|對手 BAM|<dialog|搜尋|aria-pressed/);
  }
});

test('a previous round credential remains valid but cannot alter a previous table or board', () => {
  const first = command(draw(8, jungleSettings.parse({ totalRounds: 2, boardsPerRound: 1 })), {
    type: 'next',
  });
  const table = first.assignments[0];
  const player = first.jungle!.players.find((p) => p.name === table.playerNames!.N)!;
  const tokenHash = first.jungle!.hashes[player.id];
  const second = command(complete(first), { type: 'next' });
  assert.equal(jungleCard(second, tokenHash).round, 2);
  const secondNorth = second.jungle!.players.find((p) => p.name === second.assignments[2].playerNames!.N)!;
  for (const [assignmentId, hash] of [
    [table.id, tokenHash],
    [second.assignments[2].id, second.jungle!.hashes[secondNorth.id]],
  ]) {
    assert.throws(
      () =>
        applyMutation(storedWithProjection(second, []), {
          action: 'jungle-player',
          tokenHash: hash,
          requestId: randomUUID(),
          revision: second.revision,
          reason: '測試',
          input: {
            type: 'score',
            result: {
              assignmentId,
              board: table.boards[0],
              level: 0,
              strain: 'NT',
              declarer: 'N',
              doubled: 1,
              tricks: 0,
              lead: '',
            },
          },
        }),
      /本圈本桌南北/,
    );
  }
  assert.equal(Object.keys(second.results).length, 2);
});
