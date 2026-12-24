import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { applyMutation, createEvent } from '../lib/events';
import { resultKey } from '../lib/model';
import { dashboardResultCounts } from '../lib/result-status';
import { project } from '../lib/scoring';

test('dashboard counts scheduled slots across rounds and tables, including unplayed slots', () => {
  const assignments = [1, 2].flatMap((round) => [1, 2].map((table) => ({
    id: `r${round}t${table}`, matchId: `m${round}-${table}`, round, table, boards: [1, 2],
  })));
  const results = {
    [resultKey('r1t1', 1)]: { status: 'played' },
    [resultKey('r1t1', 2)]: { status: 'cancelled' },
    [resultKey('r1t2', 1)]: { status: 'average' },
    [resultKey('r2t1', 2)]: { status: 'adjusted' },
  } as const;

  assert.deepEqual(dashboardResultCounts({ assignments, results }), {
    validResults: 4, cancelledResults: 2, expectedResults: 8,
  });
});

test('empty schedule has no expected or valid results', () => {
  assert.deepEqual(dashboardResultCounts({ assignments: [], results: {} }), {
    validResults: 0, cancelledResults: 0, expectedResults: 0,
  });
});

test('a knockout forfeit exempts only the slots without results', () => {
  let event = createEvent({
    name: '純 IMP', kind: 'teams', teamFormat: 'knockout', teamMethod: 'imp',
    names: ['A', 'B'], date: '2026-11-30', venue: '',
  });
  const mutate = (command: { action: 'knockout-config'; seeds:string[]; rounds:{segments:number[]}[] } | { action: 'knockout-forfeit'; matchId: string; loser: string; withdraw: boolean }) =>
    applyMutation({ event, projection: project(event), requests: [] }, {
      ...command, revision: event.revision, requestId: randomUUID(), reason: '裁判測試',
    }).event;
  event = mutate({ action: 'knockout-config',seeds:['t1','t2'],rounds:[{segments:[2]}] });
  const { id, boards: [board] } = event.assignments[0];
  event.results[resultKey(id, board)] = {
    assignmentId: id, board, level: 1, strain: 'NT', declarer: 'N',
    doubled: 1, tricks: 7, lead: '', nsScore: 90, updatedAt: '',
  };
  event = mutate({ action: 'knockout-forfeit', matchId: 'r1m1', loser: 't1', withdraw: false });
  const counts = dashboardResultCounts(event);
  assert.deepEqual(counts, { validResults: 1, cancelledResults: 0, expectedResults: 1 });
  assert.equal(counts.expectedResults, project(event).expected);
});
