import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardResultCounts } from '../lib/result-status';

test('dashboard counts every stored result, including both cancellation statuses', () => {
  // Board 3 has no stored result.
  const results = {
    1: { status: 'played' },
    2: { status: 'cancelled' },
    4: { status: 'average' },
    5: { status: 'adjusted' },
  } as const;

  assert.deepEqual(dashboardResultCounts(Object.values(results)), { validResults: 4, cancelledResults: 2 });
  assert.deepEqual(dashboardResultCounts([]), { validResults: 0, cancelledResults: 0 });
});
