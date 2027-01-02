import { issueSeat } from './club-seats';
import { revokePair } from './club-registration';
import { recorderName, seatTable } from '../table-seating';
import { knockoutExemptAssignments } from '../knockout-status';
import { knockoutRoundReady } from '../knockout';
import {
  clubAccepted,
  clubAssignmentFinalized,
  clubConfirmationKey,
  clubReviewVersion,
} from '../club-confirmation';
import { DomainError } from '../domain-error';
import { Mutation, Result, resultKey } from '../model';
import { swissRoundComplete } from '../swiss';
import { clubDevice, deviceAssignment, tableDevices, validDeviceSchedule } from '../table-device';
import type { MutationContext } from './context';
import { scoredInput } from './scored-input';

export function applyCollectionCommand(
  context: MutationContext,
  command: Extract<
    Mutation,
    { action: 'club-config' | 'club-play' | 'club-seat' | 'club-finalize' | 'club-complete-table' }
  >,
  deviceTable?: import('../model').Assignment,
) {
  const { event: e, at, changes } = context;
  let detail: string | undefined;
  if (command.action === 'club-config') {
    if (e.club?.seats && (!command.enabled || command.mode === 'table'))
      throw new DomainError('位子 QR 碼使用搭檔收分');
    if (e.club?.openRegistration && (!command.enabled || command.mode === 'table'))
      throw new DomainError('自由報名使用搭檔收分');
    if (!e.club?.seats && !e.club?.openRegistration && (command.enabled || command.tokenHash) && (!e.participants.length || (!e.chicago && !e.assignments.length))) throw new DomainError('請先完成參賽名單與賽程編排，再啟用收分或簽發連結');
    const mode = command.mode ?? e.club?.mode ?? 'pair';
    if (e.kind !== 'pairs' && mode !== 'table') throw new DomainError('隊制賽請使用大賽收分模式');
    if (mode === 'table' && !validDeviceSchedule(e))
      throw new DomainError('同圈同桌有多筆安排，請先修正桌號/開閉室');
    if (
      mode !== (e.club?.mode ?? 'pair') &&
      (Object.keys(e.results).length || e.club?.finalized.length)
    )
      throw new DomainError('收分後不可切換裝置綁定模式');
    if (mode !== (e.club?.mode ?? 'pair') && e.club?.enabled && command.enabled)
      throw new DomainError('請先停用裝置收分再切換模式');
    e.club ??= { enabled: false, tokens: {}, confirmations: {}, finalized: [] };
    if (mode !== (e.club.mode ?? 'pair')) {
      e.club.tokens = {};
      e.club.confirmations = {};
    }
    e.club.mode = mode;
    e.club.enabled = command.enabled;
    if (command.participantId) {
      if (mode !== 'pair') throw new DomainError('大賽模式請簽發桌次連結');
      if (!command.tokenHash) throw new DomainError('搭檔或連結無效');
      if (e.club.seats) issueSeat(e, command.participantId, command.tokenHash);
      else {
        if (!e.participants.some(p => p.id === command.participantId)) throw new DomainError('搭檔或連結無效');
        if (e.club.openRegistration) revokePair(e, command.participantId);
        e.club.tokens[command.participantId] = command.tokenHash;
      }
      detail = '重新簽發 ' + command.participantId + ' 輸入連結；舊連結失效';
    }
    if (command.deviceKey) {
      if (
        mode !== 'table' ||
        !command.tokenHash ||
        !tableDevices(e).some((d) => d.key === command.deviceKey)
      )
        throw new DomainError('桌次連結無效，請先公布賽程');
      e.club.tokens[command.deviceKey] = command.tokenHash;
      detail = '重新簽發桌次 ' + command.deviceKey + ' 收分連結；舊連結失效';
    }
  } else if (command.action === 'club-play' || command.action === 'club-seat') {
    const club = e.club;
    const pair = clubDevice(e, command.tokenHash, command.tablet);
    if (!club?.enabled || !pair) throw new DomainError('連結無效或收分模式未開啟', 403, 'club-link-invalid');
    if (
      e.status !== 'live' ||
      command.round !== e.currentRound ||
      e.roundPhase === 'break' ||
      club.finalized.includes(command.round)
    )
      throw new DomainError('目前不開放此圈輸入', 409);
    const tableMode = club.mode === 'table';
    const a = tableMode
      ? deviceTable ?? deviceAssignment(e, pair, command.round)
      : e.assignments.find((a) => a.round === command.round && (a.ns === pair || a.ew === pair));
    if (!a)
      throw new DomainError(
        tableMode ? '本圈尚無可收分安排，請等待裁判' : '本圈輪空或尚未安排，無需提交',
      );
    if (clubAssignmentFinalized(e, a)) throw new DomainError('本桌已結算，不開放裝置輸入', 409);
    const confirmation = clubConfirmationKey(e, a);
    if (clubAccepted(e, a)) throw new DomainError('本桌已確認，本圈輸入已鎖定', 403);
    if (command.action === 'club-seat') {
      if ((!tableMode && e.kind !== 'pairs') || command.assignmentId !== a.id || knockoutExemptAssignments(e).has(a.id))
        throw new DomainError('只能登記本桌當圈入座', 403);
      seatTable(e, a, command, tableMode ? undefined : a.ns === pair ? 'ns' : 'ew');
      detail = a.id;
    } else if (command.confirm) {
      if (!tableMode && pair !== a.ew)
        throw new DomainError('請由東西確認', 403);
      if (command.result) throw new DomainError('確認不可同時提交成績');
      if (a.boards.some((b) => !e.results[resultKey(a.id, b)]))
        throw new DomainError('尚有未輸入的牌，請完成後確認');
      if (command.reviewVersion !== clubReviewVersion(e, a))
        throw new DomainError('本桌成績或座位已更新，請重新檢查後確認', 409, 'club-review-version');
      club.confirmations[confirmation] = {
        at,
        forced: false,
        reviewVersion: command.reviewVersion,
      };
      detail = pair + ' 確認第 ' + command.round + ' 圈';
    } else {
      if (!tableMode && pair !== a.ns) throw new DomainError('只能由南北輸入成績', 403);
      const r = command.result;
      if (!r || r.assignmentId !== a.id || !a.boards.includes(r.board))
        throw new DomainError('只能輸入本收分卡當圈成績', 403);
      const b = e.boards.find((b) => b.number === r.board)!;
      const key = resultKey(a.id, b.number);
      if (a.lockedBoards?.includes(b.number) && e.results[key])
        throw new DomainError('本副已結算，只開放替補牌重打', 409);
      if (e.results[key]?.split)
        throw new DomainError('請先由裁判撤銷不平衡合約，再更正原始成績', 403);
      if (e.results[key]?.status === 'adjusted') throw new DomainError('請先由裁判撤銷調整分', 403);
      if (e.results[key]?.status === 'cancelled')
        throw new DomainError('取消的牌只能由裁判恢復', 403);
      const after: Result = { ...scoredInput(r, e, b), status: 'played', updatedAt: at };
      const name = recorderName(e, a, tableMode ? command.recorder : undefined);
      if (name) after.recorderName = name;
      changes.push({ key, before: e.results[key] ?? null, after });
      e.results[key] = after;
      detail = pair + ' 提交第 ' + command.round + ' 圈';
    }
  } else if (command.action === 'club-complete-table') {
    const club = e.club;
    const a = e.assignments.find((a) => a.id === command.assignmentId && a.round === command.round);
    if (
      !club?.enabled ||
      e.status !== 'live' ||
      command.round !== e.currentRound ||
      club.finalized.includes(command.round) ||
      !a ||
      clubAssignmentFinalized(e, a)
    )
      throw new DomainError('此桌無法取消剩餘牌並確認');
    if (clubAccepted(e, a)) throw new DomainError('本桌已認可');
    let cancelled = 0;
    for (const board of a.boards) {
      const key = resultKey(a.id, board);
      if (e.results[key]) continue;
      const after: Result = {
        assignmentId: a.id,
        board,
        level: 0,
        strain: 'NT',
        doubled: 1,
        declarer: 'N',
        tricks: 0,
        lead: '',
        status: 'cancelled',
        nsScore: 0,
        updatedAt: at,
      };
      changes.push({ key, before: null, after });
      e.results[key] = after;
      cancelled++;
    }
    club.confirmations[clubConfirmationKey(e, a)] = {
      at,
      forced: true,
      reviewVersion: clubReviewVersion(e, a),
    };
    detail = `第 ${command.round} 圈桌次 ${a.id}：取消 ${cancelled} 副未輸入牌並由裁判確認；保留已有成績`;
  } else if (command.action === 'club-finalize') {
    if (!knockoutRoundReady(e, command.round))
      throw new DomainError('這一圈仍有對戰雙方未確定，請先確認前一輪勝負');
    const club = e.club;
    if (
      !club?.enabled ||
      e.status !== 'live' ||
      command.round > (e.currentRound ?? 0) ||
      club.finalized.includes(command.round)
    )
      throw new DomainError('此圈無法結算');
    const assignments = e.assignments.filter((a) => a.round === command.round);
    if (!assignments.length) throw new DomainError('此圈尚未安排賽程');
    if (e.swiss && !swissRoundComplete(e, command.round))
      throw new DomainError('Swiss 本圈尚未完整公布，不能結算');
    const exempt = knockoutExemptAssignments(e);
    for (const a of assignments) {
      if (exempt.has(a.id) || clubAssignmentFinalized(e, a)) continue;
      const accepted = clubAccepted(e, a);
      if (!accepted && !command.force) throw new DomainError('尚有桌次未收齊成績或對方未確認');
      for (const board of a.boards) {
        const key = resultKey(a.id, board);
        if (!e.results[key]) {
          if (!command.force) throw new DomainError('尚有成績未收齊');
          const after: Result = {
            assignmentId: a.id,
            board,
            level: 0,
            strain: 'NT',
            doubled: 1,
            declarer: 'N',
            tricks: 0,
            lead: '',
            status: 'cancelled',
            nsScore: 0,
            updatedAt: at,
          };
          changes.push({ key, before: null, after });
          e.results[key] = after;
        }
      }
      if (!accepted)
        club.confirmations[clubConfirmationKey(e, a)] = {
          at,
          forced: true,
          reviewVersion: clubReviewVersion(e, a),
        };
    }
    club.finalized.push(command.round);
    club.publishedAssignments = club.publishedAssignments?.filter((id) => !assignments.some((a) => a.id === id));
    if (command.round === e.currentRound) e.roundPhase = 'break';
  }
  context.detail = detail;
}
