import { DomainError } from '../domain-error';
import type { JungleState } from '../jungle';
import type { BridgeEvent } from '../model';

type Stage = Pick<BridgeEvent, 'revision' | 'stageName' | 'club'> & {
  jungle?: Pick<JungleState, 'registration' | 'hashes'>;
};

export function jungleRegistrationLink(event: Stage, hash: string) {
  const registration = event.jungle?.registration;
  if (!registration || registration.publicTokenHash !== hash)
    throw new DomainError('連結已失效，請重新掃描公開報名 QR', 403, 'club-link-invalid');
  return registration;
}

export function jungleIdentityForSignup(event: Stage, hash?: string) {
  if (!hash || !event.jungle?.registration) return;
  if (Object.values(event.jungle.hashes).includes(hash)) return 'drawn';
  return event.jungle.registration.rows.find((row) => row.tokenHash === hash);
}

export function jungleSignupView(event: Stage, hash: string, remembered?: string) {
  const publicLink = event.jungle?.registration?.publicTokenHash === hash;
  const person = jungleIdentityForSignup(event, publicLink ? remembered : hash);
  const registrationClosed = !!event.club?.registrationClosed;
  const base = { jungle: true, stageName: event.stageName, registrationClosed } as const;
  if (person === 'drawn')
    return { ...base, status: 'drawn', v: event.revision + '.drawn' } as const;
  if (person) {
    const { name, version } = person;
    return { ...base, status: 'waiting', name, version, v: event.revision + '.waiting' } as const;
  }
  const registration = jungleRegistrationLink(event, hash);
  const status = registrationClosed ? 'closed' : registration.rows.length >= 128 ? 'full' : 'open';
  return { ...base, status, v: event.revision + '.public' } as const;
}

export type JungleSignupView = ReturnType<typeof jungleSignupView>;

export function directorJungleRoster(event: BridgeEvent) {
  const { roster, registration } = event.jungle!;
  return {
    revision: event.revision,
    roster: roster ?? [],
    registration: registration && {
      closed: !!event.club?.registrationClosed,
      issueVersion: registration.issueVersion,
      rows: registration.rows.map(({ id, name, version }) => ({ id, name, version })),
    },
  };
}
export type DirectorJungleRoster = ReturnType<typeof directorJungleRoster>;

// The download uses the saved names, never a pending draft or private row data.
export function jungleExportData(
  settings: JungleState['settings'],
  source: Pick<JungleState, 'roster' | 'registration'> | DirectorJungleRoster,
  drawn: boolean,
) {
  if (drawn) return { settings };
  const roster = source.registration?.rows.map(({ name }) => name) ?? source.roster;
  return { settings, roster };
}
