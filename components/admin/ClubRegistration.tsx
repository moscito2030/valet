import { useEffect, useState } from 'react';
import { Copy, Printer } from 'lucide-react';
import { seatPairingProblem } from '@/lib/club-seats';
import { ClubSeatNames } from '../club-seat-names';
import { Modal } from '../event-dialogs';
import { PairNameForm } from '../pair-names';
import type { AdminEvent } from '../scoreboard-shared';
import { clubQr } from './ClubSeatCards';
import { RegistrationControl } from './ClubSeats';
import type { DirectorRegistration } from './use-club-registration';

type Issue = (
  payload: Record<string, unknown>,
) => Promise<{ path?: string; participantId?: string } | undefined>;
type Props = { busy: boolean; issue: Issue; error?: string };
type Registration = NonNullable<DirectorRegistration['openRegistration']>;

function IssuedCard({
  path,
  label,
  publicCard = false,
}: {
  path: string;
  label: string;
  publicCard?: boolean;
}) {
  const url = location.origin + path;
  const [qr, setQr] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    clubQr(url)
      .then((image) => {
        if (active) setQr(image);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [url, retry]);
  return (
    <>
      {qr && (
        <div className={publicCard ? 'club-seat-cards' : undefined}>
          <section className="club-link-card">
            <strong>{label}</strong>
            <img src={qr} width={280} height={280} alt={publicCard ? '公開報名 QR' : '收分卡 QR'} />
          </section>
        </div>
      )}
      {failed && (
        <div className="alert error" role="alert">
          無法產生 QR 碼
          <button
            type="button"
            className="button subtle"
            onClick={() => {
              setFailed(false);
              setRetry((n) => n + 1);
            }}
          >
            重試
          </button>
        </div>
      )}
      <label className="field">
        <input
          aria-label={publicCard ? '公開報名連結' : '專屬連結'}
          readOnly
          value={url}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>
      <div className="button-row">
        {publicCard && (
          <button
            type="button"
            className="button primary"
            disabled={!qr}
            onClick={() => window.print()}
          >
            <Printer size={16} />
            列印
          </button>
        )}
        <button
          type="button"
          className="button subtle"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setNotice('已複製連結');
            } catch {
              setNotice('請選取上方連結手動複製');
            }
          }}
        >
          <Copy size={16} />
          複製連結
        </button>
      </div>
      {notice && (
        <p role="status" className="footnote">
          {notice}
        </p>
      )}
    </>
  );
}

export function PublicRegistrationCard({
  path,
  stageName,
  busy,
  issue,
}: Props & { path?: string; stageName: string }) {
  return (
    <section className="import-export-section registration-qr">
      {path ? (
        <IssuedCard key={path} path={path} label={stageName + ' · 公開報名'} publicCard />
      ) : (
        <p>已簽發的公開報名 QR 僅在簽發時顯示。</p>
      )}
      <button
        className="button subtle"
        type="button"
        disabled={busy}
        onClick={() => {
          if (window.confirm('重新簽發後，舊的公開報名 QR 和連結會立即失效。確定重新簽發？'))
            void issue({ action: 'issue-registration' });
        }}
      >
        重新簽發公開報名 QR
      </button>
    </section>
  );
}

