import { Copy } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ClubSeatNames } from '@/components/club-seat-names';
import { api } from '@/components/scoreboard-shared';
import { isAccessDenied } from '@/lib/access-response';
import { seatNameProblem } from '@/lib/club-seats';
import type { Mutation } from '@/lib/model';
import type { PlayerRegistration } from '@/lib/read-models/club-registration';
import { splitPairNames } from '@/lib/table-names';
import { JungleRegistration } from './jungle-registration';
import { pendingEntry, type JungleReply } from './jungle-entry';
import { ClubFooterLinks } from './footer-links';

type Signup = Extract<Mutation, { action: 'club-signup' }>['input'];
type View = PlayerRegistration & { pairToken?: string; memberToken?: string };
type Reply = View | JungleReply | { unchanged: true } | { status: 'withdrawn' } | { status: 'card' };
type Desk = Extract<PlayerRegistration, { status: 'desk' }>;
type FormActions = { busy: boolean; submit: (action: Signup) => Promise<boolean> };
type Link = { url: string; token: string; public: boolean; pendingKey: string };
type Pending = { requestId: string; recoveryKey: string };

function pendingSignup(link: Link): Pending | undefined {
  const saved = localStorage.getItem(link.pendingKey);
  if (saved) return JSON.parse(saved);
}

function request(
  link: Link,
  body?:
    | { action: 'resume'; pending?: Pending }
    | (Signup & { requestId: string; recoveryKey?: string }),
  version?: string,
) {
  return api<Reply>(link.url + (version ? '?v=' + encodeURIComponent(version) : ''), {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + link.token,
      ...(body?.action === 'resume' && { 'X-Valet-Club-Entry': '1' }),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout?.(15000),
  });
}

