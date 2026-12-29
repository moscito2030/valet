import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { auditDays } from '../components/admin/audit-entries';
import { canSetupSeats, seatNames, seatPairingProblem } from '../lib/club-seats';
import { clubView } from '../lib/club-view';
import { applyMutation, createEvent } from '../lib/events';
import { createSchema, mutationSchema, type BridgeEvent } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { roundStartProblem } from '../lib/round-workflow';
import { storedWithProjection } from '../lib/scoring';
import { stageRules } from '../lib/stage-lifecycle';

const base = { name: '測試位子', date: '2026-12-22', venue: '', names: [], kind: 'pairs' as const };
const setup = (seatCount: number) => ({ action: 'club-seats-setup', seatCount });
const fill = (i: number, names = ['測試甲' + i, '測試乙' + i]) => ({
  action: 'club-seat-fill',
  participantId: 'p' + i,
  names,
});
const plan = { action: 'movement-plan', plan: 'barometer', rounds: 2, boardsPerRound: 1 };
const start = { action: 'round-control', round: 1, phase: 'playing' };
const hash = () => randomBytes(32).toString('hex');

function command(payload: object, revision = 1) {
  return mutationSchema.parse({
    revision,
    reason: '測試位子',
    requestId: randomUUID(),
    ...payload,
  });
}

function change(event: BridgeEvent, payload: object) {
  return applyMutation(storedWithProjection(event, []), command(payload, event.revision)).event;
}

test('only empty pairs stages accept a seat count within the limits for their mode', () => {
  for (const [options, min] of [
    [{}, 4],
    [{ rankingMode: 'double' }, 6],
    [{ gameMode: 'chicago' }, 2],
  ] as const) {
    const event = createEvent({ ...base, ...options });
    assert.equal(canSetupSeats(event), true);
    for (const seatCount of [min, 7, 79, 80]) {
      const created = createEvent({ ...base, ...options, seatCount });
      const configured = change(event, setup(seatCount));
      assert.equal(created.club?.seats?.length, seatCount);
      assert.deepEqual(created.club, configured.club);
      assert.equal(created.club?.mode, 'pair');
      assert.equal(created.club?.enabled, true);
      assert.equal(created.participants.length, 0);
      assert.equal(stageRules(created).canSetupParticipants, false);
      assert.throws(() => change(created, { action: 'participants-setup', names: [] }));
    }
    for (const seatCount of [0, min - 1, 6.5, 81]) {
      assert.throws(() => createEvent({ ...base, ...options, seatCount }));
      assert.throws(() => change(event, setup(seatCount)));
    }
  }
  const names = ['測試一', '測試二', '測試三', '測試四'];
  for (const invalid of [
    { kind: 'teams' },
    { names },
    { boardsPerRound: 1 },
    { rounds: 1, boardsPerRound: 1 },
    { movementPlan: 'double-mitchell' },
  ])
    assert.equal(createSchema.safeParse({ ...base, seatCount: 6, ...invalid }).success, false);
  for (const event of [createEvent({ ...base, kind: 'teams' }), createEvent({ ...base, names })])
    assert.throws(() => change(event, setup(6)));
  const manual = change(createEvent(base), { action: 'participants-setup', names });
  assert.equal(manual.club, undefined);
  assert.equal(seatPairingProblem(manual), null);
  assert.ok(change(manual, plan).assignments.length);
});

test('only the initial seat setup takes the selected ranking mode, without relaxing manual rosters', () => {
  const blank = createEvent(base);
  const double = { rankingMode: 'double' as const };
  const names = Array.from({ length: 7 }, (_, i) => `測試甲${i} / 測試乙${i}`);
  assert.throws(() => createEvent({ ...base, ...double, names }));
  assert.throws(() => change(blank, { action: 'participants-setup', ...double, names }));
  assert.throws(() => change(blank, { ...setup(5), ...double }), /6 到 80/);
  const seats = change(blank, { ...setup(7), ...double });
  assert.equal(seats.rankingMode, 'double');
  assert.throws(() => change(seats, { ...setup(6), rankingMode: 'single' }));
  assert.throws(() =>
    change(createEvent({ ...base, gameMode: 'chicago' }), { ...setup(7), ...double }),
  );
  const single = change(createEvent({ ...base, ...double }), {
    ...setup(5),
    rankingMode: 'single',
  });
  assert.equal(single.rankingMode, 'single');
});

