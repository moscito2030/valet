import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement } from 'react';
import { InformationPanel } from '../components/admin/InformationPanel';
import { PublicationPanel } from '../components/admin/PublicationPanel';
import { audienceEvent } from '../lib/club-view';
import { applyMutation, createEvent, makeBoard } from '../lib/events';
import { exportMovement, exportPbn } from '../lib/imports';
import { mutationSchema, type ReviewPublication, type StoredEvent } from '../lib/model';
import { project } from '../lib/scoring';
import { withRenderedView } from './helpers/render-view';

const teamSetup = {
  name: '跨圈牌組',
  kind: 'teams' as const,
  date: '2026-10-18',
  venue: '',
  names: ['甲隊', '乙隊', '丙隊', '丁隊'],
};

function stageFor(event: StoredEvent['event']) {
  let state: StoredEvent = { event, projection: project(event), requests: [] };
  function apply(payload: object, reviewPublication?: ReviewPublication) {
    const command = mutationSchema.parse({
      revision: state.event.revision,
      requestId: randomUUID(),
      reason: '後台測試',
      ...payload,
    });
    state = applyMutation(state, { ...command, reviewPublication });
  }
  return {
    apply,
    get event() {
      return state.event;
    },
    get audience() {
      return audienceEvent(state.event, state.projection);
    },
    get props() {
      return {
        event: { ...state.event, projection: state.projection, canDirect: true },
        busy: false,
        save: async (payload: object) => {
          apply(payload);
          return true;
        },
      };
    },
  };
}

function importGroups(stage: ReturnType<typeof stageFor>, groups: string) {
  const boards = [...groups].map((group, i) => ({ ...makeBoard(i + 1), group }));
  stage.apply({ action: 'pbn', pbn: exportPbn({ boards }) });
}

function prepareTeams(groups: string) {
  const stage = stageFor(
    createEvent({ ...teamSetup, rounds: 2, boardsPerRound: groups.length / 2 }),
  );
  importGroups(stage, groups);
  if (groups.length === 6)
    stage.apply({
      action: 'movement-plan',
      plan: 'team-round-robin',
      rounds: 3,
      boardsPerRound: 2,
    });
  return stage;
}

function scoreTables(assignments: StoredEvent['event']['assignments']) {
  return assignments.flatMap((a) =>
    a.boards.map((board) => ({
      assignmentId: a.id,
      board,
      level: 1,
      declarer: 'N',
      strain: 'NT',
      tricks: 7,
      doubled: 1,
      lead: '',
    })),
  );
}

function finish(stage: ReturnType<typeof stageFor>, publishGroups?: number[]) {
  stage.apply(
    { action: 'results', results: scoreTables(stage.event.assignments) },
    publishGroups && { publishGroups },
  );
  assert.equal(stage.event.status, 'review');
  return stage;
}

function groupedTeams(groups: string) {
  return finish(prepareTeams(groups));
}

function reimportRoundRobin(groups: string) {
  const stage = stageFor(
    createEvent({
      ...teamSetup,
      names: [...teamSetup.names, '戊隊', '己隊'],
      rounds: 2,
      boardsPerRound: 2,
    }),
  );
  const csv = exportMovement(stage.event);
  stage.apply({ action: 'movement-plan', plan: 'team-interleaved-3' });
  importGroups(stage, groups);
  stage.apply({ action: 'movement', csv });
  stage.apply({ action: 'public-timing', vp: 'board', contract: 'round', hands: 'manual' });
  return stage;
}

const click = (selector: string) =>
  act(async () => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
  });
const hands = (stage: ReturnType<typeof groupedTeams>) =>
  stage.audience.boards.filter((b) => 'deal' in b).map((b) => b.number);

function checkRound(label: string, expected: string[]) {
  assert.equal(document.querySelector('.round-picker-trigger')!.textContent, label);
  const grids = document.querySelectorAll('.publication-grid');
  assert.equal(grids.length, 3);
  for (const grid of grids)
    assert.deepEqual(
      [...grid.children].map((el) => el.tagName + ' ' + el.textContent),
      expected,
    );
}

