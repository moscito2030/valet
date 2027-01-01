import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement, useState, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContractEntry } from '../components/contract-entry';
import { saveScoreLabel } from '../components/club-contract';
import { ScoreSaveButton } from '../components/score-entry';
import { OpeningLead } from '../components/scoreboard-shared';
import { emptyContractChoice, type ContractChoice } from '../lib/contract-choice';

const render = (choice: ContractChoice) =>
  renderToStaticMarkup(createElement(ContractEntry, { value: choice, onChange() {} }));

function trickSection(html: string) {
  const start = html.indexOf('實得墩數');
  assert.ok(start >= 0);
  return html.slice(start);
}

test('the lead is optional unless the caller requires it for played contracts', () => {
  const entry = (showLead: boolean | 'required', level: number) =>
    renderToStaticMarkup(createElement(ContractEntry, {
      value: { ...emptyContractChoice(), level }, showLead, onChange() {},
    }));
  assert.match(entry(true, 1), /首引（選填）/);
  assert.match(entry('required', 1), /首引（必填）/);
  assert.match(entry('required', 0), /首引（免填）/);
  assert.doesNotMatch(entry(false, 1), /首引/);
});

test('a stored ten selects T in the required lead editor and renders as T in the board detail', () => {
  for (const lead of ['H10', '10H', '♥１０']) {
    const html = renderToStaticMarkup(createElement(ContractEntry, {
      value: { ...played(), lead }, jungleCup: true, showLead: 'required', onChange() {},
    }));
    const editor = JSDOM.fragment(html);
    assert.equal(editor.querySelector('[aria-label="首引紅心"]')?.getAttribute('aria-checked'), 'true');
    assert.equal(editor.querySelector('[aria-label="首引 T"]')?.getAttribute('aria-checked'), 'true');
    const detail = JSDOM.fragment(renderToStaticMarkup(createElement(OpeningLead, { lead })));
    assert.equal(detail.querySelector('[data-suit="H"]')?.lastChild?.textContent, 'T');
  }
});

test('the base save label identifies the contract independently of the lead', () => {
  const score = { assignmentId: 'a', board: 1, level: 4, strain: 'S', declarer: 'S', tricks: 9, doubled: 2, lead: '' } as const;
  assert.equal(saveScoreLabel(null), '儲存這副成績');
  assert.equal(saveScoreLabel(score), '儲存 4♠\uFE0Ex 南 −1');
  assert.equal(saveScoreLabel({ ...score, lead: 'H2' }), saveScoreLabel(score));
  assert.equal(saveScoreLabel({ ...score, level: 7, strain: 'NT', doubled: 4, tricks: 0 }), '儲存 7NTxx 南 −13');
  assert.equal(saveScoreLabel({ ...score, level: 0 }), '儲存 Pass');
});

test('Jungle Cup save and re-entry buttons keep signed NS scores while waiting for a lead and omit them for Pass', () => {
  const score = { assignmentId: 'a', board: 1, level: 1, strain: 'NT', declarer: 'N', tricks: 7, doubled: 1, lead: '' } as const;
  const renderButton = (level: number, tricks: number, actionLabel?: string) => {
    const html = renderToStaticMarkup(createElement(ScoreSaveButton, {
      result: { ...score, level, tricks }, vulnerability: 'NS', disabled: level !== 0, actionLabel,
      onClick: actionLabel ? () => {} : undefined,
    }));
    return JSDOM.fragment(html).querySelector('button')!;
  };
  assert.equal(renderButton(1, 7).textContent, '儲存 1NT 北 = · +90');
  assert.equal(renderButton(1, 6).textContent, '儲存 1NT 北 −1 · −100');
  assert.equal(renderButton(0, 0).textContent, '儲存 Pass');
  assert.equal(renderButton(1, 7, '下一步：閉室').textContent, '下一步：閉室 · +90');
  assert.equal(renderButton(1, 6, '儲存兩室成績').textContent, '儲存兩室成績 · −100');
  assert.equal(renderButton(0, 0, '儲存兩室成績').textContent, '儲存兩室成績');
});

