import { createHash, randomBytes } from 'node:crypto';

export function clubTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function issueClubToken() {
  const token = randomBytes(32).toString('hex');
  return { token, hash: clubTokenHash(token) };
}

export function clubPath(eventId: string, token: string) {
  return `/club?event=${encodeURIComponent(eventId)}#${token}`;
}
