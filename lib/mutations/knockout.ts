import { clubAccepted, clubConfirmationKey, clubReviewVersion } from '../club-confirmation';
import { DomainError } from '../domain-error';
import {
  allocateSet,
  configureBracket,
  knockoutScore,
  matches,
  segments,
  sourceTeam,
  syncSchedule,
} from '../knockout';
import type { KnockoutCommand, Match } from '../knockout-schema';
import { knockoutAssignments, legacyBracket, matchOf } from '../knockout-status';
import { resultKey, type Assignment, type BridgeEvent } from '../model';
import { clubRoundReady } from '../round-workflow';
import { teamMatchScores } from '../scoring';
import type { MutationContext } from './context';
import { publishLegacyMatches, recordLegacyDecision } from './legacy-knockout';
import { replaceDeals } from './replace-deals';

// Reopening a room invalidates its approvals only. Preserve settlement of its peers.
function reopenTables(event: BridgeEvent, rows: Assignment[]) {
  const club = event.club;
  if (!club || !rows.length) return;
  const ids = new Set(rows.map((a) => a.id));
  const slots = new Set(rows.map((a) => a.round));
  const retain = event.assignments.filter(
    (a) => slots.has(a.round) && club.finalized.includes(a.round),
  );
  const settled = new Set([...(club.publishedAssignments ?? []), ...retain.map((a) => a.id)]);
  club.publishedAssignments = [...settled].filter((id) => !ids.has(id));
  club.finalized = club.finalized.filter((slot) => !slots.has(slot));
  for (const a of rows) {
    const key = clubConfirmationKey(event, a);
    if (settled.has(a.id) || club.confirmations[key])
      a.lockedBoards = a.boards.filter((n) => event.results[resultKey(a.id, n)]);
    delete club.confirmations[key];
  }
}

function withdraw(event: BridgeEvent, match: Match) {
  if (!match.decision || !match.decision.loser) throw new DomainError('這場沒有可撤銷的裁判確認');
  const affected = new Set<string>([match.id]);
  for (const next of matches(event.knockout!)) {
    if (
      ![next.a, next.b].some(
        (s) => (s.kind === 'winner' || s.kind === 'loser') && affected.has(s.id),
      )
    )
      continue;
    const rows = knockoutAssignments(event, next.id);
    if (next.started || rows.some((a) => a.boards.some((n) => event.results[resultKey(a.id, n)])))
      throw new DomainError('後續對局已開打，無法撤銷來源勝方。', 409, 'knockout-started');
    if (next.decision?.loser) throw new DomainError('請先撤銷後續對局的勝負確認');
    affected.add(next.id);
    delete next.decision;
    delete next.carryover;
    delete next.adjustment;
    reopenTables(event, rows);
    for (const row of rows)
      if (event.club?.inputOverrides) delete event.club.inputOverrides[row.id];
  }
  // Only an exemption can leave missing results behind. A scored decision
  // may be corrected by the director without unlocking any tablet.
  if (match.decision.method === 'forfeit' || match.decision.method === 'withdrawal')
    reopenTables(event, knockoutAssignments(event, match.id));
  delete match.decision;
  event.status = 'live';
  syncSchedule(event);
}

// Director imports and a director's decision can attest complete tables. Never synthesize missing rows.
function acceptCompleteTables(context: MutationContext, tables: Assignment[]) {
  const { event, at } = context;
  const club = event.club;
  if (!club?.enabled) return;
  const slots = new Set(tables.map((a) => a.round));
  for (const a of tables) {
    if (clubAccepted(event, a) || a.boards.some((n) => !event.results[resultKey(a.id, n)]))
      continue;
    club.confirmations[clubConfirmationKey(event, a)] = {
      at,
      forced: true,
      reviewVersion: clubReviewVersion(event, a),
    };
  }
  for (const slot of slots)
    if (clubRoundReady(event, slot)) {
      club.finalized.push(slot);
      const ids = new Set(event.assignments.filter((a) => a.round === slot).map((a) => a.id));
      club.publishedAssignments = club.publishedAssignments?.filter((id) => !ids.has(id));
      if (event.currentRound === slot) event.roundPhase = 'break';
    }
}

// Called for every result entry path on the detached copy. A failed write never reaches storage.
export function checkKnockoutWrite(context: MutationContext, action: string) {
  const { event, changes } = context;
  if (!event.knockout) return;
  const changed = new Set(changes.map((c) => (c.before ?? c.after)!.assignmentId));
  const rows = event.assignments.filter((a) => changed.has(a.id));
  const touched = new Set(rows.map(matchOf));
  for (const m of matches(event.knockout)) {
    if (touched.has(m.id)) {
      if (m.decision) throw new DomainError(m.legacy
        ? '舊版對戰表已確認勝負，無法更正這場成績'
        : '這場已確認勝負，請先撤銷確認再更正成績');
      if (!m.legacy) m.started = true;
    }
    if (
      !m.legacy && (action === 'round-control' || action === 'club-finalize') &&
      event.roundPhase === 'playing' &&
      event.assignments.some((a) => a.round === event.currentRound && matchOf(a) === m.id)
    )
      m.started = true;
  }
  if (action === 'results-import') acceptCompleteTables(context, rows);
}

