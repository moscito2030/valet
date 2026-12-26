import { seatNames, vulNames } from './board-labels';
import { chicagoScore } from './chicago';
import { standardBoardMetadata } from './domain/board-factory';
import { resultKey, type BridgeEvent, type Result, type Standing } from './model';
import { isPlayed } from './result-status';

// Only these fields belong in the individual results. Board positions are local
// to the table, even when the same numbers recur across tables and rounds.
export type ChicagoResult = Pick<
  Result,
  'level' | 'strain' | 'doubled' | 'declarer' | 'tricks' | 'nsScore' | 'hcp'
>;
export type ChicagoBoard = ChicagoResult | 'cancelled' | null;

export function chicagoDealLabel(number: number) {
  const { dealer, vulnerability } = standardBoardMetadata(number);
  return `${seatNames[dealer]}發牌 · ${vulNames[vulnerability]}`;
}

export function chicagoBoard(result?: Result | null): ChicagoBoard {
  if (!result) return null;
  if (!isPlayed(result)) return 'cancelled';
  const { level, strain, doubled, declarer, tricks, nsScore, hcp } = result;
  return { level, strain, doubled, declarer, tricks, nsScore, hcp };
}

export function chicagoTables(
  event: Pick<BridgeEvent, 'assignments' | 'results' | 'currentRound'>,
) {
  return event.assignments
    .filter((a) => a.round <= (event.currentRound ?? 0))
    .map((a) => ({
      round: a.round,
      table: a.table,
      ns: a.ns,
      ew: a.ew,
      base: a.base!,
      boards: a.boards.map((n) => chicagoBoard(event.results[resultKey(a.id, n)])),
    }));
}

export type ChicagoTable = ReturnType<typeof chicagoTables>[number];

export function chicagoRound(boards: ChicagoBoard[], base: number) {
  let nsDelta = 0;
  let nsUnits = 0;
  let played = 0;
  const scores = boards.map((result) => {
    if (!result || result === 'cancelled') return null;
    const score = chicagoScore(result, base);
    nsDelta += score.nsDelta;
    nsUnits += score.nsUnits;
    played++;
    return score;
  });
  return { scores, nsDelta, nsUnits, played };
}

export function chicagoCandle(open: number, deltas: readonly number[]) {
  let high = open,
    low = open,
    close = open;
  for (const delta of deltas) {
    close += delta;
    high = Math.max(high, close);
    low = Math.min(low, close);
  }
  return { open, high, low, close };
}

// Unlike the standings, the scorecard includes every entered board. Never
// derive the opening balance from the current (possibly withheld) ranking.
export function chicagoHistory(
  tables: ChicagoTable[],
  pair: string,
  initial: number,
  current: number,
) {
  const mine = new Map(
    tables.filter((t) => t.ns === pair || t.ew === pair).map((t) => [t.round, t]),
  );
  let balance = initial;
  return Array.from({ length: current }, (_, i) => {
    const round = i + 1;
    const table = mine.get(round);
    const ns = table?.ns === pair;
    const { scores, played, nsUnits } = chicagoRound(table?.boards ?? [], table?.base ?? 0);
    const candle = chicagoCandle(
      balance,
      scores.flatMap((score) => (score ? [ns ? score.nsDelta : score.ewDelta] : [])),
    );
    balance = candle.close;
    const units = ns ? nsUnits : -nsUnits;
    return { round, table, ns, scores, played, units, ...candle, delta: candle.close - candle.open };
  });
}

export type ChicagoRound = ReturnType<typeof chicagoHistory>[number];

// Carry forward the last published balance for unreported tables and byes.
export function chicagoTrend(rows: Standing[], initial: number, current: number) {
  return rows.map((row) => {
    const values = [initial];
    for (let round = 1; round <= current; round++)
      values.push(values[round - 1] + (row.roundDeltas?.[round] ?? 0));
    return { id: row.id, name: row.name, values };
  });
}

// Allocate tenths of a percent by largest remainder before filtering the table.
// Assets are safe integers, but their sum and scaled numerators may exceed that range.
export function chicagoChips(rows: Pick<Standing, 'id' | 'score'>[]) {
  const positive = rows.filter((row) => (row.score ?? 0) > 0);
  const total = positive.reduce((sum, row) => sum + BigInt(row.score!), 0n);
  const max = Math.max(0, ...positive.map((row) => row.score!));
  const shares = positive.map(({ id, score }) => {
    const scaled = BigInt(score!) * 1000n;
    return { id, tenths: Number(scaled / total), remainder: scaled % total, ratio: score! / max };
  });
  const extra = 1000 - shares.reduce((sum, share) => sum + share.tenths, 0);
  shares.sort((a, b) => Number(b.remainder - a.remainder));
  return new Map(
    shares.map(({ id, tenths, ratio }, index) => [
      id,
      { percent: (tenths + (index < extra ? 1 : 0)) / 10, ratio },
    ]),
  );
}
