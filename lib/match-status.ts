import type { MatchScore, PublicEvent } from './model';

export function matchStatus(event: PublicEvent, match: MatchScore, round = match.round) {
  if (match.confirmed) return '已確認';
  if (round > (event.currentRound ?? 0) && !event.additionalStartedRounds?.includes(round))
    return '尚未開始';
  return `已比對 ${match.completed} / ${match.total} 副`;
}
