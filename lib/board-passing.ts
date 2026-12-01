import type { Assignment, BridgeEvent } from './model';

export type BoardPassingAssignment = Pick<Assignment, 'round' | 'table' | 'boards'>;
type BoardPassingSchedule = Pick<BridgeEvent, 'rounds' | 'participants'> & {
  assignments: readonly BoardPassingAssignment[];
};
export type BoardPassingLocation =
  | { kind: 'table'; table: string }
  | { kind: 'relay'; relay: '甲' | '乙' };
type BoardPassingGuide = {
  send: { boards: number[]; to: BoardPassingLocation };
  receive: { boards: number[]; from: BoardPassingLocation };
};
type Packet = { boards: number[]; visits: Map<number, string> };
type Hop = { from: string; to: string; duration: number };

function boardSchedule(assignments: readonly BoardPassingAssignment[], rounds: number) {
  const byRound = new Map<number, Map<string, Packet>>();
  const packets = new Map<string, Packet>();
  const packetByBoard = new Map<number, Packet>();
  for (const assignment of assignments) {
    const { round } = assignment;
    const table = String(assignment.table);
    const boards = [...assignment.boards].sort((a, b) => a - b);
    if (
      !Number.isInteger(round) || round < 1 || round > rounds || !table.trim() || !boards.length ||
      boards.some((board, i) => !Number.isSafeInteger(board) || board < 1 || board === boards[i - 1])
    )
      return;

    const key = boards.join(',');
    const packet = packets.get(key) ?? { boards, visits: new Map<number, string>() };
    const tables = byRound.get(round) ?? new Map<string, Packet>();
    // A repeated packet in a round requires copies or sharing. Overlapping
    // packets likewise don't identify one set of boards to pass together.
    if (
      tables.has(table) || packet.visits.has(round) ||
      boards.some((board) => packetByBoard.has(board) && packetByBoard.get(board) !== packet)
    )
      return;
    tables.set(table, packet);
    packet.visits.set(round, table);
    byRound.set(round, tables);
    packets.set(key, packet);
    for (const board of boards) packetByBoard.set(board, packet);
  }
  return { byRound, packets };
}

function boardHops(packets: Iterable<Packet>) {
  const outgoing = new Map<string, Hop>();
  const incoming = new Map<string, Hop>();
  for (const { visits } of packets) {
    const ordered = [...visits].sort(([a], [b]) => a - b);
    for (let i = 1; i < ordered.length; i++) {
      const [before, from] = ordered[i - 1];
      const [after, to] = ordered[i];
      const duration = after - before;
      const known = outgoing.get(from);
      if (known) {
        if (known.to !== to || known.duration !== duration) return;
      } else {
        if (incoming.has(to)) return;
        const hop = { from, to, duration };
        outgoing.set(from, hop);
        incoming.set(to, hop);
      }
    }
  }
  return { outgoing, incoming };
}

export function boardPassingGuides({ assignments, rounds, participants }: BoardPassingSchedule) {
  const tableCount = Math.floor(participants.length / 2);
  if (rounds < 2 || tableCount < 2 || assignments.length !== rounds * tableCount) return;
  const schedule = boardSchedule(assignments, rounds);
  if (!schedule) return;
  const { byRound, packets } = schedule;
  const firstRound = byRound.get(1);
  if (!firstRound || firstRound.size !== tableCount || byRound.size !== rounds) return;
  for (const tables of byRound.values()) {
    if (tables.size !== tableCount || [...tables.keys()].some((table) => !firstRound.has(table))) return;
  }

  const hops = boardHops(packets.values());
  if (!hops || hops.outgoing.size !== tableCount) return;
  const { outgoing, incoming } = hops;
  // Name the relay legs in travel order, starting at the lowest table.
  // Consecutive idle rounds on one leg use the same physical relay.
  const first = [...firstRound.keys()].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : Number(a > b)),
  )[0];
  const sendTo = new Map<string, BoardPassingLocation>();
  const receiveFrom = new Map<string, BoardPassingLocation>();
  const relays = ['甲', '乙'] as const;
  let relayIndex = 0;
  let table = first;
  do {
    const { to, duration } = outgoing.get(table)!;
    if (duration === 1) {
      sendTo.set(table, { kind: 'table', table: to });
      receiveFrom.set(to, { kind: 'table', table });
    } else {
      const relay = relays[relayIndex++];
      if (!relay) return;
      const location = { kind: 'relay', relay } as const;
      sendTo.set(table, location);
      receiveFrom.set(to, location);
    }
    table = to;
  } while (table !== first);
  if (sendTo.size !== tableCount) return;

  const guides = new Map<number, Map<string, BoardPassingGuide>>();
  for (let round = 1; round <= rounds; round++) {
    const nextTables = byRound.get(round + 1);
    const tables = new Map<string, BoardPassingGuide>();
    for (const [table, packet] of byRound.get(round)!) {
      const out = outgoing.get(table)!;
      const into = incoming.get(table)!;
      const arrives = round + out.duration;
      const leaves = round - into.duration;
      // Check both sides at every visit, including packets already on a
      // relay at the start or left on one at the end of the schedule.
      if (
        (arrives <= rounds && packet.visits.get(arrives) !== out.to) ||
        (leaves >= 1 && packet.visits.get(leaves) !== into.from)
      ) return;
      if (nextTables) {
        tables.set(table, {
          send: { boards: packet.boards, to: sendTo.get(table)! },
          receive: {
            boards: nextTables.get(table)!.boards,
            from: receiveFrom.get(table)!,
          },
        });
      }
    }
    if (nextTables) guides.set(round, tables);
  }
  return guides;
}
