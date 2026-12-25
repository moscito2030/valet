import { seatNames } from './board-labels';
import { DomainError } from './domain-error';
import type { Assignment, BridgeEvent, Participant, Seat, SeatingSubmission } from './model';
import { tableDeviceLabel } from './table-device';
import { splitPairNames } from './table-names';
import { validateInterleavedLineups } from './team-movement';

export const directions = { ns: ['N', 'S'], ew: ['E', 'W'] } as const;
export const sides = ['ns', 'ew'] as const;
export type Side = typeof sides[number];
export const seatSide = (seat: Seat) => seat === 'N' || seat === 'S' ? 'ns' : 'ew';
export type Candidate = { name: string; occupied?: string };

function pairNames(p: Participant) {
  const names = splitPairNames(p.players.trim() || p.name);
  return names.length === 2 ? names : [p.players.trim() ? names[0] : '', ''];
}

function teamPlayers(event: BridgeEvent, a: Assignment, team: Participant): Candidate[] {
  const occupied = new Map<string, string>();
  for (const other of event.assignments) {
    if (other.id === a.id || other.round !== a.round) continue;
    for (const side of sides) {
      if (other[side] !== team.id) continue;
      for (const seat of directions[side]) {
        const name = other.playerNames?.[seat];
        if (name) occupied.set(name, tableDeviceLabel(event, other));
      }
    }
  }
  return team.players.split('、').map(s => s.trim()).filter(Boolean)
    .map(name => ({ name, occupied: occupied.get(name) }));
}

export function seatingOptions(event: BridgeEvent, a: Assignment, revision: number) {
  const ns = event.participants.find(p => p.id === a.ns);
  const ew = event.participants.find(p => p.id === a.ew);
  if (!ns || !ew || ns === ew || !a.boards.length) return;
  const base = { revision, completed: !!a.seating, recorderSeat: a.seating?.recorderSeat };
  if (event.kind === 'teams') return {
    ...base, swapped: undefined, ns: teamPlayers(event, a, ns), ew: teamPlayers(event, a, ew),
  };

  const players = (p: Participant): Candidate[] => pairNames(p).map(name => ({ name }));
  const options = { ...base, ns: players(ns), ew: players(ew), swapped: { ns: false, ew: false } };
  if (a.seating) return { ...options, swapped: a.seating.swapped ?? options.swapped };

  // Left/right belongs to a pair, but the recorder follows the physical tablet.
  const history = event.assignments.filter(row => row.round < a.round && row.seating)
    .sort((x, y) => y.round - x.round);
  const last = history.find(row => row.round === a.round - 1 && String(row.table) === String(a.table));
  const seat = last?.seating?.recorderSeat;
  for (const side of sides) {
    const row = history.find(row => row.ns === a[side] || row.ew === a[side]);
    if (!row) continue;
    const oldSide = row.ns === a[side] ? 'ns' : 'ew';
    options.swapped[side] = !!row.seating?.swapped?.[oldSide];
    if (row === last && seat && seatSide(seat) === oldSide) {
      const position = directions[oldSide][0] === seat ? 0 : 1;
      const index = options.swapped[side] ? 1 - position : position;
      if (options[side][index].name) options.recorderSeat = directions[side][position];
    }
  }
  return options;
}

export function seatTable(event: BridgeEvent, a: Assignment, command: SeatingSubmission) {
  const { seating, recorderSeat } = command;
  const options = seatingOptions(event, a, command.revision);
  if (!options) throw new DomainError('本桌尚無可收分安排', 409);
  if ('swapped' in seating && event.kind === 'pairs') {
    a.seating = { recorderSeat, swapped: seating.swapped };
    return;
  }
  if (!('players' in seating) || event.kind !== 'teams') throw new DomainError('入座資料不符');
  const names: Partial<Record<Seat, string>> = {};
  for (const side of sides) {
    const roster = options[side];
    const picked = new Set<string>();
    for (const seat of directions[side]) {
      const index = seating.players[seat];
      const player = index === null ? null : roster[index];
      if (player === undefined || player?.occupied || (player && picked.has(player.name)))
        throw new DomainError('賽員已入座或不在名單內，請重新選擇', 409);
      if (player) picked.add(player.name);
      names[seat] = player?.name ?? '';
    }
    if (picked.size < Math.min(2, roster.filter(p => !p.occupied).length))
      throw new DomainError('請選擇上場的人', 409);
  }
  a.playerNames = names;
  try { validateInterleavedLineups(event.assignments); }
  catch (error) { throw new DomainError((error as Error).message, 409); }
  a.seating = { recorderSeat };
}

// Director changes to an existing lineup must not credit a substitute.
export function updateLineup(a: Assignment, names: Record<Seat, string>) {
  const seat = a.seating?.recorderSeat;
  if (a.seating && seat) {
    const name = a.playerNames?.[seat];
    a.seating.recorderSeat = name ? directions[seatSide(seat)].find(s => names[s] === name)
      : names[seat] ? undefined : seat;
  }
  a.playerNames = names;
}

export function recorderName(event: Pick<BridgeEvent, 'kind' | 'participants'>, a: Assignment) {
  const seat = a.seating?.recorderSeat;
  if (!seat) return;
  const side = seatSide(seat);
  const participant = event.participants.find(p => p.id === a[side]);
  const first = directions[side][0] === seat;
  const name = event.kind === 'pairs' && participant
    ? pairNames(participant)[first !== !!a.seating?.swapped?.[side] ? 0 : 1]
    : a.playerNames?.[seat];
  return name || `未登記（${seatNames[seat]}）`;
}
