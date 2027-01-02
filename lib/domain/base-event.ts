import { setupClubSeats } from '../mutations/club-seats';
import { jungleSettings } from '../jungle';
import { configureJungle } from './jungle';
import { chicagoSchema } from '../chicago-schema';
import { defaultBam } from '../team-method';
import { z } from 'zod';
import { DomainError } from '../domain-error';
import { BridgeEvent, createSchema } from '../model';
import { buildMovement } from '../movement-plans';
import { emptyBoard } from './board-slots';

// Shared with the browser-only club preview. Token issuance stays in the server factory.
export function buildEvent(input: z.input<typeof createSchema>, id: string): BridgeEvent {
  const parsed = createSchema.parse(input),
    data = { ...parsed, rounds: parsed.rounds ?? 0, boardsPerRound: parsed.boardsPerRound ?? 0 },
    now = new Date().toISOString();
  const participants = data.names.map((name, i) => ({
    id: `${data.kind === 'teams' ? 't' : 'p'}${i + 1}`,
    name,
    players: '',
  }));
  const rotation: (string | null)[] = participants.map((p) => p.id);
  if (rotation.length % 2) rotation.push(null);
  const e: BridgeEvent = {
    id,
    name: data.name,
    stageName: data.name,
    kind: data.kind,
    ...(data.kind === 'teams' ? {
      teamFormat: data.teamFormat ?? 'league',
      publicTiming: { vp: 'board', contract: 'round', hands: 'round' },
    } : {}),
    ...(data.kind==='pairs'?{rankingMode:data.rankingMode??(data.movementPlan?'double':'single')}:{ }),
    ...(data.kind === 'teams' ? { teamMethod: data.teamMethod ?? 'imp', ...(data.teamMethod === 'bam' ? { bam: data.bam ?? { ...defaultBam } } : {}) } : {}),
    ...(data.kind === 'teams' && data.teamFormat !== 'knockout' && participants.length % 2 ? { byeVp: data.teamMethod === 'bam' ? 0 : 12 } : {}),
    maxBoardNumber: data.kind === 'pairs' || data.teamFormat === 'knockout' ? 0 : 32,
    gameMode: data.gameMode ?? 'bridge',
    date: data.date,
    ...(data.endDate ? { endDate: data.endDate } : {}),
    venue: data.venue,
    ...(data.venueOverride !== undefined ? { venueOverride: data.venueOverride } : {}),
    rounds: data.rounds,
    boardsPerRound: data.boardsPerRound,
    status: 'live',
    ...(data.gameMode !== 'chicago' && {
      pairMethod: data.pairMethod ?? 'mp',
      neuberg: data.neuberg ?? false,
      ...(data.adjustedSession !== undefined ? { adjustedSession: data.adjustedSession } : {}),
      trim: data.kind === 'pairs' && (data.pairMethod ?? 'mp') !== 'mp' ? (data.trim ?? 'none') : 'none',
    }),
    penalties: {},
    demo: false,
    participants,
    boards: [],
    assignments: [],
    results: {},
    audit: [],
    revision: 1,
    updatedAt: now,
  };
  if (data.teamFormat === 'jungle') {
    configureJungle(e, data.jungle ?? jungleSettings.parse({}));
    e.audit = [{ at: now, action: '建立賽事', reason: '叢林盃', revision: 1 }];
    return e;
  }
  if (data.gameMode === 'chicago') {
    const { totalRounds, boardsPerRound, ...chicago } = data.chicago ?? chicagoSchema.parse({});
    const stage: BridgeEvent = {
      ...e, rounds: totalRounds, boardsPerRound, chicago,
      club: { enabled: true, mode: 'pair', tokens: {}, confirmations: {}, finalized: [] },
      audit: [{ at: now, action: '建立賽事', reason: '芝加哥俱樂部收分', revision: 1 }],
    };
    if (data.seatCount !== undefined) setupClubSeats(stage, data.seatCount);
    return stage;
  }
  if (data.seatCount !== undefined) setupClubSeats(e, data.seatCount);
  // Rotation repeats after each full cycle, with fresh boards and IDs every round.
  // Every active table plays the same board set that round.
  // Pairs events therefore require duplicate board sets, not a physical Mitchell movement.
  for (let round = 1; round <= data.rounds; round++) {
    const boards = Array.from(
      { length: data.boardsPerRound },
      (_, i) => (round - 1) * data.boardsPerRound + i + 1,
    );
    let table = 0;
    for (let i = 0; i < rotation.length / 2; i++) {
      let a = rotation[i],
        b = rotation[rotation.length - 1 - i];
      if (!a || !b) continue;
      if ((round + i) % 2 === 0) [a, b] = [b, a];
      if (data.kind === 'teams' && Number(a.slice(1)) > Number(b.slice(1))) [a, b] = [b, a];
      table++;
      const matchId = `r${round}m${table}`;
      e.assignments.push({
        id: `${matchId}o`,
        round,
        table,
        room: data.kind === 'teams' ? 'open' : 'pairs',
        ns: a,
        ew: b,
        boards,
        matchId,
      });
      if (data.kind === 'teams')
        e.assignments.push({
          id: `${matchId}c`,
          round,
          table,
          room: 'closed',
          ns: b,
          ew: a,
          boards,
          matchId,
        });
    }
    rotation.splice(1, 0, rotation.pop()!);
  }
  if ((data.movementPlan || data.rankingMode === 'double') && !data.rounds) {
    e.participants = e.participants.map((p, i) => ({
      ...p,
      group: i < e.participants.length / 2 ? 'NS' : 'EW',
    }));
  }
  let boardCount = data.rounds * data.boardsPerRound;
  if (data.movementPlan && data.rounds) {
    const plan = (() => {
      try {
        return buildMovement(e, data.movementPlan);
      } catch (error) {
        throw new DomainError((error as Error).message);
      }
    })();
    e.participants = plan.participants;
    e.assignments = plan.assignments;
    boardCount = plan.boardCount;
    e.movementImported = true;
    e.movementDescription = `${plan.option.label}；${plan.option.note}`;
  }
  e.boards = Array.from({ length: boardCount }, (_, i) => emptyBoard(i + 1, e));
  e.audit = [
    {
      at: now,
      action: '建立賽事',
      reason: data.rounds ? '固定圈次賽程' : '待設定賽程',
      revision: 1,
    },
  ];
  return e;
}
