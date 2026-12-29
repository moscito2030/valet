import { reviewKnockoutOutcomes } from '../knockout-display';
import { boardRange } from '../board-groups';
import { reviewBoardGroups } from '../board-publication-ready';
import { boardPublicationFlag, boardPublicationItems, teamBoardPublication } from '../board-publication';
import { DomainError } from '../domain-error';
import type { BridgeEvent, InteractiveMutation } from '../model';
import { stagePhase } from '../stage-lifecycle';

export class ReviewPublicationRequired extends DomainError {
  constructor(public groups: number[][], public reviewKnockout?: string[]) {
    super('請確認是否公開已完成的牌組。', 409, 'review-publication-required');
  }
}

export function applyReviewPublication(
  before: BridgeEvent,
  event: BridgeEvent,
  command: InteractiveMutation,
  clientRevision: number,
) {
  if (event.chicago) return;
  const choice = command.reviewPublication;
  const standalone = command.action === 'review-publication';
  const enteringReview = before.status === 'live' && event.status === 'review';
  if (!standalone && (choice === undefined || (choice === 'prompt' && !enteringReview))) return;
  if (standalone ? stagePhase(before) !== 'review' : !enteringReview)
    throw new DomainError('賽段覆核狀態已變更，請重新載入後核對。', 409, 'review-publication-changed');

  const groups = reviewBoardGroups(event);
  if (!standalone && choice === 'prompt' && !groups.length) return;
  if (clientRevision !== before.revision)
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  if (standalone) return publishReviewGroups(event, groups, command.publishGroups);
  if (choice === 'prompt')
    // The last decision has only been applied to this detached copy.
    throw new ReviewPublicationRequired(
      groups.map((group) => group.map((board) => board.number)),
      reviewKnockoutOutcomes(event),
    );
  if (choice?.publishGroups.length) return publishReviewGroups(event, groups, choice.publishGroups);
  // Only an explicit skip is evidence of a decision. Older entries without a choice stay unchanged.
  if (choice && groups.length) return '暫不公開';
}

function publishReviewGroups(
  event: BridgeEvent,
  groups: ReturnType<typeof reviewBoardGroups>,
  publishGroups: number[],
) {
  const selected = new Set(publishGroups);
  if (selected.size !== groups.length || groups.some((group) => !selected.has(group[0].number)))
    throw new DomainError('可公開牌組已變更，請重新載入後核對。', 409, 'review-publication-changed');
  if (event.knockout) for (const round of event.knockout.rounds)
    for (const match of round.matches) if (match.decision) match.decision.published = true;
  const boards = groups.flat();
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  for (const board of boards) {
    if (!publication) {
      board.published = true;
      continue;
    }
    for (const item of boardPublicationItems) {
      if (publication.requiresFlag(board.number, item) && publication.eligible(board.number, item))
        board[boardPublicationFlag[item]] = true;
    }
  }
  return `公開成績與牌型 ${boardRange(boards.map((board) => board.number))}`;
}
