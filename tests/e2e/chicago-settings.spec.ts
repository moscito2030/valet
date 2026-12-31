import { expect, test } from '@playwright/test';
import { loginLocalDirector } from './stage';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeEach(loginLocalDirector);

test('Chicago settings fill each column in stage creation and director information', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const grid = page.locator('.chicago-fields');
  const inputs = grid.locator('input:visible');
  const measure = () => inputs.evaluateAll((fields) => fields.map((input) => ({
    column: input.closest('.field')!.getBoundingClientRect().width,
    width: input.getBoundingClientRect().width,
    height: input.getBoundingClientRect().height,
  })));

  async function checkFields() {
    await expect(inputs).toHaveCount(6);
    await expect(grid.getByLabel('底注除數')).toHaveValue('80');
    await expect(grid.getByLabel('最小賭注')).toHaveValue('50');
    await expect(grid.getByLabel('單副單位上限')).toHaveValue('15');
    const padding = await inputs.evaluateAll((fields) => fields.map((input) => getComputedStyle(input).padding));
    expect(new Set(padding).size).toBe(1);
    const before = await measure();
    for (const field of before) {
      expect(field.width).toBeGreaterThan(0);
      expect(field.width).toBeCloseTo(field.column, 0);
      expect(field.height).toBe(before[0].height);
    }
  }

  await page.goto('/');
  await button('建立賽事').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('賽事名稱').fill('芝加哥欄寬測試');
  await dialog.getByRole('button', { name: '建立賽事' }).click();
  await button('新增賽段').click();
  await dialog.getByLabel('橋牌模式').selectOption('chicago');
  await checkFields();
  await dialog.getByLabel('新賽段名稱').fill('測試場');
  await button('建立賽段').click();
  await page.getByRole('link', { name: /測試場/ }).click();
  await button('登入身分：裁判').click();
  await page.locator('.identity-menu').click();
  await button('比賽資訊').click();
  await checkFields();
});
