import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent, applyMutation } from '../lib/events';
import { project } from '../lib/scoring';
import { mutationSchema } from '../lib/model';
import { parseRosters, exportRosters } from '../lib/roster-import';
import { exportMovement, parseMovement } from '../lib/imports';
function setup() {
  const event = createEvent({name:'名單匯入',kind:'teams',date:'2026-10-17',venue:'',names:['A','B','C','D'],rounds:1,boardsPerRound:2});
  return {event, projection:project(event), requests:[] as string[]};
}

test('new teams use t IDs and pairs use p IDs', () => {
  const { event } = setup();
  assert.deepEqual(event.participants.map(p => p.id), ['t1', 't2', 't3', 't4']);
  assert.ok(event.assignments.every(a => a.ns.startsWith('t') && a.ew.startsWith('t')));
  assert.match(exportRosters(event), /"t1","A"/);
  assert.deepEqual(parseMovement(exportMovement(event), event), event.assignments);
  const pairs = createEvent({ name: '雙人賽', kind: 'pairs', date: '2026-10-17', venue: '', names: ['A', 'B', 'C', 'D'], rounds: 1, boardsPerRound: 2 });
  assert.deepEqual(pairs.participants.map(p => p.id), ['p1', 'p2', 'p3', 'p4']);
});
test('roster CSV updates listed teams atomically and preserves scores and unlisted teams', () => {
  const original=setup(), id=original.event.participants[0].id;
  const command=mutationSchema.parse({action:'rosters-import',revision:1,requestId:randomUUID(),reason:'更新名單',csv:'teamId,captain,players\n'+id+',隊長,甲、乙'});
  if (command.action !== 'rosters-import') throw new Error('Unexpected action');
  const next=applyMutation(original,command);
  assert.equal(next.event.participants[0].players,'甲、乙');
  assert.equal(next.event.participants[0].captain,'隊長');
  assert.deepEqual(next.event.participants.slice(1),original.event.participants.slice(1));
  assert.deepEqual(next.event.results,original.event.results);
  assert.equal(next.event.audit.at(-1)?.action,'匯入隊伍賽員名單');
  assert.equal(applyMutation(next,command),next);
  assert.throws(()=>applyMutation(original,{...command,csv:command.csv+'\nunknown,,丙'}),/找不到/);
  assert.notEqual(original.event.participants[0].players,'甲、乙');
});
test('roster import protects seated players within their own team and validates input',()=>{
  const {event}=setup(), a=event.assignments[0];
  event.participants.find(p=>p.id===a.ns)!.players='甲';
  a.playerNames={N:'甲'};
  assert.throws(()=>parseRosters('teamId,captain,players\n'+a.ns+',,',event),/入座名單/);
  assert.doesNotThrow(()=>parseRosters('teamId,captain,players\n'+a.ew+',,',event));
  assert.throws(()=>parseRosters('teamId,captain,players\n'+a.ns+',,甲、甲',event),/重複/);
  assert.throws(()=>parseRosters('teamId,captain,players\n'+a.ew+',,\n'+a.ew+',,',event),/重複/);
  assert.throws(()=>parseRosters('teamId,captain,players\n'+a.ew+',,', {...event,kind:'pairs'}),/隊制/);
});
test('roster export escapes spreadsheet formulas and round trips names and empty rosters',()=>{
  const {event}=setup();
  event.participants[0].captain='=1+1';
  event.participants[0].players="'甲、乙";
  const csv=exportRosters(event);
  assert.ok(csv.includes('"\'=1+1"'));
  const rows=parseRosters(csv,event);
  assert.equal(rows[0].captain,'=1+1');
  assert.deepEqual(rows[0].players,["'甲",'乙']);
});

test('semicolon-separated rosters normalize names and retain duplicate and seated-player checks', () => {
  const stored = setup(), id = stored.event.participants[0].id;
  const csv = `teamId,captain,players\n${id},隊長," 甲; 乙；丙、丁\n戊;; "`;
  const next = applyMutation(stored, mutationSchema.parse({ action: 'rosters-import', revision: 1, requestId: randomUUID(), csv }));
  assert.equal(next.event.participants[0].players, '甲、乙、丙、丁、戊');
  assert.deepEqual(parseRosters(exportRosters(next.event), next.event)[0].players, ['甲', '乙', '丙', '丁', '戊']);
  assert.throws(() => parseRosters(`teamId,captain,players\n${id},,甲;乙；甲`, stored.event), /重複/);
  const table = stored.event.assignments.find(a => a.ns === id)!;
  table.playerNames = { N: '甲' };
  assert.doesNotThrow(() => parseRosters(csv, stored.event));
  assert.throws(() => parseRosters(`teamId,captain,players\n${id},,乙;丙`, stored.event), /入座名單/);
});

test('roster CSV renames scheduled teams by id and leaves other stage data unchanged', () => {
  const original = setup();
  const before = structuredClone(original.event);
  const csv = 'teamId,teamName,captain,players\nt1,山嵐聯隊,隊長,甲、乙\nt2,,隊長二,丙、丁';
  const next = applyMutation(original, mutationSchema.parse({ action: 'rosters-import', revision: 1, requestId: randomUUID(), csv }));
  assert.equal(next.event.participants[0].id, 't1');
  assert.equal(next.event.participants[0].name, '山嵐聯隊');
  assert.equal(next.event.participants[1].name, before.participants[1].name);
  assert.deepEqual(next.event.assignments, before.assignments);
  assert.deepEqual(next.event.results, before.results);
  for (const key of Object.keys(before) as (keyof typeof before)[]) {
    if (['participants', 'audit', 'revision', 'updatedAt'].includes(key)) continue;
    assert.deepEqual(next.event[key], before[key], key);
  }
});

test('before scheduling, names are trimmed, optional and unique across all teams', () => {
  const event = createEvent({ name: '測試名單', kind: 'teams', date: '2026-10-17', venue: '', names: ['A', 'B', 'C'] });
  const csv = 'teamId,teamName,captain,players\nt2, 新隊名 ,,\nt1,  ,,';
  const next = applyMutation({ event, projection: project(event), requests: [] },
    mutationSchema.parse({ action: 'rosters-import', revision: 1, requestId: randomUUID(), csv }));
  assert.deepEqual(next.event.participants.map(p => p.name), ['A', '新隊名', 'C']);
  assert.equal(parseRosters('teamId,captain,players\nt2,,', next.event)[0].teamName, '新隊名');
  assert.throws(() => parseRosters(csv.replace('新隊名', 'C'), event), /重複/);
  assert.throws(() => parseRosters(csv.replace('新隊名', 'A'.repeat(61)), event), /60/);
});
