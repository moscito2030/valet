import assert from 'node:assert/strict';
import test from 'node:test';
import { clubView } from '../lib/club-view';
import { createEvent } from '../lib/events';
import { tableDeviceKey } from '../lib/table-device';
import { apply, decide, fixture as knockout, play } from './helpers/knockout';

function table() {
  const event = createEvent({
    name: '測試賽段', kind: 'teams', date: '2027-01-01', venue: '', rounds: 2, boardsPerRound: 2,
    names: ['甲隊', '乙隊', '丙隊', '丁隊'],
  });
  event.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
  const [open, closed] = event.assignments;
  const key = tableDeviceKey(event, open);
  event.participants[0].players = '甲一、 甲二、、甲三';
  event.participants[1].players = '乙一、乙二';
  event.participants[3].captain = '隊長註記';
  return { event, key, open, closed };
}

test('開圈前只提供本裝置桌室的兩隊名單，不開放入座或收分', () => {
  const { event, key, open, closed } = table();
  open.playerNames = { N: '預排姓名' };
  const card = clubView(event, key);
  assert.equal(card.deviceLabel, '第 1 桌 · 開室');
  assert.deepEqual(card.waiting, {
    status: '尚未開始', roundLabel: '第 1 圈',
    teams: [
      { side: 'ns', number: 'T1', name: '甲隊', players: '甲一、甲二、甲三' },
      { side: 'ew', number: 'T4', name: '丁隊', players: '' },
    ],
  });
  assert.equal(card.assignment, undefined);
  assert.equal(card.seating, undefined);
  assert.deepEqual(card.boards, []);
  assert.doesNotMatch(JSON.stringify(card), /乙一|乙隊|丙隊|隊長註記|預排姓名|deal/);
  assert.equal(clubView(event, tableDeviceKey(event, closed)).waiting?.teams[0].number, 'T4');
  assert.deepEqual(clubView({ ...event, assignments: [open, open] }, key).waiting?.teams, []);
  assert.equal(clubView({ ...event, club: { ...event.club!, mode: 'pair' } }, open.ns).waiting, undefined);
});

test('開圈後保留入座與收分卡，結算後顯示本桌兩隊的下一圈桌次與對手', () => {
  const { event, key, open } = table();
  event.currentRound = 1;
  event.roundPhase = 'break';
  assert.equal(clubView(event, key).waiting?.status, '等待本圈開始');
  const active = clubView({ ...event, roundPhase: 'playing' }, key);
  assert.equal(active.waiting, undefined);
  assert.equal(active.seating?.prompt, true);
  open.seating = { recorderSeat: 'N' };
  assert.equal(clubView(event, key).waiting, undefined);
  event.club!.finalized.push(1);
  const card = clubView(event, key);
  assert.equal(card.assignment?.id, open.id);
  assert.equal(card.waiting, undefined);
  assert.equal(card.tableGuide, null);
  assert.equal(card.nextRoundLabel, '2');
  assert.deepEqual(card.departures, [
    { side: 'ns', name: '甲隊', kind: 'move', table: 1, opponentId: 't3', opponentName: '丙隊' },
    { side: 'ew', name: '丁隊', kind: 'move', table: 2, opponentId: 't2', opponentName: '乙隊' },
  ]);
  assert.doesNotMatch(JSON.stringify(card), /乙一|甲一|"deal"/);
  event.assignments = event.assignments.filter(a => a.round === 1);
  assert.deepEqual(clubView(event, key).departures?.map(d => d.kind), ['pending', 'pending']);
});

test('預排換向仍只提供隊伍的桌次與對手，不指定室別、方位或上場名單', () => {
  const { event, key, open } = table();
  event.currentRound = 1;
  event.club!.finalized.push(1);
  open.playerNames = { N: '甲一', S: '甲二' };
  const next = event.assignments.find(a => a.round === 2 && a.ew === open.ns)!;
  next.playerNames = { E: '甲二', W: '甲一', N: '預排對手' };
  const card = clubView(event, key);
  assert.deepEqual(card.departures?.[0], {
    side: 'ns', name: '甲隊', kind: 'move', table: 1, opponentId: 't3', opponentName: '丙隊',
  });
  assert.doesNotMatch(JSON.stringify(card), /預排對手/);
});

test('輪詢依已篩選的桌室和交錯循環圈名顯示，缺桌不改用其他排程', () => {
  const { event, key, open } = table();
  const device = { nextRound: 1, label: '第 1 桌', roundLabel: '0', nextRoundLabel: '1-1' };
  assert.deepEqual(clubView(event, key, device).waiting?.teams, []);
  assert.equal(clubView(event, key, { ...device, next: open }).waiting?.roundLabel, '第 1-1 圈');
  event.assignments = [];
  event.currentRound = 2;
  assert.equal(clubView(event, key).waiting?.status, '本桌本圈尚無安排');
  assert.equal(clubView({ ...event, status: 'review' }, key).waiting?.status, '成績覆核中');
  assert.equal(clubView({ ...event, status: 'finished' }, key).waiting?.status, '賽段已結束');
});

test('淘汰賽同輪換節立即指路，晉級與季軍賽等勝負公開才指路', () => {
  const split = knockout(2, [[1, 1]]);
  split.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [1] };
  split.currentRound = 1;
  assert.deepEqual(clubView(split, tableDeviceKey(split, split.assignments[1])).departures, [
    { side: 'ns', name: 'Team 2', kind: 'move', table: 1, opponentId: 't1', opponentName: 'Team 1' },
    { side: 'ew', name: 'Team 1', kind: 'move', table: 1, opponentId: 't2', opponentName: 'Team 2' },
  ]);

  let event = decide(decide(play(play(knockout(4, [[1], [1]], true), 'r1m1'), 'r1m2'), 'r1m1'), 'r1m2');
  event.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [1] };
  event.currentRound = 1;
  event.roundPhase = 'break';
  const key = tableDeviceKey(event, event.assignments[0]);
  const card = () => clubView(event, key);
  assert.equal(card().waiting, undefined);
  assert.deepEqual(card().matchTotals, [{ label: 'IMP 合計', scores: ['9', '0'] }]);
  assert.equal(card().tableGuide, null);
  for (const matchId of ['r1m1', 'r1m2']) {
    assert.deepEqual(card().departures, [
      { side: 'ns', name: 'Team 1', kind: 'pending' },
      { side: 'ew', name: 'Team 4', kind: 'pending' },
    ]);
    assert.doesNotMatch(JSON.stringify(card()), /Team [23]|"opponentId"/);
    event = apply(event, { action: 'knockout-release', matchId, published: true });
  }
  assert.deepEqual(card().departures, [
    { side: 'ns', name: 'Team 1', kind: 'move', table: 1, opponentId: 't2', opponentName: 'Team 2' },
    { side: 'ew', name: 'Team 4', kind: 'move', table: 2, opponentId: 't3', opponentName: 'Team 3' },
  ]);
  event.currentRound = 2;
  event.club!.finalized.push(2);
  assert.equal(card().tableGuide?.kind, 'complete');
  assert.equal(card().departures, undefined);
});