export function applyKnockoutCommand(context: MutationContext, command: KnockoutCommand) {
  const e = context.event;
  const legacy = legacyBracket(e.knockout);
  if (legacy) {
    if (command.action !== 'knockout-decide' && command.action !== 'knockout-publish')
      throw new DomainError('舊版對戰表無法套用新版編排。');
    if (e.kind !== 'teams' || e.status === 'finished' || e.stageArchived || !context.legacyDraft)
      throw new DomainError('舊版對戰表只支援未定案賽段確認勝方及公布對戰。');
    if (command.action === 'knockout-publish')
      return publishLegacyMatches(context, context.legacyDraft);
  } else if (
    e.kind !== 'teams' ||
    e.teamFormat !== 'knockout' ||
    e.teamMethod === 'bam' ||
    (e.status === 'finished' &&
      command.action !== 'knockout-release' &&
      command.action !== 'knockout-round-name')
  )
    throw new DomainError('請使用尚未定案的純 IMP 淘汰賽賽段');
  if (command.action === 'knockout-publish') throw new DomainError('只有舊版對戰表需要另行公布對戰');
  if (command.action === 'knockout-config') {
    configureBracket(e, command);
    context.detail = `種子序 ${command.seeds.join('、')}，共 ${command.rounds.length} 輪`;
    return;
  }
  const ko = e.knockout;
  if (!ko) throw new DomainError('請先建立淘汰賽對戰表');
  if (command.action === 'knockout-round-name') {
    // The bracket round is stable even when overtime changes collection slots.
    const round = ko.rounds[command.round - 1];
    if (!round) throw new DomainError('找不到淘汰輪次');
    if (command.name) round.name = command.name;
    else delete round.name;
    context.detail = `第 ${command.round} 輪 · ${command.name || '恢復自動名稱'}`;
    return;
  }
  if (command.action === 'knockout-replace') {
    const rows = replaceDeals(context, command);
    reopenTables(e, rows);
    syncSchedule(e);
    return;
  }
  const round = ko.rounds.find((r) => r.matches.some((m) => m.id === command.matchId));
  const match = round?.matches.find((m) => m.id === command.matchId);
  if (!match || !round) throw new DomainError('找不到對局');
  context.detail = match.id;
  if (command.action === 'knockout-reopen') {
    withdraw(e, match);
    return;
  }
  if (command.action === 'knockout-release') {
    if (!match.decision?.loser) throw new DomainError('請先確認勝負');
    if (command.published) match.decision.published = true;
    else delete match.decision.published;
    context.detail += command.published ? ' 公開勝負' : ' 隱藏勝負';
    return;
  }
  if (match.decision) throw new DomainError(legacy ? '這場已確認勝負' : '這場已確認勝負，請先撤銷確認');
  const a = sourceTeam(ko, match.a),
    b = sourceTeam(ko, match.b);
  if (!a || !b || !match.dealSet) throw new DomainError('對戰雙方尚未確定');
  if (command.action === 'knockout-adjust' || command.action === 'knockout-carryover') {
    match[command.action === 'knockout-adjust' ? 'adjustment' : 'carryover'] = {
      a: command.a,
      b: command.b,
    };
    context.detail += ` ${command.a} / ${command.b} IMP`;
    return;
  }
  if (command.action === 'knockout-forfeit') {
    const { loser } = command;
    if (loser !== a && loser !== b) throw new DomainError('棄權隊伍不在本對局');
    match.decision = {
      winner: loser === a ? b : a,
      loser,
      method: command.withdraw ? 'withdrawal' : 'forfeit',
    };
    acceptCompleteTables(context, knockoutAssignments(e, match.id));
    context.detail += loser + (command.withdraw ? ' 退賽' : ' 棄權');
  } else {
    const rows = knockoutAssignments(e, match.id);
    if (
      rows.length !== segments(ko).filter((s) => s.match === match).length * 2 ||
      rows.some((row) => row.boards.some((n) => !e.results[resultKey(row.id, n)]))
    )
      throw new DomainError('本對局尚未收齊兩室各節成績');
    const score = knockoutScore(match, teamMatchScores(e));
    if (!legacy) acceptCompleteTables(context, rows);
    if (command.action === 'knockout-overtime') {
      if (!score.tied) throw new DomainError('只有累積 IMP 平手時可追加加賽');
      const previous = round.overtime.filter((t) => t.matchId === match.id);
      const last = ko.dealSets[previous.at(-1)?.dealSet ?? match.dealSet].at(-1);
      const start = command.start ?? e.boards.find((b) => b.number === last)!.displayNumber! + 1;
      const dealSet = match.id + '-o' + (previous.length + 1);
      const slot = segments(ko).findLast((s) => round.matches.includes(s.match))!.slot + 1;
      if (
        ko.rounds.slice(ko.rounds.indexOf(round) + 1).some((r) => r.matches.some((m) => m.started))
      )
        throw new DomainError('後續輪次已開打，無法插入加賽');
      for (let i = e.rounds; i >= slot; i--)
        if (e.roundTimes?.[i]) {
          e.roundTimes[i + 1] = e.roundTimes[i];
          delete e.roundTimes[i];
        }
      ko.dealSets[dealSet] = allocateSet(e, dealSet, [command.boards], start);
      round.overtime.push({ matchId: match.id, dealSet });
      context.detail += ` 加賽 ${command.boards} 副，從 ${start} 開始`;
    } else {
      const expected = score.tied ? undefined : score.a > score.b ? a : b;
      const winner = command.winner ?? expected;
      if (!winner || (winner !== a && winner !== b))
        throw new DomainError('平手請指定晉級隊伍與決勝原因，或追加加賽');
      if (expected && winner !== expected) throw new DomainError('指定隊伍與累計對局成績不符');
      match.decision = {
        winner,
        loser: winner === a ? b : a,
        method: score.tied ? 'director' : 'score',
      };
      context.detail += ` 勝方 ${winner}，${score.a} / ${score.b} ${e.teamMethod === 'bam' ? 'BAM' : 'IMP'}`;
      // Legacy seats are appended only by an explicit publication. Never run
      // the seeded scheduler over a saved node graph.
      if (legacy) return recordLegacyDecision(e, context.legacyDraft!, match, rows, command.reason);
    }
  }
  syncSchedule(e);
}
