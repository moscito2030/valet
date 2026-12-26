import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chicagoBase, chicagoScore } from '../lib/chicago';
import { chicagoSchema } from '../lib/chicago-schema';
import { applyMutation, createEvent } from '../lib/events';
import { chicagoPairing } from '../lib/mutations/chicago';
import { hcpProblem } from '../lib/recorded-hcp';
import { standardBoardMetadata } from '../lib/domain/board-factory';
import { contractScore, project, storedWithProjection } from '../lib/scoring';
import {
  createSchema,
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
    baseDivisor: 40,
    minBet: 50,
    oneNegativeBase: 0,
    totalRounds: 6,
    boardsPerRound: 4,
    liveStandings: false,
  });
  const event = stage();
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
    { oneNegativeBase: -1 },
    { oneNegativeBase: 0.5 },
    { baseDivisor: 0 },
    { baseDivisor: -2 },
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

test('Chicago stakes are symmetric, rounded up and respect zero and negative boundaries', () => {
  for (const [a, b, expected] of [
    [-1, -2, 0],
    [-1, 0, 37],
    [-100, 20, 37],
    [0, 0, 0],
    [0, 1, 50],
    [1, 1999, 50],
    [1, 2000, 100],
    [10000, 10000, 500],
    [10001, 10000, 550],
  ]) {
    const rules = { ...config, oneNegativeBase: 37 };
    assert.equal(chicagoBase(a, b, rules), expected);
    assert.equal(chicagoBase(b, a, rules), expected);
  }
  assert.equal(chicagoBase(1, -1, config), 0);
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
  assert.equal(a.base, 500);
  assert.ok(!a.boards.some((n) => b.boards.includes(n)));
  assert.throws(
    () => change(event, { action: 'results', results: [{ ...hearts, assignmentId: b.id }] }),
    /桌次/,
  );
  event = change(event, { action: 'results', results: [hearts] });
  event = change(event, { action: 'club-finalize', round: 1, force: true });
  assert.equal(project(event).standings[0].score, 14000);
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
    [500, 500, 600, 400],
  );
  event = change(event, { action: 'results', results: [{ ...hearts, tricks: 8 }] });
  assert.deepEqual(
    event.assignments.map((a) => a.base),
    [500, 500, 600, 400],
  );
});

test('Chicago keeps correction and bye totals stable across settlements and permits a two-pair rematch', () => {
  let event = change(stage({ boardsPerRound: 1, totalRounds: 3, oneNegativeBase: 20 }), {
    action: 'participants-setup',
    names: ['甲', '乙'],
  });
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
  assert.equal(event.assignments[1].base, 20);
  assert.equal(event.assignments[1].ns, 'p1');
  assert.equal(event.assignments[1].ew, 'p2');
  const pass = { ...scored, level: 0, tricks: 0, hcp: { N: 10, E: 10, S: 10, W: 10 } };
  event = change(event, { action: 'results', results: [pass] });
  assert.equal(event.assignments[1].base, 20);
  assert.deepEqual(
    project(event).standings.map((row) => row.score),
    [10000, 10000],
  );
});

test('Chicago applies custom settings before pairing, separately from mini and ordinary bridge', () => {
  const rules = { ...config, initialBankroll: 800, minBet: 10, totalRounds: 3, boardsPerRound: 2 };
  const event = change(change(stage(), { action: 'chicago-config', chicago: rules }), next);
  assert.deepEqual([event.rounds, event.boardsPerRound, event.assignments[0].base], [3, 2, 40]);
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
