import { seatPairingProblem } from '../club-seats';
import { jungleSignupRestored } from './jungle-registration';
import { registrationRestored } from './club-registration';
import { checkKnockoutWrite } from './knockout';
import { knockoutRoundReady } from '../knockout';
import { DomainError } from '../domain-error';
import { InteractiveMutation, Result, StoredEvent } from '../model';
import { canCorrectScores, changesScoring, enterReviewIfComplete, finalScoreError } from '../stage-lifecycle';
import { roundProgress } from '../round-progress';
import { storedWithProjection } from '../scoring';
import { swissRoundComplete } from '../swiss';
import { validDeviceSchedule } from '../table-device';
import type { MutationContext } from './context';
import { dispatchMutation } from './dispatch';
import { clubRoundReady } from '../round-workflow';
import { applyReviewPublication } from './review-publication';

const jungleSettingsFields = new Set([
  'action', 'revision', 'requestId', 'reason', 'status',
  'movementDescription', 'stageName', 'date', 'endDate', 'venueOverride', 'danmakuDefaultEnabled',
]);

function jungleInformationChange(command: InteractiveMutation, status: StoredEvent['event']['status']) {
  if (command.action === 'round-timing' || command.action === 'round-times-import')
    return command.reviewPublication === undefined;
  // The settings API requires a status, but only the Jungle workflow may change it.
  return command.action === 'settings' && command.status === status &&
    Object.entries(command).every(([key, value]) => value === undefined || jungleSettingsFields.has(key));
}

