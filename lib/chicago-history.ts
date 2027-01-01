import { seatNames, vulNames } from './board-labels';
import { chicagoPot, chicagoRound, type ChicagoScoring, type ChicagoTable } from './chicago';
import { chicagoScoringDefaults } from './chicago-schema';
import { standardBoardMetadata } from './domain/board-factory';
import type { Penalty, Standing } from './model';
import { penaltyTotal } from './penalties';

export { chicagoRound, type ChicagoBoard, type ChicagoResult, type ChicagoTable } from './chicago';

export function chicagoDealLabel(number: number) {
  const { dealer, vulnerability } = standardBoardMetadata(number);
  return `${seatNames[dealer]}發牌 · ${vulNames[vulnerability]}`;
}

export function chicagoCandle(open: number, deltas: readonly number[]) {
  let high = open,
    low = open,
    close = open;
  for (const delta of deltas) {
    close = Number((close + delta).toFixed(2));
    high = Math.max(high, close);
    low = Math.min(low, close);
  }
  return { open, high, low, close };
}

export function chicagoSettlements(tables: ChicagoTable[], rules: ChicagoScoring) {
  const { payouts } = chicagoPot(tables);
  const settlements = new Map<
    ChicagoTable,
    ReturnType<typeof chicagoRound> & { awards: Record<string, number> }
  >();
  for (const table of tables) {
    if (!table.boards) continue;
    settlements.set(table, {
      ...chicagoRound(table.boards, table.base, rules),
      awards: payouts[table.round] ?? {},
    });
  }
  return settlements;
}

export function chicagoHistory(
  tables: ChicagoTable[],
  pair: string,
  initial: number,
  current: number,
  settlements = chicagoSettlements(tables, chicagoScoringDefaults),
  penalties: Pick<Penalty, 'round' | 'amount'>[] = [],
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
    const deltas = scores.flatMap((score) => (score ? [ns ? score.nsDelta : score.ewDelta] : []));
    if (table) deltas.unshift(-table.base);
    deltas.push(result?.awards[pair] ?? 0);
    deltas.push(-penaltyTotal(penalties.filter(entry => entry.round === round)));
    const candle = chicagoCandle(balance, deltas);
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
      delta: Number((candle.close - candle.open).toFixed(2)),
    };
  });
}

export type ChicagoRound = ReturnType<typeof chicagoHistory>[number];

// Carry forward the last published balance for unreported tables and byes.
export function chicagoTrend(rows: Standing[], initial: number, current: number) {
  return rows.map((row) => {
    const values = [initial];
    for (let round = 1; round <= current; round++)
      values.push(Number((values[round - 1] + (row.roundDeltas?.[round] ?? 0)).toFixed(2)));
    return { id: row.id, name: row.name, values };
  });
}

// Scale after conversion so large whole balances do not lose precision.
export function chicagoChips(rows: Pick<Standing, 'id' | 'score'>[]) {
  const positive = rows.filter((row) => (row.score ?? 0) > 0);
  const cents = (score: number) => BigInt(score.toFixed(2).replace('.', ''));
  const total = positive.reduce((sum, row) => sum + cents(row.score!), 0n);
  const max = Math.max(0, ...positive.map((row) => row.score!));
  return new Map(
    positive.map(({ id, score }) => {
      const tenths = (cents(score!) * 1000n + total / 2n) / total;
      return [id, { percent: Number(tenths) / 10, ratio: score! / max }];
    }),
  );
}
