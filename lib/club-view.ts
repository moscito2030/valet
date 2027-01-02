import { seatNames } from './club-seats';
import { chicagoStandings } from './chicago';
import { rankStandings, teamMatchScores } from './scoring';
import { formatScore, signed } from './score-format';
import { seatSide, seatingOptions, teamNames } from './table-seating';
import { directions, sides } from './table-names';
import { participantNumber } from './participant-number';
import { nextScheduledRound, roundStartProblem } from './round-workflow';
import { boardPassingGuides, type BoardPassingAssignment } from './board-passing';
import { knockoutExemptAssignments, matchOf } from './knockout-status';
import { knockoutSlots, segmentLabel } from './knockout-display';
import { publicBracket } from './read-models/public-bracket';
import { dealHcp } from './recorded-hcp';
import { clubAccepted, clubAssignmentFinalized, clubCorrectedBoards, clubReviewVersion, tabletReviewPrefix } from './club-confirmation';
import type { Assignment, BridgeEvent } from './model';
import { resultKey } from './model';
import { withoutRecorder } from './public-event';
import { deviceAssignment, tableDeviceLabel, tableDevices } from './table-device';
import { roundLabel, teamByes } from './team-movement';
export { audienceEvent } from './read-models/public-event';

// Keep the upcoming matchup separate from the assignment used for scoring and replay.
function tabletWaiting(event: BridgeEvent, current: Assignment | undefined, next: Assignment | undefined,
  nextRound: number, labels?: { roundLabel: string; nextRoundLabel: string }) {
  if (!event.club?.enabled || event.club.mode !== 'table') return;
  const round = event.currentRound ?? 0;
  // Pairs still need the movement and board passing guides after play starts.
  if (round && event.kind === 'pairs') return;
  const settled = event.club.finalized.includes(round);
  const between = settled && nextRound <= event.rounds;
  const paused = event.roundPhase === 'break' && !settled;
  if (current) {
    if (event.status !== 'live' || event.roundPhase !== 'break') return;
    // A pause during play must leave the existing scorecard available.
    if (current.seating || current.boards.some(b => event.results[resultKey(current.id, b)])) return;
  }

  function waiting(status: string, number: number, table?: Assignment) {
    const label = number === round ? labels?.roundLabel : labels?.nextRoundLabel;
    const slot = event.knockout && knockoutSlots(event.knockout).find(s => s.slot === number);
    const item = slot?.items.find(s => s.id === table?.matchId);
    return {
      status,
      roundLabel: slot && item ? segmentLabel(slot, item.match) : slot?.label ??
        (number ? `第 ${label ?? roundLabel(event, number)} 圈` : ''),
      teams: table?.ns && table.ew && table.ns !== table.ew ? sides.map(side => {
        const id = table[side];
        const team = event.participants.find(p => p.id === id);
        return {
          side, number: participantNumber(id), name: team?.name,
          players: event.kind === 'teams' && team?.players ? teamNames(team).join('、') : '',
        };
      }) : [],
    };
  }

  if (event.status === 'finished') return waiting('賽段已結束', round);
  if (event.status === 'review') return waiting('成績覆核中', round);
  if (round && paused) return waiting('等待本圈開始', round, current);
  if (nextRound > event.rounds) return waiting(round ? '本桌本圈尚無安排' : '尚未開始', round);
  // A future knockout matchup may reveal an unpublished winner.
  const visible = next && (!event.knockout || publicBracket(event.knockout).visible.has(matchOf(next)));
  if (!round) return waiting('尚未開始', nextRound, visible ? next : undefined);
  if (visible) return waiting(between ? '兩圈之間' : '等待本圈開始', nextRound, next);
  return waiting('等待本桌下一圈安排', nextRound);
}

