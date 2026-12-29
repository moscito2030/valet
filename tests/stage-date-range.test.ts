import { createCompetition } from '../lib/competition-record';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { act, createElement } from 'react';
import { InformationPanel } from '../components/admin/InformationPanel';
import { EventCalendar } from '../components/event-calendar';
import { CreateStageDialog } from '../components/event-dialogs';
import { withRenderedView } from './helpers/render-view';
import { createEvent, applyMutation } from '../lib/events';
import { mutationSchema, type StoredEvent } from '../lib/model';
import { competitionCatalog, inheritCompetition } from '../lib/competitions';
import { eventIndex } from '../lib/event-index';
import { project } from '../lib/scoring';
import { canMutate } from '../lib/mutation-permissions';
import { dateRangeLabel, dateRangeMonths, includesDate } from '../lib/date-range';

const input = { name: '跨日賽段', kind: 'teams' as const, date: '2026-10-30', endDate: '2026-11-02', venue: '', names: ['A', 'B', 'C', 'D'], rounds: 1, boardsPerRound: 2 };
const store = (event = createEvent(input)): StoredEvent => ({ event, projection: project(event), requests: [] });
const settings = (extra: object, revision = 1) => mutationSchema.parse({ action: 'settings', status: 'live', revision, requestId: randomUUID(), reason: '日期區間驗證', ...extra });

test('stage ranges validate real dates and order; updates preserve scores and can return to a single day', () => {
  assert.throws(() => createEvent({ ...input, endDate: '2026-10-29' }), /結束日期/);
  assert.throws(() => createEvent({ ...input, endDate: '2026-11-31' }), /日期/);
  const original = store();
  assert.equal(eventIndex(original).event.endDate, input.endDate);
  assert.throws(() => applyMutation(original, settings({ date: '2026-11-03' })), /結束日期/);
  assert.throws(() => applyMutation(original, settings({ endDate: '2026-10-29' })), /結束日期/);
  assert.equal(original.event.date, input.date);
  const extended = applyMutation(original, settings({ endDate: '2026-11-05' }));
  assert.equal(extended.event.endDate, '2026-11-05');
  assert.deepEqual(extended.event.assignments, original.event.assignments);
  assert.deepEqual(extended.event.results, original.event.results);
  assert.equal(canMutate('admin', settings({ endDate: '2026-11-05' })), false);
  assert.equal(canMutate('director', settings({ endDate: null })), true);
  const single = applyMutation(extended, settings({ date: '2026-11-10', endDate: null }, extended.event.revision));
  assert.equal(single.event.endDate, undefined);
  assert.equal(dateRangeLabel(single.event), '2026-11-10');
});

