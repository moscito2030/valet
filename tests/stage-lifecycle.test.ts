import assert from 'node:assert/strict';
import test from 'node:test';
import { competitionStatusLabel } from '../lib/competitions';
import { createEvent, makeBoard } from '../lib/events';
import { eventIndex } from '../lib/event-index';
import { exportMovement, exportResultsCsv } from '../lib/imports';
import type { BridgeEvent } from '../lib/model';
import { planMovementImport } from '../lib/movement-import';
import { audienceEvent } from '../lib/read-models/public-event';
import { project } from '../lib/scoring';
import { stagePhase, stageRules, stageStatusLabel } from '../lib/stage-lifecycle';
import { createNormalizedRepository } from '../lib/storage/normalized';
import { insertTestStage } from './helpers/insert-stage';
import { apply, command, fixture as bracket, result } from './helpers/knockout';
import { createTestDb } from './helpers/sql';

const fixture = (kind: BridgeEvent['kind'] = 'pairs', count = 4) => createEvent({
  name: '星河盃', kind, date: '2027-01-10', venue: '',
  names: Array.from({ length: count }, (_, i) => '星河' + (i + 1)),
  rounds: 3, boardsPerRound: 1,
});
const plan = { action: 'movement-plan', plan: 'barometer', rounds: 3, boardsPerRound: 1 };
const control = (round: number, phase = 'playing') => ({ action: 'round-control', round, phase });
const settings = { action: 'settings', status: 'live' };
const rows = (event: BridgeEvent, round?: number) => event.assignments
  .filter(a => !round || a.round === round).map(a => result(a.id, a.boards[0]));
const move = (event: BridgeEvent, round: number, full = false) => ({
  action: 'movement',
  csv: exportMovement({ ...event, assignments: event.assignments
    .filter(a => full || a.round === round)
    .map(a => a.round === round ? { ...a, table: 'A' + a.table } : a) }),
});

test('multi-stage status counts only visible stages and distinguishes scheduled from started', () => {
  const preparing = { phase: 'preparing' as const, rounds: 3 };
  const playing = { ...preparing, phase: 'playing' as const };
  const done = { ...preparing, phase: 'finished' as const };
  const empty = { ...preparing, rounds: 0 };
  assert.equal(competitionStatusLabel({}, [empty, empty]), '待設定賽程');
  assert.equal(competitionStatusLabel({}, [empty, preparing]), '尚未開始');
  assert.equal(competitionStatusLabel({}, [preparing, preparing, { ...playing, stageArchived: true }]), '尚未開始');
  for (const stages of [[playing, preparing], [playing, done], [done, preparing]])
    assert.equal(competitionStatusLabel({}, stages), '進行中');
});

for (const mode of ['director', 'pair', 'table']) {
  test(`${mode}: start locks every scoring option, pause retains locks and withdrawal resets them`, () => {
    let event = apply(fixture(), plan);
    if (mode !== 'director') event = apply(event, { action: 'club-config', enabled: true, mode });
    assert.equal(stagePhase(event), 'preparing');
    const started = apply(event, control(1));
    for (const current of [started, apply(started, control(1, 'break'))]) {
      assert.equal(stagePhase(current), 'playing');
      assert.equal(stagePhase(audienceEvent(current)), 'playing');
      for (const option of [{ pairMethod: 'butler' }, { trim: 'one' }, { neuberg: true }, { adjustedSession: false }])
        assert.throws(() => apply(current, { ...settings, ...option }), /計分規則已鎖定/);
      assert.throws(() => apply(current, plan), /開賽前/);
      assert.throws(() => apply(current, move(current, 1)), /第 1 圈已開始/);
      const withdrawn = apply(current, control(0));
      assert.equal(stagePhase(withdrawn), 'preparing');
      assert.equal(apply(apply(withdrawn, plan), { ...settings, pairMethod: 'butler' }).pairMethod, 'butler');
    }
  });
}

