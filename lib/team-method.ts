import { adjustedBam, matchAward } from './adjusted-score';
import type { BridgeEvent, Result } from './model';
export const defaultBam = { win: 2, draw: 1, loss: 0 };
export type TeamScoring = Pick<BridgeEvent, 'teamMethod' | 'bam' | 'knockout' | 'teamFormat'>;
export function bamBoardPoints(
  open: Result,
  closed: Result,
  scoring: TeamScoring,
): [number, number] {
  const scale = scoring.bam ?? defaultBam;
  const award = matchAward(open, closed);
  if (award) return [adjustedBam(award.ns, scale), adjustedBam(award.ew, scale)];
  if ([open, closed].some((r) => r.status === 'cancelled')) return [0, 0];
  const raw = (r: Result, side: 'ns' | 'ew') => r.split?.[side].nsScore ?? r.nsScore;
  const points = (difference: number) =>
    difference > 0 ? scale.win : difference < 0 ? scale.loss : scale.draw;
  return [points(raw(open, 'ns') - raw(closed, 'ew')), points(raw(closed, 'ns') - raw(open, 'ew'))];
}
export function teamScoringLabel(event: TeamScoring) {
  const s = event.bam ?? defaultBam;
  if (event.teamFormat === 'jungle') return `叢林盃 · BAM 勝/和/負 ${s.win} / ${s.draw} / ${s.loss}`;
  return event.teamFormat === 'knockout' ? '純 IMP 淘汰賽' : event.teamMethod === 'bam'
    ? `Board-A-Match · 勝/和/負 ${s.win} / ${s.draw} / ${s.loss} VP`
    : 'IMP · WBF 20–0 VP';
}
