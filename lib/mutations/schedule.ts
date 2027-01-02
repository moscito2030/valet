import { stageRules } from '../stage-lifecycle';
import { planMovementImport } from '../movement-import';
import { knockoutRoundReady } from '../knockout';
import { DomainError } from '../domain-error';
import { scheduleBoards } from '../domain/board-slots';
import { exportMovement, parseMovement } from '../imports';
import { type BridgeEvent, type Mutation, type SwissConfig } from '../model';
import { buildMovement } from '../movement-plans';
import { participantNumber } from '../participant-number';
import { applyRosterUpdates } from '../roster-mutations';
import { planTeamSetup } from '../team-setup';
import { parseRoundTimes } from '../round-times-import';
import { playerBoardError } from '../schedule-limits';
import { assertSwissTeams, publishSwiss, swissRoundComplete } from '../swiss';
import { isInterleaved } from '../team-movement';
import { nextScheduledRound, previousScheduledRound, roundHasActivity, unsettledRoundsBefore } from '../round-workflow';
import { readyBoardGroups } from '../board-publication-ready';
import { boardRange } from '../board-groups';
import { applyBoardNumber } from './board-number';
import type { MutationContext } from './context';

function defaultSwissDescription(mode: SwissConfig['mode']) {
  return `Swiss · ${mode === 'current' ? '當圈安排' : '隔圈安排'} · 依未計入判罰的累計 VP 配對，不重複對手`;
}

export function setRoundCount(event: BridgeEvent, rounds: number) {
  for (const [id, entries] of Object.entries(event.penalties ?? {})) {
    const penalty = entries.find(entry => entry.round > rounds);
    if (penalty)
      throw new DomainError(`${participantNumber(id)} 第 ${penalty.round} 圈仍有判罰，請先撤銷該筆判罰，再將賽程縮短為 ${rounds} 圈。`);
  }
  event.rounds = rounds;
}

