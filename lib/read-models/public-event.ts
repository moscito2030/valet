import { publicJungle, publicJungleSchedule, publishJungleCancellations } from './jungle';
import { chicagoTables } from '../chicago';
import { clubAccepted, clubAssignmentFinalized } from '../club-confirmation';
import { publicPlayerNames } from '../table-names';
import { publicBracket } from './public-bracket';
import { teamBoardPublication } from '../board-publication';
import { boardsStillInPlay } from '../board-in-play';
import { isImpKnockout, knockoutExemptAssignments, matchOf } from '../knockout-status';
import { resultKey, type BridgeEvent, type Projection } from '../model';
import { presentBoards, publicBoards, resultsWithoutRecorder, staffBoards } from '../public-event';
import { eventProgress } from '../round-progress';
import { stagePhase, startedRounds } from '../stage-lifecycle';
import { displayedTeamScore, project, rankStandings, teamMatchScores } from '../scoring';
export function audienceScoring(event: BridgeEvent, projection?: Projection) {
  const { club } = event;
  const finalized = new Set(club?.finalized ?? []);
  const exempt = knockoutExemptAssignments(event);
  const published = new Set(club?.publishedAssignments ?? []);
  const visible = club?.enabled
    ? new Set(event.assignments.filter((a) => finalized.has(a.round) || published.has(a.id) || exempt.has(a.id)).map((a) => a.id))
    : null;
  const waiting = boardsStillInPlay(event);
  // Hands already follow `published`. Scores, pair IMPs and standings must too:
  // finishing every table, or settling the round, does not publish a board the director left hidden.
  const publishedBoards = new Set(
    event.boards.filter((b) => b.published === true).map((b) => b.number),
  );
  const results = resultsWithoutRecorder(
    Object.entries(event.results).filter(
      ([, r]) =>
        publishedBoards.has(r.board) &&
        !waiting.has(r.board) &&
        (!visible || visible.has(r.assignmentId)),
    ),
  );
  const allResultsVisible = Object.keys(results).length === Object.keys(event.results).length;
  // Audit changes contain the original contracts even when results are withheld.
  const { jungle, audit, ...stage } = event;
  const publicScoring = {
    ...stage,
    ...(jungle && { ...publicJungleSchedule(event), boards: staffBoards(event) }),
    results,
  };
  if (!allResultsVisible && event.provisionalVp) {
    const active = new Set((projection ?? teamMatchScores(event)).matches.filter(match => match.provisional).map(match => match.id));
    publicScoring.provisionalVp = Object.fromEntries(Object.entries(event.provisionalVp).map(([id, item]) =>
      [id, active.has(id) ? item : { vp: null }]));
  }
  return publicScoring;
}

export function publicBoardsForExport(event: BridgeEvent) {
  // A team board can be comparable before collection is complete.
  const waiting = boardsStillInPlay(event);
  return publicBoards(event).filter(board => !waiting.has(board.number));
}

function publicTeamTotals(
  event: Pick<BridgeEvent, 'kind' | 'teamMethod' | 'teamFormat' | 'knockout'>,
  projection: Projection,
): Projection {
  if (event.kind !== 'teams' || isImpKnockout(event)) return projection;
  const view = { ...event, projection };
  const standings = projection.standings.map(row => {
    const score = displayedTeamScore(view, row.id, row.score);
    return score === null ? { ...row, score, secondary: null, penalty: undefined } : row;
  });
  return {
    ...projection,
    standings: rankStandings(standings),
    byes: projection.byes?.map(bye => bye.awarded ? bye : { ...bye, vp: null }),
    matches: event.teamMethod === 'bam'
      ? projection.matches.map(match => {
          return match.bamBoards ? match : { ...match, bamA: null, bamB: null };
        })
      : projection.matches,
  };
}

