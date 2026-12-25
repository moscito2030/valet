import { boardRange } from '../board-groups';
import { numberBoardSlots } from '../domain/board-slots';
import { DomainError } from '../domain-error';
import type { BoardNumberChange, Mutation } from '../model';
import type { MutationContext } from './context';
import { rescoreResult } from './scored-input';

type Settings = Extract<Mutation, { action: 'settings' }>;
type ScoreChange = {
  assignmentId: string;
  side?: 'ns' | 'ew';
  before: number;
  after: number;
};
export type BoardNumberPreview = {
  confirmation: NonNullable<Settings['confirmBoardNumber']>;
  boards: (BoardNumberChange & { received: number; scores: ScoreChange[] })[];
};

export class BoardNumberConfirmationRequired extends DomainError {
  constructor(public preview: BoardNumberPreview) {
    super('請確認變更最大牌號。', 409, 'board-number-confirmation-required');
  }
}

export function applyBoardNumber(
  context: MutationContext, maxBoardNumber: number, confirmation: Settings['confirmBoardNumber'],
) {
  const { event, changes, at } = context;
  const { boards, affected } = numberBoardSlots(event, maxBoardNumber);
  if (affected.length && event.status === 'finished')
    throw new DomainError('賽段已定案，不能變更已匯入或已收分牌局的發牌者或身價。');

  // Settings require the full stage revision, checked again under the storage lock.
  const confirmed = confirmation?.revision === event.revision && confirmation.maxBoardNumber === maxBoardNumber;
  const preview: BoardNumberPreview = {
    confirmation: { revision: event.revision, maxBoardNumber },
    boards: affected.map(change => ({ ...change, received: 0, scores: [] })),
  };
  const byNumber = new Map(preview.boards.map(change => [change.number, change]));
  for (const [key, before] of Object.entries(event.results)) {
    const change = byNumber.get(before.board);
    if (!change) continue;
    change.received++;
    const after = rescoreResult(before, event, change.after.vulnerability, change.before.vulnerability);
    if (after === before) continue;
    if (confirmed) {
      const updated = { ...after, updatedAt: at };
      changes.push({ key, before, after: updated });
      event.results[key] = updated;
      continue;
    }
    const { assignmentId } = before;
    if (after.nsScore !== before.nsScore)
      change.scores.push({ assignmentId, before: before.nsScore, after: after.nsScore });
    if (before.split && after.split) {
      for (const side of ['ns', 'ew'] as const) {
        const from = before.split[side].nsScore, to = after.split[side].nsScore;
        if (from !== to) change.scores.push({ assignmentId, side, before: from, after: to });
      }
    }
  }
  if (affected.length && !confirmed) throw new BoardNumberConfirmationRequired(preview);

  const previous = event.maxBoardNumber ?? (event.kind === 'pairs' ? 0 : 32);
  event.boards = boards;
  event.maxBoardNumber = maxBoardNumber;
  if (affected.length) context.boardNumberChanges = affected;
  return `最大牌號 ${previous || '無上限'} → ${maxBoardNumber || '無上限'}` +
    (affected.length ? `，裁判已確認流水牌號 ${boardRange([...byNumber.keys()])}` : '');
}