for (const groups of ['AAAA', 'AAABBB']) {
  test(`only the selected round shows automatic statuses or final controls for PBN ${groups}`, async () => {
    const stage = groupedTeams(groups);
    await withRenderedView(async ({ render }) => {
      const show = () => render(createElement(PublicationPanel, stage.props));
      await show();
      const before = groups === 'AAAA' ? [1, 2] : [1, 2, 3, 4];
      assert.deepEqual(hands(stage), before);
      await click('[aria-label="上一圈"]');
      if (groups === 'AAABBB') {
        checkRound('第 2 圈', ['SPAN 3 · 已公開', 'SPAN 4 · 已公開']);
        await click('[aria-label="上一圈"]');
      }
      checkRound('第 1 圈', ['SPAN 1, 2 · 已公開']);
      for (let i = 1; i < stage.event.rounds; i++) await click('[aria-label="下一圈"]');
      const last = groups === 'AAAA' ? '3, 4' : '5, 6';
      checkRound(`第 ${stage.event.rounds} 圈`, [`BUTTON ${last} · 隱藏中`]);
      await click('[aria-label="牌型"] button');
      assert.deepEqual(
        hands(stage),
        stage.event.boards.map((b) => b.number),
      );
      await show();
      await click('[aria-label="牌型"] button');
      assert.deepEqual(hands(stage), before);
    });
  });
}

test('manual groups in the same round publish and retract independently', async () => {
  const stage = groupedTeams('ABCC');
  stage.apply({ action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' });
  await withRenderedView(async ({ render }) => {
    const show = () => render(createElement(PublicationPanel, stage.props));
    await show();
    await click('[aria-label="上一圈"]');
    checkRound('第 1 圈', ['BUTTON 1 · 隱藏中', 'BUTTON 2 · 隱藏中']);
    await click('[aria-label="牌型"] button:last-child');
    assert.deepEqual(hands(stage), [2]);
    await show();
    await click('[aria-label="牌型"] button:first-child');
    assert.deepEqual(hands(stage), [1, 2]);
    await show();
    await click('[aria-label="牌型"] button:last-child');
    assert.deepEqual(hands(stage), [1]);
  });
});

test('a manual cross-round control names both rounds and toggles the entire displayed PBN group', async () => {
  const stage = groupedTeams('AAAA');
  stage.apply({ action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' });
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    checkRound('第 1、2 圈', ['BUTTON 1-4 · 隱藏中']);
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), [1, 2, 3, 4]);
    await render(createElement(PublicationPanel, stage.props));
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), []);
  });
});

test('mixed timing keeps shared hands separate from the selected round’s VP and contracts', async () => {
  const stage = groupedTeams('AAABBB');
  await withRenderedView(async ({ render }) => {
    const show = () => render(createElement(PublicationPanel, stage.props));
    await show();
    await click('[aria-label="上一圈"]');
    await click('[aria-label="下一圈"]');
    stage.apply({ action: 'public-timing', vp: 'board', contract: 'round', hands: 'manual' });
    await show();
    const label = () => document.querySelector('.round-picker-trigger')!.textContent;
    const buttons = () =>
      [...document.querySelectorAll('.publication-grid button')].map((b) => b.textContent);
    assert.equal(label(), '第 3 圈');
    assert.deepEqual(buttons(), ['5, 6 · 隱藏中', '5, 6 · 隱藏中']);
    await click('[aria-label="下一圈"]');
    assert.equal(label(), '第 2、3 圈');
    assert.deepEqual(buttons(), ['4-6 · 隱藏中']);
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), [4, 5, 6]);
    await show();
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), []);
  });
});