function timedTeamSnapshot(event: BridgeEvent, original: BridgeEvent) {
  const publication = teamBoardPublication(original);
  const { requiresFlag, isPublic } = publication;
  const assignments = new Map(event.assignments.map(a => [a.id, a]));
  const results = Object.entries(event.results).filter(
    ([key, r]) => key === resultKey(r.assignmentId, r.board) &&
      assignments.get(r.assignmentId)?.boards.includes(r.board),
  );
  const visibleBoards = (item: 'vp' | 'contract') =>
    new Set(event.boards.filter(board => isPublic(board, item)).map(board => board.number));
  const filterResults = (eligible: Set<number>) =>
    Object.fromEntries(results.filter(([, result]) => eligible.has(result.board)));
  const vpBoards = visibleBoards('vp');
  let provisionalVp = event.provisionalVp;
  if (provisionalVp) {
    const released = new Set(event.boards.filter(b => b.publishedVp).map(b => b.number));
    const hiddenMatches = new Set(event.assignments.filter(row => {
      if (publication.timing.vp !== 'manual' && !publication.pairedMatch(row.matchId)) return true;
      return row.boards.some(n => requiresFlag(n, 'vp') ? !released.has(n)
        : row.round > (event.currentRound ?? Infinity));
    }).map(row => row.matchId));
    provisionalVp = Object.fromEntries(Object.entries(provisionalVp).map(([id, item]) =>
      [id, hiddenMatches.has(id) ? { vp: null } : item]));
  }
  const scores = filterResults(vpBoards);
  const contracts = filterResults(visibleBoards('contract'));
  const projected = project({
    ...event, results: scores, provisionalVp,
    includeBoardImps: !event.knockout && event.teamMethod !== 'bam',
  });
  if (event.jungle) publishJungleCancellations(assignments, scores, contracts, projected);
  const projection = publicTeamTotals(event, projected);
  // Matches in the projection always have both rooms, possibly in different rounds.
  if (event.status === 'finished') {
    for (const match of projection.matches) match.confirmed = true;
  } else if (event.club) {
    const pending = new Set(event.assignments.filter(a =>
      !clubAssignmentFinalized(event, a) && !clubAccepted(event, a),
    ).map(a => a.matchId));
    for (const match of projection.matches)
      if (!pending.has(match.id)) match.confirmed = true;
  }
  const started = startedRounds(event);
  const additionalStartedRounds = [...new Set(event.assignments.map(a => a.round))]
    .filter(round => round > (event.currentRound ?? 0) && started.has(round));
  if (!event.knockout && publication.timing.vp !== 'round') {
    const held = new Set(event.boards.filter(b => requiresFlag(b.number, 'vp') && !b.publishedVp).map(b => b.number));
    const waiting = new Set(event.assignments.filter(a => a.boards.some(n => held.has(n))).map(a => a.matchId));
    projection.matches = projection.matches.map(m => waiting.has(m.id) ? m : { ...m, vpLive: true });
  }
  return {
    ...(additionalStartedRounds.length && { additionalStartedRounds }),
    results: resultsWithoutRecorder(Object.entries(contracts)),
    boards: publicBoards(event, publication),
    projection,
  };
}

