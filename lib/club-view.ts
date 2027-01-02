import { seatNames } from './club-seats';
import { chicagoStandings } from './chicago';
import { rankStandings } from './scoring';
import { seatSide, seatingOptions } from './table-seating';
import { nextScheduledRound, roundStartProblem } from './round-workflow';
import { boardPassingGuides, type BoardPassingAssignment } from './board-passing';
import { knockoutExemptAssignments } from './knockout-status';
import { knockoutSlots, segmentLabel } from './knockout-display';
import { dealHcp } from './recorded-hcp';
import { clubAccepted, clubAssignmentFinalized, clubCorrectedBoards, clubReviewVersion, tabletReviewPrefix } from './club-confirmation';
import type { Assignment, BridgeEvent } from './model';
import { resultKey } from './model';
import { withoutRecorder } from './public-event';
import { deviceAssignment, tableDeviceLabel, tableDevices } from './table-device';
import { roundLabel } from './team-movement';
export { audienceEvent } from './read-models/public-event';

function tableDepartures(
  event: BridgeEvent,
  assignment: Assignment,
  nextRound: number,
  nextTables: Assignment[],
  isNextBye: (id: string) => boolean,
) {
  const names = new Map(event.participants.map(({ id, name }) => [id, name]));
  const playableTables = nextTables.filter(({ ns, ew }) => ns !== ew && names.has(ns) && names.has(ew));
  const tableCount = new Set(playableTables.map(({ table }) => String(table))).size;
  // A partial round does not establish destinations, even for a pair already listed.
  const ready = tableCount >= Math.floor(names.size / 2) && !roundStartProblem(event, nextRound);

  return (['ns', 'ew'] as const).map((side) => {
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
    ...(event.kind === 'pairs' && tableMode && accepted && assignment && !complete
      ? { departures: tableDepartures(event, assignment, nextRound, nextTables, isNextBye) }
      : {}),
    ...(boardPassing ? { boardPassing } : {}),
    deviceLabel: tableMode
      ? device?.label ?? (tableDevices(event).find((d) => d.key === pair)?.label ?? '桌次收分')
      : null,
    tableGuide:
      !tableMode || !showGuide || !!event.knockout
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