export function useRegistration(playing: boolean, deny: (message: string) => void) {
  const [eventId, setEventId] = useState('');
  const [jungle, setJungle] = useState<JungleReply>();
  const [view, setView] = useState<PlayerRegistration | 'card' | 'withdrawn' | undefined>('card');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState('');
  const link = useRef<Link | null>(null);
  const version = useRef('');
  const generation = useRef(0);
  const writing = useRef(false);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  const ready = view === 'card' || (typeof view === 'object' && view.status === 'pair');

  function fail(e: unknown) {
    const status = (e as { status?: number }).status;
    if (isAccessDenied(status)) deny((e as Error).message);
    else if (status && status < 500) setError((e as Error).message);
    else setConnection('連線中斷，請重試');
  }

  async function apply(reply: Reply, seq: number) {
    const current = link.current;
    if (!current || seq !== generation.current) return;
    setConnection('');
    if ('unchanged' in reply) return;
    if ('jungle' in reply) return setJungle(reply);
    if (reply.status === 'card') return setView('card');
    setError('');
    if (reply.status === 'withdrawn') {
      window.history.replaceState(null, '', location.pathname + location.search);
      setView('withdrawn');
      return;
    }
    const { pairToken, memberToken, ...state } = reply;
    const token = pairToken ?? memberToken;
    if (token) {
      current.token = token;
      window.history.replaceState(null, '', '#' + token);
    } else if (current.public && (state.status === 'desk' || state.status === 'pair')) {
      // Another tab registered first. Only a same-origin resume can read its cookie.
      const restored = await request(current, { action: 'resume' });
      await apply(restored, seq);
      return;
    }
    current.public = state.status !== 'desk' && state.status !== 'pair';
    if (!current.public && (token || !version.current)) localStorage.removeItem(current.pendingKey);
    version.current = state.v;
    setView(state);
  }

  async function refresh(full = false) {
    const current = link.current;
    if (!current || writing.current) return;
    const seq = ++generation.current;
    try {
      const pending = !version.current || current.public ? pendingEntry(current) : undefined;
      const reply =
        !version.current || pending
          ? await request(current, { action: 'resume', pending })
          : await request(current, undefined, full ? '' : version.current);
      await apply(reply, seq);
    } catch (e) {
      if (seq === generation.current) fail(e);
    }
  }

  function enter(id: string, token: string, hasCard = false) {
    if (link.current) return false;
    setEventId(id);
    link.current = {
      url: '/api/club/' + encodeURIComponent(id) + '/registration',
      token,
      public: false,
      pendingKey: 'valet:club-signup:' + id,
    };
    if (!hasCard) setView(undefined);
    void refresh();
    return true;
  }

  useEffect(() => {
    return () => {
      generation.current++;
      link.current = null;
    };
  }, []);

  const polling = typeof view === 'object' && !playing;
  useEffect(() => {
    if (!polling) return;
    let pending = false;
    async function poll() {
      if (pending || document.hidden) return;
      pending = true;
      await refresh();
      pending = false;
    }
    const timer = setInterval(poll, 4000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [polling]);

  async function submit(input: Signup) {
    const current = link.current;
    if (!current || writing.current || typeof view !== 'object' || view.registrationClosed)
      return false;
    writing.current = true;
    const seq = ++generation.current;
    setBusy(true);
    setError('');
    const payload = view.status === 'desk' ? { ...input, version: view.member.version } : input;
    const key = JSON.stringify(payload);
    if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
    const joining = input.action === 'register-single' || input.action === 'register-pair';
    try {
      let pending: Pending | undefined;
      if (joining) {
        // Save before sending. A fresh scan can recover a committed write even
        // if the response, including its HttpOnly cookie, never reached us.
        pending = pendingSignup(current);
        if (!pending) {
          pending = { requestId: retry.current.requestId, recoveryKey: crypto.randomUUID() };
          localStorage.setItem(current.pendingKey, JSON.stringify(pending));
        }
      }
      const result = await request(current, {
        ...payload,
        requestId: pending?.requestId ?? retry.current.requestId,
        recoveryKey: pending?.recoveryKey,
      });
      await apply(result, seq);
      retry.current = null;
      return true;
    } catch (e) {
      if (seq !== generation.current) return false;
      const status = (e as { status?: number }).status;
      if (status && status < 500) {
        retry.current = null;
        if (joining) localStorage.removeItem(current.pendingKey);
      }
      if (status === 409) {
        writing.current = false;
        await refresh(true);
        const code = (e as { code?: string }).code;
        if (!code || code === 'member-version') setError((e as Error).message);
      } else fail(e);
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const warning =
    connection || error ? (
      <div className="alert error" role="alert">
        {connection || error}
        {connection && (
          <button
            className="button subtle"
            type="button"
            disabled={busy}
            onClick={() => void refresh(true)}
          >
            重試
          </button>
        )}
      </div>
    ) : null;
  const actions = { busy, submit };
  const screen =
    jungle && link.current ? (
      <JungleRegistration id={eventId} token={link.current.token} initial={jungle} deny={deny} />
    ) : view === 'withdrawn' ? (
      <main className="club-page">
        <h1>已取消報名</h1>
      </main>
    ) : !view && warning ? (
      <main className="club-page">{warning}</main>
    ) : typeof view === 'object' && view.status === 'desk' ? (
      <PairingDesk eventId={eventId} view={view} warning={warning} {...actions} />
    ) : typeof view === 'object' && view.status !== 'pair' ? (
      <main className="club-page club-seating">
        <header className="club-page-heading">
          <h1>自由報名</h1>
          <p className="club-event-name">{view.stageName}</p>
        </header>
        {warning}
        {view.status === 'open' ? (
          <SignupForm {...actions} />
        ) : (
          <h2 role="status">{view.status === 'full' ? '已額滿' : '已截止報名'}</h2>
        )}
      </main>
    ) : null;
  const pair = !playing && typeof view === 'object' && view.status === 'pair' ? view : null;
  return { enter, ready, screen, pair, warning, actions };
}

function SignupForm({ busy, submit }: FormActions) {
  const [name, setName] = useState('');
  const [partner, setPartner] = useState('');
  const [together, setTogether] = useState(true);
  const names: [string, string] = [name.trim(), partner.trim()];
  const complete = names[0] && (!together || names[1]);
  const problem =
    complete &&
    (together
      ? seatNameProblem(names)
      : seatNameProblem([names[0], '甲']) && '請填寫一個姓名，最多 56 字元');
  const disabled = busy || !complete || !!problem;
  return (
    <form
      className="seating-panel registration-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled)
          void submit(
            together
              ? { action: 'register-pair', names }
              : { action: 'register-single', name: names[0] },
          );
      }}
    >
      <label className="field">
        你的姓名
        <input required value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="segmented registration-choices" role="group" aria-label="同伴">
        <button
          type="button"
          disabled={busy}
          className={together ? 'selected' : ''}
          aria-pressed={together}
          onClick={() => setTogether(true)}
        >
          已有同伴
        </button>
        <button
          type="button"
          disabled={busy}
          className={!together ? 'selected' : ''}
          aria-pressed={!together}
          onClick={() => setTogether(false)}
        >
          還沒有同伴
        </button>
      </div>
      {together && (
        <label className="field">
          同伴姓名
          <input
            required
            value={partner}
            disabled={busy}
            onChange={(e) => setPartner(e.target.value)}
          />
        </label>
      )}
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
      <button className="button primary full" disabled={disabled}>
        {together ? '送出報名' : '去找搭檔'}
      </button>
    </form>
  );
}

function PairingDesk({
  eventId,
  view,
  warning,
  busy,
  submit,
}: FormActions & { eventId: string; view: Desk; warning: ReactNode }) {
  const { member, members, registrationClosed: closed } = view;
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (closed) setEditing(false);
  }, [closed]);
  const others = members.filter((m) => m.id !== member.id);

  function memberGroup(label: string, players: Desk['members']) {
    if (!players.length) return null;
    return (
      <div className="participant-picker registration-members">
        <span className="participant-picker-label">{label}</span>
        <div className="button-row" role="group" aria-label={label}>
          {players.map((m) => {
            const chosen = m.id === member.wantedMemberId;
            return (
              <button
                key={m.id}
                type="button"
                className={chosen ? 'button primary' : 'button subtle'}
                aria-pressed={chosen}
                aria-description={m.wantsMe ? '已選你' : undefined}
                data-incoming={m.wantsMe || undefined}
                disabled={busy || closed}
                onClick={() =>
                  void submit(
                    chosen ? { action: 'cancel-pick' } : { action: 'pick', wantedMemberId: m.id },
                  )
                }
              >
                {m.name}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <main className="club-page">
      <header className="club-page-heading">
        <span className="eyebrow">找搭檔</span>
        <div className="registration-row">
          <div>
            <h1>{member.name}</h1>
            <p className="club-event-name">{view.stageName}</p>
          </div>
          {!editing && !closed && (
            <div className="button-row registration-actions">
              <button
                className="button subtle"
                type="button"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                更改姓名
              </button>
              <button
                className="button subtle"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('確定不找搭檔了？報名會取消，原連結會立即失效。'))
                    void submit({ action: 'withdraw-single' });
                }}
              >
                不找了
              </button>
            </div>
          )}
        </div>
      </header>
      {warning}
      {editing && !closed && (
        <form
          key={member.version}
          onSubmit={async (e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get('name')).trim();
            if (name && (await submit({ action: 'rename-single', name }))) setEditing(false);
          }}
        >
          <label className="field">
            你的姓名
            <input name="name" defaultValue={member.name} required maxLength={56} disabled={busy} />
          </label>
          <div className="button-row registration-actions">
            <button className="button primary" disabled={busy}>
              儲存姓名
            </button>
            <button
              className="button subtle"
              type="button"
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              取消更改
            </button>
          </div>
        </form>
      )}
      {memberGroup(
        '想跟你搭檔',
        others.filter((m) => m.wantsMe),
      )}
      {memberGroup(
        '選搭檔',
        others.filter((m) => !m.wantsMe),
      )}
      <ClubFooterLinks eventId={eventId} />
    </main>
  );
}

export function PairActions({
  registration,
  onRename,
  busy,
}: {
  registration: ReturnType<typeof useRegistration>;
  onRename: () => void;
  busy: boolean;
}) {
  const { pair, actions } = registration;
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (pair?.registrationClosed) setEditing(false);
  }, [pair?.registrationClosed]);
  const names = pair && splitPairNames(pair.pairName);
  const disabled = busy || actions.busy;
  if (editing && names && !pair.registrationClosed)
    return (
      <ClubSeatNames
        player
        busy={disabled}
        key={pair.nameVersion}
        names={[names[0] ?? '', names[1] ?? '']}
        onCancel={() => setEditing(false)}
        onSave={async (names) => {
          if (
            await actions.submit({ action: 'rename-pair', names, nameVersion: pair.nameVersion })
          ) {
            setEditing(false);
            onRename();
          }
        }}
      />
    );
  return (
    <>
      <div className="button-row registration-actions">
        <button
          type="button"
          className="button subtle"
          disabled={disabled}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(location.href);
              setCopied(true);
              setTimeout(() => setCopied(false), 2500);
            } catch {
              setManual(true);
            }
          }}
        >
          <Copy size={16} />
          {copied ? '已複製連結' : '分享連結'}
        </button>
        {pair && !pair.registrationClosed && (
          <>
            <button
              type="button"
              className="button subtle"
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              更改姓名
            </button>
            <button
              type="button"
              className="button subtle"
              disabled={disabled}
              onClick={() => {
                if (window.confirm('確定取消兩人的報名？收分卡和原連結會立即失效。'))
                  void actions.submit({ action: 'withdraw-pair' });
              }}
            >
              取消報名
            </button>
          </>
        )}
      </div>
      {manual && (
        <label className="field">
          收分卡連結
          <input readOnly value={location.href} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </>
  );
}