export function publicSnapshot(event: BridgeEvent, projection?: Projection) {
  const original = event;
  const phase = stagePhase(original);
  if (event.jungle) event = { ...event, ...publicJungleSchedule(event) };
  if (event.knockout) {
    const {knockout,visible} = publicBracket(event.knockout);
    event = {...event,knockout,assignments:event.assignments.filter(a => visible.has(matchOf(a)))};
  }
  const { club, competition } = event;
  let publicCompetition = competition;
  if (competition) {
    const { disableAutoRefresh: _disableAutoRefresh, ...info } = competition;
    publicCompetition = info;
  }
  const data = {
    clubEnabled: !!club?.enabled,
    id: event.id,
    name: event.name,
    kind: event.kind,
    rankingMode: event.rankingMode,
    teamMethod: event.teamMethod,
    teamFormat: event.teamFormat,
    bam: event.bam,
    gameMode: event.gameMode,
    chicago: event.chicago,
    ...(event.chicago && { chicagoTables: chicagoTables(event) }),
    date: event.date,
    endDate: event.endDate,
    venue: event.venue,
    venueOverride: event.venueOverride,
    rounds: event.rounds,
    boardsPerRound: event.boardsPerRound,
    maxBoardNumber: event.maxBoardNumber,
    awardPlaces: event.awardPlaces,
    awardPlacesNS: event.awardPlacesNS,
    awardPlacesEW: event.awardPlacesEW,
    audienceRefreshSeconds: event.audienceRefreshSeconds,
    danmakuDefaultEnabled: event.danmakuDefaultEnabled,
    showScoreCandles: event.showScoreCandles,
    awardDescription: event.awardDescription,
    movementDescription: event.movementDescription,
    movementImported: event.movementImported,
    teamMovement: event.teamMovement,
    byeVp: event.byeVp,
    // Publish schedules, never the director's potentially unpublished scoring snapshot.
    swiss: event.swiss
      ? {
          mode: event.swiss.mode,
          publications: event.swiss.publications.map((p) => ({
            round: p.round,
            sourceRound: p.sourceRound,
            sourceRevision: p.sourceRevision,
            at: p.at,
            pairs: p.pairs,
            bye: p.bye,
            basis: [],
            byeBasis: [],
            scores: [],
          })),
        }
      : undefined,
    knockout: event.knockout,
    currentRound: event.currentRound,
    roundPhase: event.roundPhase,
    roundTimes: event.roundTimes,
    status: phase === 'review' ? 'review' as const : event.status,
    ...(!event.currentRound && phase === 'playing' && { hasStarted: true }),
    pairMethod: event.pairMethod,
    neuberg: event.neuberg,
    adjustedSession: event.adjustedSession,
    trim: event.trim,
    demo: event.demo,
    participants: event.participants.map((p) => ({
      id: p.id,
      name: p.name,
      players: p.players,
      captain: p.captain,
      group: p.group,
    })),
    assignments: event.chicago ? [] : event.assignments.map((a) => ({
      id: a.id,
      round: a.round,
      table: a.table,
      room: a.room,
      ns: a.ns,
      ew: a.ew,
      boards: a.boards,
      matchId: a.matchId,
      playerNames: publicPlayerNames(event, a),
    })),
    parentEventId: event.parentEventId,
    stageName: event.stageName,
    competition: publicCompetition,
    revision: event.revision,
    updatedAt: event.updatedAt,
  };
  const snapshot = event.kind === 'teams'
    ? timedTeamSnapshot(event, original)
    : pairSnapshot(event, projection);
  // Opposite adjustments can cancel in the total but affect different rounds.
  const { penalties: entries } = event;
  const penalties = entries && Object.fromEntries(
    snapshot.projection.standings
      .filter(row => row.score !== null && entries[row.id]?.length)
      .map(row => [row.id, entries[row.id].map(({ round, amount, reason }) => {
        // A pair's starting score is public even before its round results are released.
        const showReason = event.kind === 'pairs' && !event.chicago && event.assignments.some(a =>
          a.round === round && (a.ns === row.id || a.ew === row.id) &&
          a.boards.some(n => snapshot.projection.pairScores[resultKey(a.id, n)]));
        return showReason ? { round, amount, reason } : { round, amount };
      })]),
  );
  return { ...data, ...snapshot, penalties,
    ...(event.jungle && { jungleCup: publicJungle(original, snapshot.projection) }) };
}

function pairSnapshot(event: BridgeEvent, projection?: Projection) {
  // A supplied projection may include the director’s provisional Chicago standings.
  if (event.chicago) return { results: {}, boards: [], projection: project(event) };
  const publicScoring = audienceScoring(event, projection);
  const { results } = publicScoring;
  return {
    results,
    boards: presentBoards(event),
    projection: Object.keys(results).length === Object.keys(event.results).length && projection && !event.knockout
      ? projection : project(publicScoring),
  };
}

export function audienceEvent(event: BridgeEvent, projection?: Projection) {
  return { ...publicSnapshot(event, projection), ...eventProgress(event) };
}
