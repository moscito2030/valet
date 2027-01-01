import { expect, test } from '@playwright/test';
import { addStage, loginLocalDirector } from './stage';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeEach(loginLocalDirector);

test('Chicago break shows one heading and table results open from the whole row or keyboard', async ({ page }) => {
  const id = await addStage(page.request, 'http://127.0.0.1:3117', {
    name: '桌次測試', kind: 'pairs', gameMode: 'chicago', date: '2026-12-29', venue: '測試館',
    names: ['測試甲', '測試乙', '測試丙', '測試丁'],
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?event=' + id);
  await button('登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await button('圈次與裝置收分').click();
  page.once('dialog', dialog => dialog.accept());
  await button('產生下一圈（瑞士配對）').click();
  await button('核對並提前結束').click();
  await button('結算並休息').click();
  await expect(page.getByRole('heading', { name: '第 1 圈 · 圈間休息' })).toBeVisible();
  await expect(page.locator('.round-workflow')).not.toContainText('本圈已結算');
  await button('桌次成績').click();

  const rows = page.locator('.club-progress-row');
  await expect(rows).toHaveCount(2);
  const first = button('第 1 桌 成績核對');
  await expect(first).toHaveCSS('cursor', 'pointer');
  await expect(first.locator('strong')).toHaveCSS('text-decoration-line', 'none');
  await expect(first.locator('svg')).toHaveCount(0);
  const bounds = (await rows.first().boundingBox())!;
  await rows.first().click({ position: { x: bounds.width - 8, y: bounds.height - 6 } });
  await expect(page.getByRole('heading', { name: '第 1 圈 · 第 1 桌 成績核對' })).toBeVisible();
  await page.keyboard.press('Escape');
  await first.focus();
  await page.keyboard.press('Tab');
  const second = button('第 2 桌 成績核對');
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '第 1 圈 · 第 2 桌 成績核對' })).toBeVisible();

  await page.goto('/?event=' + id + '&view=rounds');
  const heading = page.locator('.chicago-matches button.match-meta').first();
  await expect(heading).toHaveCSS('cursor', 'pointer');
  await expect(heading.locator('span').first()).toHaveCSS('text-decoration-line', 'none');
  await expect(heading.locator('svg')).toHaveCount(0);
  await heading.focus();
  await expect(heading).toHaveCSS('outline-style', 'solid');
  await heading.press('Enter');
  await expect(page.getByRole('heading', { name: '第 1 圈 · 第 1 桌', exact: true })).toBeVisible();
});
