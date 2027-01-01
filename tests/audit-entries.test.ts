import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { AuditPanel } from '../components/admin/AuditPanel';
import { auditDays } from '../components/admin/audit-entries';
import { createEvent } from '../lib/events';
import type { Audit, BridgeEvent } from '../lib/model';
import { apply, fixture, pbn, result } from './helpers/knockout';
import { withRenderedView } from './helpers/render-view';

function pairs() {
  return createEvent({
    name: '操作紀錄測試', date: '2026-12-29', venue: '', kind: 'pairs',
    names: ['測試甲', '測試乙', '測試丙', '測試丁'], rounds: 3, boardsPerRound: 7,
  });
}

function rows(event: BridgeEvent, entries = event.audit) {
  return [...auditDays(event, entries).values()].flat();
}

test('audit shows the original submission and both box numbers on a confirmed rescore', async t => {
  let event = pairs();
  const assignment = event.assignments.find(a => a.boards.includes(21))!;
  event = apply(event, { action: 'results', reason: '', results: [result(assignment.id, 21, true)] });
  event = apply(event, { action: 'settings', reason: '變更最大牌號', status: 'live', maxBoardNumber: 20,
    confirmBoardNumber: { revision: event.revision, maxBoardNumber: 20 } });
  t.mock.method(globalThis, 'fetch', async () => Response.json(event.audit.slice().reverse()));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    const [rescore, submitted] = document.querySelectorAll('.audit-item');
    assert.match(submitted.textContent!, /提交 第3圈 第1桌 · 牌 21/);
    assert.equal(submitted.querySelector('p')!.textContent, '4♠ 北 =（+620）');
    assert.match(rescore.textContent!, /最大牌號 無上限 → 20，裁判已確認流水牌號 21/);
    assert.match(rescore.textContent!, /牌 21：4♠ 北 =（\+620）\n→ 牌 1：4♠ 北 =（\+420）/);
  });
});

test('audit retains the time interval, clearing, individual time and each scoring method', () => {
  let event = pairs();
  for (const row of ['1,09:15,10:00\n2,23:40,2026-12-30 00:10', '1,,\n2,,'])
    event = apply(event, { action: 'round-times-import', csv: 'round,startAt,endAt\n' + row, reason: '' });
  event = apply(event, { action: 'round-timing', round: 2, startAt: '2026-12-29T01:30:02Z',
    endAt: '2026-12-29T10:00:00+08:00', reason: '核對時間' });
  for (const pairMethod of ['butler', 'crossimp', 'mp'])
    event = apply(event, { action: 'settings', status: 'live', pairMethod, reason: '設定雙人計分方式' });
  const [, imported, cleared, timing, ...methods] = rows(event);
  assert.equal(imported.content, '第 1 圈：2026/12/29 09:15 — 2026/12/29 10:00\n第 2 圈：2026/12/29 23:40 — 2026/12/30 00:10');
  assert.equal(cleared.content, '第 1 圈：清除\n第 2 圈：清除');
  assert.equal(timing.content, '2026/12/29 09:30:02 — 2026/12/29 10:00');
  assert.equal(timing.note, '核對時間');
  assert.deepEqual(methods.map(row => row.content), ['雙人計分改為 ButlerIMP', '雙人計分改為 CrossIMP', '雙人計分改為 MP']);
  assert.ok([imported, cleared, ...methods].every(row => !row.note));
});

test('audit retains a knockout replacement without scores and the round name before and after reset', () => {
  let event = fixture(4, [[2], [2]]);
  for (const name of ['測試準決賽；甲組', ''])
    event = apply(event, { action: 'knockout-round-name', round: 1, name, reason: '修改淘汰賽輪次名稱' });
  event = apply(event, { action: 'knockout-replace', round: 1, matchId: 'r1m2', reason: '測試替補',
    sets: [{ dealSetId: 'r1', pbn: pbn([1, 41], [2, 42]) }] });
  const [, bracket, named, restored, replaced] = rows(event);
  assert.equal(bracket.content, '種子序 t1、t2、t3、t4，共 2 輪');
  assert.equal(named.content, '第 1 輪 · 測試準決賽；甲組');
  assert.equal(restored.content, '第 1 輪 · 恢復自動名稱');
  assert.equal(replaced.changes.length, 0);
  assert.equal(replaced.content, '第 1 輪 第 2 場，替補 1, 2，作廢 0 筆成績');
  assert.equal(replaced.note, '測試替補');
});

