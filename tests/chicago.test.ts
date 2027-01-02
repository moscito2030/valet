import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chicagoBase,
  chicagoJackpotSide,
  chicagoPot,
  chicagoRound,
  chicagoScore,
  chicagoStandings,
} from '../lib/chicago';
import { chicagoMovementCsv, directorResultsCsv, directorStageData } from '../lib/director-exports';
import { parseCsv } from '../lib/imports';
import { chicagoHistory, chicagoSettlements } from '../lib/chicago-history';
import { chicagoSchema } from '../lib/chicago-schema';
import { audienceEvent, clubView } from '../lib/club-view';
import { createFinishedEventCache } from '../lib/finished-event-cache';
import { applyMutation, createEvent } from '../lib/events';
import { chicagoPairing } from '../lib/mutations/chicago';
import { hcpProblem } from '../lib/recorded-hcp';
import { standardBoardMetadata } from '../lib/domain/board-factory';
import { contractScore, project, storedWithProjection } from '../lib/scoring';
import {
  createSchema,
  resultKey,
  resultSchema,
  type BridgeEvent,
  type Mutation,
  type ResultInput,
} from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';

const config = chicagoSchema.parse({});
const input = {
  name: '手洗測試',
  kind: 'pairs',
  gameMode: 'chicago',
  names: ['甲', '乙', '丙', '丁'],
  date: '2026-12-01',
  venue: '',
} as const;
function stage(options = {}) {
  return createEvent({ ...input, names: [...input.names], chicago: options });
}
function change(event: BridgeEvent, payload: Record<string, unknown>) {
  return applyMutation(storedWithProjection(event, []), {
    requestId: randomUUID(),
    reason: '單元測試',
    revision: event.revision,
    ...payload,
  } as Mutation).event;
}
const next = { action: 'chicago-next' };
const hearts: ResultInput = {
  assignmentId: 'r1t1',
  board: 2,
  level: 4,
  strain: 'H',
  declarer: 'N',
  tricks: 10,
  doubled: 1,
  lead: '',
  hcp: { N: 13, E: 9, S: 11, W: 7 },
};

test('Chicago exports table board numbers, a bye, Pass HCP, paid deltas and no club credentials', () => {
  const names = ['甲', '乙', '丙', '丁', '=測試'];
  let event = change(createEvent({ ...input, names, chicago: { boardsPerRound: 2 } }), next);
  event = change(event, {
    action: 'results',
    results: [{ ...hearts, level: 0, board: 1, tricks: 0 }, { ...hearts, assignmentId: 'r1t2', board: 4 }],
  });
  event.club!.tokens.p1 = 'private';
  event.club!.seats = [{ number: 1, participantId: 'p1', issueVersion: 9, nameVersion: 1 }];
  const key = resultKey('r1t1', 1);
  event.results[key].recorderName = '測試記錄人';
  const before = structuredClone(event);
  const csv = directorResultsCsv(event);
  assert.doesNotMatch(csv, /recorderName|測試記錄人/);
  const rows = parseCsv(csv);
  assert.deepEqual(rows.map(r => [r.round, r.table, r.board, r.status, r.contract]), [
    ['1', '1', '1', 'played', 'Pass'], ['1', '1', '2', 'missing', ''],
    ['1', '2', '1', 'missing', ''], ['1', '2', '2', 'played', '4H'],
  ]);
  const { hcpN, hcpE, hcpS, hcpW, nsDelta, ewDelta } = rows[0];
  assert.deepEqual([hcpN, hcpE, hcpS, hcpW, nsDelta, ewDelta], ['13', '9', '11', '7', '-1000', '1000']);
  const movement = parseCsv(chicagoMovementCsv(event));
  assert.deepEqual(movement.map(r => [r.table, r.base, r.boards, r.byeName]), [
    ['1', '250', '1;2', ''], ['2', '250', '1;2', ''], ['', '', '', '=測試'],
  ]);
  const json = directorStageData(event);
  assert.equal(json.jackpot?.pot, 1000);
  assert.equal('recorderName' in json.results[key], false);
  assert.doesNotMatch(JSON.stringify(json), /private|tokens|seats|issueVersion|audit|confirmations|測試記錄人/);
  assert.deepEqual(event, before);
});

