import test from 'node:test';
import assert from 'node:assert/strict';
import { recordClubConfirmationFailure } from '../lib/club-submit';
import { DomainError } from '../lib/domain-error';

test('confirmation audit failure leaves the original response reason available and skips score submissions', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const append = t.mock.fn(async () => { throw new Error('Failed to write'); });
  const error = new DomainError('連結無效或收分模式未開啟', 403);
  const tokenHash = 'a'.repeat(64);
  await recordClubConfirmationFailure({ confirm: false, round: 1 }, tokenHash, error, append);
  assert.equal(append.mock.callCount(), 0);
  await recordClubConfirmationFailure({ confirm: true, round: 1 }, tokenHash, error, append);
  assert.equal(append.mock.callCount(), 1);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(error.status, 403);
  assert.equal(error.message, '連結無效或收分模式未開啟');
});
