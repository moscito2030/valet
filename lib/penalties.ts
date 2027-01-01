import type { BridgeEvent, Penalty } from './model';

export function penaltyTotal(entries: Pick<Penalty, 'amount'>[] = []) {
  return entries.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0) / 100;
}

export function penaltyUnit(event: Pick<BridgeEvent, 'kind' | 'pairMethod' | 'chicago' | 'teamFormat'>) {
  if (event.chicago) return '資產';
  if (event.teamFormat === 'jungle') return 'BAM';
  return event.kind === 'teams' ? 'VP' : (event.pairMethod ?? 'mp') === 'mp' ? '百分點' : 'IMP';
}

export function penaltyRound(round: number) {
  return `第 ${round} 圈`;
}
