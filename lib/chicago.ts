import { chicagoScoringDefaults, type ChicagoRules } from './chicago-schema';
import { DomainError } from './domain-error';
import { imps } from './imps';
import { resultKey, type Assignment, type BridgeEvent, type PublicEvent, type Result } from './model';
import { penaltyTotal } from './penalties';
import { assertCompleteHcp } from './recorded-hcp';
import { isPlayed } from './result-status';

export function chicagoBase(
  a: number,
  b: number,
  rules: Pick<ChicagoRules, 'minBet' | 'baseDivisor'>,
) {
  const total = Number((Math.max(a, 0) + Math.max(b, 0)).toFixed(2));
  return Math.ceil(total / rules.baseDivisor / rules.minBet) * rules.minBet;
}

// Only these fields belong in the individual results. Board positions are local
// to the table, even when the same numbers recur across tables and rounds.
export type ChicagoResult = Pick<
  Result,
  'level' | 'strain' | 'doubled' | 'declarer' | 'tricks' | 'nsScore' | 'hcp'
>;
export type ChicagoBoard = ChicagoResult | 'cancelled' | null;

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
      if (a.base === undefined) throw new DomainError('缺少本桌底注，無法計分。');
      const table = { round: a.round, table: a.table, ns: a.ns, ew: a.ew, base: a.base };
      const results = a.boards.map((n) => event.results[resultKey(a.id, n)]);
      if (!settled.has(a.round))
        return { ...table, received: results.filter(Boolean).length, total: results.length };
      return { ...table, boards: results.map(chicagoBoard) };
    });
}

export type ChicagoScoring = Pick<ChicagoRules, 'maxUnitsPerBoard'>;
type BoardScore = Pick<Result, 'nsScore' | 'hcp'>;

// The stored raw score always uses the board's vulnerability and NS perspective.
export function chicagoScore(
  result: BoardScore,
  base: number,
  rules: ChicagoScoring = chicagoScoringDefaults,
) {
  assertCompleteHcp(result.hcp);
  const { N, S } = result.hcp;
  const nsImp = imps(result.nsScore);
  const nsHcpAdvantage = N + S - 20;
  const cap = rules.maxUnitsPerBoard;
  const nsUnits = Math.max(-cap, Math.min(cap, nsImp - nsHcpAdvantage));
  const nsDelta = base === 0 || nsUnits === 0 ? 0 : base * nsUnits;
  return { nsImp, nsHcpAdvantage, nsUnits, nsDelta, ewDelta: nsDelta === 0 ? 0 : -nsDelta };
}

export function chicagoRound(
  boards: (BoardScore | 'cancelled' | null)[],
  base: number,
  rules: ChicagoScoring = chicagoScoringDefaults,
) {
  let nsDelta = 0;
  let nsUnits = 0;
  let played = 0;
  const scores = boards.map((result) => {
    if (!result || result === 'cancelled') return null;
    const score = chicagoScore(result, base, rules);
    nsDelta += score.nsDelta;
    nsUnits += score.nsUnits;
    played++;
    return score;
  });
  return { scores, nsDelta, nsUnits, played };
}

export function chicagoJackpotSide(
  result: Pick<Result, 'level' | 'tricks' | 'declarer'> | 'cancelled' | null,
): 'NS' | 'EW' | null {
  if (!result || result === 'cancelled') return null;
  if ((result.level !== 6 && result.level !== 7) || result.tricks < result.level + 6) return null;
  return result.declarer === 'N' || result.declarer === 'S' ? 'NS' : 'EW';
}

// 已開圈的底注固定，只有整圈結算後才有 boards。更正時從頭重算，不重複扣款。
export function chicagoPot(tables: ChicagoTable[], totalRounds?: number) {
  const payouts: Record<number, Record<string, number>> = {};
  let pot = 0;
  let forfeited = 0;
  const shares: string[] = [];
  const ordered = [...tables].sort(
    (a, b) => a.round - b.round || Number(a.table) - Number(b.table),
  );
  for (const [i, table] of ordered.entries()) {
    const { round, base, boards } = table;
    pot += 2 * base;
    if (!Number.isSafeInteger(pot)) throw new DomainError('彩池超出可精確計分的範圍。');
    if (!boards) continue;
    for (const board of boards) {
      const side = chicagoJackpotSide(board);
      if (side) shares.push(side === 'NS' ? table.ns : table.ew);
    }
    if (ordered[i + 1]?.round === round) continue;
    if (shares.length) {
      // 每副滿貫一份，先取整數商。餘數為 r 時，依桌號、桌內牌號遞增，前 r 份各多拿 1。
      const each = Math.floor(pot / shares.length);
      const remainder = pot % shares.length;
      const awards: Record<string, number> = {};
      shares.forEach((id, index) => {
        awards[id] = (awards[id] ?? 0) + each + (index < remainder ? 1 : 0);
      });
      payouts[round] = awards;
      shares.length = 0;
      pot = 0;
    } else if (round === totalRounds) {
      forfeited = pot;
      pot = 0;
    }
  }
  return { pot, forfeited, payouts };
}

type ChicagoStage = Pick<
  BridgeEvent,
  'participants' | 'assignments' | 'results' | 'club' | 'currentRound'
> & Pick<PublicEvent, 'penalties'> & {
  rounds?: number;
};

export function chicagoStandings(event: ChicagoStage, rules: ChicagoRules, director = false) {
  const rows = event.participants.map((p) => ({
    ...p,
    rank: 0,
    score: rules.initialBankroll,
    penalty: penaltyTotal(event.penalties?.[p.id]),
    secondary: null,
    played: 0,
    total: 0,
    roundDeltas: {} as Record<number, number>,
  }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const tables = chicagoTables(event);
  const jackpot = chicagoPot(tables, event.rounds);
  const byes = new Map<number, Set<string>>();
  for (const table of tables) {
    const { ns, ew, round, base, boards } = table;
    const total = boards ? boards.length : table.total;
    const received = boards ? boards.filter(Boolean).length : table.received;
    if (rows.length % 2 && (boards || director)) {
      const resting = byes.get(round) ?? new Set(byId.keys());
      resting.delete(ns);
      resting.delete(ew);
      byes.set(round, resting);
    }
    let scored = boards;
    if (!boards && director && (rules.liveStandings || received === total)) {
      const a = event.assignments.find((a) => a.round === round && a.table === table.table)!;
      scored = a.boards.map((n) => chicagoBoard(event.results[resultKey(a.id, n)]));
    }
    const delta = scored ? chicagoRound(scored, base, rules).nsDelta : 0;
    for (const id of [ns, ew]) {
      const row = byId.get(id)!;
      row.total += total;
      if (boards || director) row.played += received;
      const change = -base + (id === ns ? delta : -delta) + (jackpot.payouts[round]?.[id] ?? 0);
      row.roundDeltas[round] = change || 0;
      row.score += change;
      if (!Number.isSafeInteger(row.score)) throw new DomainError('資產超出可精確計分的範圍。');
    }
  }
  for (const [round, ids] of byes) for (const id of ids) byId.get(id)!.roundDeltas[round] = 0;
  // The total includes all entries immediately. Round history attributes each
  // one to its selected round, including byes, without changing any table or pot.
  for (const row of rows) {
    const entries = event.penalties?.[row.id];
    if (!entries?.length) continue;
    row.score = Number((row.score - row.penalty).toFixed(2));
    for (const { round, amount } of entries) {
      const delta = row.roundDeltas[round] ?? 0;
      row.roundDeltas[round] = Number((delta - amount).toFixed(2));
    }
  }
  return { rows, tables, ...jackpot };
}