for (const kind of ['pairs', 'teams'] as const) {
  test(`${kind}: CSV protects active rounds, preserves untouched rows and allows the next round during a break`, () => {
    const event = apply(fixture(kind), control(1));
    const unchanged = event.assignments.filter(a => a.round !== 3);
    const invalid = move(event, 1, true);
    assert.throws(() => planMovementImport(event, invalid.csv), /第 1 圈已開始/);
    assert.throws(() => apply(event, invalid), /第 1 圈已開始/);
    for (const full of [true, false]) {
      const changed = apply(event, move(event, 3, full));
      assert.deepEqual(changed.assignments.filter(a => a.round !== 3), unchanged);
      assert.ok(changed.assignments.filter(a => a.round === 3).every(a => String(a.table).startsWith('A')));
    }
    const settled = apply(event, { action: 'results', results: rows(event, 1) });
    assert.equal(settled.roundPhase, 'break');
    const changed = apply(settled, move(settled, 2));
    assert.deepEqual(changed.results, settled.results);
    const next = apply(changed, control(2));
    assert.throws(() => apply(next, move(next, 2)), /第 2 圈已開始/);
    const back = apply(next, control(1, 'break'));
    assert.equal(stagePhase(back), 'playing');
    assert.throws(() => apply(back, control(0)), /不能退圈/);
    assert.throws(() => apply(back, move(back, 1)), /第 1 圈已開始/);
    assert.doesNotThrow(() => apply(back, move(back, 2)));
  });
}

test('a started team event protects BAM and bye points even via CSV, while preserving future interleaved edits', () => {
  const event = apply(fixture('teams', 3), control(1));
  for (const option of [{ teamMethod: 'bam' }, { bam: { win: 4, draw: 2, loss: 0 } }])
    assert.throws(() => apply(event, { ...settings, ...option }), /計分規則已鎖定/);
  const csv = exportMovement({ ...event, assignments: event.assignments.filter(a => a.round === 3), byeVp: 9 });
  assert.throws(() => apply(event, { action: 'movement', csv }), /輪空 VP/);
  const cycle = apply(fixture('teams', 3), { ...plan, plan: 'team-interleaved-3', rounds: 4 });
  const playing = apply(cycle, { action: 'results', results: rows(cycle, 1) });
  assert.throws(() => apply(playing, move(playing, 1, true)), /第 1 圈已開始/);
  assert.deepEqual(apply(playing, move(playing, 3, true)).results, playing.results);
});

test('direct results, import or a ruling start play and clearing the last entry cannot unlock it', () => {
  const event = fixture();
  const first = rows(event)[0];
  const entry = { assignmentId: first.assignmentId, board: first.board };
  const played = apply(event, { action: 'results', results: [first] });
  for (const [add, clear] of [
    [{ action: 'results', results: [first] }, { action: 'clear-result' }],
    [{ action: 'results-import', csv: exportResultsCsv(played) }, { action: 'clear-result' }],
    [{ action: 'ruling', ...entry, cancelled: true }, { action: 'ruling', cancelled: false }],
    [{ action: 'adjusted-score', ...entry, award: { ns: 'A+', ew: 'A−' } }, { action: 'adjusted-score', award: null }],
  ]) {
    const started = apply(event, add);
    const cleared = apply(started, { ...entry, ...clear });
    assert.deepEqual(cleared.results, {});
    for (const current of [started, cleared]) {
      assert.equal(stagePhase(current), 'playing');
      assert.throws(() => apply(current, plan), /開賽前/);
      assert.throws(() => apply(current, move(current, 1)), /已開始/);
      assert.throws(() => apply(current, control(0)), /不能退圈/);
    }
  }
});

test('review locks the schedule even after clearing, keeps metadata and publication, finalization is irreversible', () => {
  const event = fixture();
  const results = rows(event);
  const review = apply(event, { action: 'results', results });
  const cleared = apply(review, { action: 'clear-result', assignmentId: results[0].assignmentId, board: 1 });
  assert.equal(stagePhase(cleared), 'review');
  assert.throws(() => apply(cleared, move(cleared, 3)), /不能匯入/);
  assert.throws(() => apply(cleared, { ...settings, status: 'review', neuberg: true }), /鎖定/);
  const corrected = apply(cleared, { action: 'results', results: [results[0]] });
  const published = apply(corrected, { action: 'board-publication', board: 1, published: true });
  const final = apply(published, { ...settings, stageName: '決賽', status: 'finished' });
  assert.equal(final.stageName, '決賽');
  for (const edit of [settings, { ...settings, status: 'review' }, { ...settings, status: 'finished', maxBoardNumber: 32 },
    { action: 'results', results }, { action: 'ruling', assignmentId: results[0].assignmentId, board: 1, cancelled: true }])
    assert.throws(() => apply(final, edit), /賽段已結束，成績已定案，不能更正/);
});

