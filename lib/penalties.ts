import type { BridgeEvent, Penalty } from './model';

export function penaltyTotal(entries: Pick<Penalty, 'amount'>[] = []) {
  return entries.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0) / 100;
}

export function penaltyUnit(event: Pick<BridgeEvent, 'kind' | 'pairMethod'>) {
  return event.kind === 'teams' ? 'VP' : (event.pairMethod ?? 'mp') === 'mp' ? '百分點' : 'IMP';
}

export function penaltyRound(round: number | null) {
  return round === null ? '未記圈次' : `第 ${round} 圈`;
}
