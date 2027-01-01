import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { test, addStage, loginLocalDirector, removeLocalStage } from './stage';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });
test.beforeEach(loginLocalDirector);
test.afterEach(removeLocalStage);

test('pair scorecard opens contract fields in order and saves the retained tricks and lead', async ({ page, baseURL }) => {
  const origin = baseURL!;
  const id = await addStage(page.request, origin, {
    name: '搭檔登分測試', kind: 'pairs', names: ['甲 / 乙', '丙 / 丁', '戊 / 己', '庚 / 辛'],
    date: '2026-12-31', venue: '', rounds: 1, boardsPerRound: 1,
  });
  const stage = async () => (await page.request.get('/api/admin/events/' + id)).json();
  async function configure(command: object) {
    const response = await page.request.post('/api/admin/club/' + id, {
      headers: { origin }, data: { ...command, revision: (await stage()).revision },
    });
    expect(response.status()).toBe(200);
    return response.json();
  }
  await configure({ action: 'enable', enabled: true, mode: 'pair' });
  const { ns } = (await stage()).assignments[0];
  const { path } = await configure({ action: 'issue', pair: ns });
  const round = await page.request.patch('/api/events/' + id, { headers: { origin }, data: {
    action: 'round-control', phase: 'playing', round: 1, revision: (await stage()).revision,
    requestId: randomUUID(), reason: '開始第一圈',
  } });
  expect(round.status()).toBe(200);
  await page.goto(path);
  await page.getByRole('button', { name: '入座完成' }).click();
  await page.getByRole('button', { name: '輸入', exact: true }).click();

  const editor = page.locator('#club-score-editor');
  const radio = (name: string) => editor.getByRole('radio', { name, exact: true });
  const lead = radio('首引黑桃');
  const tricks = radio('剛好完成，9 墩');
  await expect(editor.locator('.contract-level-set button:enabled')).toHaveCount(8);
  const locked = editor.locator('.contract-entry button:disabled');
  await expect(locked).toHaveCount(5 + 4 + 2 + 7 + 18);
  for (const theme of ['light', 'sepia', 'nord', 'dracula', 'forest']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    expect(await locked.evaluateAll(buttons => buttons.every(button =>
      button.checkVisibility() && getComputedStyle(button).opacity === '0.48',
    )), theme).toBe(true);
  }
  await radio('3 階').click();
  await expect(editor.locator('.suits button:enabled, .seats button:enabled, .doubles button:enabled')).toHaveCount(11);
  await expect(lead).toBeDisabled();
  await expect(tricks).toBeDisabled();
  await radio('無將').click();
  await expect(lead).toBeDisabled();
  await expect(tricks).toBeDisabled();
  await radio('北').click();
  await expect(tricks).toBeEnabled();
  await lead.click();
  await radio('首引 A').click();
  await tricks.click();
  await radio('4 階').click();
  await expect(radio('宕 1 墩，9 墩')).toBeChecked();
  await expect(lead).toBeChecked();
  await editor.getByRole('button', { name: /^儲存 4NT 北 −1/ }).click();
  await page.getByRole('button', { name: '更正', exact: true }).click();
  await expect(radio('宕 1 墩，9 墩')).toBeChecked();
  await expect(lead).toBeChecked();
  await expect(radio('首引 A')).toBeChecked();
});