export function StartRegistration({ busy, issue, error }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button subtle"
        disabled={busy}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        自由報名＋配對區
      </button>
      {open && (
        <Modal title="自由報名＋配對區" onClose={() => setOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const maxPairs = Number(new FormData(e.currentTarget).get('maxPairs'));
              void issue({ action: 'issue-registration', maxPairs });
            }}
          >
            <label className="field">
              最大搭檔數
              <input name="maxPairs" type="number" min={1} max={80} defaultValue={20} required />
            </label>
            {error && (
              <p role="alert" className="error-text">
                {error}
              </p>
            )}
            <button className="button primary" disabled={busy}>
              啟用自由報名
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}

export function RegistrationRoster({
  event,
  registration,
  busy,
  issue,
  save,
  error,
}: Props & {
  event: AdminEvent;
  registration: Registration;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const { members, maxPairs, occupiedPairs } = registration;
  const [limit, setLimit] = useState(false);
  const [name, setName] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const selected = checked.filter((id) => members.some((m) => m.id === id));
  const [edit, setEdit] = useState('');
  const pair = event.participants.find((p) => p.id === edit);
  const member = members.find((m) => m.id === edit);
  const [adding, setAdding] = useState(false);
  const [card, setCard] = useState<{ path: string; id: string }>();
  const full = occupiedPairs >= maxPairs;
  const locked = !!event.club?.firstRoundPaired;
  const problem = seatPairingProblem(event, members.length);
  const close = () => {
    setEdit('');
    setAdding(false);
    setCard(undefined);
  };
  async function issuePair(payload: Record<string, unknown>) {
    const result = await issue(payload);
    if (!result) return;
    close();
    setChecked([]);
    // Other phones may update the desk while the director is sharing this card.
    if (result.path) setCard({ path: result.path, id: result.participantId ?? edit });
  }
  return (
    <section className="import-export-section registration-roster">
      <div className="registration-row">
        <strong className="mono">
          已配對 {event.participants.length} 對 · 配對區 {members.length} 人 · 上限 {maxPairs} 對
        </strong>
        <div className="button-row">
          {!locked && (
            <button
              type="button"
              className="button subtle"
              disabled={busy}
              aria-haspopup="dialog"
              onClick={() => setLimit(true)}
            >
              調整上限
            </button>
          )}
          <RegistrationControl event={event} busy={busy} save={save} />
        </div>
      </div>
      {limit && !locked && (
        <Modal title="調整上限" onClose={() => setLimit(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const value = Number(new FormData(e.currentTarget).get('maxPairs'));
              if (
                await save({
                  action: 'registration-limit',
                  maxPairs: value,
                  reason: '調整最大搭檔數',
                })
              )
                setLimit(false);
            }}
          >
            <label className="field">
              最大搭檔數
              <input
                name="maxPairs"
                type="number"
                min={Math.max(1, occupiedPairs)}
                max={80}
                defaultValue={maxPairs}
                required
              />
            </label>
            {error && (
              <p className="error-text" role="alert">
                {error}
              </p>
            )}
            <button className="button primary" disabled={busy}>
              儲存上限
            </button>
          </form>
        </Modal>
      )}
      {!locked && (
        <>
          <div className="registration-row">
            <h4>配對區</h4>
            <button
              type="button"
              className="button primary"
              disabled={busy || selected.length !== 2}
              onClick={() => void issuePair({ action: 'desk-pair', memberIds: selected })}
            >
              配成一對
            </button>
          </div>
          <form
            className="registration-add"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                !busy &&
                !full &&
                name.trim() &&
                (await save({ action: 'desk-add', name: name.trim(), reason: '代加配對區選手' }))
              )
                setName('');
            }}
          >
            <label className="field">
              <input
                aria-label="選手姓名"
                placeholder="選手姓名"
                value={name}
                maxLength={56}
                disabled={busy || full}
                required
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button className="button subtle" disabled={busy || full || !name.trim()}>
              加入配對區
            </button>
          </form>
          {members.map((m) => (
            <div key={m.id} className="registration-row registration-member">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={selected.includes(m.id)}
                  disabled={busy || (selected.length === 2 && !selected.includes(m.id))}
                  onChange={(e) =>
                    setChecked(
                      e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id),
                    )
                  }
                />
                <span>{m.name}</span>
              </label>
              <button
                type="button"
                className="button subtle"
                disabled={busy}
                aria-haspopup="dialog"
                onClick={() => setEdit(m.id)}
              >
                更正姓名
              </button>
              <button
                type="button"
                className="button subtle"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('確定將「' + m.name + '」移出配對區？'))
                    void save({ action: 'desk-remove', memberId: m.id, reason: '移出配對區' });
                }}
              >
                移出
              </button>
            </div>
          ))}
          {member && (
            <Modal title="更正姓名" onClose={close}>
              <form
                key={member.name}
                onSubmit={async (e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get('name')).trim();
                  if (
                    name &&
                    (await save({
                      action: 'desk-rename',
                      memberId: member.id,
                      name,
                      reason: '更正配對區姓名',
                    }))
                  )
                    close();
                }}
              >
                <label className="field">
                  選手姓名
                  <input
                    name="name"
                    defaultValue={member.name}
                    maxLength={56}
                    required
                    disabled={busy}
                  />
                </label>
                {error && (
                  <p className="error-text" role="alert">
                    {error}
                  </p>
                )}
                <button className="button primary" disabled={busy}>
                  儲存姓名
                </button>
              </form>
            </Modal>
          )}
          {problem && event.chicago && (
            <p className="footnote" role="status">
              {problem}
            </p>
          )}
        </>
      )}
      <div className="registration-row">
        <h4>已配對</h4>
        {!locked && (
          <button
            type="button"
            className="button subtle"
            disabled={busy || full}
            aria-haspopup="dialog"
            onClick={() => setAdding(true)}
          >
            代填搭檔
          </button>
        )}
      </div>
      <div className="club-pair-links">
        {event.participants.map((p) => (
          <button
            type="button"
            key={p.id}
            className="button subtle"
            aria-haspopup="dialog"
            title={p.name}
            disabled={busy}
            onClick={() => setEdit(p.id)}
          >
            <span className="club-pair-label">
              {p.id.toUpperCase()} {p.name}
            </span>
          </button>
        ))}
      </div>
      {adding && !locked && (
        <Modal title="代填搭檔" onClose={close}>
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          <ClubSeatNames
            names={null}
            busy={busy || full}
            onCancel={close}
            onSave={(names) => void issuePair({ action: 'register-pair', names })}
          />
        </Modal>
      )}
      {pair && (
        <Modal title={pair.id.toUpperCase()} onClose={close}>
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          <PairNameForm
            key={pair.name}
            pair={pair}
            busy={busy}
            save={async (payload) => {
              const saved = await save(payload);
              if (saved) close();
              return saved;
            }}
          />
          <div className="button-row registration-actions">
            <button
              type="button"
              className="button subtle"
              disabled={busy}
              onClick={() => {
                if (
                  !event.club?.tokens[pair.id] ||
                  window.confirm('重新簽發後，舊收分卡與兩人的原連結都會失效。確定重新簽發？')
                )
                  void issuePair({ action: 'issue', pair: pair.id });
              }}
            >
              {event.club?.tokens[pair.id] ? '重新簽發搭檔卡' : '簽發搭檔卡'}
            </button>
            {event.club?.tokens[pair.id] && (
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={async () => {
                  if (
                    window.confirm(
                      '撤銷後，收分卡與兩人的原連結都會失效，參賽名單保留。確定撤銷？',
                    ) &&
                    (await save({ action: 'revoke-pair', pair: pair.id, reason: '撤銷搭檔卡' }))
                  )
                    close();
                }}
              >
                撤銷搭檔卡
              </button>
            )}
            {!locked && (
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={async () => {
                  if (
                    window.confirm(
                      `確定從參賽名單移除「${pair.name}」？收分卡與兩人的原連結都會失效。`,
                    ) &&
                    (await save({ action: 'remove-pair', pair: pair.id, reason: '移除搭檔' }))
                  )
                    close();
                }}
              >
                移除搭檔
              </button>
            )}
          </div>
        </Modal>
      )}
      {card && event.club?.tokens[card.id] && (
        <Modal title={card.id.toUpperCase() + ' 專屬收分卡'} onClose={close}>
          <IssuedCard
            path={card.path}
            label={event.participants.find((p) => p.id === card.id)?.name ?? ''}
          />
        </Modal>
      )}
    </section>
  );
}
