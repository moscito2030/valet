import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chicagoCandle,
  chicagoChips,
  chicagoHistory,
  chicagoRound,
  chicagoSettlements,
  chicagoTrend,
  type ChicagoResult,
  type ChicagoTable,
} from '../lib/chicago-history';
import { chicagoSchema } from '../lib/chicago-schema';
import type { Standing } from '../lib/model';

const chips = (...scores: number[]) =>
  chicagoChips(scores.map((score, i) => ({ id: String(i), score })));

test('Chip shares use only positive balances and bars scale to the leader', () => {
  const shares = chips(300, 100, -250, 0);
  assert.equal(shares.size, 2);
  assert.deepEqual(shares.get('0'), { percent: 75, ratio: 1 });
  assert.deepEqual(shares.get('1'), { percent: 25, ratio: 1 / 3 });
  assert.equal(chips(0, 0).size, 0);
  assert.equal(chips(-10, -100).size, 0);
  assert.equal(chips().size, 0);
});

test('Chip shares round independently to one decimal place', () => {
  const max = Number.MAX_SAFE_INTEGER;
  for (const { amounts, expected } of [
    { amounts: Array(6).fill(10000), expected: Array(6).fill(16.7) },
    { amounts: [1, 1, 1], expected: [33.3, 33.3, 33.3] },
    { amounts: [1, 15], expected: [6.3, 93.8] },
    { amounts: [1, 1, 5], expected: [14.3, 14.3, 71.4] },
    { amounts: [max, max, 1], expected: [50, 50, 0] },
    { amounts: [1, 0, -2], expected: [100] },
  ]) {
    const shares = [...chips(...amounts).values()];
    assert.deepEqual(
      shares.map((s) => s.percent),
      expected,
    );
  }
});

test('Published paths start at the bankroll, include byes, and carry forward until the table reports', () => {
  const row: Standing = {
    id: 'p1',
    name: '甲',
    score: -200,
    played: 3,
    total: 4,
    rank: 2,
    secondary: null,
    players: '',
    roundDeltas: { 1: 600, 2: 0, 3: -1800 },
  };
  assert.deepEqual(chicagoTrend([row], 1000, 4)[0].values, [1000, 1600, 1600, -200, -200]);
  assert.deepEqual(chicagoTrend([row], 0, 0)[0].values, [0]);
  assert.deepEqual(chicagoTrend([], 0, 3), []);
});

test('OHLC includes both endpoints, intraround reversals through zero, and flat rounds', () => {
  assert.deepEqual(chicagoCandle(100, [40, -180, 70]), {
    open: 100,
    high: 140,
    low: -40,
    close: 30,
  });
  assert.deepEqual(chicagoCandle(100, [40, 30]), { open: 100, high: 170, low: 100, close: 170 });
  assert.deepEqual(chicagoCandle(-100, [-100]), { open: -100, high: -100, low: -200, close: -200 });
  assert.deepEqual(chicagoCandle(0, []), { open: 0, high: 0, low: 0, close: 0 });
  assert.deepEqual(chicagoCandle(10, [-100, 100]), { open: 10, high: 10, low: -90, close: 10 });
});

const pass: ChicagoResult = {
  level: 0,
  strain: 'NT',
  doubled: 1,
  declarer: 'N',
  tricks: 0,
  nsScore: 0,
  hcp: { N: 12, E: 8, S: 12, W: 8 },
};
const game: ChicagoResult = { ...pass, level: 4, strain: 'H', tricks: 10, nsScore: 420 };

test('History keeps local order, omits missing and cancelled boards, and switches sides across byes', () => {
  const tables: ChicagoTable[] = [
    { round: 3, table: 2, ns: 'B', ew: 'A', base: 100, boards: [null, game, pass, null] },
    { round: 1, table: 1, ns: 'A', ew: 'C', base: 500, boards: [game, pass, 'cancelled', pass] },
    { round: 2, table: 1, ns: 'B', ew: 'C', base: 50, boards: [game] },
    { round: 4, table: 1, ns: 'A', ew: 'C', base: 10, boards: [null, null, null, null] },
  ];
  const history = chicagoHistory(tables, 'A', 500, 4);
  assert.deepEqual(
    history.map((r) => [r.round, r.played, r.open, r.high, r.low, r.close, r.delta]),
    [
      [1, 3, 500, 3000, -1000, -1000, -1500],
      [2, 0, -1000, -1000, -1000, -1000, 0],
      [3, 2, -1000, -1000, -1500, -1100, -100],
      [4, 0, -1100, -1100, -1100, -1100, 0],
    ],
  );
  assert.equal(history[1].table, undefined);
  assert.equal(history[2].ns, false);
  assert.equal(history[2].scores[1]?.nsImp, 9);
  assert.equal(chicagoHistory(tables, 'A', 500, 1).length, 1);
  assert.equal(chicagoRound([null, 'cancelled', pass], 500).nsDelta, -2000);
  assert.equal(chicagoRound([game, pass], 0).nsDelta, 0);
});

test('Cross-table history replays an opponent’s earlier losses before a switch of seats', () => {
  const rules = chicagoSchema.parse({ initialBankroll: 500, maxUnitsPerBoard: 7, debtFloor: -111 });
  const win = { ...pass, hcp: { N: 0, S: 0, E: 20, W: 20 } };
  const lose = { ...pass, hcp: { N: 20, S: 20, E: 0, W: 0 } };
  const tables: ChicagoTable[] = [
    { round: 2, table: 1, ns: 'B', ew: 'C', base: 100, boards: [lose, win, lose] },
    { round: 1, table: 1, ns: 'A', ew: 'B', base: 100, boards: [win] },
    { round: 3, table: 1, ns: 'A', ew: 'C', base: 100, received: 2, total: 2 },
  ];
  const settlements = chicagoSettlements(tables, rules);
  const history = (id: string) => chicagoHistory(tables, id, rules.initialBankroll, 3, settlements);
  const [first, second] = history('B');
  assert.equal(first.close, -111);
  assert.deepEqual(
    second.scores.map((s) => s!.nsDelta),
    [0, 611, -611],
  );
  assert.equal(second.high, 500);
  assert.equal(second.low, -111);
  assert.deepEqual(
    history('C')[1].scores.map((s) => s!.ewDelta),
    [0, -611, 611],
  );
  assert.equal(history('C')[2].played, 0);
  assert.equal(history('C')[2].close, 500);
});
