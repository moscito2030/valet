import type { InteractiveMutation, Mutation } from './model';
import type { SessionRole } from './session-token';
// Every mutation must declare its role requirement; new actions fail type checking until classified.
const access: Record<Mutation['action'], 'staff' | 'director' | 'club'> = {
  'adjusted-score': 'director',
  'knockout-adjust': 'director',
  'knockout-overtime': 'director',
  'knockout-forfeit': 'director',
  'knockout-config': 'director',
  'knockout-publish': 'director',
  'knockout-round-name': 'director',
  'knockout-release': 'director',
  'knockout-replace': 'director',
  'knockout-carryover': 'director',
  'knockout-decide': 'director',
  'knockout-reopen': 'director',
  'stage-archive': 'director',
  'pair-name': 'director',
  'participants-setup': 'director',
  'rosters-import': 'director',
  'lineups-import': 'director',
  'results-import': 'director',
  'round-times-import': 'director',
  'movement-plan': 'director',
  'swiss-config': 'director',
  'swiss-publish': 'director',
  'team-roster': 'director',
  'table-lineup': 'staff',
  'competition-settings': 'director',
  'club-config': 'club',
  'club-play': 'club',
  'club-finalize': 'club',
  'club-complete-table': 'club',
  'round-control': 'director',
  'round-timing': 'director',
  'board-publication': 'director',
  'review-publication': 'director',
  'public-timing': 'director',
  'split-contract': 'director',
  'clear-result': 'staff',
  ruling: 'staff',
  penalty: 'staff',
  results: 'staff',
  settings: 'staff',
  pbn: 'director',
  movement: 'director',
};
export function canMutate(role: SessionRole | null, command: InteractiveMutation) {
  if (!role || access[command.action] === 'club') return false;
  if (access[command.action] === 'director' || command.reviewPublication !== undefined)
    return role === 'director';
  if (
    command.action === 'settings' &&
    (command.status === 'finished' ||
      command.teamMethod !== undefined ||
      command.bam !== undefined ||
      command.pairMethod !== undefined ||
      command.trim !== undefined ||
      command.neuberg !== undefined ||
      command.adjustedSession !== undefined ||
      command.name !== undefined ||
      command.maxBoardNumber !== undefined ||
      command.removeProvisionalVp !== undefined ||
      command.audienceRefreshSeconds !== undefined ||
      command.danmakuDefaultEnabled !== undefined ||
      command.showScoreCandles !== undefined ||
      command.stageName !== undefined ||
      command.date !== undefined ||
      command.endDate !== undefined ||
      command.venueOverride !== undefined)
  )
    return role === 'director';
  return true;
}
