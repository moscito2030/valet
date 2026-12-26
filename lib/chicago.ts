import type { ChicagoRules } from './chicago-schema';
import { DomainError } from './domain-error';
import { imps } from './imps';
import { resultKey, type BridgeEvent, type Result } from './model';
import { assertCompleteHcp } from './recorded-hcp';

export function chicagoBase(
  a: number,
  b: number,
  rules: Pick<ChicagoRules, 'minBet' | 'oneNegativeBase' | 'baseDivisor'>,
) {
  if (a < 0 && b < 0) return 0;
  if (a < 0 || b < 0) return rules.oneNegativeBase;
  if (a + b <= 0) return 0;
  return Math.ceil((a + b) / rules.baseDivisor / rules.minBet) * rules.minBet;
}

// The stored raw score always uses the board's vulnerability and NS perspective.
export function chicagoScore(result: Pick<Result, 'nsScore' | 'hcp'>, base: number) {
  assertCompleteHcp(result.hcp);
  const { N, S } = result.hcp;
  const nsImp = imps(result.nsScore);
  const nsHcpAdvantage = N + S - 20;
  const nsUnits = nsImp - nsHcpAdvantage;
  const nsDelta = base === 0 ? 0 : base * nsUnits;
  return { nsImp, nsHcpAdvantage, nsUnits, nsDelta, ewDelta: nsDelta === 0 ? 0 : -nsDelta };
}

type ChicagoStage = Pick<BridgeEvent, 'participants' | 'assignments' | 'results'>;

export function chicagoStandings(event: ChicagoStage, rules: ChicagoRules) {
  const rows = event.participants.map((p) => ({
    ...p,
    rank: 0,
    score: rules.initialBankroll,
    secondary: null,
    played: 0,
    total: 0,
    roundDeltas: {} as Record<number, number>,
  }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byes = new Map<number, Set<string>>();
  for (const table of event.assignments) {
    if (table.base === undefined) throw new DomainError('缺少本桌底注，無法計分。');
    if (rows.length % 2) {
      const resting = byes.get(table.round) ?? new Set(byId.keys());
      resting.delete(table.ns);
      resting.delete(table.ew);
      byes.set(table.round, resting);
    }
    const results = table.boards.map((n) => event.results[resultKey(table.id, n)]).filter(Boolean);
    const visible =
      results.length === table.boards.length || (rules.liveStandings && results.length > 0);
    let delta = 0;
    if (visible)
      for (const result of results) {
        if (result.status !== 'cancelled') delta += chicagoScore(result, table.base).nsDelta;
      }
    for (const id of [table.ns, table.ew]) {
      const row = byId.get(id)!;
      row.total += table.boards.length;
      row.played += results.length;
      if (visible) {
        const change = id === table.ns ? delta : -delta;
        row.roundDeltas[table.round] = change || 0;
        row.score += change;
        if (!Number.isSafeInteger(row.score)) throw new DomainError('資產超出可精確計分的範圍。');
      }
    }
  }
  // A bye is settled immediately. An unreported table must still show a dash.
  for (const [round, ids] of byes) for (const id of ids) byId.get(id)!.roundDeltas[round] = 0;
  return rows;
}
