import assert from 'node:assert/strict';

export function assertSplitContract(split: Element, contracts: [string, string]) {
  const fork = split.querySelector('svg:first-child')!;
  assert.equal(fork.getAttribute('aria-hidden'), 'true');
  assert.equal(fork.getAttribute('fill'), 'currentColor');
  const path = fork.querySelector('path')!;
  assert.equal(path.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(path.getAttribute('stroke'), 'currentColor');

  // Only the path scales with the row height. The dots stay in CSS pixels.
  assert.equal(fork.hasAttribute('viewBox'), false);
  const dots = [...fork.querySelectorAll('circle')];
  assert.deepEqual(dots.map(dot => dot.getAttribute('cy')), ['25%', '75%']);
  for (const dot of dots) {
    assert.equal(dot.parentElement, fork);
    const radius = Number(dot.getAttribute('r'));
    assert.ok(radius >= 1.75 && radius <= 2);
    assert.equal(dot.getAttribute('cx'), '10');
    assert.ok(10 + radius <= Number(fork.getAttribute('width')));
  }

  const lines = [...split.querySelectorAll(':scope > span')];
  assert.deepEqual(lines.map(line => line.querySelector(':scope > .sr-only')?.textContent), ['南北 ', '東西 ']);
  assert.deepEqual(lines.map(line => line.textContent), ['南北 ' + contracts[0], '東西 ' + contracts[1]]);
}
