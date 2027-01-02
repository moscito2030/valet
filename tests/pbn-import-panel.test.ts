import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { createEvent, makeBoard } from '../lib/events';
import { exportPbn, parsePbn } from '../lib/imports';
import { project } from '../lib/scoring';
import { apply, decide, fixture, play } from './helpers/knockout';
import { confirmScoredPbn } from './helpers/pbn';

test('director PBN import controls', async (context) => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost' });
  const { window } = dom;
  Object.defineProperty(window, 'matchMedia', { value: () => new window.EventTarget() });
  const globals = {
    window, document: window.document, HTMLElement: window.HTMLElement,
    getComputedStyle: window.getComputedStyle, MutationObserver: window.MutationObserver,
    ResizeObserver: class { observe() {} disconnect() {} },
    Worker: class { postMessage() {} terminate() {} }, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import('react-dom/client');
  const { ImportPanel } = await import('../components/admin/ImportPanel');
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  context.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const event = createEvent({
    name: '預覽牌型', kind: 'pairs', date: '2026-11-20', venue: '',
    names: ['甲', '乙', '丙', '丁'], rounds: 1, boardsPerRound: 4,
  });
  const admin = { ...event, projection: project(event), canDirect: true, maxBoardNumber: 2 };
  const saved: Record<string, unknown>[] = [];
  function Panel({ stage = admin }: { stage?: typeof admin }) {
    const [importType, setImportType] = useState('pbn');
    const [importReason, setImportReason] = useState('');
    const [text, setText] = useState('');
    const [, setError] = useState('');
    return createElement(ImportPanel, {
      event: stage, busy: false, importType, setImportType, importReason, setImportReason,
      text, setText, setError,
      save: async (payload) => { saved.push(payload); return true; },
    });
  }
  await act(async () => root.render(createElement(Panel)));

  function button(label: string) {
    const found = [...container.querySelectorAll('button')].find((item) => item.textContent === label);
    assert.ok(found, label);
    return found;
  }
  const click = (element: HTMLElement) => act(async () => element.click());
  const edit = (field: HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const file = container.querySelector<HTMLInputElement>('input[accept=".pbn"]')!;
  const section = file.closest('section')!;
  const textarea = section.querySelector('textarea')!;
  const checkbox = () => section.querySelector<HTMLInputElement>('input[type=checkbox]');
  const validate = button('驗證並預覽');
  const submit = button('確認匯入');
  const special = exportPbn({ boards: [1, 2, 3, 4].map(makeBoard) });

  await context.test('duplicates list every repeated serial and never offer a checkbox', async () => {
    await edit(textarea, exportPbn({ boards: [2, 1, 1, 2, 3, 4].map(makeBoard) }));
    await click(validate);
    assert.equal(section.querySelector('[role=alert]')?.textContent, 'PBN 牌號重複：1, 2');
    assert.equal(checkbox(), null);
    assert.equal(submit.disabled, true);
    await click(submit);
    assert.equal(saved.length, 0);
  });

  await context.test('blocking conflicts still show every board-box mismatch without offering confirmation', async () => {
    await edit(textarea, exportPbn({ boards: [makeBoard(3), makeBoard(4), makeBoard(5)] }));
    await click(validate);
    assert.match(section.querySelector('[role=alert]')!.textContent!, /賽段外牌號：5/);
    const details = [...section.querySelectorAll('.pbn-review li')].map(item => item.textContent);
    assert.deepEqual(details, [
      '流水牌號 3（牌盒牌號 1）：發牌者 南（標準：北），身價 東西有身價（標準：雙方無身價）',
      '流水牌號 4（牌盒牌號 2）：發牌者 西（標準：東），身價 雙方有身價（標準：南北有身價）',
      '流水牌號 5（牌盒牌號 1）：身價 南北有身價（標準：雙方無身價）',
    ]);
    assert.equal(checkbox(), null);
    assert.equal(submit.disabled, true);
    await click(submit);
    assert.equal(saved.length, 0);
  });

  await context.test('confirmation is scoped to the reviewed text or file, including after reverting an edit', async () => {
    await edit(textarea, special);
    await click(validate);
    assert.match(section.textContent!, /流水牌號 3（牌盒牌號 1）.*東西有身價.*流水牌號 4（牌盒牌號 2）.*南北有身價/);
    assert.match(checkbox()!.closest('label')!.textContent!, /特殊賽制.*非標準發牌者\/身價/);
    assert.equal(checkbox()!.checked, false);
    assert.equal(submit.disabled, true);
    await click(checkbox()!);
    assert.equal(submit.disabled, false);
    await edit(textarea, special + '\n');
    assert.equal(submit.disabled, true);
    await edit(textarea, special);
    await click(validate);
    assert.equal(checkbox()!.checked, false);
    await click(checkbox()!);
    const replacement = special.replace('[Dealer "N"]', '[Dealer "E"]');
    Object.defineProperty(file, 'files', { value: [{ size: replacement.length, text: async () => replacement }] });
    await act(async () => { file.dispatchEvent(new window.Event('change', { bubbles: true })); });
    assert.equal(submit.disabled, true);
    await click(validate);
    assert.equal(checkbox()!.checked, false);
    assert.equal(submit.disabled, true);
    await click(checkbox()!);
    await click(submit);
    assert.deepEqual(saved, [{ action: 'pbn', pbn: replacement, confirmNonstandard: true, reason: '' }]);
    assert.equal(submit.disabled, true);
  });

  await context.test('standard box metadata imports without a checkbox or flag', async () => {
    const pbn = exportPbn({ boards: [1, 2, 1, 2].map((box, index) => ({
      ...makeBoard(box), number: index + 1, deal: makeBoard(index + 1).deal,
    })) });
    await edit(textarea, pbn);
    await click(validate);
    assert.equal(checkbox(), null);
    assert.equal(submit.disabled, false);
    await click(submit);
    assert.deepEqual(saved.at(-1), { action: 'pbn', pbn, reason: '' });
  });

  await context.test('random deals use box numbers by default and require fresh confirmation for overrides', async () => {
    const generate = button('產生隨機牌局');
    const random = generate.closest('section')!;
    const confirm = () => random.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    const run = () => act(async () => {
      generate.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await run();
    assert.equal(confirm(), null);
    assert.equal(button('確認套用到本賽段').disabled, false);
    await click(button('確認套用到本賽段'));
    const standard = saved.at(-1)!;
    assert.equal(standard.confirmNonstandard, undefined);
    assert.deepEqual(parsePbn(String(standard.pbn)).map(b => [b.number, b.dealer, b.vulnerability]), [
      [1, 'N', 'None'], [2, 'E', 'NS'], [3, 'N', 'None'], [4, 'E', 'NS'],
    ]);
    await edit(random.querySelector('textarea')!, 'dealer west vulnerable ew');
    await run();
    assert.equal(button('確認套用到本賽段').disabled, true);
    assert.equal(confirm().checked, false);
    await click(confirm());
    assert.equal(button('確認套用到本賽段').disabled, false);
    await run();
    assert.equal(confirm().checked, false);
    assert.equal(button('確認套用到本賽段').disabled, true);
    await click(confirm());
    await click(button('確認套用到本賽段'));
    const payload = saved.at(-1)!;
    assert.equal(payload.confirmNonstandard, true);
    assert.equal(payload.action, 'pbn');
    assert.ok(parsePbn(String(payload.pbn)).every((board) => board.dealer === 'W' && board.vulnerability === 'EW'));
  });

  await context.test('incremental preview distinguishes new, identical, overlapping and blocked serials', async () => {
    admin.maxBoardNumber = 0;
    admin.boards[0] = makeBoard(1);
    admin.boards[1] = makeBoard(2);
    admin.revision++;
    await act(async () => root.render(createElement(Panel)));
    assert.match(section.textContent!, /已匯入 1, 2/);
    const preview = async (boards: ReturnType<typeof makeBoard>[]) => {
      const pbn = exportPbn({ boards });
      await edit(textarea, pbn);
      await click(validate);
      return pbn;
    };
    await preview([makeBoard(2), makeBoard(1)]);
    assert.match(section.textContent!, /相同保留 1, 2/);
    assert.equal(submit.disabled, true);
    const cumulative = await preview([1, 2, 3, 4].map(makeBoard));
    assert.match(section.textContent!, /本次新增 3, 4 · 相同保留 1, 2/);
    assert.equal(submit.disabled, false);
    await click(submit);
    assert.deepEqual(saved.at(-1), { action: 'pbn', pbn: cumulative, reason: '' });
    const replacement = { ...makeBoard(2), deal: makeBoard(25).deal };
    const update = await preview([replacement, makeBoard(3)]);
    assert.match(section.textContent!, /本次新增 3 · 待替換 2/);
    assert.match(checkbox()!.closest('label')!.textContent!, /確認替換已匯入的牌號 2/);
    assert.equal(submit.disabled, true);
    await click(checkbox()!);
    assert.equal(submit.disabled, false);
    await click(validate);
    assert.equal(checkbox()!.checked, false);
    await click(checkbox()!);
    await click(submit);
    assert.deepEqual(saved.at(-1), { action: 'pbn', pbn: update, confirmOverwrite: true, reason: '' });
    const previous = saved.length;
    await preview([{ ...makeBoard(3), deal: makeBoard(1).deal }, makeBoard(5)]);
    assert.match(section.querySelector('[role=alert]')!.textContent!, /賽段外牌號：5\s+牌型重複：1, 3/);
    assert.equal(checkbox(), null);
    assert.equal(submit.disabled, true);
    const assignmentId = admin.assignments[0].id;
    admin.results[`${assignmentId}:2`] = {
      assignmentId, board: 2, level: 3, strain: 'NT', declarer: 'N', doubled: 1, tricks: 9,
      lead: '', nsScore: 400, updatedAt: admin.updatedAt,
    };
    admin.revision++;
    await act(async () => root.render(createElement(Panel)));
    const scored = await preview([replacement, makeBoard(4)]);
    assert.equal(section.querySelector('[role=alert]'), null);
    assert.equal(checkbox(), null);
    assert.equal(submit.disabled, false);
    await click(submit);
    // The server must return the warning before the director can grant consent.
    assert.equal(saved.length, previous + 1);
    assert.deepEqual(saved.at(-1), { action: 'pbn', pbn: scored, reason: '' });
    await preview([makeBoard(4)]);
    assert.equal(submit.disabled, false);
    assert.equal(section.querySelector('[role=alert]'), null);
  });

  await context.test('random deals for a decided knockout set go through the same server warning', async () => {
    const e = decide(play(fixture(2), 'r1m1'), 'r1m1');
    const stage = { ...e, projection: project(e), canDirect: true, maxBoardNumber: 0 };
    await act(async () => root.render(createElement(Panel, { key: e.id, stage })));
    await click(button('隨機發牌'));
    await act(async () => {
      button('產生隨機牌局').click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await click(button('確認套用到所選牌組'));
    const payload = saved.at(-1)!;
    assert.equal(payload.dealSetId, 'r1');
    assert.equal(payload.confirmScored, undefined);
    const consent = confirmScoredPbn(() => apply(e, payload), [1]);
    const updated = apply(e, { ...payload, ...consent });
    assert.deepEqual(updated.boards[0].deal, parsePbn(String(payload.pbn))[0].deal);
    assert.deepEqual(updated.results, e.results);
    assert.deepEqual(updated.knockout, e.knockout);
  });

  await context.test('Jungle uses just the PBN upload and cannot override board metadata', async () => {
    const jungle = createEvent({
      name: '預發牌測試', kind: 'teams', teamFormat: 'jungle', date: '2026-11-20', venue: '', names: [],
    });
    const stage = { ...jungle, projection: project(jungle), canDirect: true, maxBoardNumber: 0 };
    await act(async () => root.render(createElement(Panel, { key: jungle.id, stage })));
    assert.ok(container.querySelector('input[accept=".pbn"]'));
    assert.equal(container.querySelector('select, input[name="maxBoardNumber"]'), null);
    const field = container.querySelector('textarea')!;
    const board = makeBoard(7);
    await edit(field, exportPbn({ boards: [{ ...board, dealer: 'N' }] }));
    await click(button('驗證並預覽'));
    assert.match(container.querySelector('[role=alert]')!.textContent!, /標準發牌者與身價/);
    assert.equal(container.querySelector('input[type=checkbox]'), null);
    assert.equal(button('確認匯入').disabled, true);
    const pbn = exportPbn({ boards: [board] });
    await edit(field, pbn);
    await click(button('驗證並預覽'));
    assert.match(container.textContent!, /本次新增 7/);
    await click(button('確認匯入'));
    assert.deepEqual(saved.at(-1), { action: 'pbn', pbn, reason: '' });
  });
});
