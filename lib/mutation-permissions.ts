import { changesScoring } from './stage-lifecycle';
import type { BridgeEvent, InteractiveMutation, Mutation } from './model';
import { DomainError } from './domain-error';
import type { SessionRole } from './session-token';
// Every mutation must declare its role requirement; new actions fail type checking until classified.
const access: Record<Mutation['action'], 'staff' | 'director' | 'club'> = {
  jungle: 'club',
  'jungle-player': 'club',
  'adjusted-score': 'director',
  'knockout-adjust': 'director',
  'knockout-overtime': 'director',
  'knockout-forfeit': 'director',
  'knockout-config': 'director',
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
  'team-setup-import': 'director',
  'lineups-import': 'director',
  'results-import': 'director',
  'round-times-import': 'director',
  'movement-plan': 'director',
  'chicago-config': 'director',
  'chicago-next': 'director',
  'swiss-config': 'director',
  'swiss-publish': 'director',
  'team-roster': 'director',
  'table-lineup': 'staff',
  'club-seats-setup': 'director',
  'club-seat-fill': 'director',
  'club-register': 'club',
  'club-signup': 'club',
  'club-issue': 'club',
  'club-registration': 'director',
  'registration-limit': 'director',
  'desk-add': 'director',
  'desk-rename': 'director',
  'desk-remove': 'director',
  'remove-pair': 'director',
  'revoke-pair': 'director',
  'issue-seats': 'club',
  'club-config': 'club',
  'club-seat': 'club',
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
  'revoke-penalty': 'staff',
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
      changesScoring(command) ||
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

// The route checks roles before the stage is loaded. Staff may edit the
// movement description in ordinary stages, but only directors can in Jungle.
export function checkJungleSettingsAccess(event: BridgeEvent, command: InteractiveMutation, director: boolean) {
  if (event.jungle && !director && ['settings', 'round-timing', 'round-times-import'].includes(command.action))
    throw new DomainError('此操作需要裁判權限', 403);
}