function tableDepartures(
  event: BridgeEvent,
  assignment: Assignment,
  nextRound: number,
  nextTables: Assignment[],
  isNextBye: (id: string) => boolean,
) {
  const names = new Map(event.participants.map(({ id, name }) => [id, name]));
  if (event.kind === 'teams') {
    // Swiss tables are created by swiss-publish. Knockout tables can exist before
    // the director releases the results that determined their participants.
    const visible = event.knockout && publicBracket(event.knockout).visible;
    const tables = visible ? nextTables.filter(a => visible.has(matchOf(a))) : nextTables;
    const byes = teamByes(event);
    return sides.map(side => {
      const id = assignment[side];
      const team = { side, name: names.get(id) ?? id };
      if (byes.some(b => b.round === nextRound && b.participantId === id))
        return { ...team, kind: 'bye' as const, round: nextRound };

      // Follow the same partnership by direction unless the next lineup
      // explicitly seats both players on the other axis.
      const other = side === 'ns' ? 'ew' : 'ns';
      const players = directions[side].map(s => assignment.playerNames?.[s]);
      const switched = tables.find(a => a[other] === id &&
        players.every(name => name && directions[other].some(s => a.playerNames?.[s] === name)));
      const seat = switched ?? tables.find(a => a[side] === id);
      if (!seat) return { ...team, kind: 'pending' as const };
      return { ...team, kind: 'move' as const, table: seat.table,
        room: event.teamMovement ? undefined : seat.room,
        direction: seat.ns === id ? 'NS' as const : 'EW' as const };
    });
  }
  const playableTables = nextTables.filter(({ ns, ew }) => ns !== ew && names.has(ns) && names.has(ew));
  const tableCount = new Set(playableTables.map(({ table }) => String(table))).size;
  // A partial round does not establish destinations, even for a pair already listed.
  const ready = tableCount >= Math.floor(names.size / 2) && !roundStartProblem(event, nextRound);

  return sides.map((side) => {
    const id = assignment[side];
    const pair = { side, name: names.get(id) ?? id };
    const pending = { ...pair, kind: 'pending' as const };
    if (!ready) return pending;

    const seats = nextTables.filter(({ ns, ew }) => ns === id || ew === id);
    const [seat] = seats;
    if (seats.length === 0 && playableTables.length === nextTables.length && isNextBye(id))
      return { ...pair, kind: 'bye' as const, round: nextRound };
    if (seats.length !== 1 || seat.ns === seat.ew) return pending;

    const direction = seat.ns === id ? 'NS' as const : 'EW' as const;
    const opponentName = names.get(direction === 'NS' ? seat.ew : seat.ns);
    const nextTable = String(seat.table);
    if (opponentName === undefined || nextTables.some((row) => row !== seat && String(row.table) === nextTable))
      return pending;
    const details = { ...pair, direction, opponentName, boards: [...seat.boards] };
    if (nextTable !== String(assignment.table)) {
      return { ...details, kind: 'move' as const, table: seat.table };
    }
    const kind = side === (direction === 'NS' ? 'ns' : 'ew') ? 'stay' as const : 'turn' as const;
    return { ...details, kind };
  });
}

// Return only the two totals in this table's NS/EW order, never the other room's card.
function matchTotals(event: BridgeEvent, table: Assignment) {
  const peer = event.assignments.find(a => a.matchId === table.matchId && a.room !== table.room);
  if (!peer || !(clubAssignmentFinalized(event, peer) || clubAccepted(event, peer))) return;
  const [match] = teamMatchScores({ ...event, assignments: [table, peer] }).matches;
  if (match.completed < match.total) return;
  const row = (label: string, a: string, b: string) => ({
    label, scores: table.ns === match.a ? [a, b] : [b, a],
  });
  if (event.teamMethod === 'bam')
    return [row('BAM VP 合計', formatScore(match.bamA), formatScore(match.bamB))];
  const rows = [match.split
    ? row('IMP 淨差', signed(match.marginA), signed(match.marginB))
    : match.hasComparedScore
      ? row('IMP 合計', String(match.impsA), String(match.impsB))
      : row('IMP 合計', '—', '—')];
  if (match.vpA !== null && match.vpB !== null)
    rows.push(row('換算 VP', formatScore(match.vpA), formatScore(match.vpB)));
  return rows;
}

// The SQL poller can cache this across pairs, never their private scorecards.
export function chicagoClubResults(event: BridgeEvent) {
  const round = event.currentRound ?? 0;
  const { rows, tables, pot, forfeited, payouts } = chicagoStandings(event, event.chicago!);
  return {
    standings: rankStandings(rows),
    pot,
    forfeited,
    jackpots: payouts[round] ?? {},
    ...(event.club?.finalized.includes(round) && {
      chicagoTables: tables.filter((table) => table.round === round),
    }),
  };
}

