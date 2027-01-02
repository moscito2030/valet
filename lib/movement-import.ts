import { seatPairingProblem } from './club-seats';
import { exportMovement, parseByeVp, parseMovement } from './imports';
import type { Assignment, BridgeEvent } from './model';
import { stageRules, startedRounds } from './stage-lifecycle';
import { isInterleaved } from './team-movement';

const tableKey = (a: Assignment) => `${a.round}:${a.table}:${a.room}`;

function sameTable(a: Assignment, b: Assignment, interleaved: boolean) {
  return a.ns === b.ns && a.ew === b.ew && (!interleaved || a.matchId === b.matchId) &&
    a.boards.length === b.boards.length && a.boards.every(n => b.boards.includes(n));
}

// Preview and commit validate the same complete schedule. A CSV replaces whole
// rounds, so an unchanged started round must retain its original rows and IDs.
export function planMovementImport(event: BridgeEvent, csv: string) {
  const registrationProblem = seatPairingProblem(event);
  if (registrationProblem) throw new Error(registrationProblem);
  const rules = stageRules(event);
  if (!rules.canImportMovement) throw new Error('目前不能匯入賽程編排。');
  const rows = parseMovement(csv, event);
  const byeVp = event.kind === 'teams' ? parseByeVp(csv) : undefined;
  const interleaved = isInterleaved(rows);
  const locked = startedRounds(event);
  if (!rules.canReplaceMovement) {
    if (byeVp !== undefined && byeVp !== (event.byeVp ?? 12))
      throw new Error('賽段已開始，不能變更輪空 VP。');
    if (interleaved !== isInterleaved(event.assignments))
      throw new Error('賽段已開始，不能改用其他循環賽編排。');
  }

  const original = new Map(event.assignments.map(a => [tableKey(a), a]));
  const incoming = new Map(rows.map(a => [tableKey(a), a]));
  const rounds = new Set(rows.map(a => a.round));
  for (const a of event.assignments) {
    if (!rounds.has(a.round) || !locked.has(a.round)) continue;
    const row = incoming.get(tableKey(a));
    if (!row || !sameTable(a, row, interleaved))
      throw new Error(`第 ${a.round} 圈已開始，不能改動賽程。`);
  }

  const replaceDefault = rules.canReplaceMovement && event.kind === 'pairs' && !event.movementImported;
  let unchanged = rows.length === event.assignments.length;
  const assignments = event.assignments.filter(a =>
    locked.has(a.round) || (!rounds.has(a.round) && !replaceDefault));
  for (const row of rows) {
    const old = original.get(tableKey(row));
    if (locked.has(row.round)) {
      if (!old) throw new Error(`第 ${row.round} 圈已開始，不能改動賽程。`);
      continue;
    }
    if (old && sameTable(old, row, interleaved)) {
      // Regular team CSV pairs both rooms by the incoming table number.
      assignments.push(row.room === 'pairs' ? old : { ...old, matchId: row.matchId });
    } else {
      unchanged = false;
      assignments.push(row);
    }
  }
  parseMovement(exportMovement({ ...event, assignments }), event);
  assignments.sort((a, b) => a.round - b.round || (locked.has(a.round) ? 0 :
    String(a.table).localeCompare(String(b.table), 'en', { numeric: true })));
  return { rows, assignments, byeVp, replaceDefault, unchanged };
}
