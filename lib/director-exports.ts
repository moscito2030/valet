import { chicagoPot, chicagoScore, chicagoTables } from './chicago';
import { csvCell } from './csv-cell';
import type { JungleState } from './jungle';
import { resultKey, seats, type Board, type BridgeEvent } from './model';
import { resultsWithoutRecorder } from './public-event';
import { isPlayed } from './result-status';
import { bamBoardPoints } from './team-method';

type Stage = Omit<BridgeEvent, 'audit' | 'boards'> & {
  boards: (Omit<Board, 'deal'> & { deal?: Board['deal'] })[];
};
export type JungleExport = Pick<JungleState, 'settings' | 'roster'>;

function csvRow(values: unknown[]) {
  return values.map((value) => csvCell(value ?? '')).join(',');
}

export function directorResultsCsv(event: Stage) {
  const { chicago, assignments, results } = event;
  const rows = [
    'round,table,' +
      (chicago ? '' : 'room,') +
      'board,assignmentId,ns,ew,status,contract,declarer,tricks,nsScore,' +
      (chicago ? 'hcpN,hcpE,hcpS,hcpW,base,nsDelta,ewDelta' : 'lead,nsBam,ewBam'),
  ];
  const otherRoom = new Map(assignments.map((a) => [a.matchId + ':' + a.room, a.id]));
  for (const a of assignments) {
    const peer = otherRoom.get(a.matchId + ':' + (a.room === 'open' ? 'closed' : 'open'));
    a.boards.forEach((number, index) => {
      const result = results[resultKey(a.id, number)];
      const played = isPlayed(result) ? result : undefined;
      const contract = !played
        ? ''
        : !played.level
          ? 'Pass'
          : `${played.level}${played.strain}${played.doubled === 4 ? 'XX' : played.doubled === 2 ? 'X' : ''}`;
      const columns = [
        a.round,
        a.table,
        ...(chicago ? [] : [a.room]),
        chicago ? index + 1 : number,
        a.id,
        a.ns,
        a.ew,
        result ? (result.status ?? 'played') : 'missing',
        contract,
        played?.level ? played.declarer : '',
        played?.tricks,
        played?.nsScore,
      ];
      if (chicago) {
        const delta = played && chicagoScore(played, a.base!, chicago);
        rows.push(
          csvRow([
            ...columns,
            ...seats.map((s) => played?.hcp?.[s]),
            a.base,
            delta?.nsDelta,
            delta?.ewDelta,
          ]),
        );
      } else {
        const opposite = peer && results[resultKey(peer, number)];
        // Each row is from that room's NS perspective. Cancelled boards award 0 to both teams.
        const points = result && opposite ? bamBoardPoints(result, opposite, event) : ['', ''];
        rows.push(csvRow([...columns, played?.lead, ...points]));
      }
    });
  }
  return rows.join('\n');
}

export function chicagoMovementCsv(event: Stage) {
  const names = new Map(event.participants.map((p) => [p.id, p.name]));
  const rows = ['round,table,ns,nsName,ew,ewName,boards,base,bye,byeName'];
  for (let round = 1; round <= (event.currentRound ?? 0); round++) {
    const resting = new Set(names.keys());
    for (const a of event.assignments) {
      if (a.round !== round) continue;
      resting.delete(a.ns);
      resting.delete(a.ew);
      rows.push(
        csvRow([
          round,
          a.table,
          a.ns,
          names.get(a.ns),
          a.ew,
          names.get(a.ew),
          a.boards.map((_, i) => i + 1).join(';'),
          a.base,
          '',
          '',
        ]),
      );
    }
    for (const id of resting)
      rows.push(csvRow([round, '', '', '', '', '', '', '', id, names.get(id)]));
  }
  return rows.join('\n');
}

// Only the stage data needed to reconcile the score. Never serialize an admin
// snapshot, the club, the audit or the public Jungle reveal (even after voting).
export function directorStageData(event: Stage, jungle?: JungleExport) {
  const { chicago } = event;
  return {
    id: event.id,
    name: event.name,
    stageName: event.stageName,
    venue: event.venue,
    venueOverride: event.venueOverride,
    date: event.date,
    endDate: event.endDate,
    kind: event.kind,
    gameMode: event.gameMode,
    teamFormat: event.teamFormat,
    status: event.status,
    revision: event.revision,
    currentRound: event.currentRound,
    roundPhase: event.roundPhase,
    finalized: event.club?.finalized,
    rounds: event.rounds,
    boardsPerRound: event.boardsPerRound,
    movementDescription: event.movementDescription,
    roundTimes: event.roundTimes,
    penalties: event.penalties,
    participants: event.participants.map(({ id, name, players }) => ({ id, name, players })),
    assignments: event.assignments.map(
      ({ id, matchId, round, table, room, ns, ew, boards, base, playerNames }) => ({
        id,
        matchId,
        round,
        table,
        room,
        ns,
        ew,
        boards,
        base,
        playerNames,
      }),
    ),
    boards: event.boards.map(
      ({ number, displayNumber, dealer, vulnerability, group, deal, published }) => ({
        number,
        displayNumber,
        dealer,
        vulnerability,
        group,
        deal: chicago ? undefined : deal,
        published,
      }),
    ),
    results: resultsWithoutRecorder(Object.entries(event.results)),
    ...(chicago && {
      chicago,
      jackpot: chicagoPot(chicagoTables(event), event.rounds),
      awardPlaces: event.awardPlaces,
      awardDescription: event.awardDescription,
    }),
    ...(jungle && {
      teamMethod: event.teamMethod,
      bam: event.bam,
      byeVp: event.byeVp,
      danmakuDefaultEnabled: event.danmakuDefaultEnabled,
      jungle: { settings: jungle.settings, roster: jungle.roster },
    }),
  };
}