export function clubView(event: BridgeEvent, pair: string, device?: {
  assignment?: Assignment; next?: Assignment; label: string; nextLabel?: string;
  roundLabel: string; nextRoundLabel: string; nextRound: number;
  passingAssignments?: BoardPassingAssignment[];
  chicagoResults?: ReturnType<typeof chicagoClubResults>;
}, scoreVersions: Record<string, number> = {}, tableIdentities: Record<string, number> = {}) {
  const round = event.currentRound ?? 0;
  const tableMode = event.club?.mode === 'table';
  const seat = event.kind === 'pairs' && event.club?.enabled && !tableMode &&
    !event.club.firstRoundPaired && !round && event.status === 'live' &&
    !event.assignments.some(a => a.round === 1)
    ? event.club.seats?.find(s => s.participantId === pair) : undefined;
  const assignment = tableMode
    ? device ? device.assignment : deviceAssignment(event, pair, round)
    : event.assignments.find((a) => a.round === round && (a.ns === pair || a.ew === pair));
  const cardTable = assignment && { ...assignment };
  if (cardTable) delete cardTable.seating;
  const slot = event.knockout && assignment ? knockoutSlots(event.knockout).find(s => s.slot === round) : undefined;
  const segment = slot?.items.find(s => s.id === assignment?.matchId);
  const accepted = !!assignment && (knockoutExemptAssignments(event).has(assignment.id) || clubAssignmentFinalized(event, assignment) || clubAccepted(event, assignment));
  const corrected = assignment && !accepted ? clubCorrectedBoards(event, assignment) : undefined;
  const seating = event.club?.enabled && assignment && !accepted && round > 0 && event.status === 'live' && event.roundPhase !== 'break'
    ? seatingOptions(event, assignment, tableIdentities[assignment.id] ?? 0,
        tableMode ? undefined : assignment.ns === pair ? 'ns' : 'ew') : undefined;
  const showGuide =
    accepted ||
    event.roundPhase === 'break' ||
    (round > 0 && !assignment) ||
    event.status === 'finished';
  const nextRound = device?.nextRound ?? nextScheduledRound(event, round);
  const next = tableMode
    ? device ? device.next : deviceAssignment(event, pair, nextRound)
    : event.assignments.find((a) => a.round === nextRound && (a.ns === pair || a.ew === pair));
  const waiting = accepted ? undefined : tabletWaiting(event, assignment, next, nextRound, device);
  const nextTables = event.assignments.filter((a) => a.round === nextRound);
  const scheduledPairs = new Set(nextTables.flatMap((a) => [a.ns, a.ew]));
  const complete = event.status === 'finished' || (event.rounds > 0 && nextRound > event.rounds);
  const boardPassing =
    event.kind === 'pairs' && tableMode && accepted && assignment && next && !complete &&
    nextRound === round + 1 && !roundStartProblem(event, nextRound)
      ? boardPassingGuides({
          assignments: device?.passingAssignments ?? event.assignments,
          rounds: event.rounds,
          participants: event.participants,
        })?.get(round)?.get(String(assignment.table))
      : undefined;
  // A missing seat is only a bye when the entire odd-pair round is scheduled.
  // An absent or partially prepared future round must remain pending.
  const isNextBye = (id: string) =>
    event.kind === 'pairs' &&
    event.participants.length % 2 === 1 &&
    nextTables.length === Math.floor(event.participants.length / 2) &&
    scheduledPairs.size === event.participants.length - 1 &&
    event.participants.some((p) => p.id === id) &&
    !event.knockout &&
    !scheduledPairs.has(id);
  const opponentId = next ? (next.ns === pair ? next.ew : next.ns) : null;
  const guide =
    tableMode || event.chicago || !showGuide
      ? null
      : complete
        ? { kind: 'complete' as const }
        : event.rounds === 0
          ? { kind: 'pending' as const }
          : next
            ? {
                kind: 'table' as const,
                round: nextRound,
                table: next.table,
                direction: next.ns === pair ? ('NS' as const) : ('EW' as const),
                opponentId: opponentId!,
                opponentName:
                  event.participants.find((p) => p.id === opponentId)?.name ?? opponentId!,
                boards: [...next.boards],
              }
            : isNextBye(pair)
              ? { kind: 'bye' as const, round: nextRound }
              : { kind: 'pending' as const };
  return {
    mode: tableMode ? ('table' as const) : ('pair' as const),
    ...(waiting && { waiting }),
    ...(tableMode && event.kind === 'teams' && accepted && assignment && {
      matchTotals: matchTotals(event, assignment),
    }),
    ...(tableMode && accepted && assignment && !complete
      ? { departures: tableDepartures(event, assignment, nextRound, nextTables, isNextBye),
          nextRoundLabel: device?.nextRoundLabel ?? roundLabel(event, nextRound) }
      : {}),
    ...(boardPassing ? { boardPassing } : {}),
    deviceLabel: tableMode
      ? device?.label ?? (tableDevices(event).find((d) => d.key === pair)?.label ?? '桌次收分')
      : null,
    tableGuide:
      !tableMode || !showGuide || (!complete && (accepted || !!event.knockout))
        ? null
        : complete
          ? { kind: 'complete' as const }
          : next
            ? {
                kind: 'table' as const,
                round: nextRound,
                roundLabel: device?.nextRoundLabel ?? roundLabel(event, nextRound),
                label: device?.nextLabel ?? tableDeviceLabel(event, next),
                ns: event.participants.find((p) => p.id === next.ns)?.name ?? next.ns,
                ew: event.participants.find((p) => p.id === next.ew)?.name ?? next.ew,
                boards: [...next.boards],
              }
            : { kind: 'pending' as const },
    id: event.id,
    kind: event.kind,
    maxBoardNumber: event.maxBoardNumber,
    gameMode: event.gameMode ?? 'bridge',
    ...(event.club?.openRegistration && { hasOpenRegistration: true }),
    ...(seat && { registration: {
      number: seat.number, nameVersion: seat.nameVersion, names: seatNames(event, seat),
      ...(event.club?.registrationClosed && { registrationClosed: true }),
    } }),
    ...(event.chicago && !seat && {
      chicago: event.chicago,
      ...(device?.chicagoResults ?? chicagoClubResults(event)),
    }),
    name: event.stageName,
    pair,
    pairName: event.participants.find((p) => p.id === pair)?.name ?? (seat ? '' : pair),
    round,
    ...(slot && segment && {
      segmentLabel: segmentLabel(slot, segment.match),
      knockout: {
        round: event.knockout!.rounds.indexOf(slot.round) + 1,
        matchId: segment.match.id,
        segmentId: segment.id,
        overtime: segment.overtime,
      },
    }),
    roundLabel: device?.roundLabel ?? roundLabel(event, round),
    phase: event.roundPhase,
    status: event.status,
    guide,
    locked: accepted,
    accepted,
    role: assignment
      ? tableMode
        ? ('shared' as const)
        : assignment.ns === pair
          ? ('input' as const)
          : ('confirm' as const)
      : null,
    ...(seating && { seating }),
    // A read-only team card still needs the scoring side, without the seating options.
    ...(!seating && tableMode && event.kind === 'teams' && !event.knockout && assignment?.seating?.recorderSeat
      ? { recorderSide: seatSide(assignment.seating.recorderSeat) } : {}),
    reviewVersion: assignment
      ? tabletReviewPrefix(tableIdentities[assignment.id]) + clubReviewVersion(event, assignment) : '',
    finalized: event.club?.finalized.includes(round) ?? false,
    // Keep the stored lock for the next result, but let the tablet and its
    // outbox re-enter a board the director cleared.
    assignment: cardTable?.lockedBoards ? {
      ...cardTable,
      lockedBoards: cardTable.lockedBoards.filter(n => event.results[resultKey(cardTable.id, n)]),
    } : cardTable,
    names: assignment
      ? {
          ns: event.participants.find((p) => p.id === assignment.ns)?.name,
          ew: event.participants.find((p) => p.id === assignment.ew)?.name,
        }
      : null,
    boards: assignment
      ? event.boards
          .filter((b) => assignment.boards.includes(b.number))
          .sort((a,b) => event.knockout ? assignment.boards.indexOf(a.number) - assignment.boards.indexOf(b.number) : 0)
          .map((b) => {
            const key = resultKey(assignment.id, b.number);
            const result = event.results[key];
            return {
              number: b.number,
              ...(corrected?.has(b.number) && { corrected: true }),
              scoreVersion: scoreVersions[key] ?? 0,
              ...(b.displayNumber && {displayNumber:b.displayNumber}),
              dealer: b.dealer,
              vulnerability: b.vulnerability,
              ...(event.gameMode === 'minibridge' ? { hcp: dealHcp(b.deal) } : {}),
              result: result ? withoutRecorder(result) : null,
            };
          })
      : [],
  };
}
export type ClubView = ReturnType<typeof clubView>;

export function guideCardNote(round: number, phase?: 'playing' | 'break') {
  if (round < 1) return '比賽尚未開始，請就座並確認對手與牌號是否正確';
  return phase === 'break'
    ? '本圈已結束，請移動並確認對手與牌號是否正確'
    : '本圈尚未結束，請等待裁判指示移動';
}
