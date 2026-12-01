import assert from 'node:assert/strict';
import test from 'node:test';
import { canonical } from '../lib/canonical-json';
import { correctionDraftAction } from '../lib/correction-draft';

const original = canonical({ updatedAt: '2026-12-02T05:00:00.000Z', lead: 'SA' });
const changed = canonical({ updatedAt: '2026-12-02T05:00:00.000Z', lead: 'H2' });
const missing = canonical(undefined);

test('correction draft keeps edits when the selected result is unchanged or still missing', () => {
  assert.equal(correctionDraftAction(original, original, true), 'keep');
  assert.equal(correctionDraftAction(original, canonical({ lead: 'SA', updatedAt: '2026-12-02T05:00:00.000Z' }), false), 'keep');
  assert.equal(correctionDraftAction(missing, missing, true), 'keep');
});

test('correction draft resets a clean form after the selected result changes', () => {
  assert.equal(correctionDraftAction(original, changed, false), 'reset');
  assert.equal(correctionDraftAction(missing, changed, false), 'reset');
  assert.equal(correctionDraftAction(original, missing, false), 'reset');
});

test('correction draft reports a conflict when a dirty form has a changed, new or deleted result', () => {
  assert.equal(correctionDraftAction(original, changed, true), 'conflict');
  assert.equal(correctionDraftAction(missing, changed, true), 'conflict');
  assert.equal(correctionDraftAction(original, missing, true), 'conflict');
});

test('correction draft resets when the director switches boards', () => {
  assert.equal(correctionDraftAction(missing, missing, true, 'selection'), 'reset');
});

test('correction draft resets after a successful save even with the same result fingerprint', () => {
  assert.equal(correctionDraftAction(original, original, true, 'saved'), 'reset');
  assert.equal(correctionDraftAction(original, changed, true, 'saved'), 'reset');
});

test('correction draft resets when the director explicitly reloads the result', () => {
  assert.equal(correctionDraftAction(original, changed, true, 'reload'), 'reset');
});
