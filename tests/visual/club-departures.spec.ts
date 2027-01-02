import { expect, test } from '@playwright/test';
import { clubView } from '../../lib/club-view';
import { createEvent } from '../../lib/events';
import { tableDeviceKey } from '../../lib/table-device';

for (const path of ['/club', '/club-legacy.html']) {
  test(`${path} 下一圈長隊名完整換行，續行與隊號對齊`, async ({ page }, info) => {
    const names = [
      '星光列車穿越雲海前往森林深處尋找裝滿彩色玻璃糖果的神祕寶箱順便帶一隻白色貓頭鷹回家吃晚餐',
      '如果我叫NT你會跟著叫嗎',
      '住在燈塔旁邊的藍色企鵝決定揹著剛出爐的麵包騎著腳踏車出發去找山谷裡的好朋友吃香噴噴的早餐',
      '銀河水獺觀測小隊深夜限定星際漫遊計畫',
    ];
    const event = createEvent({
      name: '平板測試', kind: 'teams', date: '2027-01-03', venue: '', rounds: 2, boardsPerRound: 1, names,
    });
    event.currentRound = 1;
    event.club = { enabled: true, mode: 'table', finalized: [1], confirmations: {}, tokens: {} };
    const json = clubView(event, tableDeviceKey(event, event.assignments[0]));
    await page.setViewportSize(info.project.name === 'mobile' ? { width: 800, height: 1280 } : { width: 1280, height: 800 });
    await page.route('https://**/*', route => route.abort());
    await page.route('**/api/club/**', route => route.fulfill({ json }));
    await page.goto(path + '?event=demo#local-example');
    const rows = page.locator('.club-departures p');
    await expect(rows).toHaveText([
      `南北 T1「${names[0]}」 → 第 1 桌 vs T3「${names[2]}」`,
      `東西 T4「${names[3]}」 → 第 2 桌 vs T2「${names[1]}」`,
    ]);
    await page.evaluate(() => document.fonts.ready);
    for (const row of await rows.all()) {
      const lines = await row.locator('.seating-team-name').evaluate(content => {
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const lines: { left: number; middle: number; text: string }[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent!;
          for (let i = 0; i < text.length; i++) {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getBoundingClientRect();
            if (!rect.width) continue;
            if (!lines.length || rect.top > lines.at(-1)!.middle)
              lines.push({ left: rect.left, middle: rect.top + rect.height / 2, text: '' });
            lines.at(-1)!.text += text[i];
          }
        }
        return lines;
      });
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        expect(line.left).toBeCloseTo(lines[0].left, 0);
        expect(line.text).not.toMatch(/^」|「$/);
      }
      const text = lines.map(line => line.text).join('\n');
      expect(text).toMatch(/^T\d+「/);
      expect(text).toMatch(/→ 第 \d+ 桌/);
      expect(text).toMatch(/vs T\d+「/);
    }
  });
}