for (const gameMode of ['bridge', 'minibridge'] as const)
  for (const pairMethod of ['mp', 'crossimp', 'butler'] as const)
    for (const rankingMode of ['single', 'double'] as const)
      test(`${gameMode} ${pairMethod} ${rankingMode}: order, pairing guard and permanent name lock`, () => {
        let e = createEvent({ ...base, gameMode, pairMethod, rankingMode, seatCount: 6 });
        for (const i of [6, 5, 1, 3, 2]) e = change(e, fill(i));
        assert.deepEqual(
          e.participants.map((p) => p.id),
          ['p1', 'p2', 'p3', 'p5', 'p6'],
        );
        assert.equal(e.participants[3].group, rankingMode === 'double' ? 'EW' : undefined);
        assert.equal(roundStartProblem(e, 1), '請先填寫位子 4 的姓名');
        for (const blocked of [plan, { action: 'movement', csv: '測試' }, start])
          assert.throws(() => change(e, blocked), /位子 4/);
        assert.equal(e.assignments.length, 0);
        assert.equal(e.boards.length, 0);
        assert.equal(e.club?.firstRoundPaired, undefined);
        e = change(e, fill(4));
        const rename = { action: 'pair-name', participantId: 'p6', name: '測試單名' };
        e = change(e, rename);
        assert.throws(() => change(e, plan), /位子 6/);
        e = change(e, { ...rename, name: '測試丙／測試丁' });
        assert.equal(seatPairingProblem(e), null);
        assert.deepEqual(seatNames(e, e.club!.seats![5]), ['測試丙', '測試丁']);
        assert.throws(() => change(e, { ...plan, boardsPerRound: 0 }));
        assert.ok(clubView(e, 'p6').registration);
        e = change(e, rankingMode === 'double' ? { ...plan, plan: 'double-mitchell' } : plan);
        assert.equal(e.currentRound, 0);
        assert.equal(e.club?.firstRoundPaired, true);
        assert.equal(clubView(e, 'p6').registration, undefined);
        assert.throws(() => change(e, setup(8)));
        assert.throws(() => change(e, fill(1)), /第一圈配對/);
        e = change(e, rename);
        assert.equal(seatPairingProblem(e), null);
        e = change(e, start);
        assert.equal(clubView(e, 'p6').pairName, rename.name);
        e = change(e, { ...start, round: 0 });
        assert.equal(clubView(e, 'p1').registration, undefined);
        assert.throws(() => change(e, fill(1)), /第一圈配對/);
      });

test('seat writes use strict, role-specific commands and one reversible pair name', () => {
  const initial = createEvent({ ...base, seatCount: 4 });
  const e = change(initial, fill(2, [' 測試甲 ', ' 測試乙 ']));
  assert.equal(e.participants[0].name, '測試甲 / 測試乙');
  for (const names of [
    ['測試甲'],
    ['', '乙'],
    ['甲', '  '],
    ['甲／乙', '丙'],
    ['甲'.repeat(57), '乙'],
  ])
    assert.throws(() => change(e, fill(1, names)));
  assert.throws(() => change(e, fill(1, ['測試甲', '測試乙'])), /不可重複/);
  assert.doesNotThrow(() => change(e, fill(1, ['測試甲', '測試甲'])));
  assert.throws(() => change(e, fill(5)));
  for (const payload of [setup(5), fill(1)]) {
    assert.ok(canMutate('director', command(payload)));
    assert.equal(canMutate('admin', command(payload)), false);
  }
  for (const payload of [
    { action: 'issue-seats', cards: [{ participantId: 'p1', tokenHash: hash() }] },
    { action: 'club-register', tokenHash: hash(), nameVersion: 1, names: ['測試甲', '測試乙'] },
  ])
    assert.equal(canMutate('director', command(payload)), false);
  for (const payload of [{ enabled: false }, { enabled: true, mode: 'table' }])
    assert.throws(() => change(e, { action: 'club-config', ...payload }));
});

test('reducing seats removes the highest numbers, preserves lower cards and recalculates groups', () => {
  let e = change(createEvent({ ...base, rankingMode: 'double' }), setup(8));
  const cards = e.club!.seats!.map(({ participantId }) => ({ participantId, tokenHash: hash() }));
  e = change(e, { action: 'issue-seats', cards });
  for (const i of [8, 4, 2]) e = change(e, fill(i));
  const before = e.club!;
  assert.equal(e.participants[1].group, 'NS');
  const withPenalty = {
    ...e,
    penalties: { p8: [{ id: 'test', round: 1, amount: 1, reason: '測試' }] },
  };
  assert.throws(() => change(withPenalty, setup(6)), /判罰/);
  e = change(e, setup(6));
  assert.deepEqual(
    e.participants.map((p) => p.id),
    ['p2', 'p4'],
  );
  assert.equal(e.participants[1].group, 'EW');
  assert.deepEqual(e.club!.seats, before.seats!.slice(0, 6));
  assert.ok(cards.slice(0, 6).every((c) => e.club!.tokens[c.participantId] === c.tokenHash));
  e = change(e, setup(8));
  assert.equal(Object.keys(e.club!.tokens).length, 6);
  assert.ok(e.club!.seats![7].nameVersion > before.seats![7].nameVersion);
  const entries = [...auditDays(e, e.audit).values()].flat();
  assert.ok(entries.some((row) => row.headline === '裁判簽發位子 1-8 連結'));
  assert.ok(entries.some((row) => row.headline === '裁判代填位子 4 姓名'));
  assert.ok(entries.some((row) => row.content === '位子數 8 → 6'));
});

test('Chicago locks registration for every card, including the bye, on the first successful pairing', () => {
  let e = createEvent({ ...base, gameMode: 'chicago', seatCount: 3 });
  e = change(change(e, fill(3)), fill(1));
  assert.throws(() => change(e, { action: 'chicago-next' }), /位子 2/);
  assert.equal(e.assignments.length, 0);
  assert.equal(e.boards.length, 0);
  assert.equal(clubView(e, 'p2').standings, undefined);
  e = change(change(e, fill(2)), { action: 'chicago-next' });
  assert.equal(e.currentRound, 1);
  assert.deepEqual([e.assignments[0].ns, e.assignments[0].ew], ['p1', 'p2']);
  assert.equal(e.club!.firstRoundPaired, true);
  assert.equal(clubView(e, 'p3').registration, undefined);
  assert.equal(clubView(e, 'p3').assignment, undefined);
  assert.throws(() => change(e, fill(3)), /第一圈配對/);
});
