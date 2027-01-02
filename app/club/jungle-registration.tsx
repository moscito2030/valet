import { useEffect, useRef, useState } from 'react';
import { api } from '@/components/scoreboard-shared';
import { isAccessDenied } from '@/lib/access-response';
import { withReplayLock } from '@/lib/club-replay-lock';
import { jungleName, type JungleSignup } from '@/lib/jungle';
import { ClubFooterLinks } from './footer-links';
import {
  clearEntry,
  jungleEntry,
  pendingEntry,
  rememberEntry,
  resumeEntry,
  saveEntry,
  type JungleReply,
  type Pending,
} from './jungle-entry';

export function JungleRegistration({
  id,
  token,
  initial,
  deny,
}: {
  id: string;
  token: string;
  initial: JungleReply;
  deny: (message: string) => void;
}) {
  const link = useRef(jungleEntry(id, token)).current;
  const [view, setView] = useState<JungleReply>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [warning, setWarning] = useState('');
  const [editing, setEditing] = useState(false);
  const [withdrawn, setWithdrawn] = useState(false);
  const version = useRef('');
  const privateLink = useRef(false);
  const ownPending = useRef<Pending | undefined>(undefined);
  const sequence = useRef(0);
  const writing = useRef(false);

  function fail(err: unknown) {
    const e = err as Error & { status?: number };
    if (isAccessDenied(e.status)) return deny(e.message);
    if (e.status) setError(e.message);
    else setOffline(true);
  }

  async function apply(next: JungleReply, seq: number) {
    if (seq !== sequence.current) return;
    if (next.status === 'waiting' || next.status === 'drawn') {
      if (!privateLink.current) {
        // A poll can see a cookie set in another tab but never carries a token.
        if (!next.personalToken && version.current) {
          next = await resumeEntry(link);
          if (seq !== sequence.current) return;
          if (!next.personalToken) return;
        }
        if (next.personalToken) {
          // A failed verification must retry this private link, not wait
          // for a second token from the public QR.
          version.current = '';
          link.token = next.personalToken;
          history.replaceState(null, '', '#' + link.token);
        }
        const memory = await rememberEntry(link);
        if (seq !== sequence.current) return;
        next = memory.reply;
        ownPending.current = memory.ownPending;
        setWarning(memory.warning);
        privateLink.current = true;
      }
      if (next.status === 'drawn') {
        location.replace('/club/jungle?event=' + encodeURIComponent(id) + '#' + link.token);
        return;
      }
    }
    setOffline(false);
    if (next.registrationClosed) setEditing(false);
    version.current = next.v;
    setView(next);
    setError('');
  }

  async function refresh(full = false) {
    if (writing.current) return;
    const seq = ++sequence.current;
    try {
      const next =
        !version.current || (!privateLink.current && pendingEntry(link))
          ? await resumeEntry(link)
          : await api<JungleReply | { unchanged: true }>(
              link.url + (full ? '' : '?v=' + encodeURIComponent(version.current)),
              {
                headers: { Authorization: 'Bearer ' + link.token },
                cache: 'no-store',
                signal: AbortSignal.timeout(15000),
              },
            );
      if (seq === sequence.current) setOffline(false);
      if (!('unchanged' in next) && (full || next.v !== version.current)) await apply(next, seq);
    } catch (e) {
      if (seq === sequence.current) fail(e);
    }
  }

  useEffect(() => {
    if (withdrawn) return;
    let reading = true;
    const seq = ++sequence.current;
    void apply(initial, seq)
      .catch((e) => {
        if (seq === sequence.current) fail(e);
      })
      .finally(() => {
        reading = false;
      });
    async function poll() {
      if (document.hidden || reading) return;
      reading = true;
      await refresh();
      reading = false;
    }
    const timer = setInterval(poll, 4000);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);
    return () => {
      sequence.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('online', poll);
    };
  }, [withdrawn]);

  async function submit(input: JungleSignup) {
    if (writing.current) return;
    const seq = ++sequence.current;
    writing.current = true;
    setBusy(true);
    setError('');
    let pending: Pending | undefined;
    async function send() {
      if (input.action === 'register-jungle') {
        // Re-read under the per-stage lock. The other tab may already have
        // received the cookie and removed its temporary proof.
        const scan = await resumeEntry(link);
        if (seq !== sequence.current) return;
        if (scan.status !== 'open') return apply(scan, seq);
        pending = saveEntry(link);
      }
      const result = await api<JungleReply | { status: 'withdrawn' }>(link.url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + link.token },
        body: JSON.stringify({ ...input, ...(pending ?? { requestId: crypto.randomUUID() }) }),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (seq !== sequence.current) return;
      if (result.status === 'withdrawn') {
        clearEntry(link, ownPending.current);
        history.replaceState(null, '', location.pathname + location.search);
        setWithdrawn(true);
        return;
      }
      await apply(result, seq);
      setEditing(false);
    }
    try {
      if (input.action === 'register-jungle') await withReplayLock(link.pendingKey, send);
      else await send();
    } catch (e) {
      if (seq !== sequence.current) return;
      const { status, code } = e as { status?: number; code?: string };
      if (code === 'registration-revoked') clearEntry(link, pending);
      if (status === 409) {
        writing.current = false;
        await refresh(true);
        if (code === 'registration-closed' || code === 'registration-full') return;
      }
      fail(e);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const waiting = view?.status === 'waiting' ? view : undefined;
  if (withdrawn)
    return (
      <main className="club-page">
        <h1>已取消報名</h1>
      </main>
    );
  if (!view && !error && !offline) return null;
  return (
    <main className={waiting ? 'club-page' : 'club-page club-seating'}>
      <header className="club-page-heading">
        {waiting ? (
          <>
            <span className="eyebrow">等待分隊</span>
            <div className="registration-row">
              <div>
                <h1>{waiting.name}</h1>
                <p className="club-event-name">{waiting.stageName}</p>
              </div>
              {!editing && !waiting.registrationClosed && (
                <div className="button-row registration-actions">
                  <button
                    className="button subtle"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    更改姓名
                  </button>
                  <button
                    className="button subtle"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('確定取消報名？原連結會立即失效。'))
                        void submit({ action: 'withdraw-jungle', version: waiting.version });
                    }}
                  >
                    取消報名
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <h1>自由報名</h1>
            <p className="club-event-name">{initial.stageName}</p>
          </>
        )}
      </header>
      {warning && <p role="status">{warning}</p>}
      {(error || offline) && (
        <div className="alert error" role="alert">
          {offline ? '連線中斷，請重試' : error}
          {offline && (
            <button className="button subtle" disabled={busy} onClick={() => void refresh(true)}>
              重試
            </button>
          )}
        </div>
      )}
      {view?.status === 'open' || (editing && waiting && !waiting.registrationClosed) ? (
        <form
          className={waiting ? undefined : 'seating-panel registration-form'}
          key={waiting?.version ?? 0}
          onSubmit={(e) => {
            e.preventDefault();
            const name = jungleName.safeParse(new FormData(e.currentTarget).get('name'));
            if (!name.success) return setError(name.error.issues[0].message);
            void submit(
              waiting
                ? { action: 'rename-jungle', name: name.data, version: waiting.version }
                : { action: 'register-jungle', name: name.data },
            );
          }}
        >
          <label className="field">
            你的姓名
            <input name="name" required defaultValue={waiting?.name} disabled={busy} />
          </label>
          {waiting ? (
            <div className="button-row registration-actions">
              <button className="button primary" disabled={busy}>
                儲存姓名
              </button>
              <button
                type="button"
                className="button subtle"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                取消更改
              </button>
            </div>
          ) : (
            <button className="button primary full" disabled={busy}>
              送出報名
            </button>
          )}
        </form>
      ) : (
        (view?.status === 'closed' || view?.status === 'full') && (
          <h2 role="status">{view.status === 'closed' ? '已截止報名' : '已額滿'}</h2>
        )
      )}
      <ClubFooterLinks eventId={id} />
    </main>
  );
}
