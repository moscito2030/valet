import type { PublicEvent } from './model';

export function scoreboardRound(
  event: Pick<PublicEvent, 'status' | 'currentRound' | 'rounds'>,
  selectedRound: number | null,
): number {
  if (selectedRound !== null && selectedRound >= 1 && selectedRound <= event.rounds) {
    return selectedRound;
  }

  const lastRound = Math.max(1, event.rounds);
  if (event.status !== 'live') return lastRound;

  // Between rounds, currentRound stays on the round that just ended.
  return Math.min(lastRound, Math.max(1, event.currentRound ?? 0));
}
