import { applyBoardNumber } from './board-number';
import { knockoutExemptAssignments } from '../knockout-status';
import { hasDirectionalAwards } from '../awards';
import { DomainError } from '../domain-error';
import { resultKey, Mutation } from '../model';
import { swissRoundComplete } from '../swiss';
import { pairPenaltyConflict } from '../scoring-context';
import { allRoundsComplete } from '../round-progress';
import type { MutationContext } from './context';

export function applySettingsCommand(
  context: MutationContext,
  command: Extract<Mutation, { action: 'stage-archive' | 'competition-settings' | 'settings' }>,
) {
  const { event: e } = context;
  let detail: string | undefined;
  if (command.action === 'stage-archive') {
    e.stageArchived = command.archived;
    detail = command.archived ? '封存賽段，僅裁判可見' : '解除封存賽段';
  } else if (command.action === 'competition-settings') {
    if (e.parentEventId) throw new DomainError('請從賽事主頁修改共用資訊');
    e.name = command.name;
    e.venue = command.venue;
    detail = '修改賽事共用名稱與場館';
  } else if (command.action === 'settings') {
    if (command.status === 'review' && e.status !== 'review' && !allRoundsComplete(e))
      throw new DomainError('全部圈次完成後才可進入成績覆核。');
    if (e.status === 'review' && command.status === 'live')
      throw new DomainError('目前為成績覆核中，請直接更正成績，完成覆核後再結束賽段。');
    if (
      command.status === 'finished' &&
      e.knockout &&
      e.knockout.rounds.some(r => r.matches.some(m => !m.decision))
    )
      throw new DomainError('淘汰賽尚有未決對局，不能結束賽事');
    if (
      command.status === 'finished' &&
      e.swiss &&
      Array.from({ length: e.rounds }, (_, i) => i + 1).some((r) => !swissRoundComplete(e, r))
    )
      throw new DomainError('Swiss 尚有圈次未完整公布，不能結束賽事。');
    if (
      command.status === 'finished' &&
      !e.knockout &&
      new Set(e.assignments.map((a) => a.round)).size !== e.rounds
    )
      throw new DomainError('尚有圈次未安排賽程，不能結束賽事。');
    const scheduled = new Map(e.assignments.map((a) => [a.id, new Set(a.boards)]));
    if (command.status === 'finished' && Object.entries(e.results).some(([key, r]) =>
      key !== resultKey(r.assignmentId, r.board) || !scheduled.get(r.assignmentId)?.has(r.board)))
      throw new DomainError('成績包含不在現有賽程的紀錄，不能結束賽事。');
    const exempt = knockoutExemptAssignments(e);
    if (
      command.status === 'finished' &&
      e.assignments.some((a) => !exempt.has(a.id) && a.boards.some((b) => !e.results[resultKey(a.id, b)]))
    )
      throw new DomainError('還有未收齊的成績，不能結束賽事。');
    if (
      command.status === 'finished' &&
      e.club?.enabled &&
      e.assignments.some((a) => !exempt.has(a.id) && !e.club!.finalized.includes(a.round) && !e.club!.publishedAssignments?.includes(a.id))
    )
      throw new DomainError('請先結算所有圈次');
    e.status = command.status;
    if (command.removeProvisionalVp !== undefined) {
      const id = command.removeProvisionalVp;
      const entry = e.provisionalVp?.[id];
      if (!entry?.vp) throw new DomainError('找不到可移除的暫定 VP');
      detail = `移除 ${id} 暫定 VP ${entry.vp.join(':')}`;
      entry.vp = null;
    }
    if (command.showScoreCandles !== undefined) e.showScoreCandles = command.showScoreCandles;
    if (command.danmakuDefaultEnabled !== undefined) e.danmakuDefaultEnabled = command.danmakuDefaultEnabled;
    if (command.audienceRefreshSeconds !== undefined) e.audienceRefreshSeconds = command.audienceRefreshSeconds;
    if (
      (e.parentEventId || e.hasStages) &&
      command.name !== undefined
    )
      throw new DomainError('賽事共用資訊請至賽事主頁修改');
    if (command.stageName !== undefined) {
      e.stageName = command.stageName;
    }
    if (command.venueOverride !== undefined) {
      if (command.venueOverride === null) delete e.venueOverride;
      else e.venueOverride = command.venueOverride;
    }
    if (command.date !== undefined) e.date = command.date;
    if (command.endDate !== undefined) {
      if (command.endDate === null) delete e.endDate;
      else e.endDate = command.endDate;
    }
    if (e.endDate && e.endDate < e.date) throw new DomainError('結束日期不可早於開始日期');
    if (command.name !== undefined) e.name = command.name;
    if (command.awardPlacesNS !== undefined || command.awardPlacesEW !== undefined) {
      if (!hasDirectionalAwards(e)) throw new DomainError('NS/EW 給獎範圍僅適用 Double Winner');
      if (command.awardPlacesNS !== undefined) e.awardPlacesNS = command.awardPlacesNS;
      if (command.awardPlacesEW !== undefined) e.awardPlacesEW = command.awardPlacesEW;
    }
    if (command.teamMethod !== undefined || command.bam !== undefined) {
      if (e.kind !== 'teams') throw new DomainError('隊制計分僅適用隊制賽');
      if (
        Object.keys(e.results).length ||
        e.swiss?.publications.length ||
        e.knockout ||
        e.status === 'finished'
      )
        throw new DomainError('已有成績或已公布 Swiss 對戰，不能變更計分規則');
      const method = command.teamMethod ?? e.teamMethod ?? 'imp';
      if (e.teamFormat === 'knockout' && method === 'bam') throw new DomainError('純 IMP 淘汰賽不可改為 BAM');
      if (command.bam && method !== 'bam') throw new DomainError('請選擇 Board-A-Match 計分');
      if (method !== (e.teamMethod ?? 'imp')) e.byeVp = method === 'bam' ? 0 : 12;
      e.teamMethod = method;
      if (method === 'bam') e.bam = command.bam ?? e.bam ?? { win: 2, draw: 1, loss: 0 };
      else delete e.bam;
    }
    if (command.pairMethod !== undefined || command.trim !== undefined || command.neuberg !== undefined) {
      if (e.kind !== 'pairs') throw new DomainError('雙人計分僅適用雙人賽');
      if (Object.keys(e.results).length || e.status === 'finished')
        throw new DomainError('已有成績，不能變更計分規則');
      const method = command.pairMethod ?? e.pairMethod ?? 'mp';
      const conflict = pairPenaltyConflict(e, method);
      if (conflict) throw new DomainError(conflict);
      if (method !== (e.pairMethod ?? 'mp')) e.pairMethodChangedAfter = e.revision;
      if (method !== 'mp' && (command.neuberg ?? false)) throw new DomainError('Neuberg 僅適用 MP');
      e.pairMethod = method;
      e.neuberg = method === 'mp' ? (command.neuberg ?? e.neuberg ?? false) : false;
      e.trim = method === 'mp' ? 'none' : (command.trim ?? e.trim ?? 'none');
      detail = `雙人計分改為 ${method}`;
    }
    if (command.adjustedSession !== undefined) {
      if (e.kind !== 'pairs') throw new DomainError('本賽段計分方式不適用調整分的賽段成績修正');
      if (Object.keys(e.results).length) throw new DomainError('已有成績，不能變更計分規則');
      detail = [detail, `調整分賽段成績修正：${e.adjustedSession !== false ? '開啟' : '關閉'} → ${command.adjustedSession ? '開啟' : '關閉'}`].filter(Boolean).join('；');
      e.adjustedSession = command.adjustedSession;
    }
    if (command.awardPlaces !== undefined) e.awardPlaces = command.awardPlaces;
    if (command.winAward !== undefined) e.winAward = command.winAward;
    if (command.awardDescription !== undefined) e.awardDescription = command.awardDescription;
    if (command.movementDescription !== undefined)
      e.movementDescription = command.movementDescription;
    if (!e.knockout && e.teamFormat !== 'knockout' && command.maxBoardNumber !== undefined) {
      const summary = applyBoardNumber(context, command.maxBoardNumber, command.confirmBoardNumber);
      detail = [detail, summary].filter(Boolean).join('；');
    }
  }
  context.detail = detail;
}
