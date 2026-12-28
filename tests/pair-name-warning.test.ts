import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement } from 'react';
import { InformationPanel } from '../components/admin/InformationPanel';
import { ParticipantsSetup } from '../components/participants-setup';
import { applyMutation, createEvent } from '../lib/events';
import { mutationSchema } from '../lib/model';
import { storedWithProjection } from '../lib/scoring';
import { stageRules } from '../lib/stage-lifecycle';
import { seatingOptions } from '../lib/table-seating';
import { withRenderedView } from './helpers/render-view';

const base = { name: '搭檔測試', kind: 'pairs' as const, date: '2026-12-28', venue: '', names: [] };
const dialog = () => document.querySelector('dialog[open]');

async function paste(text: string, column = 0) {
  const field = document.querySelectorAll('textarea')[column];
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('Chicago warns before saving, allows the original roster and lets the director rename a pair after round one starts', async () => {
  let stored = storedWithProjection(createEvent({ ...base, gameMode: 'chicago' }), []);
  const save = async (payload: Record<string, unknown>) => {
    stored = applyMutation(stored, mutationSchema.parse({
      ...payload, revision: stored.event.revision, requestId: randomUUID(),
    }));
    return true;
  };
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(ParticipantsSetup, { event: stored.event, busy: false, save }));
    const draft = '  \nAlpha 123456\n\n王小明 陳大文';
    await paste(draft);
    assert.equal(dialog(), null);
    await act(async () => button('儲存參賽名單')!.click());
    assert.match(dialog()!.textContent!, /入座時會顯示「未登記」.*第 2 列無法拆成兩個姓名，請用「\/」隔開/);
    assert.equal(stored.event.revision, 1);
    await act(async () => button('取消')!.click());
    assert.equal(dialog(), null);
    assert.equal(stored.event.revision, 1);
    assert.equal(document.querySelector('textarea')!.value, draft);
    await act(async () => button('儲存參賽名單')!.click());
    await act(async () => button('仍要儲存')!.click());
    assert.equal(dialog(), null);
    assert.deepEqual(stored.event.participants.map(p => p.name), ['Alpha 123456', '王小明 陳大文']);

    await save({ action: 'chicago-next', reason: '第一圈配對' });
    assert.equal(stageRules(stored.event).canSetupParticipants, false);
    const seats = () => seatingOptions(stored.event, stored.event.assignments[0], stored.event.revision)!;
    assert.deepEqual(seats().ns.map(p => p.name), ['', '']);
    assert.deepEqual(seats().ew.map(p => p.name), ['王小明', '陳大文']);
    await render(createElement(InformationPanel, {
      event: { ...stored.event, projection: stored.projection, canDirect: true }, busy: false, save,
    }));
    const rename = async (name: string) => {
      const submit = button('儲存搭檔名稱')!;
      submit.form!.querySelector('input')!.value = name;
      await act(async () => submit.click());
    };
    await rename('Alpha Beta');
    assert.match(dialog()!.textContent!, /「Alpha Beta」無法拆成兩個姓名/);
    assert.equal(stored.event.participants[0].name, 'Alpha 123456');
    await act(async () => button('仍要儲存')!.click());
    assert.equal(stored.event.participants[0].name, 'Alpha Beta');
    await rename('Alpha/Beta');
    assert.equal(dialog(), null);
    assert.deepEqual(seats().ns.map(p => p.name), ['Alpha', 'Beta']);
  });
});

test('temporary pair names warn only on submit and confirmation respects the busy state', async () => {
  const event = createEvent(base);
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render, button }) => {
    const show = (busy: boolean) => render(createElement(ParticipantsSetup, {
      event, busy, save: async payload => { writes.push(payload); return true; },
    }));
    await show(false);
    const count = document.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(count, '4');
      count.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    await act(async () => button('產生暫名草稿')!.click());
    assert.equal(dialog(), null);
    await act(async () => button('儲存參賽名單')!.click());
    assert.match(dialog()!.textContent!, /第 1-4 列/);
    await show(true);
    assert.ok(button('仍要儲存')!.disabled);
    assert.equal(writes.length, 0);
    await show(false);
    await act(async () => button('仍要儲存')!.click());
    assert.deepEqual(writes[0].names, ['搭檔 1', '搭檔 2', '搭檔 3', '搭檔 4']);
  });
});

test('Double Winner reports original line numbers in each column, then rechecks the edited draft', async () => {
  const event = createEvent({ ...base, rankingMode: 'double' });
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(ParticipantsSetup, {
      event, busy: false, save: async payload => { writes.push(payload); return true; },
    }));
    await paste('Alpha Beta\n \n林一/林二\nGamma');
    await paste('王小明 陳大文\nA/B/C\nDelta & Echo', 1);
    await act(async () => button('儲存參賽名單')!.click());
    assert.match(dialog()!.textContent!, /南北第 1, 4 列、東西第 2 列無法拆成兩個姓名/);
    assert.equal(writes.length, 0);
    await act(async () => button('取消')!.click());
    await paste('Alpha/Beta\n \n林一/林二\nGamma／Sigma');
    await paste('王小明 陳大文\nA、B\nDelta & Echo', 1);
    await act(async () => button('儲存參賽名單')!.click());
    assert.equal(dialog(), null);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].names, ['Alpha/Beta', '林一/林二', 'Gamma／Sigma', '王小明 陳大文', 'A、B', 'Delta & Echo']);
  });
});

test('existing player data takes precedence over the display name, just like seating', async () => {
  const event = createEvent({ ...base, names: ['Alpha Beta', 'Gamma/Delta', '林一/林二', '王小明 陳大文'] });
  event.participants[0].players = 'Alpha、Beta';
  event.participants[1].players = 'Gamma';
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(ParticipantsSetup, { event, busy: false, save: async () => true }));
    await act(async () => button('儲存參賽名單')!.click());
    assert.match(dialog()!.textContent!, /第 2 列無法拆成兩個姓名/);
  });
});

test('empty pair rosters and team names save without a warning', async () => {
  await withRenderedView(async ({ render, button }) => {
    for (const event of [createEvent(base), createEvent({ ...base, kind: 'teams', names: ['Alpha', 'Beta'] })]) {
      const writes: Record<string, unknown>[] = [];
      await render(createElement(ParticipantsSetup, {
        key: event.id, event, busy: false, save: async payload => { writes.push(payload); return true; },
      }));
      await act(async () => button('儲存參賽名單')!.click());
      assert.equal(dialog(), null);
      assert.deepEqual(writes.map(payload => payload.names), [event.participants.map(p => p.name)]);
    }
  });
});
