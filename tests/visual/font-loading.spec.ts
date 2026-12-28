import { test, expect } from '@playwright/test';

test('a slow Google Fonts stylesheet does not hold the homepage first paint', async ({ page }) => {
  let release!: () => void;
  let requests = 0;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route('https://fonts.googleapis.com/**', async (route) => {
    requests++;
    await pending;
    await route.fulfill({ contentType: 'text/css', body: '/* Deliberately delayed font CSS. */' });
  });
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => requests).toBe(2);
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect.poll(() => page.evaluate(() =>
      performance.getEntriesByName('first-contentful-paint').length,
    )).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  } finally {
    release();
    await page.waitForLoadState('load');
  }
});

test('pair results align signed scores and percentages across digit counts', async ({ page }) => {
  const families: string[] = [];
  await page.route('https://fonts.googleapis.com/**', route => {
    families.push(...new URL(route.request().url()).searchParams.getAll('family'));
    return route.fulfill({ contentType: 'text/css', body: '' });
  });
  await page.goto('/?event=weekend-pairs&view=players');
  await expect(page.locator('.player-results tbody')).toBeVisible();
  expect(families).toContain('IBM Plex Sans:wght@400;500;600;700');
  for (const selector of ['.player-raw-score', '.player-points .score-unit', '.player-results tbody .text-button']) {
    const column = page.locator(selector);
    await expect(column.first()).toHaveCSS('font-family', /^"IBM Plex Sans"/);
    await expect(column.first()).toHaveCSS('font-variant-numeric', /tabular-nums/);
    const edges = await column.evaluateAll(values => values.map(value => {
      const range = document.createRange();
      range.selectNodeContents(value);
      return range.getBoundingClientRect().right;
    }));
    expect(edges.length).toBeGreaterThan(1);
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(0.5);
  }
});

test('the progress panel and deal viewer keep their native fonts', async ({ page }) => {
  await page.route('https://fonts.googleapis.com/**', route =>
    route.fulfill({ contentType: 'text/css', body: '' }));
  for (const [event, board, row, result] of [
    ['weekend-pairs', 4, 0, '+1'],
    ['autumn-teams', 2, 1, '-1'],
  ] as const) {
    await page.goto(`/?event=${event}&view=boards&board=${board}`);
    await page.locator('.board-results tbody tr').nth(row).locator('td:first-child').click();
    const outcome = page.locator('.your-contract .contract-outcome');
    await expect(outcome).toHaveText(result);
    await expect(page.locator('.section-collapse')).toHaveCSS('font-family', /^"DM Sans"/);
    await expect(page.locator('.stat-value').first()).toHaveCSS('font-family', /^"DM Sans"/);
    await expect(page.locator('.stat-value').first()).toHaveCSS('font-variant-numeric', 'tabular-nums');
    await expect(page.locator('.board-information .board-number')).toHaveCSS('font-family', /^"Source Serif 4"/);
    await expect(outcome).toHaveCSS('font-family', /^"DM Sans"/);
    for (const corner of ['.board-information', '.par-corner']) {
      const popover = page.locator(corner + ' .player-detail-popover');
      await expect(popover).toHaveCSS('font-family', /^"DM Sans"/);
      await expect(popover).toHaveCSS('font-variant-numeric', 'normal');
    }
    await expect(page.locator('.bridge-ranks .hand-card').first()).not.toHaveCSS('font-family', /^"IBM Plex Sans"/);
  }
});
