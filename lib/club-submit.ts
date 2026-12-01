import { ZodError } from 'zod';
import { DomainError } from './domain-error';
import { resultKey, type BridgeEvent, type ResultInput } from './model';

export type ClubConfirmationFailure = {
  at: string;
  round: number | null;
  tokenHash: string | null;
  reason: string;
};

export async function recordClubConfirmationFailure(
  body: unknown,
  tokenHash: string | null,
  error: unknown,
  append: (failure: ClubConfirmationFailure) => Promise<void>,
) {
  if (!body || typeof body !== 'object' || !('confirm' in body) || body.confirm !== true) return;
  const round = 'round' in body && typeof body.round === 'number' &&
    Number.isSafeInteger(body.round) && body.round > 0 ? body.round : null;
  const reason = error instanceof DomainError ? error.message
    : error instanceof ZodError ? '確認資料格式錯誤' : '伺服器處理失敗';
  try {
    await append({ at: new Date().toISOString(), round, tokenHash, reason });
  } catch {
    console.error('Failed to record club confirmation failure');
  }
}

export function resultUpdatedAt(
  event: Pick<BridgeEvent, 'results'>,
  result?: Pick<ResultInput, 'assignmentId' | 'board'>,
) {
  if (!result) return undefined;
  return event.results[resultKey(result.assignmentId, result.board)]?.updatedAt ?? '';
}

// A phone retry may repeat a score only when that cell is still the version the phone edited.
// Another table's write can move the stage revision without changing this cell.
export function staleClubResult(current: string | undefined, base: string | undefined) {
  return base !== undefined && current !== undefined && current !== base;
}

export function isStageRevisionConflict(error: unknown) {
  return error instanceof DomainError && error.status === 409 && error.code === 'stage-revision';
}
