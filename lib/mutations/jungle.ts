import { randomInt } from 'node:crypto';
import { boardRange } from '../board-groups';
import { jungleRoundBoards } from '../board-navigation';
import { DomainError } from '../domain-error';
import { junglePairs, junglePlayer, jungleSeat, setJungleSchedule, setJungleScoring } from '../domain/jungle';
import type { JungleCommand, JungleState } from '../jungle';
import { validJungleLead } from '../jungle-lead';
import { resultKey, type BridgeEvent, type Result, type ResultInput } from '../model';
import { importedNumbers } from '../pbn-import';
import { isCancelled } from '../result-status';
import { project } from '../scoring';
import { edgeKey, matchSwiss } from '../swiss';
import type { MutationContext } from './context';
import { scoredInput } from './scored-input';
import { issueJungleRegistration, jungleRows } from './jungle-registration';
import { applyScoresCommand } from './scores';

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function nextRound(event: BridgeEvent, cup: JungleState) {
  const round = (event.currentRound ?? 0) + 1;
  if (!event.participants.length || round > event.rounds) throw new DomainError('請先完成分隊或核對圈次');
  if (round > 1 && event.roundPhase !== 'break') settle(event);
  const { standings, matches, byes } = project(event);
  const ids = standings.map((s) => s.id);
  if (round === 1) shuffle(ids);
  if (ids.length % 2) {
    const count = (id: string) => byes?.filter((b) => b.participantId === id).length ?? 0;
    // Stable ties keep the lowest-ranked team first, even after everyone has sat out.
    const bye = [...ids].reverse().sort((a, b) => count(a) - count(b))[0];
    ids.splice(ids.indexOf(bye), 1);
  }
  const scores = new Map(standings.map((s) => [s.id, s.score ?? 0]));
  const played = new Set(matches.map((m) => edgeKey(m.a, m.b)));
  // One rematch costs more than every possible score gap combined.
  const penalty = 1 + ids.length * (Math.max(...scores.values()) - Math.min(...scores.values()));
  const pairs =
    round === 1
      ? Array.from({ length: ids.length / 2 }, (_, i) => ids.slice(i * 2, i * 2 + 2))
      : matchSwiss(ids, scores, played, penalty)!.pairs;
  // Assign physical tables independently of the pairing order.
  const tables = shuffle(pairs.map((_, i) => i + 1));
  const boards = jungleRoundBoards(round, event.boardsPerRound);
  for (const [index, [home, away]] of pairs.entries()) {
    const table = tables[index];
    const matchId = `r${round}-${home}-${away}`;
    for (const room of ['open', 'closed'] as const) {
      const [ns, ew] = room === 'open' ? [home, away] : [away, home];
      const pair = (team: string) =>
        junglePairs(
          cup.players.filter((p) => p.team === team),
          round,
        )[room];
      const [N, S] = pair(ns),
        [E, W] = pair(ew);
      event.assignments.push({
        id: matchId + room[0],
        matchId,
        round,
        table,
        room,
        boards,
        ns,
        ew,
        playerNames: { N: N.name, S: S.name, E: E.name, W: W.name },
      });
    }
  }
  event.currentRound = round;
  event.roundPhase = 'playing';
  if (!pairs.length) settle(event);
}

function settle(event: BridgeEvent) {
  const round = event.currentRound;
  if (!round || event.roundPhase !== 'playing') throw new DomainError('目前沒有進行中的圈次');
  const tables = event.assignments.filter((a) => a.round === round);
  if (tables.some((a) => a.boards.some((n) => !event.results[resultKey(a.id, n)])))
    throw new DomainError('本圈成績尚未收齊');
  event.club!.finalized.push(round);
  event.roundPhase = 'break';
  if (round === event.rounds) event.status = 'review';
}

function checkContract(result: ResultInput) {
  if (result.miniBridge || !validJungleLead(result)) throw new DomainError('請核對合約與首引');
}

function saveScore({ event, at, changes }: MutationContext, result: ResultInput, playerName?: string) {
  checkContract(result);
  const key = resultKey(result.assignmentId, result.board);
  const before = event.results[key] ?? null;
  if (isCancelled(before)) throw new DomainError('此副已取消，請由裁判恢復', 403);
  const board = event.boards.find((b) => b.number === result.board)!;
  const recorderName = playerName ?? before?.recorderName;
  const after = { ...scoredInput(result, event, board), updatedAt: at, ...(recorderName && { recorderName }) };
  event.results[key] = after;
  changes.push({ key, before, after });
}

function vote(cup: JungleState, id: string, target: string) {
  if (!cup.voting) throw new DomainError('尚未開放指認');
  const voter = cup.players.find((p) => p.id === id);
  if (!voter || id === target || !cup.players.some((p) => p.id === target && p.team === voter.team))
    throw new DomainError('只能指認同隊的其他選手');
  cup.votes[id] = target;
}

export class PendingJungleVotes extends DomainError {
  constructor(public pending: { name: string; team: string }[]) {
    super(`尚有 ${pending.length} 人未投票，請先完成指認或由裁判代登。`);
  }
}

