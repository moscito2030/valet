import assert from 'node:assert/strict';
import test from 'node:test';
import { boardPassingGuides, type BoardPassingLocation } from '../lib/board-passing';
import { createEvent } from '../lib/domain/event-factory';
import { buildMovement, type PairMovementSettings } from '../lib/movement-plans';

function movement(id: string, tables: number, rounds: number, settings?: PairMovementSettings) {
  const event = createEvent({
    name: 'Board passing',
    kind: 'pairs',
    names: Array.from({ length: tables * 2 }, (_, i) => `Pair ${i + 1}`),
    venue: '',
    date: '2026-11-16',
    rounds,
    boardsPerRound: 2,
  });
  const { assignments, participants } = buildMovement(event, id, undefined, undefined, undefined, settings);
  return { assignments, participants, rounds };
}

type Stop = number | '甲' | '乙';

function location(stop: Stop): BoardPassingLocation {
  return typeof stop === 'number' ? { kind: 'table', table: String(stop) } : { kind: 'relay', relay: stop };
}

const movements: { id: string; rounds: number; cycle: Stop[] }[] = [
  // The 4-table template leaves a packet at the second relay for two rounds.
  { id: 'howell-4-7', rounds: 7, cycle: [1, 4, 3, '甲', 2, '乙', '乙'] },
  { id: 'howell-5-7', rounds: 7, cycle: [1, 5, 4, '甲', 3, 2, '乙'] },
  { id: 'mitchell', rounds: 5, cycle: [1, 5, 4, 3, 2] },
  { id: 'mitchell', rounds: 5, cycle: [1, 6, 5, 4, 3, 2] },
];

for (const { id, rounds, cycle } of movements) {
  const tableCount = cycle.filter((stop) => typeof stop === 'number').length;
  test(`${id} passes each packet around its ${tableCount}-table circuit`, () => {
    const schedule = movement(id, tableCount, rounds);
    const { assignments } = schedule;
    const rowAt = (round: number, table: number) =>
      assignments.find((row) => row.round === round && row.table === table)!;
    const guides = boardPassingGuides(schedule);
    assert.ok(guides);
    assert.equal(guides.size, rounds - 1);
    assert.equal(guides.has(rounds), false);
    for (const row of assignments) {
      const index = cycle.indexOf(Number(row.table));
      assert.notEqual(index, -1);
      if (row.round < rounds) {
        assert.deepEqual(guides.get(row.round)?.get(String(row.table)), {
          send: { boards: row.boards, to: location(cycle[(index + 1) % cycle.length]) },
          receive: {
            boards: rowAt(row.round + 1, Number(row.table)).boards,
            from: location(cycle[(index + cycle.length - 1) % cycle.length]),
          },
        });
      }
      for (let round = 1; round <= rounds; round++) {
        const stop = cycle[(index + round - row.round + cycle.length) % cycle.length];
        const observed = assignments.find((visit) => visit.round === round && visit.boards[0] === row.boards[0]);
        assert.equal(observed?.table, typeof stop === 'number' ? stop : undefined);
      }
    }
  });
}

test('relay names depend on the route, independent of packet order, board number and table type', () => {
  const settings = { groupOrder: [5, 2, 6, 1, 4, 7, 3] };
  const schedule = movement('howell-5-7', 5, 7, settings);
  const assignments = [...schedule.assignments].reverse().map((row) => ({
    ...row,
    table: row.round % 2 ? String(row.table) : row.table,
    boards: [...row.boards].reverse(),
  }));
  const guides = boardPassingGuides({ ...schedule, assignments });
  assert.deepEqual(guides?.get(1)?.get('1'), {
    send: { boards: [9, 10], to: { kind: 'table', table: '5' } },
    receive: { boards: [3, 4], from: { kind: 'relay', relay: '乙' } },
  });
  assert.deepEqual(guides?.get(1)?.get('4')?.send.to, { kind: 'relay', relay: '甲' });
});

test('barometer and shared physical copies do not establish a unique board route', () => {
  assert.equal(boardPassingGuides(movement('double-barometer', 4, 4)), undefined);
  assert.equal(boardPassingGuides(movement('howell-4-7', 4, 7, { barometer: true })), undefined);
  assert.equal(boardPassingGuides(movement('mitchell-relay', 6, 6)), undefined);
});

test('partial, overlapping, and inconsistent schedules do not establish a route', () => {
  const schedule = movement('howell-4-7', 4, 7);
  const [first, second, ...rest] = schedule.assignments;
  for (const invalid of [
    [second, ...rest],
    [{ ...first, table: String(second.table) }, second, ...rest],
    [{ ...first, boards: [first.boards[0], second.boards[0]] }, second, ...rest],
    [{ ...first, boards: second.boards }, { ...second, boards: first.boards }, ...rest],
  ]) {
    assert.equal(boardPassingGuides({ ...schedule, assignments: invalid }), undefined);
  }
});

test('relay routes must close as one circuit using at most two relay tables', () => {
  assert.equal(boardPassingGuides(movement('howell-6-10', 6, 10)), undefined);
  const { assignments } = movement('mitchell', 3, 3);
  const { participants, rounds } = movement('mitchell', 6, 3);
  const otherCircuit = assignments.map((row) => ({
    ...row,
    table: Number(row.table) + 3,
    boards: row.boards.map((board) => board + 6),
  }));
  assert.equal(boardPassingGuides({ assignments: [...assignments, ...otherCircuit], participants, rounds }), undefined);
});