test('Jungle Cup keeps the result label and omits dummy hints', () => {
  for (const declarer of ['N', 'E', 'S', 'W'] as const) {
    const initial = { ...emptyContractChoice(), level: 2, declarer };
    const entry = (level: number) => renderToStaticMarkup(createElement(ContractEntry, {
      value: { ...initial, level }, jungleCup: true, showLead: 'required', onChange() {},
    }));
    assert.doesNotMatch(entry(2), /夢家/);
    assert.match(entry(2), />結果</);
    assert.doesNotMatch(entry(2), /實得墩數/);
    assert.doesNotMatch(entry(0), /夢家/);
    assert.doesNotMatch(render(initial), /夢家|>結果</);
    assert.match(render(initial), /實得墩數/);
  }
});

test('level 7 centre page shows only −2 −1 = and hides the up pager', () => {
  const html = trickSection(render({ ...played(), level: 7, tricks: 13 }));
  assert.match(html, /data-pager-start="true"/);
  assert.match(html, /data-pager-end="false"/);
  assert.match(html, /class="contract-range"[^>]*>−2…=/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 3);
  assert.match(html, /aria-label="剛好完成，13 墩"[^>]*aria-checked="true"|aria-checked="true"[^>]*aria-label="剛好完成，13 墩"/);
  assert.doesNotMatch(html, /\+1|\+2|不可能|更超/);
  assert.match(html, /aria-label="顯示 −7…−3"/);
  assert.equal((html.match(/disabled/g) ?? []).length, 0);
});

test('level 1 high page stops at 13 tricks and labels only the visible results', () => {
  const html = trickSection(render({ ...played(), level: 1, tricks: 13 }));
  assert.match(html, /data-pager-start="true"/);
  assert.match(html, /data-pager-end="false"/);
  assert.match(html, /class="contract-range"[^>]*>\+3…\+6/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 4);
  assert.match(html, /aria-label="超 6 墩，13 墩"/);
  assert.match(html, /aria-label="顯示 −2…\+2"/);
  assert.doesNotMatch(html, /\+7|不可能/);
});

test('level 1 centre page keeps five results and both pagers', () => {
  const html = trickSection(render({ ...played(), level: 1, tricks: null }));
  assert.match(html, /data-pager-start="true" data-pager-end="true"/);
  assert.match(html, /class="contract-range"[^>]*>−2…\+2/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 5);
  assert.match(html, /aria-label="顯示 \+3…\+6"/);
  assert.match(html, /aria-label="顯示 −7…−3"/);
});

test('a contract without a level still shows the centre page disabled', () => {
  const html = trickSection(render(emptyContractChoice()));
  assert.match(html, /data-pager-start="true" data-pager-end="true"/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 5);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 7);
  assert.doesNotMatch(html, /contract-range|不可能/);
  assert.match(html, /aria-label="更宕的結果"/);
  assert.match(html, /aria-label="更超的結果"/);
});

