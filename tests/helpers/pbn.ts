import assert from 'node:assert/strict';
import { PbnConfirmationRequired } from '../../lib/mutations/deals';

export function confirmScoredPbn(attempt: () => unknown, boards: number[]) {
  try {
    attempt();
  } catch (error) {
    assert.ok(error instanceof PbnConfirmationRequired);
    assert.equal(error.status, 409);
    assert.deepEqual(error.preview.scoredBoards, boards);
    return { confirmScored: true, scoredConfirmation: error.preview.scoredConfirmation };
  }
  assert.fail('Expected a scored-board warning before importing PBN');
}
