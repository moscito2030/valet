import test from 'node:test';
import assert from 'node:assert/strict';
import {
  displayNumber,
  formatImp,
  formatScore,
  pairScoreFormat,
  signed,
} from '../lib/score-format';
import { CompactImp } from '../components/compact-imp';
import { DecimalScore, ScoreValue } from '../components/score-value';
import { Contract, contractRecord, responseError, resultText } from '../components/scoreboard-shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

test('display numbers use a mathematical minus without changing precision or other hyphens', () => {
  assert.equal(displayNumber(-120), '−120');
  assert.equal(displayNumber('-1,500.00'), '−1,500.00');
  assert.equal(displayNumber('−1.25'), '−1.25');
  assert.equal(displayNumber('1-6'), '1-6');
  assert.equal(displayNumber('1e-7'), '1e-7');
  assert.deepEqual([-3.5, -0, 0, 3.5].map(signed), ['−3.5', '0', '0', '+3.5']);
  assert.equal(formatImp(-2.5), '−2.5');
  assert.equal(formatScore(-0.25, { signed: true, unit: '%' }), '−0.25 %');
  assert.equal(formatScore(-2, { unit: 'VP' }), '−2.00 VP');
  assert.equal(formatScore(-0.001, { signed: true }), '+0.00');
  assert.equal(resultText({ level: 3, tricks: 8 }), '−1');
  assert.equal(resultText({ level: 3, tricks: 9 }), '=');
  assert.equal(resultText({ level: 3, tricks: 10 }), '+1');
});

test('Pass omits the stored declarer and trick placeholder on cards and in score records', () => {
  const result = { level: 0, strain: 'H', doubled: 1, declarer: 'W', tricks: 0 } as const;
  assert.equal(renderToStaticMarkup(createElement(Contract, { result })), '<span class="contract">Pass</span>');
  assert.equal(contractRecord(result), 'Pass');
  assert.equal(resultText(result), '');
});

test('compact and plain decimal scores use the same minus in text and accessible labels', () => {
  const compact = renderToStaticMarkup(createElement(CompactImp, { text: '-0.25' }));
  assert.match(compact, /aria-label="−0\.25"/);
  assert.match(compact, />−0</);
  const plain = renderToStaticMarkup(createElement(DecimalScore, { text: -1.5 }));
  assert.match(plain, />−1<span>\.5</);
  const score = renderToStaticMarkup(createElement(ScoreValue, { value: -12, unit: 'IMP' }));
  assert.match(score, /aria-label="−12\.00 IMP"/);
  assert.match(score, />−12</);
});

test('numeric limits in API errors are formatted only for display', async () => {
  for (const [error, shown] of [
    ['負債地板須為 -100000000 到 0 的整數', '負債地板須為 −100000000 到 0 的整數'],
    ['Too small: expected number to be >=-10000', 'Too small: expected number to be >=−10000'],
    ['代號 T-1 到 T-3', '代號 T-1 到 T-3'],
  ]) {
    const response = Response.json({ error }, { status: 400 });
    assert.equal((await responseError(response.clone())).message, shown);
    assert.deepEqual(await response.json(), { error });
  }
});

test('score formatting preserves units, precision, signs and missing states', () => {
  assert.equal(formatScore(12.7, { unit: 'IMP' }), '12.70 IMP');
  assert.equal(formatScore(50, { unit: '%' }), '50.00 %');
  assert.equal(formatScore(-0.001), '0.00');
  assert.equal(formatScore(2, { signed: true, decimals: 0 }), '+2');
  for (const value of [null, undefined, NaN, Infinity])
    assert.equal(formatScore(value, { unit: '%' }), '—');
  assert.equal(formatScore(2, { unit: 'IMP', showUnit: false }), '2.00');
  assert.equal(pairScoreFormat(0, 0, 'mp').value, null);
  assert.equal(pairScoreFormat(3, 6, 'mp').value, 50);
  assert.equal(pairScoreFormat(3, 6, 'butler').decimals, 0);
});
test('score component has one complete accessible number including its unit', () => {
  const html = renderToStaticMarkup(createElement(ScoreValue, { value: 12.7, unit: '%' }));
  assert.match(html, /aria-label="12.70 %"/);
  assert.match(html, /score-unit/);
  assert.match(html, /compact-imp-fraction/);
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(ScoreValue, { value: null, unit: 'IMP' })),
    /score-unit/,
  );
});