test('stage date ranges remain independent and catalog includes full extent without filling gaps', () => {
  const root = store();
  const stage = store(createEvent({ ...input, date: '2026-12-01', endDate: '2026-12-03' }));
  root.event.parentEventId = root.event.id;
  stage.event.parentEventId = root.event.id;
  const next = { root, stage };
  const record = createCompetition({ name: input.name }, root.event.id);
  assert.equal(inheritCompetition(next.stage, record.competition).event.endDate, '2026-12-03');
  const c = competitionCatalog([eventIndex(next.root), eventIndex(next.stage)], [record])[0];
  assert.equal(c.date, '2026-10-30');
  assert.equal(c.endDate, '2026-12-03');
  for (const date of ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-12-03'])
    assert.ok(c.stages.some(s => includesDate(s, date)), date);
  for (const date of ['2026-10-29', '2026-11-15', '2026-12-04'])
    assert.equal(c.stages.some(s => includesDate(s, date)), false, date);
  assert.deepEqual(dateRangeMonths(c.stages), ['2026-10', '2026-11', '2026-12']);
  assert.equal(dateRangeLabel(c.stages[0]), '2026-10-30 ～ 2026-11-02');
});

test('legacy single-day stages and leap/year boundaries work without expanding every day', () => {
  const { endDate: _, ...legacyInput } = input;
  const legacy = createEvent(legacyInput);
  assert.equal(legacy.endDate, undefined);
  assert.equal(includesDate(legacy, legacy.date), true);
  assert.equal(includesDate(legacy, '2026-10-31'), false);
  const leap = createEvent({ ...input, date: '2028-02-28', endDate: '2028-03-01' });
  assert.equal(includesDate(leap, '2028-02-29'), true);
  assert.deepEqual(dateRangeMonths([{ date: '2026-12-31', endDate: '2027-02-01' }]), ['2026-12', '2027-01', '2027-02']);
  assert.equal(dateRangeLabel({ date: legacy.date, endDate: legacy.date }), legacy.date);
});

test('new stage and information forms use the same calendar fields and submit ISO dates', async () => {
  await withRenderedView(async ({ render, button }) => {
    const fields = () => {
      assert.equal(document.querySelector('input[type="date"]'), null);
      const triggers = document.querySelectorAll<HTMLButtonElement>('.calendar-date-field');
      assert.equal(triggers.length, 2);
      const form = new FormData(triggers[0].form!);
      for (const [i, name] of ['date', 'endDate'].entries()) {
        const value = form.get(name);
        assert.equal(typeof value, 'string');
        if (value) assert.match(String(value), /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(triggers[i].textContent, String(value).replaceAll('-', '/'));
      }
      assert.ok(form.get('date'));
      return triggers;
    };
    await render(createElement(CreateStageDialog, {
      competition: { name: '日期測試', id: 'demo', venue: '', hasStages: false, revision: 1 },
      onCreated: async () => {}, onClose: () => {}, onRefresh: async () => {},
    }));
    assert.equal(fields()[1].textContent, '');

    const event = createEvent({ ...input, date: '2028-02-28', endDate: '2028-03-01' });
    const writes: Record<string, unknown>[] = [];
    await render(createElement(InformationPanel, {
      event: { ...event, projection: project(event), canDirect: true },
      busy: false, save: async payload => { writes.push(payload); return true; },
    }));
    assert.deepEqual(Array.from(fields(), field => field.textContent), ['2028/02/28', '2028/03/01']);
    const [start, end] = document.querySelectorAll<HTMLElement>('.event-calendar');
    start.hidePopover = end.hidePopover = () => {}; // JSDOM lacks the popover API.
    const action = (root: HTMLElement, label: string) =>
      root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    assert.equal(start.querySelector('.calendar-clear'), null);
    await act(async () => action(start, '下一個月').click());
    assert.ok(action(start, '2028 年 3 月 2 日').disabled);
    await act(async () => action(start, '上一個月').click());
    await act(async () => action(start, '2028 年 2 月 29 日').click());
    await act(async () => action(end, '上一個月').click());
    assert.ok(action(end, '2028 年 2 月 28 日').disabled);
    assert.ok(action(end, '上一個月').disabled);
    await act(async () => action(end, '2028 年 2 月 29 日').click());
    assert.deepEqual(Array.from(fields(), field => field.textContent), ['2028/02/29', '2028/02/29']);
    await act(async () => button('儲存賽段資訊')!.click());
    await act(async () => button('清除日期')!.click());
    assert.equal(fields()[1].textContent, '');
    await act(async () => button('儲存賽段資訊')!.click());
    assert.deepEqual(writes.map(write => [write.date, write.endDate]), [
      ['2028-02-29', '2028-02-29'], ['2028-02-29', null],
    ]);
  });
});

test('competition calendar filter only enables scheduled dates and returns the ISO selection', async () => {
  await withRenderedView(async ({ render }) => {
    let selected = '';
    await render(createElement(EventCalendar, {
      dateRanges: [[input]], value: '', onChange: date => { selected = date; },
    }));
    document.querySelector<HTMLElement>('.event-calendar')!.hidePopover = () => {};
    const days = document.querySelectorAll<HTMLButtonElement>('.calendar-days button');
    assert.equal(days[2].disabled, true);
    await act(async () => days[1].click());
    assert.equal(selected, '2026-11-02');
  });
});