for (const publish of [true, false]) {
  test(`round two can ${publish ? 'retract' : 'publish'} a group with spare boards after CSV import`, async () => {
    const stage = finish(reimportRoundRobin('AAABBB'), publish ? [1, 4] : []);
    assert.deepEqual(hands(stage), publish ? [1, 2, 3, 4] : []);
    await withRenderedView(async ({ render }) => {
      const show = () => render(createElement(PublicationPanel, stage.props));
      await show();
      const grid = document.querySelector<HTMLElement>('.round-picker-grid')!;
      grid.hidePopover = () => {}; // JSDOM lacks the popover API.
      const options = [...grid.querySelectorAll('button')];
      const handButtons = () =>
        [...document.querySelectorAll('[aria-label="牌型"] button')].map((b) => b.textContent);
      await click('[aria-label="第 1 圈"]');
      assert.deepEqual(handButtons(), []);
      await click('[aria-label="下一圈"]');
      assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 2 圈');
      const target = publish ? '4-6 · 部分公開' : '4-6 · 隱藏中';
      assert.deepEqual(handButtons(), [target]);
      assert.deepEqual(
        options.map((b) => b.textContent),
        ['1', '2', '1、2'],
      );
      await click('[aria-label="第 1、2 圈"]');
      assert.deepEqual(handButtons(), [publish ? '1-3 · 已公開' : '1-3 · 隱藏中']);
      await click('[aria-label="第 2 圈"]');
      assert.deepEqual(handButtons(), [target]);
      await click('[aria-label="牌型"] button');
      assert.deepEqual(hands(stage), publish ? [1, 2, 3] : [4, 5, 6]);
      await show();
      assert.deepEqual(handButtons(), [publish ? '4-6 · 隱藏中' : '4-6 · 已公開']);
    });
  });
}

test('an entirely unscheduled manual group stays reachable after CSV import', async () => {
  const stage = finish(reimportRoundRobin('AABBCC'), [1, 3]);
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 2 圈');
    await click('[aria-label="下一圈"]');
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '未排程');
    assert.equal(
      document.querySelector('[aria-label="牌型"] button')!.textContent,
      '5, 6 · 隱藏中',
    );
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), [1, 2, 3, 4, 5, 6]);
    await render(createElement(PublicationPanel, stage.props));
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), [1, 2, 3, 4]);
  });
});

test('skipped serials in a CSV do not add a fictitious round to a manual group', async () => {
  const stage = reimportRoundRobin('AAABBB');
  const assignments = stage.event.assignments.map((a) => ({
    ...a,
    boards: a.round === 1 ? [5, 6] : [3, 4],
  }));
  stage.apply({ action: 'movement', csv: exportMovement({ ...stage.event, assignments }) });
  finish(stage, [3, 4]);
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 2 圈');
    assert.equal(
      document.querySelector('[aria-label="牌型"] button')?.textContent,
      '1-3 · 部分公開',
    );
    await click('[aria-label="牌型"] button');
    assert.deepEqual(hands(stage), [4, 5, 6]);
    await click('[aria-label="下一圈"]');
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 1、2 圈');
    assert.equal(document.querySelector('[aria-label="牌型"] button')!.textContent, '4-6 · 已公開');
  });
});

test('a Swiss round owns its reserved boards even before pairing', async () => {
  const stage = stageFor(createEvent(teamSetup));
  stage.apply({ action: 'swiss-config', mode: 'current', rounds: 2, boardsPerRound: 2, byeVp: 12 });
  stage.apply({ action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' });
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    checkRound('第 1 圈', ['BUTTON 1, 2 · 隱藏中']);
    await click('[aria-label="下一圈"]');
    checkRound('第 2 圈', ['BUTTON 3, 4 · 隱藏中']);
  });
});

test('Jungle shows every hand group together and only enables settled deals', async () => {
  const stage = stageFor(createEvent({ ...teamSetup, names: [], teamFormat: 'jungle' }));
  importGroups(stage, 'AAAAAABBBBBB');
  stage.event.club!.finalized.push(1);
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    assert.equal(document.querySelector('.round-picker'), null);
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.publication-panel button')];
    assert.deepEqual(buttons.map(b => [b.textContent, b.disabled]), [
      ['1-6 · 隱藏中', false],
      ['7-12 · 待結算', true],
      ['13-18 · 未匯入', true],
    ]);
  });
});

