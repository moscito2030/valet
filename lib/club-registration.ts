import { DomainError } from './domain-error';
import type { BridgeEvent, ClubOpenRegistration } from './model';

type Stage = Pick<BridgeEvent, 'club' | 'participants' | 'kind'>;

export function activeDeskMembers(registration: ClubOpenRegistration) {
  return registration.members.filter((member) => !member.participantId);
}

export function occupiedPairs(
  event: Pick<Stage, 'participants'>,
  registration: ClubOpenRegistration,
) {
  return event.participants.length + Math.ceil(activeDeskMembers(registration).length / 2);
}

export function registrationClosed(event: Pick<Stage, 'club'>) {
  return !!(event.club?.registrationClosed || event.club?.firstRoundPaired);
}

export function openRegistration(event: Stage) {
  const club = event.club;
  if (event.kind !== 'pairs' || !club?.enabled || club.mode !== 'pair' || !club.openRegistration)
    throw new DomainError('此賽段未開放自由報名', 403, 'club-link-invalid');
  return club.openRegistration;
}

// The canonical pair card must still exist, even for a matched member's own link.
export function registrationIdentity(event: Stage, hash?: string) {
  if (!hash) return;
  const registration = openRegistration(event);
  const member = registration.members.find((m) => m.tokenHash === hash);
  if (member && !member.participantId) return { kind: 'desk' as const, member };
  const tokens = event.club!.tokens;
  const id = member?.participantId ?? Object.keys(tokens).find((id) => tokens[id] === hash);
  const pair = id && tokens[id] && event.participants.find((p) => p.id === id);
  if (pair) return { kind: 'pair' as const, pair, member };
}

export function invalidClubLink(): never {
  throw new DomainError('連結已失效，請洽裁判', 403, 'club-link-invalid');
}
