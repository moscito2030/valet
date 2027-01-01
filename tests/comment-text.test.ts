import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommentText } from '../components/comment-text';
const render = (text: string) => renderToStaticMarkup(createElement(CommentText, { text }));
test('comment suit shorthand handles case, contracts, holdings and adjacent tokens', () => {
  const result = render('4!S !hAKQ !d!c\n!x');
  assert.equal((result.match(/role="img"/g) ?? []).length, 4);
  assert.equal((result.match(/discussion-suit-red/g) ?? []).length, 2);
  assert.match(result, /4<span/);
  assert.ok(result.includes('♠\uFE0E'));
  assert.ok(result.includes('♥\uFE0E'));
  assert.match(result, /<\/span>AKQ/);
  assert.ok(result.endsWith('\n!x'));
  assert.match(result, /aria-label="梅花"/);
  assert.equal(render('♠ ♥ ♦ ♣'), '♠ ♥ ♦ ♣');
});
test('a ten following a suit shorthand is a rank even before sentence punctuation', () => {
  assert.equal(render('!s10!H10 !d１０ !c10。'), render('!sT!HT !dT !cT。'));
  assert.equal(render('首引!s10，3NT會倒'), render('首引!sT，3NT會倒'));
  for (const next of ['。4!s', ',3NT', '.3NT', '.4!h', '，100分']) {
    assert.equal(render('!h１０' + next), render('!hT' + next));
  }
});
test('a unit on the next line cannot change a card rank', () => {
  assert.equal(render('首引!s10\n分析：3NT會倒'), render('首引!sT\n分析：3NT會倒'));
  assert.equal(render('!h１０ \r\nMP'), render('!hT \r\nMP'));
});
test('card counts and matchpoints after a suit stay numeric', () => {
  assert.equal(render('兩手合計!s10張'), render('兩手合計!s') + '10張');
  assert.equal(render('打!s10 MP'), render('打!s') + '10 MP');
});
test('trick counts, board numbers, scores and other numbers stay numeric', () => {
  assert.equal(render('4!s10墩'), '4' + render('!s') + '10墩');
  assert.equal(render('4!s10'), '4' + render('!s') + '10');
  assert.equal(render('４!H１０'), '４' + render('!H') + '１０');
  for (const number of ['10墩', '１０ 墩', '10號', '10 分', '10 IMP', '100', '10.5', '１０．５', '10,000', ' 10', '１０１']) {
    assert.equal(render('10 號牌 +110，!s' + number), '10 號牌 +110，' + render('!s') + number);
  }
});
test('comment text and shorthand never execute HTML or escape user text', () => {
  const result = render('<img src=x onerror=alert(1)> !h & <script>evil</script>');
  assert.ok(!result.includes('<img'));
  assert.ok(!result.includes('<script>'));
  assert.match(result, /&lt;img/);
  assert.match(result, /&amp;/);
  assert.match(result, /♥/);
  assert.equal(render(''), '');
});
