import { seatNames, vulNames } from './board-labels';
import { chicagoRound, type ChicagoScoring } from './chicago';
import { chicagoScoringDefaults } from './chicago-schema';
import { standardBoardMetadata } from './domain/board-factory';
import { resultKey, type Assignment, type BridgeEvent, type Result, type Standing } from './model';
import { isPlayed } from './result-status';

export { chicagoRound };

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

export type ChicagoTable = Pick<Assignment, 'round' | 'table' | 'ns' | 'ew'> & { base: number } & (
    | { received: number; total: number; boards?: never }
    | { boards: ChicagoBoard[]; received?: never; total?: never }
  );

export function chicagoTables(
  event: Pick<BridgeEvent, 'assignments' | 'results' | 'currentRound' | 'club'>,
): ChicagoTable[] {
  const settled = new Set(event.club?.finalized);
  return event.assignments
    .filter((a) => a.round <= (event.currentRound ?? 0))
    .map((a) => {
      const table = { round: a.round, table: a.table, ns: a.ns, ew: a.ew, base: a.base! };
      const results = a.boards.map((n) => event.results[resultKey(a.id, n)]);
      if (!settled.has(a.round))
        return { ...table, received: results.filter(Boolean).length, total: results.length };
      return { ...table, boards: results.map(chicagoBoard) };
    });
}

// A card may include unsent edits or the director's provisional scores.
// Only previous rounds contribute to either player's opening balance.
export function chicagoOpening(
  rows: Standing[],
  table: Pick<ChicagoTable, 'ns' | 'ew' | 'round'>,
  initial: number,
) {
  function before(id: string) {
    const deltas = rows.find((row) => row.id === id)?.roundDeltas;
    let balance = initial;
    for (let i = 1; i < table.round; i++) balance += deltas?.[i] ?? 0;
    return balance;
  }
  return { ns: before(table.ns), ew: before(table.ew) };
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

// Replay both sides: an opponent's earlier results can limit today's payment.
export function chicagoSettlements(tables: ChicagoTable[], rules: ChicagoScoring) {
  const initial = rules.initialBankroll;
  const balances = new Map<string, number>();
  const settlements = new Map<ChicagoTable, ReturnType<typeof chicagoRound>>();
  for (const table of [...tables].sort((a, b) => a.round - b.round)) {
    if (!table.boards) continue;
    const ns = balances.get(table.ns) ?? initial;
    const ew = balances.get(table.ew) ?? initial;
    const result = chicagoRound(table.boards, table.base, rules, { ns, ew });
    balances.set(table.ns, ns + result.nsDelta);
    balances.set(table.ew, ew - result.nsDelta);
    settlements.set(table, result);
  }
  return settlements;
}

export function chicagoHistory(
  tables: ChicagoTable[],
  pair: string,
  initial: number,
  current: number,
  settlements = chicagoSettlements(tables, { ...chicagoScoringDefaults, initialBankroll: initial }),
) {
  const mine = new Map(
    tables.filter((t) => t.ns === pair || t.ew === pair).map((t) => [t.round, t]),
  );
  let balance = initial;
  return Array.from({ length: current }, (_, i) => {
    const round = i + 1;
    const table = mine.get(round);
    const ns = table?.ns === pair;
    const result = table && settlements.get(table);
    const scores = result?.scores ?? [];
    const candle = chicagoCandle(
      balance,
      scores.flatMap((score) => (score ? [ns ? score.nsDelta : score.ewDelta] : [])),
    );
    balance = candle.close;
    const played = result?.played ?? 0;
    const units = (ns ? 1 : -1) * (result?.nsUnits ?? 0);
    return {
      round,
      table,
      ns,
      scores,
      played,
      units,
      ...candle,
      delta: candle.close - candle.open,
    };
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
