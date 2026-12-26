import { assertCompleteHcp, recordedHcpSchema } from '../recorded-hcp';
import { DomainError } from '../domain-error';
import type { Board, BridgeEvent, Result, ResultInput, Vulnerability } from '../model';
import { isPlayed } from '../result-status';
import { contractScore } from '../scoring';
export function scoredInput(r: ResultInput, event: BridgeEvent, board: Board) {
  const miniBridge = event.gameMode === 'minibridge';
  if (event.chicago) assertCompleteHcp(r.hcp);
  else if (r.hcp) {
    if (!miniBridge) throw new DomainError('四家大牌點僅適用迷你橋牌或芝加哥');
    const parsed = recordedHcpSchema.safeParse(r.hcp);
    if (!parsed.success) throw new DomainError(parsed.error.issues[0].message);
  }
  try {
    return { ...r, miniBridge, nsScore: contractScore(r, board.vulnerability, miniBridge) };
  } catch (error) {
    throw new DomainError((error as Error).message);
  }
}

/** Rescore both the played contract and any assigned contracts, in NS coordinates.
 * A historical result restored from the audit may predate the current box. */
export function rescoreResult(
  result: Result, event: BridgeEvent, vulnerability: Vulnerability, previous: Vulnerability,
): Result {
  if (!isPlayed(result) || previous === vulnerability) return result;
  const score = (row: ResultInput) => contractScore(row, vulnerability, event.gameMode === 'minibridge');
  const nsScore = result.fixedScore ? result.nsScore : score(result);
  let next = nsScore === result.nsScore ? result : { ...result, nsScore };
  const { split } = result;
  if (split) {
    const ns = score(split.ns);
    const ew = score(split.ew);
    if (ns !== split.ns.nsScore || ew !== split.ew.nsScore)
      next = { ...next, split: { ns: { ...split.ns, nsScore: ns }, ew: { ...split.ew, nsScore: ew } } };
  }
  return next;
}
