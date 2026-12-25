import { createTestDb } from './helpers/sql';
import { insertTestStage } from './helpers/insert-stage';
import { createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
import { readProgress } from '../lib/storage/progress';
import { audienceEvent } from '../lib/read-models/public-event';
import { mergeEventProgress } from '../lib/round-progress';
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
    [resultKey('r1t2', 1)]: { status: 'cancelled' },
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

test('B9 VP-only progress counts hidden contracts and cancellations in review and final standings', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  for (const status of ['review', 'finished'] as const) {
    const event = createEvent({ name: '收分', kind: 'teams', names: ['A', 'B'],
      date: '2026-12-01', venue: '', rounds: 1, boardsPerRound: 2 });
    event.status = status;
    for (const board of event.boards) board.publishedVp = true;
    for (const a of event.assignments) for (const board of a.boards)
      event.results[resultKey(a.id, board)] = {
        assignmentId: a.id, board, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7,
        lead: '', nsScore: 90, updatedAt: event.updatedAt, status: board === 2 ? 'cancelled' : 'played',
      };
    await insertTestStage(repo, event);
    const progress = await (await readProgress(sql, event.id, null, false)).json();
    const snapshot = await (await readScoreboard(sql, event.id, null, false)).json();
    assert.doesNotMatch(JSON.stringify(progress), /nsScore|declarer|tricks|strain/);
    for (const view of [audienceEvent(event), mergeEventProgress(snapshot, progress)]) {
      assert.deepEqual(view.results, {});
      assert.ok(view.projection.matches[0].vpA != null);
      assert.deepEqual(dashboardResultCounts(view), { validResults: 4, cancelledResults: 2, expectedResults: 4 });
    }
  }
});
