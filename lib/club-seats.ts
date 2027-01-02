import { boardRange } from './board-groups';
import { activeDeskMembers } from './club-registration';
import type { BridgeEvent, ClubSeat } from './model';
import { stageRules } from './stage-lifecycle';
import { pairNames, splitPairNames } from './table-names';

export { seatCountProblem } from './model';

export function canSetupSeats(event: Parameters<typeof stageRules>[0] & Pick<BridgeEvent, 'kind'>) {
  const { club } = event;
  if (
    event.kind !== 'pairs' ||
    club?.mode === 'table' ||
    club?.firstRoundPaired ||
    event.assignments.length ||
    event.swiss ||
    event.knockout
  )
    return false;
  const rules = stageRules(event);
  return club?.seats
    ? rules.phase === 'preparing'
    : rules.canSetupParticipants && !event.participants.length;
}

export function seatPairName(names: [string, string]) {
  return names.map((value) => value.trim()).join(' / ');
}

export function seatNameProblem(names: [string, string]) {
  const name = seatPairName(names);
  const parsed = splitPairNames(name);
  if (parsed.length !== 2 || names.some((value, i) => parsed[i] !== value.trim()))
    return '請填寫兩個姓名';
  return name.length > 60 ? '搭檔名稱最多 60 字元' : null;
}

export function seatNames(
  event: Pick<BridgeEvent, 'participants'>,
  seat: ClubSeat,
): [string, string] | null {
  const pair = event.participants.find((p) => p.id === seat.participantId);
  if (!pair) return null;
  const [first, second] = pairNames(pair);
  return first && second ? [first, second] : null;
}

export function seatPairingProblem(event: Pick<BridgeEvent, 'club' | 'participants'>, deskCount?: number) {
  const open = event.club?.openRegistration;
  const count = deskCount ?? (open && activeDeskMembers(open).length);
  if (count) return `配對區還有 ${count} 人尚未配對，請先配對或移出`;
  if (!event.club?.seats || event.club.firstRoundPaired) return null;
  const missing = event.club.seats.filter((seat) => !seatNames(event, seat));
  return missing.length ? `請先填寫位子 ${boardRange(missing.map((s) => s.number))} 的姓名` : null;
}