test('preparing Swiss and knockout stages keep their earlier scoring locks', () => {
  const teams = fixture('teams');
  const empty = { ...teams, rounds: 0, assignments: [], boards: [] };
  const swiss = apply(empty, { action: 'swiss-config', rounds: 2, boardsPerRound: 1, mode: 'current', byeVp: 12 });
  assert.equal(stageRules(swiss).scoringLock, null);
  const published = apply(swiss, { action: 'swiss-publish', round: 1, partial: false });
  for (const stage of [published, bracket()]) {
    assert.equal(stagePhase(stage), 'preparing');
    assert.throws(() => apply(stage, { ...settings, teamMethod: 'imp' }), /計分規則已鎖定/);
    assert.throws(() => apply(stage, plan));
  }
});

test('imported pairs at round zero retain public results, standings, hands and status in review and after finalization', () => {
  const event = fixture();
  event.boards = event.boards.map(b => ({ ...makeBoard(b.number), published: true }));
  const played = apply(event, { action: 'results', results: rows(event) });
  for (const status of ['review', 'finished'] as const) {
    const imported = { ...played, status, currentRound: 0, movementImported: true };
    const before = structuredClone(imported);
    const visible = audienceEvent(imported);
    assert.equal(stagePhase(imported), status);
    assert.equal(eventIndex({ event: imported, projection: project(imported) }).event.phase, status);
    assert.equal(stageStatusLabel(status, imported.rounds), status === 'review' ? '成績覆核中' : '已結束');
    assert.equal(visible.status, status);
    assert.equal(visible.currentRound, 0);
    assert.equal(visible.collectionProgress.round, 3);
    assert.deepEqual(visible.results, imported.results);
    assert.deepEqual(visible.projection, project(imported));
    assert.deepEqual(visible.assignments, audienceEvent(played).assignments);
    assert.deepEqual(visible.boards, audienceEvent(played).boards);
    assert.deepEqual(visible.boards.map(b => 'deal' in b && b.deal), imported.boards.map(b => b.deal));
    assert.deepEqual(imported, before);
  }
});

test('normalized catalog follows zero-score starts, withdrawals and implicit play without exposing results', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  let { event } = await insertTestStage(repo, fixture());
  const phase = async () => (await repo.listEventIndex())[0].event.phase;
  assert.equal(await phase(), 'preparing');
  for (const action of [control(1), control(0)]) {
    ({ event } = await repo.mutateEvent(event.id, command(event, action)));
    assert.equal(await phase(), stagePhase(event));
  }
  const { assignmentId, board } = rows(event)[0];
  ({ event } = await repo.mutateEvent(event.id, command(event, { action: 'ruling', assignmentId, board, cancelled: true })));
  assert.equal(event.currentRound, 0);
  assert.equal(await phase(), 'playing');
  assert.equal(stagePhase(audienceEvent(event)), 'playing');
  assert.deepEqual(audienceEvent(event).results, {});

  const imported = fixture();
  const completed = apply(imported, { action: 'results', results: rows(imported) });
  completed.currentRound = 0;
  completed.status = 'live';
  completed.club = { enabled: true, mode: 'table', confirmations: {}, finalized: [1, 2, 3], tokens: {} };
  const saved = await insertTestStage(repo, completed);
  assert.equal(stagePhase(saved.event), 'review');
  const index = (await repo.listEventIndex()).find(row => row.event.id === saved.event.id)!;
  assert.equal(index.event.phase, 'review');
  assert.equal(index.event.status, 'live');
});