test('audit preserves compound details including paired publications and leaves missing decisions unknown', () => {
  const event = pairs();
  const tail = '全部圈次完成，進入成績覆核中；公開成績與牌型 1-3, 21';
  const entries = [
    ['收分/更正', '輸入/更正成績', '第 3 圈成績收齊，自動進入圈間休息'],
    ['收分卡提交/確認', '搭檔確認本圈', 'p2 確認第 3 圈；第 3 圈全桌確認完成，自動結算並發布成績'],
    ['裁判取消剩餘牌並確認本桌', '裁判取消本桌剩餘牌局並確認輸入', '第 3 圈桌次 r3m1o：取消 2 副未輸入牌並由裁判確認；保留已有成績'],
    ['圈次結算', '補結算已完成圈次，保留目前收分狀態', '第 1 圈結算並發布；保留目前第 3 圈狀態'],
    ['公布 Swiss 對戰', '公布瑞士制整圈對戰', '第 3 圈公布 2 場；輪空 t3；依據第 1 圈及之前成績，剩餘 2 隊待配對'],
    ['追加淘汰加賽', '平手加賽', 'r1m1 加賽 2 副，從 17 開始'],
    ['確認淘汰賽勝負', '測試決賽 依累計 IMP 確認勝負', 'r2m1 勝方 t1，10 / -10 IMP'],
    ['淘汰對局棄權/退賽', '手填原因', 'r1m2t3 退賽'],
    ['叢林盃賽務', '恢復爭議牌', 'r1-t1-t2 · 牌 1（兩室）'],
    ['舊版動作', '保留原文', '未知範圍'],
  ].map(([action, reason, detail], revision) => ({ action, reason, detail: detail + '；' + tail, revision, at: event.updatedAt }));
  const history = rows(event, entries);
  for (const [index, row] of history.entries()) assert.ok(row.content?.endsWith(tail), entries[index].action);
  assert.match(history[1].content!, /自動結算並發布成績/);
  assert.match(history[2].content!, /取消 2 副/);
  assert.match(history[3].content!, /保留目前第 3 圈狀態/);
  assert.match(history[4].content!, /輪空 t3；依據第 1 圈及之前成績，剩餘 2 隊待配對/);
  assert.match(history[5].content!, /從 17 開始/);
  assert.match(history[6].content!, /測試決賽/);
  assert.equal(history[7].note, '手填原因');
  assert.match(history[8].content!, /第 1 圈 T1 \/ T2 · 牌 1（兩室）/);
  assert.match(history[9].content!, /^未知範圍/);
  assert.equal(history[9].note, '保留原文');
  const original = { ...entries[3], detail: '第 3 圈結算並發布（強制確認並取消未收牌）；全部圈次完成，進入成績覆核中' };
  assert.equal(rows(event, [original])[0].content, original.detail);
});

test('interleaved settlement headlines use the same round number as the detail', () => {
  const event = apply(createEvent({
    name: '交錯循環測試', date: '2026-12-29', venue: '', kind: 'teams',
    names: ['甲', '乙', '丙'], rounds: 2, boardsPerRound: 1,
  }), { action: 'movement-plan', plan: 'team-interleaved' });
  const entries = [
    ['圈次結算', '裁判核對待處理桌次後強制結算', '第 2 圈結算並發布（強制確認並取消未收牌）'],
    ['圈次結算', '全桌確認', '第 2 圈全桌確認完成，自動結算並發布成績'],
    ['收分卡提交/確認', '搭檔確認本圈', '["1","table"] 確認第 2 圈；第 2 圈全桌確認完成，自動結算並發布成績'],
  ].map(([action, reason, detail], revision) => ({ action, reason, detail, revision, at: event.updatedAt }));
  for (const row of rows(event, entries)) {
    assert.match(row.headline, /第 2 圈/);
    assert.match(row.content!, /^第 2 圈/);
  }
});

test('audit publication scopes use the recorded limits and retain serials when boxes overlap', () => {
  const event = pairs();
  const publish = (revision: number): Audit => ({ at: event.updatedAt, revision, action: '公開全部成績與牌型',
    reason: '公開全部成績與牌型', detail: '公開成績與牌型 1, 21' });
  const renumber = { at: event.updatedAt, revision: 3, action: '發布設定', reason: '變更最大牌號', detail: '最大牌號 無上限 → 20' };
  const [later, , earlier] = rows(event, [publish(4), renumber, publish(2)]);
  assert.equal(later.content, '公開成績與牌型 1（流水 1, 21）');
  assert.equal(earlier.content, '公開成績與牌型 1, 21');
});
