import type { Assignment, BridgeEvent, TabletGrant } from './model';
import { isInterleaved } from './team-movement';

type Schedule = Pick<BridgeEvent, 'kind' | 'teamMovement' | 'assignments' | 'knockout'>;
type Seat = Pick<Assignment, 'table' | 'room'>;

// In an interleaved movement, room is a comparison role, not a physical room.
const separateRooms = (event: Schedule) =>
  event.kind === 'teams' && !event.teamMovement && !isInterleaved(event.assignments);
const keyFor = (a: Seat, rooms: boolean) =>
  JSON.stringify([String(a.table), rooms ? a.room : 'table']);
const labelFor = (a: Seat, rooms: boolean) =>
  `第 ${a.table} 桌${rooms && a.room === 'open' ? ' · 開室' : rooms && a.room === 'closed' ? ' · 閉室' : ''}`;

export const tableDeviceKey = (event: Schedule, a: Assignment) => keyFor(a, separateRooms(event));

export function tableDeviceLabel(event: Schedule, a: Assignment) {
  return labelFor(a, separateRooms(event));
}

export function tableDevices(event: Schedule) {
  const rooms = separateRooms(event);
  // A first-round bye can leave a physical table unused until a later round.
  const seats = event.knockout
    ? event.knockout.rounds.flatMap(r => r.matches.filter(m => m.dealSet).flatMap(m =>
        (['open','closed'] as const).map(room => ({table:m.table,room}))))
    : event.assignments;
  return [
    ...new Map(
      seats.map((a) => [
        keyFor(a, rooms),
        { key: keyFor(a, rooms), label: labelFor(a, rooms) },
      ]),
    ).values(),
  ];
}

export function pairingOrder(devices: ReturnType<typeof tableDevices>) {
  return [...devices].sort((a, b) => {
    const [tableA, roomA] = JSON.parse(a.key);
    const [tableB, roomB] = JSON.parse(b.key);
    return tableA.localeCompare(tableB, 'zh-TW', { numeric: true }) ||
      Number(roomA === 'closed') - Number(roomB === 'closed');
  });
}

export function fixedTables(event: Pick<BridgeEvent,
  'club' | 'chicago' | 'jungle' | 'teamFormat' | 'status' | 'stageArchived' | 'competition'>) {
  return !!event.club?.enabled && event.club.mode === 'table' && !event.chicago && !event.jungle &&
    event.teamFormat !== 'jungle' && event.status !== 'finished' && !event.stageArchived && !event.competition?.archived;
}

export function clubDevice(event: BridgeEvent, tokenHash: string, tablet?: TabletGrant) {
  if (tablet && !fixedTables(event)) return;
  if (tablet && tokenHash === 'tablet') return tablet.key;
  const key = Object.entries(event.club?.tokens ?? {}).find(([, hash]) => hash === tokenHash)?.[0];
  if (tablet) return key === tablet.key ? key : undefined;
  if (key || event.club?.mode !== 'pair') return key;
  const linked = event.club.openRegistration?.members.find(m => m.tokenHash === tokenHash)?.participantId;
  return linked && event.club.tokens[linked] ? linked : undefined;
}

export function deviceAssignment(event: Schedule, key: string, round: number) {
  const rooms = separateRooms(event);
  const rows = event.assignments.filter((a) => a.round === round && keyFor(a, rooms) === key);
  // Fail closed if an imported schedule ambiguously maps two seats to one device.
  return rows.length === 1 ? rows[0] : undefined;
}

export function validDeviceSchedule(event: Schedule) {
  const rooms = separateRooms(event);
  const keys = event.assignments.map((a) => `${a.round}:${keyFor(a, rooms)}`);
  return keys.length === new Set(keys).size;
}
