import { applyClubSeatCommand } from './club-seats';
import { applyRegistrationCommand } from './club-registration';
import { applyJungleSignup } from './jungle-registration';
import { applyJungle } from './jungle';
import { checkChicagoCommand, applyChicagoCommand } from './chicago';
import { applyKnockoutCommand } from './knockout';
import type { Mutation } from '../model';
import { applyRosterMutation, isRosterMutation } from '../roster-mutations';
import { applyCollectionCommand } from './collection';
import type { MutationContext } from './context';
import { applyDealsCommand } from './deals';
import { applyScheduleCommand } from './schedule';
import { applyScoresCommand } from './scores';
import { applySettingsCommand } from './settings';

export function dispatchMutation(context: MutationContext, command: Mutation) {
  checkChicagoCommand(context.event, command);
  if (isRosterMutation(command)) {
    context.detail = applyRosterMutation(context.event, command);
    return;
  }
  switch (command.action) {
    case 'jungle':
    case 'jungle-player':
      return applyJungle(context, command);
    case 'chicago-config':
    case 'chicago-next':
      return applyChicagoCommand(context, command);
    case 'review-publication':
      return; // Validated and applied after the review status is determined.
    case 'knockout-adjust':
    case 'knockout-overtime':
    case 'knockout-forfeit':
    case 'knockout-config':
    case 'knockout-round-name':
    case 'knockout-release':
    case 'knockout-carryover':
    case 'knockout-replace':
    case 'knockout-decide':
    case 'knockout-reopen':
      return applyKnockoutCommand(context, command);
    case 'results':
    case 'results-import':
    case 'penalty':
    case 'revoke-penalty':
    case 'split-contract':
    case 'clear-result':
    case 'adjusted-score':
    case 'ruling':
      return applyScoresCommand(context, command);
    case 'club-signup':
      return context.event.jungle ? applyJungleSignup(context, command) : applyRegistrationCommand(context, command);
    case 'club-issue':
    case 'club-registration':
    case 'registration-limit':
    case 'desk-add':
    case 'desk-rename':
    case 'desk-remove':
    case 'remove-pair':
    case 'revoke-pair':
      return applyRegistrationCommand(context, command);
    case 'club-seats-setup':
    case 'club-seat-fill':
    case 'club-register':
    case 'issue-seats':
      return applyClubSeatCommand(context, command);
    case 'club-config':
    case 'club-seat':
    case 'club-play':
    case 'club-complete-table':
    case 'club-finalize':
      return applyCollectionCommand(context, command);
    case 'round-control':
    case 'round-times-import':
    case 'team-setup-import':
    case 'round-timing':
    case 'swiss-config':
    case 'swiss-publish':
    case 'movement-plan':
    case 'movement':
      return applyScheduleCommand(context, command);
    case 'stage-archive':
    case 'settings':
      return applySettingsCommand(context, command);
    case 'board-publication':
    case 'public-timing':
    case 'pbn':
      return applyDealsCommand(context, command);
    default: {
      const unhandled: never = command;
      throw new Error('Unhandled mutation: ' + String(unhandled));
    }
  }
}
