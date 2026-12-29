import { test, expect } from '@playwright/test';

test('opening lead fits a landscape tablet and wraps on a phone', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  if (!mobile) await page.setViewportSize({ width: 1024, height: 768 });
  await page.route('https://**/*', route => route.abort());
  await page.route('**/api/club/**', route => route.fulfill({ json: {
    id: 'lead-fixture', mode: 'table', role: 'shared', pair: 't1', deviceLabel: '第 1 桌',
    name: '收分測試', round: 1, roundLabel: '1', reviewVersion: '1', status: 'live', phase: 'playing',
    assignment: { id: 'a1', room: 'pairs', round: 1, table: 1, ns: 'p1', ew: 'p2', boards: [1, 2], matchId: 'm1' },
    names: { ns: '甲 / 乙', ew: '丙 / 丁' },
    boards: [1, 2].map(number => ({ number, dealer: 'N', vulnerability: 'None', result: null })),
  } }));
  await page.goto('/club?event=lead-fixture');
  await page.getByRole('button', { name: '輸入', exact: true }).first().click();
  const editor = page.locator('#club-score-editor');
  if (!mobile) await expect(editor).toBeInViewport({ ratio: 0.99 });
  for (const name of ['3 階', '無將', '北', '剛好完成，9 墩', '首引紅心', '首引 T']) {
    await editor.getByRole('radio', { name, exact: true }).click();
  }
  const ranks = editor.getByRole('radiogroup', { name: '首引點數' }).getByRole('radio');
  await expect(ranks).toHaveCount(13);
  await expect(ranks.nth(4)).toHaveText('T');
  const sizes = await ranks.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()));
  expect(new Set(sizes.map(size => size.y)).size).toBe(mobile ? 2 : 1);
  expect(sizes.every(size => size.width >= 44 && size.height >= 44)).toBe(true);
  if (mobile) {
    expect(sizes[0].x).toBeCloseTo(sizes[7].x);
    expect(sizes[6].right).toBeCloseTo(sizes[12].right);
    expect(sizes[7].width).toBeGreaterThan(sizes[0].width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (!mobile) await expect(editor).toBeInViewport({ ratio: 0.99 });
  await expect(editor.getByRole('button', { name: '儲存 3NT 北 = · +400' })).toBeEnabled();
});