export function applyMutation(
  stored: StoredEvent,
  command: InteractiveMutation,
  durableRequests = false,
  clientRevision = command.revision,
): StoredEvent {
  if (stored.requests.includes(command.requestId)) return stored;
  if (command.action === 'club-signup') {
    const restored = stored.event.jungle ? jungleSignupRestored : registrationRestored;
    if (restored(stored.event, command)) return stored;
  }
  if (stored.event.jungle &&
    !['jungle', 'jungle-player', 'club-signup', 'stage-archive', 'pbn', 'penalty', 'revoke-penalty'].includes(command.action) &&
    !jungleInformationChange(command, stored.event.status) &&
    !(command.action === 'board-publication' && (command.item ?? 'hands') === 'hands'))
    throw new DomainError('請使用叢林盃專屬入口', 403);
  // A stale confirmation needs a fresh comparison. The import handler rejects
  // the old revision even when no rows would now be overwritten.
  if (command.revision !== stored.event.revision && !(command.action === 'results-import' && command.confirmOverwrite))
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  // Independent writes can be rebased. Check the form's original revision too
  // so switching away and back cannot revive an old deduction or withdrawal.
  if ((command.action === 'penalty' || command.action === 'revoke-penalty') &&
      stored.event.kind === 'pairs' && !stored.event.chicago &&
      (command.pairMethod !== (stored.event.pairMethod ?? 'mp') ||
        clientRevision <= (stored.event.pairMethodChangedAfter ?? 0)))
    throw new DomainError('請重新載入並核對雙人計分方式後，再提交判罰。', 409, 'stage-revision');
  // Final scores are immutable, including alternate import/reset/schedule paths.
  if (!canCorrectScores(stored.event) && (
    ['results', 'results-import', 'clear-result', 'ruling', 'adjusted-score',
      'split-contract', 'penalty', 'revoke-penalty', 'movement', 'movement-plan', 'participants-setup',
      'round-control', 'swiss-config', 'swiss-publish', 'knockout-config',
      'knockout-replace', 'knockout-carryover', 'knockout-decide', 'knockout-reopen',
      'knockout-adjust', 'knockout-overtime', 'knockout-forfeit',
      'club-play', 'club-finalize', 'club-complete-table'].includes(command.action) ||
    (command.action === 'settings' && (command.status !== 'finished' ||
      changesScoring(command) || command.maxBoardNumber !== undefined || command.removeProvisionalVp !== undefined))
  )) throw new DomainError(finalScoreError);
  const e = structuredClone(stored.event),
    at = new Date().toISOString();
  if (['movement', 'movement-plan', 'chicago-next', 'round-control'].includes(command.action)) {
    const problem = seatPairingProblem(e);
    if (problem) throw new DomainError(problem);
  }
  if (e.swiss && ['movement', 'movement-plan'].includes(command.action))
    throw new DomainError('已設定瑞士制，無法改為循環賽。若選錯賽制，請另建賽段。');
  if (command.action === 'swiss-config' && e.kind === 'teams' && !e.knockout && !e.swiss && e.assignments.length)
    throw new DomainError('已排好循環賽程，無法改為瑞士制。若選錯賽制，請另建賽段。');
  if (
    !e.rounds &&
    ([
      'results',
      'results-import',
      'club-play',
      'club-finalize',
      'club-complete-table',
      'round-control',
      'movement',
      'pbn',
      'clear-result',
      'ruling', 'adjusted-score',
      'split-contract',
    ].includes(command.action) ||
      (command.action === 'settings' && command.status !== 'live'))
  )
    throw new DomainError('待設定賽程，請先選擇賽程編排並設定圈數與每圈牌數');
  const changes: { key: string; before: Result | null; after: Result | null }[] = [];
  let detail: string | undefined;
  const context: MutationContext = { event: e, at, changes };
  if (e.knockout && ['movement', 'movement-plan', 'swiss-config'].includes(command.action))
    throw new DomainError('淘汰賽請使用對戰表安排，不可覆寫為其他編排');
  if(e.participants.length < (e.kind==='teams'?2:4) && ['movement-plan','movement','swiss-config','knockout-config','round-control'].includes(command.action))throw new DomainError('請先在賽程與牌局管理完成參賽名單');
  dispatchMutation(context, command);
  // A later withdrawal of round one must not reopen player registration.
  if (e.kind === 'pairs' && e.club?.mode === 'pair' && !e.club.firstRoundPaired && e.assignments.some(a => a.round === 1))
    e.club.firstRoundPaired = true;
  checkKnockoutWrite(context,command.action);
  detail = context.detail;
  if (e.status === 'live' && changes.some(c => c.before && !c.after)) {
    // Compact reads omit the audit. A team adjustment can clear two different rounds.
    const cleared = new Set(changes.filter(c => !c.after).map(c => c.before?.assignmentId));
    const rounds = new Set(e.clearedScoreRounds);
    for (const a of e.assignments) if (cleared.has(a.id)) rounds.add(a.round);
    e.clearedScoreRounds = [...rounds];
  }
  let autoSettledRound: number | undefined;
  // Check only on writes that can complete a table, never on reads or a polling job.
  // Settlement and the final confirmation share one revision, projection and storage transaction.
  if (e.status === 'live' && e.club?.enabled &&
    ['club-play', 'club-complete-table', 'results', 'results-import', 'ruling', 'adjusted-score', 'split-contract'].includes(command.action)) {
    const round = 'round' in command ? command.round : (e.currentRound ?? 0);
    if (round > 0 && clubRoundReady(e, round)) {
      e.club.finalized.push(round);
      if (round === e.currentRound) e.roundPhase = 'break';
      autoSettledRound = round;
    }
  }
  if (e.club?.mode === 'table' && !validDeviceSchedule(e))
    throw new DomainError('同圈同桌有多筆安排，無法綁定收分裝置');
  if (
    e.status === 'live' &&
    !e.club?.enabled &&
    ['results', 'results-import', 'ruling', 'adjusted-score', 'split-contract', 'round-control'].includes(
      command.action,
    )
  ) {
    if (command.action === 'results' || command.action === 'results-import') {
      const latest = roundProgress({ ...e, currentRound: 0 }).round;
      if (latest > (e.currentRound ?? 0)) {
        e.currentRound = latest;
        e.roundPhase = 'playing';
      }
    }
    const progress = roundProgress(e);
    if (
      progress.expected > 0 &&
      progress.received === progress.expected &&
      (!e.swiss || swissRoundComplete(e, progress.round)) &&
      knockoutRoundReady(e, progress.round)
    ) {
      e.currentRound = progress.round;
      e.roundPhase = 'break';
      detail = [detail, `第 ${progress.round} 圈成績收齊，自動進入圈間休息`]
        .filter(Boolean)
        .join('；');
    }
  }
  const enteredReview = enterReviewIfComplete(e);
  const publication = applyReviewPublication(stored.event, e, command, clientRevision);
  const skipped = publication === '暫不公開' && (command.action === 'club-finalize' || autoSettledRound !== undefined);
  if (command.action === 'club-finalize') {
    detail = `第 ${command.round} 圈${skipped ? '結算（暫不公開）' : '結算並發布'}`;
    if (command.force) detail += '（強制確認並取消未收牌）';
    if (command.round !== e.currentRound) detail += `；保留目前第 ${e.currentRound} 圈狀態`;
  } else if (autoSettledRound) {
    const settlement = skipped ? '結算（暫不公開）' : '結算並發布成績';
    detail = [detail, `第 ${autoSettledRound} 圈全桌確認完成，自動${settlement}`].filter(Boolean).join('；');
  }
  if (enteredReview) detail = [detail, '全部圈次完成，進入成績覆核中'].filter(Boolean).join('；');
  if (publication && !skipped) detail = [detail, publication].filter(Boolean).join('；');
  e.revision++;
  e.updatedAt = at;
  e.audit.push({
    at,
    action: {
      jungle: '叢林盃賽務',
      'jungle-player': '叢林盃選手提交',
      'knockout-adjust': '調整淘汰對局 IMP',
      'knockout-overtime': '追加淘汰加賽',
      'knockout-forfeit': '淘汰對局棄權/退賽',
      'knockout-config': '設定淘汰賽對戰表',
      'knockout-round-name': '修改淘汰賽輪次名稱',
      'knockout-release': '公開淘汰賽勝負設定',
      'knockout-carryover': '淘汰賽帶分',
      'knockout-replace': '洩題換牌',
      'knockout-decide': '確認淘汰賽勝負',
      'knockout-reopen': '撤回淘汰賽勝負',
      'stage-archive': '賽段封存設定',
      'team-roster': '隊伍賽員名單',
      'rosters-import': '匯入隊伍賽員名單',
      'team-setup-import': '匯入賽前設定',
      'lineups-import': '匯入入座名單',
      'table-lineup': '桌次上場名單',
      'club-seats-setup': '設定位子數',
      'club-seat-fill': '代填位子姓名',
      'club-register': '位子登錄姓名',
      'club-signup': '選手自由報名',
      'club-issue': '簽發報名或搭檔連結',
      'club-registration': '報名設定',
      'registration-limit': '調整最大搭檔數',
      'desk-add': '裁判代加單人',
      'desk-rename': '裁判更正配對區姓名',
      'desk-remove': '裁判移出配對區',
      'remove-pair': '裁判移除搭檔',
      'revoke-pair': '撤銷搭檔收分卡',
      'issue-seats': '簽發位子連結',
      'club-config': '裝置收分設定',
      'pair-name': '修改搭檔名稱',
      'participants-setup': '設定參賽名單',
      'club-seat': '桌次入座',
      'club-play': '收分卡提交/確認',
      'club-finalize': '圈次結算',
      'club-complete-table': '裁判取消剩餘牌並確認本桌',
      results: '收分/更正',
      'results-import': '匯入成績',
      settings: '發布設定',
      pbn: '匯入牌型',
      movement: '匯入賽程編排',
      'movement-plan': '套用賽程編排',
      'chicago-config': '芝加哥計分設定',
      'chicago-next': '芝加哥瑞士配對',
      'swiss-config': '設定 Swiss',
      'swiss-publish': '公布 Swiss 對戰',
      'board-publication': '逐副公開設定',
      'review-publication': '公開全部成績與牌型',
      'public-timing': '公開時機設定',
      'round-control': '設定目前圈數',
      'round-timing': '設定圈次時間',
      'round-times-import': '匯入各圈時間區間',
      'clear-result': '清除此副成績',
      ruling: '裁判取消/恢復',
      'adjusted-score': command.action === 'adjusted-score' && command.award ? '裁定調整分' : '撤銷調整分',
      'split-contract': '不平衡合約',
      penalty: command.action === 'penalty' && command.amount < 0 ? '判罰加分' : '判罰扣分',
      'revoke-penalty': '撤銷判罰',
    }[command.action],
    reason: command.reason,
    revision: e.revision,
    detail,
    ...(context.boardNumberChanges && { boardNumberChanges: context.boardNumberChanges }),
    ...(context.replacements ? {replacements:context.replacements} : {}),
    ...(changes.length ? { changes } : {}),
  });
  // Dropping a signup receipt while the QR is open could resurrect a removed phone.
  return storedWithProjection(e, durableRequests || (e.jungle?.registration && !e.jungle.players.length)
    ? [...stored.requests, command.requestId]
    : [...stored.requests, command.requestId].slice(-500));
}