test('Jungle only offers hand publication after every round in the PBN group settles', async () => {
  const stage = stageFor(createEvent({
    ...teamSetup, teamFormat: 'jungle', names: [], jungle: { totalRounds: 2, boardsPerRound: 2 },
  }));
  importGroups(stage, 'AAAA');
  const writes: object[] = [];
  await withRenderedView(async ({ render }) => {
    const show = () => render(createElement(PublicationPanel, {
      ...stage.props,
      save: async (payload) => { writes.push(payload); return true; },
    }));
    const selector = '[aria-label="牌型"] button';
    const target = () => document.querySelector<HTMLButtonElement>(selector)!;
    await show();
    assert.equal(document.querySelector('.round-picker-trigger'), null);
    assert.equal(document.querySelector('.publication-timing'), null);
    assert.equal(document.querySelectorAll('.publication-grid').length, 1);
    assert.equal(target().disabled, true);
    stage.event.club!.finalized.push(1);
    await show();
    assert.equal(target().textContent, '1-4 · 待結算');
    assert.equal(target().disabled, true);
    await click(selector);
    assert.deepEqual(writes, []);
    stage.event.club!.finalized.push(2);
    await show();
    assert.equal(target().textContent, '1-4 · 隱藏中');
    await click(selector);
    assert.deepEqual(writes, [{
      action: 'board-publication', item: 'hands', board: 1, published: true, reason: '牌 1-4 公開牌型',
    }]);
  });
});

test('AAAB defaults to the shared group during round one and the individual page in round two', async () => {
  const stage = prepareTeams('AAAB');
  stage.apply({ action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' });
  stage.apply({ action: 'round-control', round: 1, phase: 'playing' });
  await withRenderedView(async ({ render }) => {
    await render(createElement(PublicationPanel, stage.props));
    checkRound('第 1、2 圈', ['BUTTON 1-3 · 隱藏中']);
    stage.apply({
      action: 'results',
      results: scoreTables(stage.event.assignments.filter((a) => a.round === 1)),
    });
    stage.apply({ action: 'round-control', round: 2, phase: 'playing' });
    await render(createElement(PublicationPanel, stage.props));
    checkRound('第 2 圈', ['BUTTON 4 · 隱藏中']);
  });
});

test('saving awards and appending notes preserve movement codes and free text', async () => {
  const stage = stageFor(
    createEvent({
      name: '東西輪休',
      kind: 'pairs',
      venue: '',
      date: '2026-10-18',
      names: Array.from({ length: 11 }, (_, i) => '搭檔' + (i + 1)),
    }),
  );
  stage.apply({ action: 'movement-plan', plan: 'acbl-EW-R0505.ROV', rounds: 5, boardsPerRound: 2 });
  const csv = exportMovement(stage.event);
  const original = stage.event.movementDescription!;
  assert.match(original, /EW-R0505\.ROV/);
  for (const description of [original, 'NS 固定。\r\nEW 輪轉。']) {
    stage.apply({ action: 'settings', status: 'live', movementDescription: description });
    await withRenderedView(async ({ render, button }) => {
      const submit = () => act(async () => button('儲存給獎與賽程說明')!.click());
      const show = () =>
        render(createElement(InformationPanel, { key: stage.event.revision, ...stage.props }));
      await show();
      const award = 'NS 獎\nEW 獎';
      document.querySelector<HTMLTextAreaElement>('[name=awardDescription]')!.value = award;
      await submit();
      assert.equal(stage.audience.movementDescription, description);
      await show();
      const suffix = ' 午休 30 分鐘';
      document.querySelector<HTMLTextAreaElement>('[name=movementDescription]')!.value += suffix;
      await submit();
      assert.equal(stage.event.movementDescription, description + suffix);
      assert.equal(stage.audience.movementDescription, description + suffix);
      assert.equal(stage.audience.awardDescription, award);
      assert.equal(exportMovement(stage.event), csv);
    });
  }
});
