import { createHash } from 'node:crypto';
import { canonical } from '../canonical-json';
import { clubAssignmentFinalized, clubConfirmationKey } from '../club-confirmation';
import { DomainError } from '../domain-error';
import { participantNumber } from '../participant-number';
import { penaltyRound, penaltyUnit } from '../penalties';
import { parseResultsCsv } from '../imports';
import { Assignment, Board, BridgeEvent, Mutation, type Penalty, Result, ResultInput, resultKey } from '../model';
import { isCancelled, isPlayed } from '../result-status';
import { isImpKnockout } from '../knockout-status';
import type { MutationContext } from './context';
import { acceptCompleteTables } from './knockout';
import { rescoreResult, scoredInput } from './scored-input';

export function importConfirmation(event: BridgeEvent, csv: string) {
  return createHash('sha256').update(JSON.stringify([event.id, event.revision, csv])).digest('hex');
}

export class ResultOverwriteRequired extends DomainError {
  constructor(public preview: {
    revision: number;
    confirmation: string;
    overwrites: { target: string; before: Result; after: Result }[];
  }) {
    super('請核對成績覆寫清單後再匯入。', 409, 'RESULT_OVERWRITE_REQUIRED');
  }
}

function comparisonValue(result: Result) {
  return canonical({ ...result, updatedAt: undefined, status: result.status ?? 'played', miniBridge: !!result.miniBridge });
}

function otherRoom(event: BridgeEvent, selected: Assignment, board: number) {
  if (event.kind !== 'teams') return;
  const other = event.assignments.find(a =>
    a.matchId === selected.matchId && a.room !== selected.room && a.boards.includes(board));
  if (!other) throw new DomainError('找不到本副的另一室桌次');
  return other;
}

// Preserve the audit exactly as recorded. A contract hidden by a ruling
// still belongs to the vulnerability in effect before the first later box change.
function restoreResult(event: BridgeEvent, key: string, board: Board, at: string, ruling: 'adjusted' | 'cancelled') {
  let previous = board.vulnerability;
  for (let i = event.audit.length - 1; i >= 0; i--) {
    const entry = event.audit[i];
    const box = entry.boardNumberChanges?.find(change => change.number === board.number);
    if (box) previous = box.before.vulnerability;
    const change = entry.changes?.findLast(c => c.key === key && (ruling === 'adjusted'
      ? c.after?.status === 'adjusted' && c.before?.status !== 'adjusted'
      // Revoking an award can also leave a cancelled result. Only a transition
      // from played or missing records an actual cancellation.
      : isCancelled(c.after ?? undefined) && (c.before === null || isPlayed(c.before))));
    if (change) return change.before
      ? { ...rescoreResult(change.before, event, board.vulnerability, previous), updatedAt: at }
      : null;
  }
  return null;
}

