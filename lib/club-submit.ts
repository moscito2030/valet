import { ZodError } from 'zod';
import { DomainError } from './domain-error';

export type ClubConfirmationFailure = {
  at: string;
  round: number | null;
  tokenHash: string;
  reason: string;
};

export async function recordClubConfirmationFailure(
  body: unknown,
  tokenHash: string,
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
