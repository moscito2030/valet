import { chicagoScoringDefaults, type ChicagoRules } from './chicago-schema';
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

export type ChicagoScoring = Pick<
  ChicagoRules,
  'initialBankroll' | 'maxUnitsPerBoard' | 'debtFloor'
>;
type BoardScore = Pick<Result, 'nsScore' | 'hcp'>;

// The stored raw score always uses the board's vulnerability and NS perspective.
export function chicagoScore(
  result: BoardScore,
  base: number,
  rules: ChicagoScoring = chicagoScoringDefaults,
  balances = { ns: rules.initialBankroll, ew: rules.initialBankroll },
) {
  assertCompleteHcp(result.hcp);
  const { N, S } = result.hcp;
  const nsImp = imps(result.nsScore);
  const nsHcpAdvantage = N + S - 20;
  // New stages store explicit limits. Missing limits mean the original, uncapped game.
  const cap = rules.maxUnitsPerBoard ?? Infinity;
  const floor = rules.debtFloor ?? -Infinity;
  const nsUnits = Math.max(-cap, Math.min(cap, nsImp - nsHcpAdvantage));
  const loser = nsUnits > 0 ? balances.ew : balances.ns;
  const transfer = Math.min(base * Math.abs(nsUnits), Math.max(0, loser - floor));
  const nsDelta = nsUnits < 0 && transfer > 0 ? -transfer : transfer;
  return { nsImp, nsHcpAdvantage, nsUnits, nsDelta, ewDelta: nsDelta === 0 ? 0 : -nsDelta };
}

// Always replay in local board order. A correction can change every later payment.
export function chicagoRound(
  boards: (BoardScore | 'cancelled' | null)[],
  base: number,
  rules: ChicagoScoring = chicagoScoringDefaults,
  opening = { ns: rules.initialBankroll, ew: rules.initialBankroll },
) {
  let nsDelta = 0;
  let nsUnits = 0;
  let played = 0;
  const scores = boards.map((result) => {
    if (!result || result === 'cancelled') return null;
    const score = chicagoScore(result, base, rules, {
      ns: opening.ns + nsDelta,
      ew: opening.ew - nsDelta,
    });
    nsDelta += score.nsDelta;
    nsUnits += score.nsUnits;
    played++;
    return score;
  });
  return { scores, nsDelta, nsUnits, played };
}

type ChicagoStage = Pick<BridgeEvent, 'participants' | 'assignments' | 'results' | 'club'>;

export function chicagoStandings(event: ChicagoStage, rules: ChicagoRules, director = false) {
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
  const settled = new Set(event.club?.finalized);
  for (const table of [...event.assignments].sort((a, b) => a.round - b.round)) {
    if (table.base === undefined) throw new DomainError('缺少本桌底注，無法計分。');
    const ns = byId.get(table.ns)!;
    const ew = byId.get(table.ew)!;
    ns.total += table.boards.length;
    ew.total += table.boards.length;
    const published = settled.has(table.round);
    if (!published && !director) continue;
    if (rows.length % 2) {
      const resting = byes.get(table.round) ?? new Set(byId.keys());
      resting.delete(table.ns);
      resting.delete(table.ew);
      byes.set(table.round, resting);
    }
    const results = table.boards.map((n) => event.results[resultKey(table.id, n)]);
    const received = results.filter(Boolean).length;
    ns.played += received;
    ew.played += received;
    if (!published && (!received || (!rules.liveStandings && received < results.length))) continue;
    const { nsDelta } = chicagoRound(
      results.map((r) => (r?.status === 'cancelled' ? null : r)),
      table.base,
      rules,
      { ns: ns.score, ew: ew.score },
    );
    for (const row of [ns, ew]) {
      const change = row === ns ? nsDelta : -nsDelta;
      row.roundDeltas[table.round] = change || 0;
      row.score += change;
      if (!Number.isSafeInteger(row.score)) throw new DomainError('資產超出可精確計分的範圍。');
    }
  }
  for (const [round, ids] of byes) for (const id of ids) byId.get(id)!.roundDeltas[round] = 0;
  return rows;
}
