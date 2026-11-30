import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Vercel functions run in Singapore', () => {
  assert.deepEqual(JSON.parse(readFileSync('vercel.json', 'utf8')).regions, ['sin1']);
});
