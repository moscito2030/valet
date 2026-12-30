import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chicagoBase, chicagoRound, chicagoScore } from '../lib/chicago';
import { chicagoSettlements } from '../lib/chicago-history';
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

test('Chicago defaults, strict settings, limits and club-only commands', () => {
  assert.deepEqual(config, {
    initialBankroll: 10000,
    baseDivisor: 80,
    minBet: 50,
    maxUnitsPerBoard: 15,
    debtFloor: -7500,
    totalRounds: 6,
    boardsPerRound: 4,
    liveStandings: false,
  });
  const event = stage();
  assert.equal(event.chicago!.baseDivisor, 80);
  assert.equal(event.chicago!.maxUnitsPerBoard, 15);
  assert.equal(event.chicago!.debtFloor, -7500);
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
    { debtFloor: 1 },
    { debtFloor: -2.5 },
    { debtFloor: -100000001 },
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

test('Chicago locks caps and floors at pairing, including the first pairing of an older draft', () => {
  const rules = chicagoSchema.parse({ maxUnitsPerBoard: 44, debtFloor: 0 });
  const stageWithLimits = change(stage(), { action: 'chicago-config', chicago: rules });
  const paired = change(stageWithLimits, next);
  assert.equal(paired.chicago!.maxUnitsPerBoard, 44);
  assert.equal(paired.chicago!.debtFloor, 0);
  for (const override of [{ maxUnitsPerBoard: 1 }, { debtFloor: -1 }, { baseDivisor: 40 }])
    assert.throws(
      () => change(paired, { action: 'chicago-config', chicago: { ...rules, ...override } }),
      /已產生對戰/,
    );

  const legacy = stage({ baseDivisor: 40 });
  delete legacy.chicago!.maxUnitsPerBoard;
  delete legacy.chicago!.debtFloor;
  const started = change(legacy, next);
  assert.equal(started.chicago!.maxUnitsPerBoard, 15);
  assert.equal(started.chicago!.debtFloor, -7500);
  const updated = change(started, {
    action: 'chicago-config',
    chicago: chicagoSchema.parse({ ...legacy.chicago, liveStandings: true }),
  });
  assert.equal(updated.chicago!.baseDivisor, 40);
  assert.equal(updated.chicago!.maxUnitsPerBoard, 15);
  assert.equal(updated.chicago!.debtFloor, -7500);
  assert.equal(updated.chicago!.liveStandings, true);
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
  // Round two opened at 25,000 and −5,000. Re-pairing would give a different stake.
  for (const [base, delta] of [[50, -400], [0, 0], [37, -296]]) {
    event.assignments[1].base = base;
    const snapshot = audienceEvent(event);
    const tables = snapshot.chicagoTables!;
    assert.deepEqual(tables.map((t) => t.base), [500, base]);
    const rows = snapshot.projection.standings;
    assert.deepEqual(rows.map((r) => r.score), [25000 + delta, -5000 - delta]);
    assert.deepEqual(rows[0].roundDeltas, { 1: 15000, 2: delta });
    assert.deepEqual(project(event, true).standings, rows);
    assert.deepEqual(clubView(event, 'p1').standings, rows);
    assert.equal(chicagoSettlements(tables, snapshot.chicago!).get(tables[1])!.nsDelta, delta);
  }
});

test('Replaying a finished Chicago stage preserves pre-limit ranks and individual payments', () => {
  const started = change(stage({ totalRounds: 1, baseDivisor: 40 }), next);
  // 40 units in two large wins beat 36 in four smaller ones under the old rules.
  const results = started.assignments.flatMap((table, index) =>
    table.boards.map((board, i) => ({
      ...hearts,
      assignmentId: table.id,
      board,
      level: 0,
      tricks: 0,
      hcp:
        index === 1
          ? { N: 6, E: 14, S: 5, W: 15 }
          : i < 2
            ? { N: 0, E: 20, S: 0, W: 20 }
            : { N: 10, E: 10, S: 10, W: 10 },
    })),
  );
  const scored = change(started, { action: 'results', results });
  const reviewed = change(scored, { action: 'club-finalize', round: 1, force: true });
  const finished = change(reviewed, { action: 'settings', status: 'finished' });
  assert.deepEqual(
    project(finished).standings.map((s) => [s.id, s.score]),
    [
      ['p3', 27500],
      ['p1', 25000],
      ['p2', -5000],
      ['p4', -7500],
    ],
  );

  const legacy = structuredClone(finished);
  delete legacy.chicago!.maxUnitsPerBoard;
  delete legacy.chicago!.debtFloor;
  const snapshot = audienceEvent(legacy);
  const rows = snapshot.projection.standings;
  assert.deepEqual(
    rows.map((s) => [s.id, s.rank, s.score]),
    [
      ['p1', 1, 30000],
      ['p3', 2, 28000],
      ['p4', 3, -8000],
      ['p2', 4, -10000],
    ],
  );
  assert.deepEqual(project(legacy, true).standings, rows);
  assert.deepEqual(clubView(legacy, 'p1').standings, rows);
  const tables = snapshot.chicagoTables!;
  const payments = chicagoSettlements(tables, snapshot.chicago!);
  assert.deepEqual(
    payments.get(tables[0])!.scores.map((s) => s!.nsDelta),
    [10000, 10000, 0, 0],
  );
  assert.equal(payments.get(tables[1])!.nsDelta, 18000);

  const toggled = change(legacy, {
    action: 'chicago-config',
    chicago: chicagoSchema.parse({ ...legacy.chicago, totalRounds: 1, liveStandings: true }),
  });
  assert.deepEqual(toggled.chicago, { ...legacy.chicago, liveStandings: true });
  assert.deepEqual(project(toggled).standings, rows);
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
    const small = chicagoSchema.parse({ initialBankroll: 100, debtFloor: -50 });
    assert.equal(chicagoScore(result, 500, small).nsDelta, sign * 150);
    assert.equal(chicagoRound([result, result], 500, small).nsDelta, sign * 150);
    const custom = chicagoScore(result, 500, { ...config, maxUnitsPerBoard: 7 });
    assert.equal(custom.nsDelta, sign * 3500);
  }
});

test('Each payment stops at the losing side’s floor, including repeat losses and a recovery', () => {
  const win = { nsScore: 0, hcp: { N: 0, S: 0, E: 20, W: 20 } };
  const loss = { nsScore: 0, hcp: { N: 20, S: 20, E: 0, W: 0 } };
  for (const sign of [1, -1]) {
    const [a, b] = sign > 0 ? [win, loss] : [loss, win];
    const round = chicagoRound([a, a, null, 'cancelled', a, a, b, a, a], 500);
    assert.deepEqual(
      round.scores.map((s) => s && s.nsDelta),
      [7500 * sign, 7500 * sign, null, null, 2500 * sign, 0, -7500 * sign, 7500 * sign, 0],
    );
    assert.equal(round.nsDelta, 17500 * sign);
    for (const score of round.scores) if (score) assert.equal(score.nsDelta + score.ewDelta, 0);
    for (const balance of [-7500, -7600, -7301]) {
      const opening = sign > 0 ? { ns: 5000, ew: balance } : { ns: balance, ew: 5000 };
      const score = chicagoScore(a, 500, config, opening);
      assert.equal(score.nsDelta, balance > -7500 ? sign * 199 : 0);
      assert.equal(score.ewDelta, balance > -7500 ? -sign * 199 : 0);
    }
  }
  const custom = chicagoRound(
    [win, win, loss],
    500,
    { ...config, debtFloor: 0 },
    { ns: 0, ew: 137 },
  );
  assert.deepEqual(
    custom.scores.map((s) => s!.nsDelta),
    [137, 0, -137],
  );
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
  assert.deepEqual(scores(), [10000, 10000]);
  event = change(event, { action: 'club-finalize', force: true, round: 1 });
  assert.deepEqual(scores(), [27500, -7500]);
  event = change(event, next);
  const second = event.assignments[1];
  assert.equal(second.base, 350);
  event = change(event, { action: 'results', results: [{ ...won(6), assignmentId: second.id }] });
  event = change(event, { action: 'club-finalize', force: true, round: 2 });
  assert.deepEqual(scores(), [27500, -7500]);
  assert.deepEqual(project(event).standings[0].roundDeltas, { 1: 17500, 2: 0 });
  const reverse = { ...won(2), hcp: { N: 20, S: 20, E: 0, W: 0 } };
  event = change(event, { action: 'results', results: [reverse] });
  assert.deepEqual(scores(), [26500, -6500]);
  assert.deepEqual(project(event).standings[0].roundDeltas, { 1: 11250, 2: 5250 });
  assert.equal(event.assignments[1].base, 350);
  event = change(event, { action: 'results', results: [won(2)] });
  assert.deepEqual(scores(), [27500, -7500]);
});

test('Chicago marks only the corrected Pass after an HCP-only change until reconfirmed', () => {
  let event = change(stage({ boardsPerRound: 2 }), next);
  const [other, table] = event.assignments;
  const pass = { ...hearts, assignmentId: table.id, board: table.boards[0], level: 0, tricks: 0 };
  const second = { ...hearts, assignmentId: table.id, board: table.boards[1] };
  event = change(event, { action: 'results', results: [pass, second] });
  event = change(event, { action: 'club-complete-table', round: 1, assignmentId: table.id });
  event = change(event, { action: 'results', results: [{ ...pass, hcp: { N: 10, E: 9, S: 14, W: 7 } }] });
  const corrected = (id: string) => clubView(event, id).boards.filter(b => b.corrected).map(b => b.displayNumber);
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
  assert.equal(project(event).standings[0].score, 12000);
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
  assert.equal(project(event).standings[1].score, -4500);
  event = change(event, next);
  assert.equal(event.assignments[1].base, 650);
  assert.equal(event.assignments[1].ns, 'p1');
  assert.equal(event.assignments[1].ew, 'p2');
  const pass = { ...scored, level: 0, tricks: 0, hcp: { N: 10, E: 10, S: 10, W: 10 } };
  event = change(event, { action: 'results', results: [pass] });
  assert.equal(event.assignments[1].base, 650);
  assert.deepEqual(
    project(event).standings.map((row) => row.score),
    [10000, 10000],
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

test('Finished Chicago standings discard old browser caches including those with retroactive limits', () => {
  const event = audienceEvent({ ...stage(), status: 'finished' });
  let data = '[]';
  const cache = createFinishedEventCache(() => ({
    getItem: () => data,
    setItem: (_, value) => {
      data = value;
    },
  }));
  for (const chicagoVersion of [undefined, 'c2']) {
    data = JSON.stringify([{ event, version: 'catalog', chicagoVersion }]);
    assert.equal(cache.read(event.id, 'catalog'), null);
  }
  cache.write(event, 'catalog');
  assert.deepEqual(cache.read(event.id, 'catalog')?.chicago, event.chicago);
});
