import { sideNames } from './board-labels';
import type { ClubView } from './club-view';
import type { Result } from './model';

export function collectionScoreSide(data: Pick<ClubView, 'role'>): 'NS' | 'EW' {
  return data.role === 'confirm' ? 'EW' : 'NS';
}
export function collectionScoreLabel(result: Pick<Result, 'nsScore' | 'split'>, side: 'NS' | 'EW', labels = sideNames) {
  const score = side === 'NS' ? result.split?.ns.nsScore ?? result.nsScore : -(result.split?.ew.nsScore ?? result.nsScore);
  return `${labels[side]} ${score > 0 ? '+' : ''}${score}`;
}
