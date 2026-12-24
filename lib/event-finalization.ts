import { DomainError } from './domain-error';
import { knockoutExemptAssignments } from './knockout-status';
import { resultKey, type BridgeEvent } from './model';
import { swissRoundComplete } from './swiss';

export function assertCanFinish(e: BridgeEvent) {
  if (e.knockout?.rounds.some(r => r.matches.some(m => !m.decision)))
    throw new DomainError('淘汰賽尚有未決對局，不能結束賽事');
  if (e.swiss && Array.from({ length: e.rounds }, (_, i) => i + 1).some(r => !swissRoundComplete(e, r)))
    throw new DomainError('Swiss 尚有圈次未完整公布，不能結束賽事。');
  if (!e.rounds || (!e.knockout && new Set(e.assignments.map(a => a.round)).size !== e.rounds))
    throw new DomainError('尚有圈次未安排賽程，不能結束賽事。');
  const scheduled = new Map(e.assignments.map(a => [a.id, new Set(a.boards)]));
  if (Object.entries(e.results).some(([key, r]) =>
    key !== resultKey(r.assignmentId, r.board) || !scheduled.get(r.assignmentId)?.has(r.board)))
    throw new DomainError('成績包含不在現有賽程的紀錄，不能結束賽事。');
  const exempt = knockoutExemptAssignments(e);
  for (const a of e.assignments) {
    if (exempt.has(a.id)) continue;
    const missing = a.boards.filter(b => !e.results[resultKey(a.id, b)]);
    if (missing.length) {
      const room = a.room === 'open' ? '開室' : a.room === 'closed' ? '閉室' : '';
      throw new DomainError(`第 ${a.round} 圈桌 ${a.table} ${room}第 ${missing.join(', ')} 副成績未收齊，不能結束賽事。`);
    }
  }
  if (e.club?.enabled && e.assignments.some(a => !exempt.has(a.id) &&
    !e.club!.finalized.includes(a.round) && !e.club!.publishedAssignments?.includes(a.id)))
    throw new DomainError('請先結算所有圈次');
}
