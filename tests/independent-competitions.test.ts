import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent, applyMutation } from '../lib/events';
import { competitionCatalog, inheritCompetition } from '../lib/competitions';
import { createCompetition, updateCompetition, competitionSchema } from '../lib/competition-record';
import { project } from '../lib/scoring';
import { mutationSchema } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';

function setup() {
  const event = createEvent({ name: '俱樂部盃', kind: 'pairs', date: '2026-10-16', venue: '臺北', names: ['A', 'B', 'C', 'D'], rounds: 1, boardsPerRound: 2 });
  event.parentEventId = event.id;
  return { event, projection: project(event), requests: [] as string[] };
}
const command = (extra: object, revision = 1) => mutationSchema.parse({ action: 'settings', status: 'live', revision, requestId: randomUUID(), reason: '修改賽段資訊', ...extra });

test('empty competitions have independent metadata, no invented stage/date, and no public audit', () => {
  const record = createCompetition({ name: '空賽事', venue: '臺北' });
  const c = competitionCatalog([], [record])[0];
  assert.equal(c.name, '空賽事'); assert.equal(c.venue, '臺北');
  assert.deepEqual(c.stages, []); assert.deepEqual(c.dates, []);
  assert.equal(c.date, ''); assert.equal(c.endDate, '');
  assert.equal(competitionSchema.safeParse({ name: '空賽事', organizer: '自由填寫' }).success, false);
  assert.ok(!('audit' in c)); assert.ok(!('requests' in c));
  assert.equal(competitionSchema.safeParse({ name: '空賽事', date: '2026-10-16' }).success, false);
});

test('shared edits are idempotent, reject stale versions and leave stage names/dates/scores unchanged', () => {
  const stage = setup(), record = createCompetition({ name: '賽事名稱', venue: '臺北' }, stage.event.id);
  const input = { name: '新賽事名稱', venue: '新場地', revision: 1, requestId: randomUUID() };
  const updated = updateCompetition(record, input);
  assert.equal(updateCompetition(updated, input), updated);
  assert.throws(() => updateCompetition(updated, { ...input, requestId: randomUUID() }), /更新/);
  const inherited = inheritCompetition(stage, updated.competition);
  assert.equal(inherited.event.venue, '新場地');
  assert.equal(inherited.event.competition?.organizerName, undefined);
  assert.equal(inherited.event.name, stage.event.name);
  assert.equal(inherited.event.date, stage.event.date);
  assert.equal(inherited.event.revision, stage.event.revision);
  assert.deepEqual(inherited.event.results, stage.event.results);
  assert.equal(competitionCatalog([stage], [updated])[0].name, input.name);
});

test('stage rooms combine with the shared building and can be cleared', () => {
  const stage = setup(), record = createCompetition({ name: '俱樂部盃', venue: '共用地點' }, stage.event.id);
  for (const venue of ['704', '']) {
    const display = venue ? `共用地點 ${venue}` : '共用地點';
    const mutation = command({ venueOverride: venue });
    assert.equal(canMutate('admin', mutation), false); assert.equal(canMutate('director', mutation), true);
    const changed = applyMutation(stage, mutation);
    assert.equal(inheritCompetition(changed, record.competition).event.venue, display);
    assert.equal(competitionCatalog([changed], [record])[0].stages[0].venue, display);
    const reset = applyMutation(changed, command({ venueOverride: null }, changed.event.revision));
    assert.equal(reset.event.venueOverride, undefined);
    assert.equal(inheritCompetition(reset, record.competition).event.venue, '共用地點');
    assert.deepEqual(reset.event.assignments, stage.event.assignments);
  }
  const created = createEvent({ name: '另設場地', kind: 'teams', date: '2026-10-18', venue: '共用地點', venueOverride: '分館', names: ['甲', '乙', '丙'] });
  assert.equal(created.venueOverride, '分館');
  const withoutBuilding = createCompetition({ name: '無場館' }, stage.event.id);
  const roomOnly = applyMutation(stage, command({ venueOverride: '704' }));
  assert.equal(inheritCompetition(roomOnly, withoutBuilding.competition).event.venue, '704');
});

test('all stage names and date ranges can be edited independently', () => {
  const stage = setup();
  const renamed = applyMutation(stage, command({ stageName: '上午預賽', date: '2026-11-02', endDate: '2026-11-04' }));
  assert.equal(renamed.event.name, stage.event.name);
  assert.equal(renamed.event.stageName, '上午預賽');
  assert.deepEqual(renamed.event.results, stage.event.results);
  const record = createCompetition({ name: '俱樂部盃' }, stage.event.id);
  const c = competitionCatalog([renamed], [record])[0];
  assert.equal(c.date, '2026-11-02'); assert.equal(c.endDate, '2026-11-04');
  assert.equal(canMutate('admin', command({ stageName: '上午' })), false);
});