async function withEntry(run: (view: {
  render: (element: ReactElement) => Promise<void>;
  root: HTMLElement;
}) => Promise<void>) {
  const dom = new JSDOM('<!doctype html><div id="test-root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const container = dom.window.document.getElementById('test-root')!;
  const root = createRoot(container);
  try {
    await run({
      render: async element => { await act(async () => { root.render(element); }); },
      root: container,
    });
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function played(doubled: ContractChoice['doubled'] = null): ContractChoice {
  return { ...emptyContractChoice(), level: 4, strain: 'H', declarer: 'S', tricks: 10, doubled };
}

function Harness({ initial }: { initial: ContractChoice }) {
  const [value, setValue] = useState(initial);
  return createElement(ContractEntry, { value, onChange: setValue, showLead: true });
}

test('tricks, both pagers and lead wait for strain and declarer in either order', async () => {
  await withEntry(async ({ render, root }) => {
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
    const results = () => root.querySelectorAll('.contract-trick-row button:enabled, .contract-lead button:enabled');
    for (const [first, second] of [['紅心', '南'], ['南', '紅心']]) {
      await render(createElement(Harness, { key: first, initial: emptyContractChoice() }));
      assert.equal(root.querySelectorAll('.contract-level-set button:enabled').length, 8);
      assert.equal(root.querySelectorAll('button:enabled').length, 8);
      await act(async () => button('3 階').click());
      assert.equal(root.querySelectorAll('.suits button:enabled, .seats button:enabled, .doubles button:enabled').length, 11);
      assert.equal(results().length, 0);
      await act(async () => button(first).click());
      assert.equal(results().length, 0);
      await act(async () => button(second).click());
      assert.equal(root.querySelectorAll('.contract-trick-row button:enabled').length, 7);
      assert.equal(root.querySelectorAll('.contract-lead [role=radio]:enabled').length, 17);
      assert.equal(button('清除首引').disabled, true);
    }
  });
});

test('editing a contract keeps actual tricks and lead until Pass clears them', async () => {
  await withEntry(async ({ render, root }) => {
    await render(createElement(Harness, { initial: { ...played(2), lead: 'CA' } }));
    const button = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
    for (const name of ['1 階', '黑桃', '西']) await act(async () => button(name).click());
    for (const name of ['超 3 墩，10 墩', '首引梅花', '首引 A']) {
      assert.equal(button(name).getAttribute('aria-checked'), 'true', name);
    }
    assert.equal(doubleButtons(root)[0].getAttribute('aria-pressed'), 'true');
    await act(async () => button('Pass').click());
    assert.equal(root.querySelectorAll('button:enabled').length, 8);
    assert.equal(button('Pass').getAttribute('aria-checked'), 'true');
    assert.equal(root.querySelectorAll('[aria-checked=true], [aria-pressed=true]').length, 1);
    await act(async () => button('1 階').click());
    assert.equal(button('黑桃').getAttribute('aria-checked'), 'true');
    assert.equal(button('西').getAttribute('aria-checked'), 'true');
    assert.equal(doubleButtons(root)[0].getAttribute('aria-pressed'), 'true');
    assert.equal(root.querySelector('.contract-trick-row [aria-checked=true], .contract-lead [aria-checked=true]'), null);
  });
});

function doubleButtons(root: HTMLElement) {
  const row = root.querySelector('.contract-chip-row.doubles');
  assert.ok(row);
  assert.equal(row.getAttribute('role'), 'group');
  assert.equal(row.parentElement?.querySelector('.contract-group-label')?.textContent, '賭倍（選填）');
  const buttons = [...row.querySelectorAll('button')];
  assert.deepEqual(buttons.map((button) => button.textContent), ['賭倍（DBL）', '再賭倍（RDBL）']);
  assert.equal(row.querySelector('[role="radio"]'), null);
  return buttons;
}

test('doubling chips toggle on and off and stay mutually exclusive', async () => {
  await withEntry(async ({ render, root }) => {
    await render(createElement(Harness, { initial: played(null) }));
    let [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');
    assert.equal(dbl.disabled, false);

    await act(async () => { dbl.click(); });
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'true');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await act(async () => { dbl.click(); });
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await act(async () => { rdbl.click(); });
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'true');

    await act(async () => { dbl.click(); });
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'true');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');
  });
});

test('undoubled storage shows neither chip, and Pass or no level disables them', async () => {
  await withEntry(async ({ render, root }) => {
    await render(createElement(Harness, { key: 'plain', initial: played(1) }));
    let [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await render(createElement(Harness, { key: 'dbl', initial: played(2) }));
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'true');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await render(createElement(Harness, { key: 'rdbl', initial: played(4) }));
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'true');

    await render(createElement(Harness, { key: 'empty', initial: emptyContractChoice() }));
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.disabled, true);
    assert.equal(rdbl.disabled, true);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await render(createElement(Harness, { key: 'pass', initial: { ...played(2), level: 0, tricks: null } }));
    [dbl, rdbl] = doubleButtons(root);
    assert.equal(dbl.disabled, true);
    assert.equal(rdbl.disabled, true);
    assert.equal(dbl.getAttribute('aria-pressed'), 'false');
    assert.equal(rdbl.getAttribute('aria-pressed'), 'false');

    await render(createElement(ContractEntry, { value: played(2), onChange: () => {}, showDoubled: false }));
    assert.equal(root.querySelector('.contract-chip-row.doubles'), null);
  });
});
