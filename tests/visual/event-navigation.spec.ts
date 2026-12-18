import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { boardsStillInPlay } from '../../lib/board-in-play';
import { seedEvents } from '../../lib/domain/demo-events';
import { parsePbn } from '../../lib/imports';
import { eventProgress } from '../../lib/round-progress';
import { publicTag, publicVersion } from '../../lib/public-version';
import { publicSnapshot } from '../../lib/read-models/public-event';

test('event deep links and the lazy board view remain usable', async ({ page }) => {
  const stored = seedEvents()[0];
  const event = stored.event;
  await page.route('**/api/session', route => route.fulfill({ json: {
    admin: false, director: false, configured: true, storage: 'demo',
  } }));
  await page.route('**/api/events', route => route.fulfill({ json: { storage: 'demo', events: [{
    id: event.id, name: event.name, kind: event.kind, date: event.date,
    status: event.status, demo: true, participants: event.participants.length,
    rounds: event.rounds, boards: event.boards.length,
    received: stored.projection.received, expected: stored.projection.expected,
  }] } }));
  const tag = publicTag(1, 1);
  await page.route(`**/api/events/${event.id}/standings/${tag}`, route => route.fulfill({
    headers: { 'X-Valet-Public-Version': publicVersion }, json: publicSnapshot(event, stored.projection),
  }));
  await page.route(`**/api/events/${event.id}/progress?v=${publicVersion}`, route => route.fulfill({ json: { ...eventProgress(event), snapshotTag: `"${tag}"` } }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`/?event=${event.id}&view=standings`);
  await expect(page.locator('main')).toContainText(event.name);
  await page.getByRole('button', { name: '逐副成績', exact: true }).filter({ visible: true }).click();
  await expect(page.locator('.board-information')).toBeVisible();

  const share = page.getByRole('button', { name: '分享本牌', exact: true });
  const dialog = page.getByRole('dialog', { name: '分享本牌' });
  const downloadAll = page.getByRole('link', { name: '下載已公開全部 PBN' });
  const pbnUrl = `/api/events/${event.id}/published.pbn`;
  await expect(downloadAll).toHaveCount(0);
  const available = page.waitForResponse(response => response.url().endsWith(pbnUrl) && response.request().method() === 'HEAD');
  await share.click();
  const check = await available;
  expect(check.status()).toBe(200);
  expect(check.headers()['cache-control']).toContain('no-store');
  await expect(dialog.locator('.board-share-options > .button')).toHaveText([
    '下載此副 PBN', '下載已公開全部 PBN', '輸出至 Valet Review',
  ]);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
  const download = page.waitForEvent('download');
  await downloadAll.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('published-deals-only.pbn');
  const pbn = await readFile(await file.path(), 'utf8');
  expect(pbn).toMatch(/^% Event: 僅已公開的牌/);
  const waiting = boardsStillInPlay(event);
  const expected = publicSnapshot(event).boards.filter(board => 'deal' in board && !waiting.has(board.number));
  expect(expected.length).toBeGreaterThan(1);
  expect(parsePbn(pbn).map(board => board.number)).toEqual(expected.map(board => board.number));

  await page.route(`**${pbnUrl}`, route => route.fulfill({ status: 204 }));
  const availability = page.waitForResponse(response => response.url().endsWith(pbnUrl) && response.request().method() === 'HEAD');
  await share.click();
  expect((await availability).status()).toBe(204);
  await expect(downloadAll).toHaveCount(0);
  await expect(dialog.locator('.board-share-options > .button')).toHaveText(['下載此副 PBN', '輸出至 Valet Review']);
  await dialog.getByRole('button', { name: '關閉分享視窗' }).click();

  await page.getByRole('button', { name: '總排名', exact: true }).filter({ visible: true }).click();
  await expect(page.locator('.ranking-table')).toBeVisible();
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});