export function applyJungle(context: MutationContext, command: JungleCommand) {
  const { event } = context;
  const cup = event.jungle;
  if (!cup || event.status === 'finished' || event.stageArchived)
    throw new DomainError('叢林盃尚未建立、已封存或已揭曉', 403);
  if (command.action === 'jungle-player') {
    const player = junglePlayer(cup, command.tokenHash);
    const input = command.input;
    if (input.type === 'vote') {
      if (cup.votes[player.id] != null) throw new DomainError('指認已送出，無法更改', 409);
      if (input.previous !== null) throw new DomainError('指認已更新，請重新核對', 409);
      return vote(cup, player.id, input.target);
    }
    const { result } = input;
    const table = jungleSeat(event, player)?.table;
    if (
      event.roundPhase !== 'playing' ||
      !table ||
      table.ns !== player.team ||
      table.id !== result.assignmentId ||
      !table.boards.includes(result.board)
    )
      throw new DomainError('僅本圈本桌南北可登分', 403);
    return saveScore(context, result, player.name);
  }
  const { input, issueHash } = command;
  switch (input.type) {
    case 'issue-registration':
      return issueJungleRegistration(event, issueHash());
    case 'registration':
      if (!cup.registration || cup.players.length) throw new DomainError('無法變更報名狀態');
      event.club!.registrationClosed = input.closed;
      return;
    case 'roster':
      context.detail = `共 ${jungleRows(event, input).length} 人`;
      return;
    case 'scoring':
      if (cup.players.length) throw new DomainError('已完成分隊，計分已鎖定。');
      setJungleScoring(event, input.settings);
      return;
    case 'schedule':
      if (cup.players.length) throw new DomainError('已完成分隊，賽程已鎖定。');
      setJungleSchedule(event, input);
      context.detail = `${event.rounds} 圈，每圈 ${event.boardsPerRound} 副`;
      return;
    case 'draw': {
      const rows = jungleRows(event, input);
      // Deals may be prepared after the draw, but never draw with a partial set.
      const imported = new Set(importedNumbers(event.boards));
      if (imported.size && imported.size < event.boards.length) {
        const missing = event.boards.filter(b => !imported.has(b.number)).map(b => b.number);
        throw new DomainError(`請先補齊牌型（牌號 ${boardRange(missing)}）再分隊。`);
      }
      if (input.settings) setJungleScoring(event, input.settings);
      delete cup.roster;
      if (cup.registration) cup.registration.rows = [];
      event.club!.registrationClosed = true;
      cup.players = shuffle(rows).map(({ name, tokenHash }, i) => {
        const id = 'p' + (i + 1);
        cup.hashes[id] = tokenHash ?? issueHash();
        return { id, name, team: 't' + (Math.floor(i / 4) + 1) };
      });
      for (let i = 0; i < cup.players.length; i += 4) {
        const members = cup.players.slice(i, i + 4);
        const id = members[0].team;
        event.participants.push({
          id,
          name: `第 ${i / 4 + 1} 隊`,
          players: members
            .map((p) => p.name)
            .sort()
            .join('、'),
        });
        cup.spies[id] = members[randomInt(4)].id;
      }
      return;
    }
    case 'issue':
      if (!cup.players.some((p) => p.id === input.playerId)) throw new DomainError('找不到選手');
      cup.hashes[input.playerId] = issueHash();
      return;
    case 'next':
      return nextRound(event, cup);
    case 'finish':
      return settle(event);
    case 'score': {
      const { assignmentId, board } = input.result;
      if (!event.assignments.some((a) => a.id === assignmentId && a.boards.includes(board)))
        throw new DomainError('請核對桌次與牌號');
      return saveScore(context, input.result);
    }
    case 'cancel':
    case 'restore': {
      const { board, assignmentId } = input;
      const selected = event.assignments.find(
        (a) => a.id === assignmentId && a.boards.includes(board),
      );
      if (!selected) throw new DomainError('請核對桌次與牌號');
      for (const room of event.assignments.filter((a) => a.matchId === selected.matchId)) {
        const key = resultKey(room.id, board);
        const before = event.results[key];
        if (input.type === 'cancel') {
          if (isCancelled(before)) throw new DomainError('此副已取消');
          // Keep the original contract and lead only in the audit, never in a published cancellation.
          const after: Result = {
            assignmentId: room.id,
            board,
            status: 'cancelled',
            nsScore: 0,
            updatedAt: context.at,
            level: 0,
            strain: 'NT',
            doubled: 1,
            declarer: 'N',
            tricks: 0,
            lead: '',
          };
          if (before?.recorderName) after.recorderName = before.recorderName;
          event.results[key] = after;
          context.changes.push({ key, before: before ?? null, after });
        } else {
          if (!isCancelled(before)) throw new DomainError('此副尚未取消');
          const result = input.results?.find((r) => r.assignmentId === room.id && r.board === board);
          if (input.results && !result) throw new DomainError('請核對兩室桌次與牌號');
          if (result) checkContract(result);
          applyScoresCommand(context, {
            action: 'ruling',
            assignmentId: room.id,
            board,
            cancelled: false,
            result,
            revision: command.revision,
            requestId: command.requestId,
            reason: command.reason,
          });
          if (!event.results[key] && event.club!.finalized.includes(room.round))
            throw new DomainError('取消前兩室成績未收齊，請選擇「重新登記」補齊本副成績。');
        }
      }
      context.detail = `${selected.matchId} · 牌 ${board}（兩室）`;
      return;
    }
    case 'open':
      if (event.currentRound === event.rounds && event.roundPhase === 'playing') settle(event);
      if (event.status !== 'review' || cup.voting) throw new DomainError('全部圈次收齊後才能開放指認');
      cup.voting = true;
      return;
    case 'proxy':
      return vote(cup, input.playerId, input.target);
    case 'reveal':
      if (!cup.voting) throw new DomainError('請先開放指認');
      if (input.forceReveal !== true) {
        const pending = cup.players
          .filter((p) => !cup.votes[p.id])
          .map((p) => ({ name: p.name, team: event.participants.find((t) => t.id === p.team)!.name }));
        if (pending.length) throw new PendingJungleVotes(pending);
      }
      cup.voting = false;
      event.status = 'finished';
  }
}
