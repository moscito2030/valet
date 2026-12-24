import { knockoutExemptAssignments } from './knockout-status';
import type { BridgeEvent } from './model';
import { clubAccepted, clubAssignmentFinalized, clubConfirmationKey } from './club-confirmation';
import { segments, knockoutRoundReady } from './knockout';
import { swissRoundComplete } from './swiss';

type RoundEvent = Pick<
  BridgeEvent,
  'assignments' | 'results' | 'club' | 'rounds' | 'participants' | 'swiss' | 'knockout'
>;

function scheduledRounds(event: RoundEvent) {
  return new Set(segments(event.knockout!).filter(s =>
    !['walkover', 'forfeit', 'withdrawal'].includes(s.match.decision?.method ?? '')
  ).map(s => s.slot));
}
export function nextScheduledRound(event: RoundEvent, current: number) {
  if (!event.knockout) return current + 1;
  return Math.min(event.rounds + 1, ...[...scheduledRounds(event)].filter((round) =>
    round > current && !event.club?.finalized.includes(round)));
}
export function previousScheduledRound(event: RoundEvent, current: number) {
  if (!event.knockout) return current - 1;
  return Math.max(0, ...[...scheduledRounds(event)].filter((round) => round < current));
}

export function roundStartProblem(event: RoundEvent, round: number): string | null {
  if (round < 1 || round > event.rounds) return '沒有下一圈。';
  if (!event.assignments.some((a) => a.round === round)) return '請先安排這一圈的賽程。';
  if (!knockoutRoundReady(event, round)) return '這一圈仍有對戰雙方未確定，請先確認前一輪勝負。';
  if (event.swiss && !swissRoundComplete(event, round)) return '請先完整公布這一圈對戰與輪空。';
  return null;
}

export function unsettledRoundsBefore(event: RoundEvent, round: number): number[] {
  if (!event.club?.enabled) return [];
  const exempt = knockoutExemptAssignments(event);
  return [...new Set(event.assignments.filter((a) => a.round < round).map((a) => a.round))]
    .filter((r) => !event.club!.finalized.includes(r) && event.assignments.some((a) => a.round === r && !exempt.has(a.id) && !event.club!.publishedAssignments?.includes(a.id)))
    .sort((a, b) => a - b);
}

export function clubRoundReady(event: RoundEvent, round: number, accepted = (a: BridgeEvent['assignments'][number]) => clubAccepted(event, a)): boolean {
  if (
    !event.club?.enabled ||
    event.club.finalized.includes(round) ||
    roundStartProblem(event, round)
  )
    return false;
  const exempt = knockoutExemptAssignments(event);
  return event.assignments.filter((a) => a.round === round).every((a) => exempt.has(a.id) || clubAssignmentFinalized(event, a) || accepted(a));
}

export function roundHasActivity(
  event: RoundEvent & Partial<Pick<BridgeEvent, 'audit'>>,
  round: number,
): boolean {
  const tables = event.assignments.filter((a) => a.round === round);
  const ids = new Set(tables.map((a) => a.id));
  return (
    !!event.club?.finalized.includes(round) ||
    Object.values(event.results).some((r) => ids.has(r.assignmentId)) ||
    tables.some((a) => !!event.club?.confirmations[clubConfirmationKey(event, a)]) ||
    !!event.audit?.some((entry) =>
      entry.changes?.some(
        (change) =>
          ids.has(change.before?.assignmentId ?? '') || ids.has(change.after?.assignmentId ?? ''),
      ),
    )
  );
}