export function applyScheduleCommand(
  context: MutationContext,
  command: Extract<
    Mutation,
    {
      action:
        | 'round-control'
        | 'team-setup-import'
        | 'round-times-import'
        | 'round-timing'
        | 'swiss-config'
        | 'swiss-publish'
        | 'movement-plan'
        | 'movement';
    }
  >,
) {
  const { event: e, at } = context;
  let detail: string | undefined;
  if (e.teamFormat === 'knockout' && ['swiss-config', 'movement', 'movement-plan'].includes(command.action)) throw new DomainError('純 IMP 淘汰賽請至「淘汰賽」設定對戰表');
  if (command.action === 'round-control') {
    const rules = stageRules(e);
    if (!rules.canControlRounds) throw new DomainError('賽段已進入覆核或結束，請直接由裁判更正成績，不能調整圈次。');
    // A ruling can start play in multiple rounds before collection opens.
    const current = e.currentRound ?? 0;
    if (!current && !command.round && rules.phase === 'playing')
      throw new DomainError('已有登分或處理紀錄，不能退圈。');
    if (e.club?.enabled && command.round > current) {
      if (command.round !== nextScheduledRound(e, current)) throw new DomainError('請依序開始下一圈，不可跳圈。');
      if (unsettledRoundsBefore(e, command.round).length)
        throw new DomainError('尚有前圈未結算，請先處理未完成桌次並結算；不能直接開始下一圈。');
    }
    // A substitution can reopen an earlier slot while keeping every other table locked.
    const replay = e.knockout && e.roundPhase === 'break' && command.phase === 'playing' &&
      unsettledRoundsBefore(e, current)[0] === command.round;
    if (command.round < current && !replay &&
      (command.round !== previousScheduledRound(e, current) || roundHasActivity(e, current) ||
        (command.round > 0 && command.phase !== 'break')))
      throw new DomainError('本圈已有登分或處理紀錄，不能退圈；請暫停收分或由裁判更正。');
    if (e.club?.enabled && command.round > 0 && command.phase === 'playing' && e.club.finalized.includes(command.round))
      throw new DomainError('本圈已結算，請開始下一圈；更正成績不需要重新開圈。');
    if (!knockoutRoundReady(e, command.round))
      throw new DomainError('這一圈仍有對戰雙方未確定，請先確認前一輪勝負');
    if (
      e.swiss &&
      command.round > 0 &&
      command.phase === 'playing' &&
      !swissRoundComplete(e, command.round)
    )
      throw new DomainError('請先完整公布這一圈對戰與輪空');
    if (command.round > e.rounds) throw new DomainError('圈數超過賽程範圍');
    if (command.round > 0 && !e.assignments.some((a) => a.round === command.round))
      throw new DomainError('請先安排這一圈的賽程');
    detail = `${e.currentRound ?? 0} → ${command.round}；${command.phase === 'break' ? '圈間休息' : '進行中'}`;
    if (command.publishGroups?.length) {
      if (command.round !== nextScheduledRound(e, e.currentRound ?? 0) || command.phase !== 'playing')
        throw new DomainError('請在開始下一圈時確認公開牌型。');
      const eligible = readyBoardGroups(e);
      const groups = [...new Set(command.publishGroups)].map(number => eligible.find(g => g[0].number === number));
      if (groups.some(g => !g)) throw new DomainError('牌群尚未全部完成，或公開狀態已變更，請重新載入後核對。');
      for (const group of groups) for (const board of group!) board.published = true;
      detail += `；公開牌型 ${boardRange(groups.flatMap(g => g!.map(b => b.number)))}`;
    }
    e.currentRound = command.round;
    e.roundPhase = command.phase;
  } else if (command.action === 'round-times-import' || command.action === 'team-setup-import') {
    try {
      let rows;
      if (command.action === 'team-setup-import') {
        const setup = planTeamSetup(e, command.csv);
        if (setup.movement) {
          setRoundCount(e, setup.movement.rounds);
          Object.assign(e, setup.movement);
        }
        const previous = e.maxBoardNumber;
        const summary = applyBoardNumber(context, setup.maxBoardNumber, command.confirmBoardNumber);
        if (setup.byeVp !== undefined) e.byeVp = setup.byeVp;
        e.participants = setup.participants;
        applyRosterUpdates(e, setup.rosters);
        e.roundTimes = {};
        rows = setup.times;
        detail = `${setup.rosters.length} 隊，${e.rounds} 圈，每圈 ${e.boardsPerRound} 副`;
        if (previous !== setup.maxBoardNumber) detail += `；${summary}`;
      } else {
        rows = parseRoundTimes(command.csv, e);
        detail = rows
          .map((row) => `第 ${row.round} 圈：${row.startAt ?? '清除'} — ${row.endAt ?? '清除'}`)
          .join('；');
      }
      e.roundTimes ??= {};
      for (const row of rows) {
        if (row.startAt && row.endAt)
          e.roundTimes[row.round] = { startAt: row.startAt, endAt: row.endAt };
        else delete e.roundTimes[row.round];
      }
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError((error as Error).message);
    }
  } else if (command.action === 'round-timing') {
    if (command.round > e.rounds) throw new DomainError('圈數超過賽程範圍');
    if ((command.startAt === null) !== (command.endAt === null))
      throw new DomainError('開始與結束時間需一起填寫或一起清除');
    if (
      command.startAt &&
      command.endAt &&
      Date.parse(command.endAt) <= Date.parse(command.startAt)
    )
      throw new DomainError('結束時間必須晚於開始時間');
    e.roundTimes ??= {};
    if (command.startAt && command.endAt)
      e.roundTimes[command.round] = { startAt: command.startAt, endAt: command.endAt };
    else delete e.roundTimes[command.round];
    detail = `第 ${command.round} 圈：${command.startAt ?? '未設定'} — ${command.endAt ?? '未設定'}`;
  } else if (command.action === 'swiss-config') {
    assertSwissTeams(e);
    if (e.teamMethod !== 'bam' && command.byeVp > 20)
      throw new DomainError('IMP/VP 輪空分不可超過 20');
    if (!stageRules(e).canConfigureSwiss)
      throw new DomainError('Swiss 模式須在收分與公布對戰前設定');
    const error = playerBoardError(command.rounds, command.boardsPerRound);
    if (error) throw new DomainError(error);
    const maxRounds = e.participants.length % 2 ? e.participants.length : e.participants.length - 1;
    if (command.rounds > maxRounds)
      throw new DomainError(`不重複對手的 Swiss 最多 ${maxRounds} 圈`);
    setRoundCount(e, command.rounds);
    e.boardsPerRound = command.boardsPerRound;
    e.byeVp = command.byeVp;
    detail = defaultSwissDescription(command.mode);
    if (!e.swiss || e.movementDescription === defaultSwissDescription(e.swiss.mode))
      e.movementDescription = detail;
    e.swiss = { mode: command.mode, publications: [] };
    // These board slots are reservations. Only swiss-publish creates tables.
    e.assignments = [];
    if (e.club) {
      e.club.confirmations = {};
      e.club.finalized = [];
      delete e.club.publishedAssignments;
    }
    e.boards = scheduleBoards(e, e.rounds * e.boardsPerRound);
    e.currentRound = 0;
    e.roundPhase = 'break';
    e.roundTimes = Object.fromEntries(
      Object.entries(e.roundTimes ?? {}).filter(([round]) => Number(round) <= e.rounds),
    );
    e.movementImported = true;
  } else if (command.action === 'swiss-publish') {
    detail = publishSwiss(e, command.round, command.partial, at);
  } else if (command.action === 'movement-plan') {
    if (!stageRules(e).canReplaceMovement)
      throw new DomainError('僅能在開賽前套用賽程編排。');
    setRoundCount(e, command.rounds ?? e.rounds);
    try {
      e.boardsPerRound = command.boardsPerRound ?? e.boardsPerRound;
      if (
        command.byeVp !== undefined &&
        (e.kind !== 'teams' ||
          e.participants.length % 2 === 0 ||
          command.plan !== 'team-round-robin')
      )
        throw new Error('僅奇數隊輪空編排可設定輪空 VP');
      if (command.byeVp !== undefined && e.teamMethod !== 'bam' && command.byeVp > 20)
        throw new DomainError('IMP/VP 輪空分不可超過 20');
      if (command.byeVp !== undefined) e.byeVp = command.byeVp;
      const plan = buildMovement(
        e,
        command.plan,
        command.interleavedGroups,
        command.arrowSwitchRound,
        command.pairMovement,
      );
      e.boards = scheduleBoards(e, plan.boardCount);
      e.participants = plan.participants;
      if(e.kind==='pairs') e.rankingMode=plan.participants.some(p=>p.group)?'double':'single';
      parseMovement(exportMovement({ ...e, assignments: plan.assignments }), e);
      e.assignments = plan.assignments;
      e.teamMovement = plan.option.interleavedSize ? 'interleaved' : undefined;
      e.movementImported = true;
      e.movementDescription = `${plan.option.label}；${plan.option.note}${plan.byes.length ? `輪空每圈 ${e.byeVp ?? 12} VP。` : ''}${plan.shared ? '同圈有共用牌組，請準備複製牌或安排共牌。' : ''}`;
      e.roundTimes = {};
      e.currentRound = 0;
      e.roundPhase = 'break';
      if (e.club) {
        e.club.confirmations = {};
        delete e.club.publishedAssignments;
      }
      detail = e.movementDescription;
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
  } else if (command.action === 'movement') {
    try {
      const { assignments, byeVp } = planMovementImport(e, command.csv);
      if (byeVp !== undefined) {
        detail = `輪空 VP：${e.byeVp ?? 12} → ${byeVp}`;
        e.byeVp = byeVp;
      }
      e.assignments = assignments;
      e.movementImported = true;
      e.teamMovement = isInterleaved(e.assignments) ? 'interleaved' : undefined;
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
  }
  context.detail = detail;
}
