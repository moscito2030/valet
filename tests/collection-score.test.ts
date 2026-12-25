import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionScoreSide, collectionScoreLabel } from '../lib/collection-score';
import type { Result } from '../lib/model';
test('personal cards show their side, shared tablets keep the same perspective', () => {
  assert.equal(collectionScoreSide({role:'input'}),'NS');
  assert.equal(collectionScoreSide({role:'confirm'}),'EW');
  assert.equal(collectionScoreSide({role:'shared'}),'NS');
});
test('collection score uses correct split award rather than negating the other side award', () => {
  assert.equal(collectionScoreLabel({nsScore:70},'EW'),'東西 -70');
  assert.equal(collectionScoreLabel({nsScore:-50},'EW'),'東西 +50');
  assert.equal(collectionScoreLabel({nsScore:0},'EW'),'東西 0');
  const split={ns:{nsScore:110},ew:{nsScore:-50}} as Result['split'];
  assert.equal(collectionScoreLabel({nsScore:110,split},'NS'),'南北 +110');
  assert.equal(collectionScoreLabel({nsScore:110,split},'EW'),'東西 +50');
});
