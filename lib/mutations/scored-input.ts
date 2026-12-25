import { DomainError } from '../domain-error';
import type { Board, BridgeEvent, Result, ResultInput, Vulnerability } from '../model';
import { isPlayed } from '../result-status';
import { contractScore } from '../scoring';
export function scoredInput(r: ResultInput, event: BridgeEvent, board: Board) {
  const miniBridge = event.gameMode === 'minibridge';
  try {
    if (r.hcp && !miniBridge) throw new Error('四家大牌點僅適用迷你橋牌');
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
  const score = (row: ResultInput, vul: Vulnerability) =>
    contractScore(row, vul, event.gameMode === 'minibridge');
  const nsScore = score(result, vulnerability);
  // Legacy fixed scores have no marker. Preserve them even when the new
  // vulnerability happens to make the contract worth that exact amount.
  const fixed = result.fixedScore || result.nsScore !== score(result, previous);
  let next = result;
  if (!fixed && nsScore !== result.nsScore) next = { ...result, nsScore };
  if (fixed && !result.fixedScore && nsScore === result.nsScore) next = { ...result, fixedScore: true };
  const { split } = result;
  if (split) {
    const ns = score(split.ns, vulnerability);
    const ew = score(split.ew, vulnerability);
    if (ns !== split.ns.nsScore || ew !== split.ew.nsScore)
      next = { ...next, split: { ns: { ...split.ns, nsScore: ns }, ew: { ...split.ew, nsScore: ew } } };
  }
  return next;
}
