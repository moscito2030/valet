import {
  activeDeskMembers,
  invalidClubLink,
  occupiedPairs,
  openRegistration,
  registrationClosed,
  registrationIdentity,
} from '../club-registration';
import type { BridgeEvent } from '../model';

export type RegistrationStage = Pick<
  BridgeEvent,
  'kind' | 'club' | 'participants' | 'revision' | 'stageName'
> & { jungle?: Pick<NonNullable<BridgeEvent['jungle']>, 'registration' | 'hashes'> };

// Only the dedicated registration endpoints can return a desk roster.
export function redactedClub(club: NonNullable<BridgeEvent['club']>, director: boolean) {
  const { enabled, mode, confirmations, finalized, publishedAssignments } = club;
  return {
    enabled,
    mode,
    confirmations,
    finalized,
    publishedAssignments,
    tokens: director
      ? Object.fromEntries(Object.keys(club.tokens).map((id) => [id, 'issued']))
      : {},
    ...(director && {
      // Only directors need to know when to load the separate registration roster.
      ...(club.openRegistration && { hasOpenRegistration: true }),
      seats: club.seats,
      firstRoundPaired: club.firstRoundPaired,
      registrationClosed: club.registrationClosed,
    }),
  };
}

export function stageExport(
  event: Pick<BridgeEvent, 'club' | 'jungle' | 'teamFormat' | 'id' | 'stageName' | 'date' | 'participants' | 'assignments' | 'results'>,
) {
  // A raw or revealed cup must never be serialized as a generic club snapshot.
  if (event.teamFormat === 'jungle') {
    const { id, stageName, date, participants, assignments, results, jungle } = event;
    const roster = jungle?.registration?.rows.map(row => row.name) ?? jungle?.roster;
    return {
      id, stageName, date, participants, assignments, results,
      ...(jungle && { jungle: { settings: jungle.settings, ...(!jungle.players.length && { roster }) } }),
    };
  }
  return event.club ? { ...event, club: redactedClub(event.club, false) } : event;
}

export function directorRegistration(event: RegistrationStage) {
  const registration = event.club?.openRegistration;
  return {
    revision: event.revision,
    registrationClosed: registrationClosed(event),
    firstRoundPaired: !!event.club?.firstRoundPaired,
    openRegistration: registration
      ? {
          maxPairs: registration.maxPairs,
          occupiedPairs: occupiedPairs(event, registration),
          issueVersion: registration.issueVersion,
          members: activeDeskMembers(registration).map(
            ({ id, name, tokenHash, version, wantedMemberId }) => ({
              id,
              name,
              hasPhone: !!tokenHash,
              version,
              wantedMemberId,
            }),
          ),
        }
      : null,
  };
}

export function playerRegistration(event: RegistrationStage, hash: string, cookieHash?: string) {
  const registration = openRegistration(event);
  const publicLink = hash === registration.publicTokenHash;
  const identity = registrationIdentity(event, publicLink ? cookieHash : hash);
  const occupied = occupiedPairs(event, registration);
  const closed = registrationClosed(event);
  const base = {
    stageName: event.stageName,
    registrationClosed: closed,
    maxPairs: registration.maxPairs,
    occupiedPairs: occupied,
  };
  if (!identity) {
    if (!publicLink) invalidClubLink();
    const status = closed ? 'closed' : occupied >= registration.maxPairs ? 'full' : 'open';
    return { ...base, status, v: `${event.revision}.public` } as const;
  }
  if (identity.kind === 'pair') {
    const { id, name } = identity.pair;
    return {
      ...base,
      status: 'pair',
      participantId: id,
      pairName: name,
      nameVersion: registration.nameVersions?.[id] ?? 0,
      v: `${event.revision}.${id}`,
    } as const;
  }
  const { id, name, version, wantedMemberId, lastNotice } = identity.member;
  return {
    ...base,
    status: 'desk',
    v: `${event.revision}.${id}`,
    member: { id, name, version, wantedMemberId, lastNotice },
    members: activeDeskMembers(registration).map((m) => ({
      id: m.id,
      name: m.name,
      wantsMe: m.wantedMemberId === id,
    })),
  } as const;
}

export type PlayerRegistration = ReturnType<typeof playerRegistration>;