export function applyScoresCommand(
  context: MutationContext,
  command: Extract<
    Mutation,
    {
      action:
        'adjusted-score' | 'clear-result' | 'results' | 'results-import' | 'penalty' | 'revoke-penalty' | 'split-contract' | 'ruling';
    }
  >,
) {
  const { event: e, at, changes } = context;
  let detail: string | undefined;
  if (command.action === 'adjusted-score') {
    const { assignmentId, board, award } = command;
    const selected = e.assignments.find((a) => a.id === assignmentId && a.boards.includes(board));
    const slot = e.boards.find((b) => b.number === board);
    if (!selected || !slot)
      throw new DomainError('桌次與牌號不符合賽程');
    const other = otherRoom(e, selected, board);
    for (const a of other ? [selected, other] : [selected]) {
      if (clubAssignmentFinalized(e, a)) throw new DomainError('本圈已結算，不開放更改調整分');
      const key = resultKey(a.id, board);
      const before = e.results[key] ?? null;
      if (before?.split) throw new DomainError('請先撤銷不平衡合約');
      let after: Result | null;
      if (award) {
        after = {
          assignmentId: a.id, board, status: 'adjusted',
          adjusted: a === selected ? award : { ns: award.ew, ew: award.ns },
          level: 0, strain: 'NT', doubled: 1, declarer: 'N', tricks: 0,
          lead: '', nsScore: 0, updatedAt: at,
        };
      } else {
        if (before?.status !== 'adjusted') throw new DomainError('此副尚未裁定調整分');
        after = restoreResult(e, key, slot, at, 'adjusted');
      }
      changes.push({ key, before, after });
      if (after) e.results[key] = after;
      else delete e.results[key];
      if (e.club) delete e.club.confirmations[clubConfirmationKey(e, a)];
    }
    detail = award ? `${assignmentId} · B${board} · NS ${award.ns} / EW ${award.ew}` : `${assignmentId} · B${board}`;
  } else if (command.action === 'clear-result') {
    if (e.status === 'finished') throw new DomainError('請先重新開放賽事');
    const a = e.assignments.find(a => a.id === command.assignmentId);
    if (!a || !a.boards.includes(command.board)) throw new DomainError('桌次與牌號不符合賽程');
    if (clubAssignmentFinalized(e, a)) throw new DomainError('本圈已結算，不開放清除單副成績');
    const key = resultKey(a.id, command.board);
    const before = e.results[key];
    if (!before) throw new DomainError('此副尚未收分');
    if (before.status === 'adjusted') throw new DomainError('請先由裁判撤銷調整分', 403);
    if (before.split) throw new DomainError('請先由裁判撤銷不平衡合約，再清除成績');
    changes.push({ key, before, after: null });
    delete e.results[key];
    if (e.club) delete e.club.confirmations[clubConfirmationKey(e, a)];
    detail = key + ': 清除成績，恢復為未收分';
  } else if (command.action === 'results' || command.action === 'results-import') {
    if (e.status === 'finished') throw new DomainError('請先重新開放賽事，再更正成績。');
    const seen = new Set<string>();
    let rows: (ResultInput & { status?: 'cancelled' })[];
    try {
      rows = command.action === 'results-import' ? parseResultsCsv(command.csv) : command.results;
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
    for (const r of rows) {
      const a = e.assignments.find((a) => a.id === r.assignmentId),
        b = e.boards.find((b) => b.number === r.board);
      if (!a || !b || !a.boards.includes(r.board)) throw new DomainError('桌次與牌號不符合賽程。');
      const key = resultKey(a.id, b.number);
      if (e.results[key]?.status === 'adjusted') throw new DomainError('請先由裁判撤銷調整分', 403);
      if (e.results[key]?.split)
        throw new DomainError('請先由裁判撤銷不平衡合約，再更正原始成績', 403);
      if (e.results[key]?.status === 'cancelled' && command.action !== 'results-import')
        throw new DomainError('Cancelled 成績只能由裁判恢復。', 403);
      if (seen.has(key)) throw new DomainError('同一批資料包含重複成績。');
      seen.add(key);
      const after: Result =
        r.status === 'cancelled'
          ? { ...r, status: 'cancelled', nsScore: 0, updatedAt: at }
          : { ...scoredInput(r, e, b), updatedAt: at };
      const before = e.results[key] ?? null;
      if (command.action === 'results-import' && before && comparisonValue(before) === comparisonValue(after)) continue;
      changes.push({ key, before, after });
      e.results[key] = after;
    }
    if (command.action === 'results-import') {
      const overwrites = changes.flatMap(({ key, before, after }) =>
        before && after ? [{ target: key, before, after }] : []);
      const confirmation = importConfirmation(e, command.csv);
      if (command.revision !== e.revision ||
          ((overwrites.length || command.confirmOverwrite) && command.confirmOverwrite !== confirmation))
        throw new ResultOverwriteRequired({ revision: e.revision, confirmation, overwrites });
      if (e.knockout) {
        const imported = new Set(rows.map(r => r.assignmentId));
        acceptCompleteTables(context, e.assignments.filter(a => imported.has(a.id)));
      }
    }
  } else if (command.action === 'penalty' || command.action === 'revoke-penalty') {
    if (isImpKnockout(e)) throw new DomainError('淘汰賽請由裁判使用對局 IMP 調整，不使用累積 VP 判罰');
    const participant = e.participants.find(p => p.id === command.participantId);
    if (!participant) throw new DomainError('找不到參賽者');
    e.penalties ??= {};
    const entries = e.penalties[participant.id] ??= [];
    let entry: Penalty;
    if (command.action === 'penalty') {
      if (!Number.isInteger(command.round) || command.round < 1 || command.round > e.rounds)
        throw new DomainError('判罰圈次不在賽程內');
      entry = { id: command.requestId, round: command.round, amount: command.amount, reason: command.reason };
      entries.push(entry);
    } else {
      const index = entries.findIndex(item => item.id === command.penaltyId);
      if (index === -1) throw new DomainError('找不到這筆判罰');
      [entry] = entries.splice(index, 1);
    }
    detail = `${participantNumber(participant.id)} ${participant.name} · ${penaltyRound(entry.round)} · ${entry.amount} ${penaltyUnit(e)}`;
  } else if (command.action === 'split-contract') {
    if (e.kind !== 'teams') throw new DomainError('不平衡合約僅限隊制賽');
    if (e.status === 'finished') throw new DomainError('請先重新開放賽事');
    const a = e.assignments.find((a) => a.id === command.assignmentId);
    const b = e.boards.find((b) => b.number === command.board);
    if (!a || !b || !a.boards.includes(b.number)) throw new DomainError('桌次與牌號不符合賽程');
    const key = resultKey(a.id, b.number);
    const before = e.results[key];
    if (!before || before.status === 'cancelled' || before.status === 'adjusted')
      throw new DomainError('請先登記或恢復本桌實際合約');
    const after: Result = { ...before, updatedAt: at };
    if (command.contracts) {
      for (const r of Object.values(command.contracts)) {
        if (r.assignmentId !== a.id || r.board !== b.number)
          throw new DomainError('判罰合約的桌次與牌號不符');
      }
      after.split = {
        ns: scoredInput(command.contracts.ns, e, b),
        ew: scoredInput(command.contracts.ew, e, b),
      };
    } else delete after.split;
    e.results[key] = after;
    changes.push({ key, before, after });
    detail = `${key}: ${command.contracts ? 'NS/EW 分別指定合約' : '撤銷不平衡合約，恢復原始紀錄'}`;
  } else if (command.action === 'ruling') {
    if (e.status === 'finished') throw new DomainError('請先重新開放賽事');
    const a = e.assignments.find((a) => a.id === command.assignmentId);
    const b = e.boards.find((b) => b.number === command.board);
    if (!a || !b || !a.boards.includes(b.number)) throw new DomainError('桌次與牌號不符合賽程');
    const key = resultKey(a.id, b.number);
    if (e.results[key]?.status === 'adjusted') throw new DomainError('請先由裁判撤銷調整分', 403);
    if (e.results[key]?.split) throw new DomainError('請先撤銷不平衡合約，再取消此副');
    if (!command.cancelled) {
      const other = otherRoom(e, a, b.number);
      if (other && e.results[resultKey(other.id, b.number)]?.status === 'adjusted')
        throw new DomainError('兩室調整分狀態不一致，請先由裁判核對。', 403);
    }
    if (!command.cancelled && !command.result) {
      const before = e.results[key];
      if (before?.status !== 'cancelled') throw new DomainError('此副尚未取消');
      const after = restoreResult(e, key, b, at, 'cancelled');
      changes.push({ key, before, after });
      if (after) e.results[key] = after;
      else delete e.results[key];
      context.detail = `${key}: ${after ? '恢復取消前成績' : '恢復為未收分'}`;
      return;
    }
    const r = command.cancelled
      ? (e.results[key] ?? {
          assignmentId: a.id,
          board: b.number,
          level: 0,
          strain: 'NT' as const,
          doubled: 1 as const,
          declarer: 'N' as const,
          tricks: 0,
          lead: '',
        })
      : command.result;
    if (!r || r.assignmentId !== a.id || r.board !== b.number)
      throw new DomainError('恢復成績需提供此桌完整合約');
    const after: Result = {
      ...(command.cancelled ? r : scoredInput(r, e, b)),
      status: command.cancelled ? 'cancelled' : 'played',
      nsScore: command.cancelled ? 0 : scoredInput(r, e, b).nsScore,
      updatedAt: at,
    };
    changes.push({ key, before: e.results[key] ?? null, after });
    e.results[key] = after;
    detail = `${key}: ${command.cancelled ? 'Cancelled' : '恢復合約'}`;
  }
  context.detail = detail;
}
