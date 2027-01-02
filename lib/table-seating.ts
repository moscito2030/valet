import { seatNames } from './board-labels';
import { DomainError } from './domain-error';
import { resultKey, type Assignment, type BridgeEvent, type Participant, type ScoreRecorder, type Seat, type SeatingSubmission } from './model';
import { tableDeviceLabel } from './table-device';
import { directions, pairNames, sides } from './table-names';
import { validateInterleavedLineups } from './team-movement';

export type Side = typeof sides[number];
export const seatSide = (seat: Seat) => seat === 'N' || seat === 'S' ? 'ns' : 'ew';
export type Candidate = { name: string; occupied?: string };

export function teamNames(team: Participant) {
  return team.players.split('、').map(s => s.trim()).filter(Boolean);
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
  return teamNames(team).map(name => ({ name, occupied: occupied.get(name) }));
}

// Pair phones share the table identity for lineup changes, but each advances
// only its own seating revision. A tablet still edits the whole table.
export function seatingRevision(a: Assignment, identity: number, side?: Side) {
  return side ? Math.max(identity, a.seating?.[side]?.revision ?? 0) : identity;
}

export function seatingOptions(event: BridgeEvent, a: Assignment, identity: number, side?: Side) {
  const ns = event.participants.find(p => p.id === a.ns);
  const ew = event.participants.find(p => p.id === a.ew);
  if (!ns || !ew || ns === ew || !a.boards.length || (side && event.kind !== 'pairs')) return;
  const completed = side ? !!a.seating?.[side] : event.kind === 'teams' ? !!a.seating : !!a.seating?.recorderSeat;
  const base = {
    side, revision: seatingRevision(a, identity, side),
    recorderSeat: side ? undefined : a.seating?.recorderSeat,
    completed,
    // EW often opens the phone only after NS has entered every score.
    prompt: !completed && (!!side || !a.boards.some(board => event.results[resultKey(a.id, board)])),
  };
  if (event.kind === 'teams') return {
    ...base, swapped: undefined, ns: teamPlayers(event, a, ns), ew: teamPlayers(event, a, ew),
  };

  const players = (p: Participant): Candidate[] => pairNames(p).map(name => ({ name }));
  const options = {
    ...base,
    ns: side === 'ew' ? [] : players(ns), ew: side === 'ns' ? [] : players(ew),
    swapped: {} as Partial<Record<Side, boolean>>,
  };
  // Left/right belongs to a pair, but the recorder follows the physical tablet.
  // Skip rounds in which only the opponent confirmed.
  for (const axis of side ? [side] : sides) {
    const seated = a.seating?.[axis];
    if (seated) {
      options.swapped[axis] = seated.swapped;
      continue;
    }
    let last: Assignment | undefined;
    let oldSide: Side = axis;
    for (const row of event.assignments) {
      if (row.round >= a.round || (last && row.round <= last.round)) continue;
      const previous = row.ns === a[axis] ? 'ns' : row.ew === a[axis] ? 'ew' : undefined;
      if (previous && row.seating?.[previous]) {
        last = row;
        oldSide = previous;
      }
    }
    const swapped = last?.seating?.[oldSide]?.swapped ?? false;
    options.swapped[axis] = swapped;
    const seat = last?.seating?.recorderSeat;
    if (!side && last?.round === a.round - 1 && String(last.table) === String(a.table) && seat && seatSide(seat) === oldSide) {
      const position = directions[oldSide][0] === seat ? 0 : 1;
      const index = swapped ? 1 - position : position;
      if (options[axis][index].name) options.recorderSeat = directions[axis][position];
    }
  }
  return options;
}

export function seatTable(event: BridgeEvent, a: Assignment, command: SeatingSubmission, side?: Side) {
  const { seating, recorderSeat } = command;
  const options = seatingOptions(event, a, command.revision, side);
  if (!options) throw new DomainError('本桌尚無可收分安排', 409);
  if (side) {
    if (!('swap' in seating) || recorderSeat) throw new DomainError('只能登記本方入座', 403);
    a.seating = { ...a.seating, [side]: { swapped: seating.swap, revision: event.revision + 1 } };
    return;
  }
  if (!recorderSeat) throw new DomainError('請點選負責輸入的人');
  if ('swapped' in seating && event.kind === 'pairs') {
    a.seating = { recorderSeat, ns: { swapped: seating.swapped.ns }, ew: { swapped: seating.swapped.ew } };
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

export function recorderName(event: Pick<BridgeEvent, 'kind' | 'participants'>, a: Assignment, submitted?: ScoreRecorder) {
  const seat = submitted?.seat ?? a.seating?.recorderSeat;
  if (!seat) return;
  const side = seatSide(seat);
  const participant = event.participants.find(p => p.id === a[side]);
  let name = a.playerNames?.[seat];
  if (submitted && participant) {
    const roster = event.kind === 'pairs' ? pairNames(participant) : teamNames(participant);
    name = submitted.sortedIndex === null ? undefined : roster.sort()[submitted.sortedIndex];
  } else if (event.kind === 'pairs' && participant) {
    const first = directions[side][0] === seat;
    name = pairNames(participant)[first !== !!a.seating?.[side]?.swapped ? 0 : 1];
  }
  return name || `未登記（${seatNames[seat]}）`;
}
