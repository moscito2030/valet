import { sideNames } from './board-labels';
import type { ClubView } from './club-view';
import type { Result } from './model';
import { signed } from './score-format';

export function collectionScoreSide(data: Pick<ClubView, 'role'>): 'NS' | 'EW' {
  return data.role === 'confirm' ? 'EW' : 'NS';
}
export function collectionScoreText(result: Pick<Result, 'nsScore' | 'split'>, side: 'NS' | 'EW') {
  const score = side === 'NS' ? result.split?.ns.nsScore ?? result.nsScore : -(result.split?.ew.nsScore ?? result.nsScore);
  return signed(score);
}
export function collectionScoreLabel(result: Pick<Result, 'nsScore' | 'split'>, side: 'NS' | 'EW', labels = sideNames) {
  return `${labels[side]} ${collectionScoreText(result, side)}`;
}
