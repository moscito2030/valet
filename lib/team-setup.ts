import { csvCell, decodeCsvCell } from './csv-cell';
import { scheduleBoards } from './domain/board-slots';
import { csvRows, exportMovement, parseCsv } from './imports';
import { maxBoardNumberSchema, type BridgeEvent } from './model';
import { planMovementImport } from './movement-import';
import { movementBoardError } from './movement-plans';
import { exportRosters, parseRosters } from './roster-import';
import { exportRoundTimes, parseRoundTimes } from './round-times-import';
import { playerBoardError } from './schedule-limits';
import { stageRules } from './stage-lifecycle';
import { tableDevices } from './table-device';
import { isInterleaved } from './team-movement';

export function supportsTeamSetup(event: Pick<BridgeEvent, 'kind' | 'teamFormat' | 'knockout' | 'swiss'>) {
  return event.kind === 'teams' && (!event.teamFormat || event.teamFormat === 'league') && !event.knockout && !event.swiss;
}

export function exportTeamSetup(event: BridgeEvent) {
  return [
    `maxBoardNumber,${event.maxBoardNumber ?? 32}`,
    exportRosters(event),
    exportMovement(event),
    exportRoundTimes(event),
  ].join('\n\n');
}

// Split on actual header records, even when a quoted roster cell spans lines.
// Spreadsheets may pad all rows to the width of the longest one.
function sections(csv: string) {
  const rows = csvRows(csv);
  const [key, value, ...padding] = rows.shift() ?? [];
  if (key !== 'maxBoardNumber' || padding.some(Boolean))
    throw new Error('賽前設定首列須為 maxBoardNumber,最大牌號');
  const maxBoardNumber = Number(value);
  if (!/^\d+$/.test(value) || !maxBoardNumberSchema.safeParse(maxBoardNumber).success)
    throw new Error('最大牌號須為 0 或正整數');

  const movement = rows.findIndex(([a, b]) => a === 'round' && b === 'table');
  const times = rows.findIndex(([a, b]) => a === 'round' && b === 'startAt');
  if (movement < 2 || times <= movement + 1 || times === rows.length - 1)
    throw new Error('賽前設定須包含隊伍賽員名單、賽程編排與各圈時間');
  function section(start: number, end: number) {
    const width = rows[start].findLastIndex(Boolean) + 1;
    return rows.slice(start, end).map(row => {
      if (row.slice(width).some(Boolean)) throw new Error('賽前設定欄位數不正確');
      return row.slice(0, width).map(cell => csvCell(decodeCsvCell(cell))).join(',');
    }).join('\n');
  }
  return {
    maxBoardNumber,
    roster: section(0, movement),
    movement: section(movement, times),
    times: section(times, rows.length),
  };
}

export function planTeamSetup(event: BridgeEvent, csv: string) {
  const rules = stageRules(event);
  if (!supportsTeamSetup(event) || !rules.canReplaceMovement)
    throw new Error('僅能在隊制循環賽開賽前匯入賽前設定');
  const file = sections(csv);
  let participants = event.participants;
  if (rules.canSetupParticipants) {
    const teams = parseCsv(file.roster);
    if (teams.length < 2 || teams.length > 32) throw new Error('隊制賽需 2–32 隊');
    if (participants.some(p => !teams.some(row => row.teamId === p.id) &&
        (p.players || p.captain || event.penalties?.[p.id]?.length)))
      throw new Error('移除的隊伍已有賽員或判罰資料');
    participants = teams.map(({ teamId, teamName }) => {
      const old = event.participants.find(p => p.id === teamId);
      if (old) return old;
      if (!/^t[1-9]\d*$/.test(teamId) || !Number.isSafeInteger(Number(teamId.slice(1))) || !teamName)
        throw new Error('新增隊伍須填寫有效的 teamId 與隊名');
      return { id: teamId, name: teamName, players: '' };
    });
  }
  const rosters = parseRosters(file.roster, { ...event, participants });
  if (rosters.length !== participants.length) throw new Error('賽前設定須包含全部隊伍');

  const tables = parseCsv(file.movement);
  const rounds = new Set(tables.map(row => Number(row.round))).size;
  const boardsPerRound = (tables[0].boards ?? '').split(';').length;
  const error = movementBoardError(boardsPerRound) || playerBoardError(rounds, boardsPerRound);
  if (error) throw new Error(error);
  const times = parseRoundTimes(file.times, { date: event.date, rounds });
  if (times.length !== rounds) throw new Error('各圈時間須包含全部圈次');

  let boardCount = rounds * boardsPerRound;
  if ('matchId' in tables[0]) {
    // A three-team cycle needs three board sets for two rounds, the largest ratio.
    for (const row of tables) for (const n of (row.boards ?? '').split(';')) boardCount = Math.max(boardCount, Number(n));
    if (!Number.isInteger(boardCount) || boardCount > rounds * boardsPerRound * 1.5)
      throw new Error('交錯循環牌組錯誤');
  }
  const boards = boardCount === event.boards.length ? event.boards : scheduleBoards(event, boardCount);
  const plan = planMovementImport({
    ...event, participants, rounds, boardsPerRound, boards,
    assignments: event.assignments.filter(a => a.round <= rounds),
  }, file.movement);
  const movement = plan.unchanged && rounds === event.rounds && boardsPerRound === event.boardsPerRound
    ? undefined : {
        assignments: plan.assignments, boards, rounds, boardsPerRound, movementImported: true,
        teamMovement: isInterleaved(plan.assignments) ? 'interleaved' as const : undefined,
      };
  if (movement && event.club?.mode === 'table') {
    const keys = new Set(tableDevices({ ...event, ...movement }).map(d => d.key));
    const existing = tableDevices(event);
    if (existing.length !== keys.size || existing.some(d => !keys.has(d.key)))
      throw new Error('賽前設定須保留原有平板的桌號與開閉室');
  }
  return { participants, rosters, movement, byeVp: plan.byeVp, times, maxBoardNumber: file.maxBoardNumber };
}
