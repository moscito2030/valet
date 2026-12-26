import { DomainError } from '../domain-error';
import { normalizeLead } from '../lead-mismatches';
import type { BridgeEvent, ResultInput } from '../model';
import type { JungleSettings, JungleState, JunglePlayer } from '../jungle';

export const jungleTiming = { vp: 'round', contract: 'round', hands: 'manual' } as const;

export function validJungleLead({ level, lead }: ResultInput) {
  return level === 0 ? !lead : !!normalizeLead(lead);
}

export function configureJungle(event: BridgeEvent, settings: JungleSettings) {
  event.jungle = { settings, players: [], spies: {}, hashes: {}, votes: {}, voting: false };
  event.club = { enabled: true, tokens: {}, confirmations: {}, finalized: [] };
  event.rounds = settings.totalRounds;
  event.boardsPerRound = event.maxBoardNumber = settings.boardsPerRound;
  event.teamMethod = 'bam';
  event.bam = { win: settings.winPoints, draw: settings.tiePoints, loss: settings.lossPoints };
  event.byeVp = settings.boardsPerRound * settings.tiePoints;
  event.publicTiming = { ...jungleTiming };
}

export function junglePairs(players: JunglePlayer[], round: number) {
  const [first, ...rest] = players;
  const [partner] = rest.splice((round - 1) % 3, 1);
  return { open: [first, partner], closed: rest };
}

export function junglePlayer(cup: JungleState | undefined, hash: string) {
  const player = cup?.players.find((p) => cup.hashes[p.id] === hash);
  if (!player) throw new DomainError('個人連結已失效，請洽裁判', 403);
  return player;
}

export function jungleSeat(event: BridgeEvent, player: JunglePlayer, round = event.currentRound) {
  if (!round) return;
  const pairs = junglePairs(
    event.jungle!.players.filter((p) => p.team === player.team),
    round,
  );
  const room = pairs.open.some((p) => p.id === player.id) ? 'open' : 'closed';
  const partner = pairs[room].find((p) => p.id !== player.id)!;
  const table = event.assignments.find(
    (a) => a.room === room && a.round === round && (a.ns === player.team || a.ew === player.team),
  );
  return { partner, table };
}