test('Chicago defaults, strict settings, limits and club-only commands', () => {
  assert.deepEqual(config, {
    initialBankroll: 10000,
    baseDivisor: 80,
    minBet: 50,
    maxUnitsPerBoard: 15,
    totalRounds: 6,
    boardsPerRound: 4,
    liveStandings: false,
  });
  const event = stage();
  assert.equal(event.chicago!.baseDivisor, 80);
  assert.equal(event.chicago!.maxUnitsPerBoard, 15);
  assert.deepEqual(
    [event.rounds, event.boardsPerRound, event.club?.mode, event.club?.enabled],
    [6, 4, 'pair', true],
  );
  for (const invalid of [
    { initialBankroll: -1 },
    { initialBankroll: 1.1 },
    { initialBankroll: 1e9 },
    { minBet: 0 },
    { minBet: 2.5 },
    { maxUnitsPerBoard: 0 },
    { maxUnitsPerBoard: 1.5 },
    { maxUnitsPerBoard: 45 },
    { baseDivisor: 0 },
    { baseDivisor: -2 },
    { unknownSetting: 50 },
    { liveStandings: 'false' },
    { totalRounds: 0 },
    { totalRounds: 65 },
    { boardsPerRound: 0 },
    { boardsPerRound: 33 },
    { totalRounds: 64, boardsPerRound: 17 },
  ])
    assert.equal(chicagoSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
  assert.equal(chicagoSchema.safeParse({ baseDivisor: 20.5 }).success, true);
  for (const invalid of [
    { kind: 'teams' },
    { rankingMode: 'double' },
    { pairMethod: 'mp' },
    { gameMode: 'bridge', chicago: {} },
    { rounds: 1, boardsPerRound: 4 },
  ])
    assert.equal(createSchema.safeParse({ ...input, ...invalid }).success, false);
  for (const action of ['chicago-config', 'chicago-next'] as const) {
    assert.ok(!canMutate('admin', { action } as Mutation));
    assert.ok(canMutate('director', { action } as Mutation));
  }
  for (const action of [
    'movement-plan',
    'round-control',
    'pbn',
    'adjusted-score',
    'results-import',
    'board-publication',
  ])
    assert.throws(() => change(event, { action }), /芝加哥/);
  assert.throws(() => change(event, { action: 'club-config', enabled: false }), /芝加哥/);
  assert.throws(
    () => change(createEvent({ ...input, names: [...input.names], gameMode: 'bridge' }), next),
    /芝加哥/,
  );
});

test('Chicago stakes count only positive balances and round up to the next bet multiple', () => {
  for (const [a, b, expected] of [
    [-1, -2, 0],
    [-1, 0, 0],
    [-100, 20, 50],
    [-5000, 25000, 350],
    [0, 0, 0],
    [0, 1, 50],
    [0, 8000, 100],
    [1, 3999, 50],
    [1, 4000, 100],
    [10000, 10000, 250],
    [10001, 10000, 300],
  ]) {
    assert.equal(chicagoBase(a, b, config), expected);
    assert.equal(chicagoBase(b, a, config), expected);
  }
  assert.equal(chicagoBase(10001, -500, { baseDivisor: 40, minBet: 10 }), 260);
});

test('芝加哥配對後鎖定底注規則與單副單位上限', () => {
  const rules = chicagoSchema.parse({ maxUnitsPerBoard: 44 });
  const paired = change(change(stage(), { action: 'chicago-config', chicago: rules }), next);
  assert.equal(paired.chicago!.maxUnitsPerBoard, 44);
  for (const override of [{ maxUnitsPerBoard: 1 }, { baseDivisor: 40 }])
    assert.throws(
      () => change(paired, { action: 'chicago-config', chicago: { ...rules, ...override } }),
      /已產生對戰/,
    );
});

test('Finished Chicago stages replay the saved stakes even when one pair opened below zero', () => {
  const event = createEvent({
    ...input,
    names: ['甲', '乙'],
    chicago: { totalRounds: 2, boardsPerRound: 2, baseDivisor: 40 },
  });
  event.status = 'finished';
  event.currentRound = 2;
  event.club!.finalized = [1, 2];
  const table = { table: 1, room: 'pairs' as const, ns: 'p1', ew: 'p2' };
  event.assignments = [
    { ...table, id: 'r1t1', matchId: 'r1t1', round: 1, boards: [1, 2], base: 500 },
    { ...table, id: 'r2t1', matchId: 'r2t1', round: 2, boards: [3, 4], base: 50 },
  ];
  for (const { id, round, boards } of event.assignments) {
    for (const board of boards) {
      event.results[resultKey(id, board)] = {
        ...hearts,
        assignmentId: id,
        board,
        level: 0,
        tricks: 0,
        nsScore: 0,
        updatedAt: event.updatedAt,
        hcp: round === 1 ? { N: 2, E: 17, S: 3, W: 18 } : { N: 12, E: 8, S: 12, W: 8 },
      };
    }
  }
  // Round two opened at 24,500 and −5,500. Re-pairing would give a different stake.
  for (const [base, delta] of [
    [50, -400],
    [0, 0],
    [37, -296],
  ]) {
    event.assignments[1].base = base;
    const snapshot = audienceEvent(event);
    const tables = snapshot.chicagoTables!;
    assert.deepEqual(
      tables.map((t) => t.base),
      [500, base],
    );
    const rows = snapshot.projection.standings;
    assert.deepEqual(
      rows.map((r) => r.score),
      [24500 + delta - base, -5500 - delta - base],
    );
    assert.deepEqual(rows[0].roundDeltas, { 1: 14500, 2: delta - base });
    assert.deepEqual(project(event, true).standings, rows);
    assert.deepEqual(clubView(event, 'p1').standings, rows);
    assert.equal(chicagoSettlements(tables, snapshot.chicago!).get(tables[1])!.nsDelta, delta);
  }
});

test('Chicago uses signed IMP against zero, including Pass, and pays symmetrically', () => {
  const nsScore = contractScore(hearts, 'NS');
  assert.equal(nsScore, 620);
  assert.deepEqual(chicagoScore({ ...hearts, nsScore }, 40), {
    nsImp: 12,
    nsHcpAdvantage: 4,
    nsUnits: 8,
    nsDelta: 320,
    ewDelta: -320,
  });
  const ew = { ...hearts, declarer: 'E' as const, hcp: { N: 9, E: 13, S: 7, W: 11 } };
  assert.deepEqual(chicagoScore({ ...ew, nsScore: contractScore(ew, 'EW') }, 40), {
    nsImp: -12,
    nsHcpAdvantage: -4,
    nsUnits: -8,
    nsDelta: -320,
    ewDelta: 320,
  });
  const pass = { ...hearts, level: 0, tricks: 0, hcp: { N: 12, E: 9, S: 11, W: 8 } };
  assert.equal(contractScore(pass, 'All'), 0);
  assert.deepEqual(chicagoScore({ ...pass, nsScore: 0 }, 40), {
    nsImp: 0,
    nsHcpAdvantage: 3,
    nsUnits: -3,
    nsDelta: -120,
    ewDelta: 120,
  });
  assert.equal(chicagoScore({ ...pass, nsScore: 0 }, 0).nsDelta, 0);
});

test('IMP minus HCP is capped in both directions before applying the stake', () => {
  for (const sign of [1, -1]) {
    const N = sign > 0 ? 0 : 20;
    const result = { nsScore: sign * 620, hcp: { N, S: N, E: 20 - N, W: 20 - N } };
    const score = chicagoScore(result, 500);
    assert.equal(score.nsImp, sign * 12);
    assert.equal(score.nsHcpAdvantage, -sign * 20);
    assert.equal(score.nsUnits, sign * 15);
    assert.equal(score.nsDelta, sign * 7500);
    assert.equal(score.ewDelta, -sign * 7500);
    const custom = chicagoScore(result, 500, { ...config, maxUnitsPerBoard: 7 });
    assert.equal(custom.nsDelta, sign * 3500);
  }
});

test('Out-of-order entry and earlier corrections replay later rounds without changing fixed stakes', () => {
  let event = change(stage({ totalRounds: 3, boardsPerRound: 5 }), {
    action: 'participants-setup',
    names: ['甲', '乙'],
  });
  const won = (board: number) => ({
    ...hearts,
    board,
    level: 0,
    tricks: 0,
    hcp: { N: 0, S: 0, E: 20, W: 20 },
  });
  const scores = () => project(event).standings.map((row) => row.score);
  event = change(event, next);
  event = change(event, { action: 'results', results: [4, 2, 1, 5, 3].map(won) });
  assert.deepEqual(scores(), [9750, 9750]);
  event = change(event, { action: 'club-finalize', force: true, round: 1 });
  assert.deepEqual(scores(), [28500, -9000]);
  event = change(event, next);
  const second = event.assignments[1];
  assert.equal(second.base, 400);
  event = change(event, { action: 'results', results: [{ ...won(6), assignmentId: second.id }] });
  event = change(event, { action: 'club-finalize', force: true, round: 2 });
  assert.deepEqual(scores(), [34100, -15400]);
  assert.deepEqual(project(event).standings[0].roundDeltas, { 1: 18500, 2: 5600 });
  const reverse = { ...won(2), hcp: { N: 20, S: 20, E: 0, W: 0 } };
  event = change(event, { action: 'results', results: [reverse] });
  assert.deepEqual(scores(), [26600, -7900]);
  assert.deepEqual(project(event).standings[0].roundDeltas, { 1: 11000, 2: 5600 });
  assert.equal(event.assignments[1].base, 400);
  event = change(event, { action: 'results', results: [won(2)] });
  assert.deepEqual(scores(), [34100, -15400]);
});

test('Chicago marks only the corrected Pass after an HCP-only change until reconfirmed', () => {
  let event = change(stage({ boardsPerRound: 2 }), next);
  const [other, table] = event.assignments;
  const pass = { ...hearts, assignmentId: table.id, board: table.boards[0], level: 0, tricks: 0 };
  const second = { ...hearts, assignmentId: table.id, board: table.boards[1] };
  event = change(event, { action: 'results', results: [pass, second] });
  event = change(event, { action: 'club-complete-table', round: 1, assignmentId: table.id });
  event = change(event, {
    action: 'results',
    results: [{ ...pass, hcp: { N: 10, E: 9, S: 14, W: 7 } }],
  });
  const corrected = (id: string) =>
    clubView(event, id)
      .boards.filter((b) => b.corrected)
      .map((b) => b.displayNumber);
  assert.deepEqual(corrected(table.ew), [1]);
  assert.deepEqual(corrected(table.ns), [1]);
  assert.deepEqual(corrected(other.ew), []);
  event = change(event, { action: 'club-complete-table', round: 1, assignmentId: table.id });
  assert.deepEqual(corrected(table.ew), []);
  event = change(event, { action: 'club-finalize', force: true, round: 1 });
  event = change(event, { action: 'results', results: [{ ...second, tricks: 11 }] });
  assert.deepEqual(corrected(table.ew), []);
});

test('Chicago requires four integral point counts even at zero and on Pass', () => {
  const event = change(stage(), next);
  for (const hcp of [
    undefined,
    {},
    { N: 20, S: 20 },
    { N: 1, E: 1, S: 2, W: 3 },
    { N: -1, E: 41, S: 0, W: 0 },
    { N: 1.5, E: 1.5, S: 20, W: 17 },
    { N: 10, E: 12, S: 10, W: 10 },
  ]) {
    assert.ok(hcpProblem(hcp));
    assert.throws(() => chicagoScore({ nsScore: 0, hcp }, 40), /大牌點/);
    assert.throws(
      () => change(event, { action: 'results', results: [{ ...hearts, hcp }] }),
      /大牌點/,
    );
  }
  assert.match(hcpProblem({ N: 12, E: 12, S: 10, W: 7 })!, /41 點.*超出 1/);
  assert.match(hcpProblem({ N: 12, E: 10, S: 10, W: 7 })!, /39 點.*還差 1/);
  const extreme = resultSchema.parse({ ...hearts, hcp: { N: 40, E: 0, S: 0, W: 0 } });
  assert.ok(change(event, { action: 'results', results: [extreme] }));
});

test('Chicago Swiss minimizes repeat count globally, allows repeats below zero, and assigns fair byes', () => {
  const rows = [80, 60, 30, 0, -10, -12].map((score, i) => ({ id: String(i), score }));
  const history = [
    ['0', '1'],
    ['2', '3'],
    ['4', '5'],
  ].map(([ns, ew]) => ({ ns, ew, round: 1 }));
  assert.deepEqual(chicagoPairing(rows, []).pairs, [
    ['0', '1'],
    ['2', '3'],
    ['4', '5'],
  ]);
  assert.deepEqual(chicagoPairing(rows.reverse(), history).pairs, [
    ['0', '2'],
    ['1', '3'],
    ['4', '5'],
  ]);
  const four = rows.slice(2);
  // Three participants form a complete triangle of past meetings. Exactly one repeat is unavoidable.
  const triangle = [
    ['0', '1'],
    ['0', '2'],
    ['1', '2'],
  ].map(([ns, ew]) => ({ ns, ew, round: 1 }));
  assert.deepEqual(chicagoPairing(four, triangle).pairs, [
    ['0', '1'],
    ['2', '3'],
  ]);
  const odd = rows.slice(1);
  assert.equal(chicagoPairing(odd, []).bye, '4');
  assert.equal(chicagoPairing(odd, history.slice(0, 2)).bye, '3');
  const three = rows.slice(3);
  assert.equal(chicagoPairing(three, triangle).bye, '2');
});

test('Chicago uses one independent internal board per table and cycles local metadata every 16', () => {
  let event = change(stage({ boardsPerRound: 17, totalRounds: 2 }), next);
  assert.throws(() => change(event, next), /未結算/);
  const [a, b] = event.assignments;
  assert.equal(a.base, 250);
  assert.ok(!a.boards.some((n) => b.boards.includes(n)));
  assert.throws(
    () => change(event, { action: 'results', results: [{ ...hearts, assignmentId: b.id }] }),
    /桌次/,
  );
  event = change(event, { action: 'results', results: [hearts] });
  event = change(event, { action: 'club-finalize', round: 1, force: true });
  assert.equal(project(event).standings[0].score, 11750);
  event = change(event, next);
  assert.equal(new Set(event.assignments.flatMap((a) => a.boards)).size, 68);
  for (const board of event.boards) {
    const n = ((board.number - 1) % 17) + 1;
    assert.equal(board.displayNumber, n);
    assert.deepEqual([board.dealer, board.vulnerability], Object.values(standardBoardMetadata(n)));
    assert.equal(board.deal.N.length, 0);
  }
  assert.deepEqual(
    event.assignments.map((a) => a.base),
    [250, 250, 300, 250],
  );
  event = change(event, { action: 'results', results: [{ ...hearts, tricks: 8 }] });
  assert.deepEqual(
    event.assignments.map((a) => a.base),
    [250, 250, 300, 250],
  );
});

test('Chicago keeps correction and bye totals stable across settlements and permits a two-pair rematch', () => {
  let event = change(
    stage({ boardsPerRound: 1, totalRounds: 3, baseDivisor: 40, maxUnitsPerBoard: 44 }),
    {
      action: 'participants-setup',
      names: ['甲', '乙'],
    },
  );
  event = change(event, next);
  event = change(event, { action: 'club-finalize', round: 1, force: true });
  const scored = { ...hearts, board: 1, hcp: { N: 0, E: 20, S: 0, W: 20 } };
  assert.throws(
    () => change(event, { action: 'results', results: [{ ...scored, hcp: { N: 10 } }] }),
    /大牌點/,
  );
  event = change(event, { action: 'results', results: [scored] });
  assert.equal(project(event).standings[1].score, -5000);
  event = change(event, next);
  assert.equal(event.assignments[1].base, 600);
  assert.equal(event.assignments[1].ns, 'p1');
  assert.equal(event.assignments[1].ew, 'p2');
  const pass = { ...scored, level: 0, tricks: 0, hcp: { N: 10, E: 10, S: 10, W: 10 } };
  event = change(event, { action: 'results', results: [pass] });
  assert.equal(event.assignments[1].base, 600);
  assert.deepEqual(
    project(event).standings.map((row) => row.score),
    [8900, 8900],
  );
});

test('Chicago applies custom settings before pairing, separately from mini and ordinary bridge', () => {
  const rules = { ...config, initialBankroll: 800, minBet: 10, totalRounds: 3, boardsPerRound: 2 };
  const event = change(change(stage(), { action: 'chicago-config', chicago: rules }), next);
  assert.deepEqual([event.rounds, event.boardsPerRound, event.assignments[0].base], [3, 2, 20]);
  for (const gameMode of ['minibridge', 'bridge'] as const) {
    const other = createEvent({
      ...input,
      gameMode,
      names: [...input.names],
      rounds: 1,
      boardsPerRound: 2,
    });
    const r = {
      ...hearts,
      assignmentId: other.assignments[0].id,
      hcp: { N: 40, E: 0, S: 0, W: 0 },
    };
    assert.throws(() => change(other, { action: 'results', results: [r] }), /大牌點/);
    assert.ok(change(other, { action: 'results', results: [{ ...r, hcp: undefined }] }));
  }
});

test('芝加哥定案後捨棄舊版瀏覽器快取', () => {
  const event = audienceEvent({ ...stage(), status: 'finished' });
  let data = '[]';
  const cache = createFinishedEventCache(() => ({
    getItem: () => data,
    setItem: (_, value) => {
      data = value;
    },
  }));
  for (const chicagoVersion of [undefined, 'c3']) {
    data = JSON.stringify([{ event, version: 'catalog', chicagoVersion }]);
    assert.equal(cache.read(event.id, 'catalog'), null);
  }
  cache.write(event, 'catalog');
  assert.deepEqual(cache.read(event.id, 'catalog')?.chicago, event.chicago);
});

const slam = { ...hearts, level: 6, tricks: 12, board: 1 };

test('單副彩池資格只看合約階數、實得墩數與莊家方位', () => {
  for (const doubled of [1, 2, 4] as const) {
    const small = { ...slam, doubled };
    const grand = { ...small, level: 7, tricks: 13, declarer: 'W' as const };
    assert.equal(chicagoJackpotSide(small), 'NS');
    assert.equal(chicagoJackpotSide(grand), 'EW');
    assert.equal(chicagoJackpotSide({ ...small, declarer: 'E', tricks: 13 }), 'EW');
    assert.equal(chicagoJackpotSide({ ...grand, declarer: 'S' }), 'NS');
    assert.equal(chicagoJackpotSide({ ...small, tricks: 11 }), null);
    assert.equal(chicagoJackpotSide({ ...grand, tricks: 12 }), null);
    assert.equal(chicagoJackpotSide({ ...small, level: 5, tricks: 13 }), null);
  }
  assert.equal(chicagoJackpotSide({ ...hearts, level: 0, tricks: 0 }), null);
  assert.equal(chicagoJackpotSide('cancelled'), null);
  assert.equal(chicagoJackpotSide(null), null);
});

function conserved(event: BridgeEvent, pot: number, forfeited = 0) {
  const card = clubView(event, 'p1');
  assert.equal(card.pot, pot);
  assert.equal(card.forfeited, forfeited);
  const initial = event.chicago!.initialBankroll * event.participants.length;
  const snapshot = audienceEvent(event);
  const tables = snapshot.chicagoTables!;
  const settlements = chicagoSettlements(tables, event.chicago!);
  for (const rows of [
    snapshot.projection.standings,
    project(event, true).standings,
    card.standings!,
  ]) {
    assert.equal(rows.reduce((sum, row) => sum + row.score!, 0) + pot + forfeited, initial);
  }
  for (const row of card.standings!) {
    const history = chicagoHistory(
      tables,
      row.id,
      event.chicago!.initialBankroll,
      event.currentRound!,
      settlements,
    );
    assert.equal(history.at(-1)!.close, row.score);
  }
  return card;
}

const finishRound = (event: BridgeEvent) =>
  change(event, { action: 'club-finalize', force: true, round: event.currentRound });

test('各桌雙方開圈繳款一次，未分的彩池帶入下一圈，整圈結算才給唯一得主', () => {
  let event = change(stage({ totalRounds: 2, boardsPerRound: 1, liveStandings: true }), next);
  const first = conserved(event, 1000);
  assert.deepEqual(
    first.standings!.map((row) => row.score),
    Array(4).fill(9750),
  );
  event = finishRound(event);
  conserved(event, 1000);
  event = change(event, next);
  const second = conserved(event, 2000);
  assert.deepEqual(
    second.standings!.map((row) => row.score),
    Array(4).fill(9500),
  );
  const table = event.assignments[2];
  const result = { ...slam, assignmentId: table.id, board: table.boards[0], declarer: 'W' };
  event = change(event, { action: 'results', results: [result] });
  assert.deepEqual(conserved(event, 2000).jackpots, {});
  assert.deepEqual(chicagoStandings(event, event.chicago!, true).payouts, {});
  event = finishRound(event);
  assert.deepEqual(conserved(event, 0).jackpots, { [table.ew]: 2000 });
  const stakes = event.assignments.map((a) => a.base);
  event = change(event, { action: 'results', results: [slam] });
  assert.deepEqual(conserved(event, 0).jackpots, { [table.ew]: 1000 });
  assert.deepEqual(chicagoStandings(event, event.chicago!).payouts[1], { p1: 1000 });
  event = change(event, { action: 'results', results: [{ ...slam, tricks: 11 }] });
  assert.deepEqual(conserved(event, 0).jackpots, { [table.ew]: 2000 });
  assert.deepEqual(
    event.assignments.map((a) => a.base),
    stakes,
  );
});

test('滿貫按副均分，同對兩份，零頭按桌號及桌內牌號分，與登分和讀取順序無關', () => {
  let event = change(stage({ boardsPerRound: 2 }), next);
  const other = { ...slam, assignmentId: 'r1t2', board: 3, declarer: 'E' };
  event = change(event, { action: 'results', results: [other, { ...slam, board: 2 }, slam] });
  event = finishRound(event);
  assert.deepEqual(conserved(event, 0).jackpots, { p1: 667, p4: 333 });
  event = change(event, { action: 'results', results: [{ ...slam, declarer: 'E' }] });
  const card = conserved(event, 0);
  assert.deepEqual(card.jackpots, { p2: 334, p1: 333, p4: 333 });
  assert.deepEqual(chicagoPot([...card.chicagoTables!].reverse()).payouts[1], card.jackpots);
  event = change(event, { action: 'results', results: [{ ...other, tricks: 11 }] });
  assert.deepEqual(conserved(event, 0).jackpots, { p2: 500, p1: 500 });
});

test('末圈無人做成滿貫，累計彩池充公，不退還，覆核更正仍能重算', () => {
  let event = change(stage({ totalRounds: 2, boardsPerRound: 1 }), next);
  event = change(finishRound(event), next);
  conserved(event, 2000);
  event = finishRound(event);
  const card = conserved(event, 0, 2000);
  assert.deepEqual(card.jackpots, {});
  assert.deepEqual(
    card.standings!.map((row) => row.score),
    Array(4).fill(9500),
  );
  event = change(event, { action: 'results', results: [slam] });
  conserved(event, 0, 1000);
});

test('資產可低於 −7,500，負資產照繳，雙方非正資產的桌次繳 0', () => {
  let event = change(stage({ boardsPerRound: 5 }), next);
  const results = event.assignments.flatMap((a) =>
    a.boards.map((board) => ({
      ...hearts,
      assignmentId: a.id,
      board,
      level: 0,
      tricks: 0,
      hcp: { N: 0, S: 0, W: 20, E: 20 },
    })),
  );
  event = finishRound(change(event, { action: 'results', results }));
  assert.deepEqual(
    conserved(event, 1000).standings!.map((r) => r.score),
    [28500, 28500, -9000, -9000],
  );
  event = change(event, next);
  assert.deepEqual(
    event.assignments.slice(2).map((a) => a.base),
    [750, 0],
  );
  assert.deepEqual(
    conserved(event, 2500).standings!.map((r) => r.score),
    [27750, 27750, -9000, -9000],
  );
  const zero = event.assignments[3];
  event = finishRound(
    change(event, {
      action: 'results',
      results: [{ ...slam, assignmentId: zero.id, board: zero.boards[0] }],
    }),
  );
  assert.deepEqual(conserved(event, 0).jackpots, { [zero.ns]: 2500 });

  let two = change(stage({ boardsPerRound: 5 }), {
    action: 'participants-setup',
    names: ['甲', '乙'],
  });
  two = change(two, next);
  two = change(two, { action: 'results', results: results.slice(0, 5) });
  two = change(finishRound(two), next);
  assert.equal(two.assignments[1].base, 400);
  assert.equal(conserved(two, 1300).standings![1].score, -9400);
});
