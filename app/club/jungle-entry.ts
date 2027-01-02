import { api } from '@/components/scoreboard-shared';
import type { JungleSignupView } from '@/lib/read-models/jungle-registration';

export type Pending = { requestId: string; recoveryKey: string };
export type JungleReply = JungleSignupView & {
  personalToken?: string;
  remembered?: boolean;
  pendingMatches?: boolean;
  conflict?: boolean;
};

export function jungleEntry(id: string, token: string) {
  return {
    url: '/api/club/' + encodeURIComponent(id) + '/registration',
    pendingKey: 'valet:club-signup:' + id,
    token,
  };
}

type Link = ReturnType<typeof jungleEntry>;

export function pendingEntry(link: Link): Pending | undefined {
  try {
    const saved = localStorage.getItem(link.pendingKey);
    if (saved) return JSON.parse(saved);
  } catch {
    // Private links can still open with storage disabled.
  }
}

export function saveEntry(link: Link) {
  const saved = pendingEntry(link);
  if (saved) return saved;
  const entry = { requestId: crypto.randomUUID(), recoveryKey: crypto.randomUUID() };
  try {
    localStorage.setItem(link.pendingKey, JSON.stringify(entry));
    if (pendingEntry(link)?.recoveryKey === entry.recoveryKey) return entry;
  } catch {
    // Never send an unrecoverable signup.
  }
  throw Object.assign(new Error('無法儲存報名資料，請重試或洽裁判'), { status: 400 });
}

export function clearEntry(link: Link, pending?: Pending) {
  if (pending && pendingEntry(link)?.recoveryKey === pending.recoveryKey)
    localStorage.removeItem(link.pendingKey);
}

export function resumeEntry(link: Link, pending = pendingEntry(link)) {
  return api<JungleReply>(link.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + link.token, 'X-Valet-Club-Entry': '1' },
    body: JSON.stringify({ action: 'resume', pending }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
}

// Both the waiting page and direct personal cards must finish a cookie round trip
// before showing a new identity. A private bearer alone cannot confirm the cookie.
export async function rememberEntry(link: Link) {
  const pending = pendingEntry(link);
  let reply = await resumeEntry(link, pending);
  if (!reply.remembered && !reply.conflict) reply = await resumeEntry(link, pending);
  if (reply.remembered && reply.pendingMatches) clearEntry(link, pending);
  return {
    reply,
    ownPending: reply.pendingMatches ? pending : undefined,
    warning: reply.remembered
      ? ''
      : reply.conflict
        ? '這支手機已有其他報名，請保留個人連結'
        : '無法記住這支手機，請保留個人連結',
  };
}
