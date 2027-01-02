import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { JungleAdminInput, JunglePlayer } from '@/lib/jungle';
import type { PublicEvent } from '@/lib/model';
import { Modal } from '../event-dialogs';

export type DirectorPlayers = {
  revision: number;
  players: JunglePlayer[];
  spies: Record<string, string>;
  submitted: string[];
};

type Session = {
  event: PublicEvent;
  busy: boolean;
  act: (input: JungleAdminInput) => void;
  data: DirectorPlayers;
};

export function Identity({ event, busy, act, data, complete }: Session & { complete: boolean }) {
  const { playerCount, voted, voting } = event.jungleCup!;
  const { players, submitted, spies } = data;
  const pending = players.filter((p) => !submitted.includes(p.id));
  const [showSpies, setShowSpies] = useState(false);
  const [ballot, setBallot] = useState<
    | { type: 'proxy'; player: JunglePlayer; revision: number }
    | { type: 'pending'; revision: number }
  >();
  const dialog =
    voting && ballot?.revision === event.revision && data.revision === event.revision
      ? ballot
      : undefined;
  const proxy = dialog?.type === 'proxy' && dialog.player;
  const closeBallot = () => setBallot(undefined);
  const beginProxy = (player: JunglePlayer) =>
    setBallot({ type: 'proxy', player, revision: event.revision });
  function confirmReveal(forceReveal: boolean) {
    const title = forceReveal ? '例外強制揭曉' : '揭曉結果';
    const warning = forceReveal ? `未投票的 ${pending.length} 人視為棄權。` : '';
    closeBallot();
    if (
      window.confirm(
        `${title}\n已投票 ${voted} / ${playerCount} 人。${warning}揭曉後公開身分與指認，無法更改。`,
      )
    )
      void act({ type: 'reveal', forceReveal });
  }
  if (event.status === 'finished') return <h4>已揭曉結果</h4>;
  const playing = event.roundPhase === 'playing';
  const openTitle = playing ? '結束本圈並開放指認投票' : '開放指認投票';
  return (
    <>
      <div className="round-workflow">
        <div className="round-workflow-heading">
          {voting && (
            <h4>
              已投票 {voted} / {playerCount} 人
            </h4>
          )}
          <button className="button subtle" disabled={busy} onClick={() => setShowSpies(true)}>
            查看身分
          </button>
        </div>
        <div className="button-row round-workflow-actions">
          {voting ? (
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                pending.length
                  ? setBallot({ type: 'pending', revision: event.revision })
                  : confirmReveal(false)
              }
            >
              揭曉結果
            </button>
          ) : (
            <button
              className="button primary"
              disabled={busy || event.currentRound !== event.rounds || !complete}
              onClick={() => {
                if (window.confirm(openTitle)) act({ type: 'open' });
              }}
            >
              {event.currentRound === event.rounds ? openTitle : '開放指認投票'}
            </button>
          )}
        </div>
      </div>
      {voting && (
        <section className="import-export-section">
          <h4>指認進度與裁判代登</h4>
          {event.participants.map((t) => {
            const members = players.filter((p) => p.team === t.id);
            return (
              <div key={t.id} className="jungle-group">
                <h4>
                  {t.name} · 已投票 {members.filter((p) => submitted.includes(p.id)).length} / 4 人
                </h4>
                {members.map((p) => (
                  <div className="jungle-row" key={p.id}>
                    <span>
                      {p.name}
                      <small>{submitted.includes(p.id) ? '已投票' : '未投票'}</small>
                    </span>
                    <button className="button subtle" disabled={busy} onClick={() => beginProxy(p)}>
                      代登
                    </button>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}
      {showSpies && (
        <Modal title="各隊間諜" onClose={() => setShowSpies(false)}>
          {event.participants.map((t) => (
            <div key={t.id} className="jungle-row">
              {t.name} · {players.find((p) => p.id === spies[t.id])!.name}
            </div>
          ))}
        </Modal>
      )}
      {voting && ballot && !dialog && (
        <Modal title="指認投票" onClose={closeBallot}>
          <p role="alert">進度已變更，請關閉後重新確認。</p>
        </Modal>
      )}
      {proxy && (
        <Modal title={`代登 · ${proxy.name}`} onClose={closeBallot}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              closeBallot();
              void act({
                type: 'proxy',
                playerId: proxy.id,
                target: String(new FormData(e.currentTarget).get('target')),
              });
            }}
          >
            <label className="field">
              指認對象
              <select name="target" required defaultValue="">
                <option disabled value="">
                  請選擇隊友
                </option>
                {players
                  .filter((p) => p.team === proxy.team && p.id !== proxy.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <button className="button primary" disabled={busy}>
              {submitted.includes(proxy.id) ? '覆寫原票' : '確認代登'}
            </button>
          </form>
        </Modal>
      )}
      {dialog?.type === 'pending' && (
        <Modal title={`尚有 ${pending.length} 人未投票`} onClose={closeBallot}>
          {pending.map((p) => (
            <div className="jungle-row" key={p.id}>
              <span>
                {p.name} · {event.participants.find((t) => t.id === p.team)!.name}
              </span>
              <button className="button subtle" onClick={() => beginProxy(p)}>
                代登
              </button>
            </div>
          ))}
          <button className="button subtle" disabled={busy} onClick={() => confirmReveal(true)}>
            例外強制揭曉
          </button>
        </Modal>
      )}
    </>
  );
}

export function Links({
  event,
  busy,
  act,
  data,
  links,
}: Session & { links: Record<string, string> }) {
  const [selected, setSelected] = useState<JunglePlayer>();
  return (
    <section className="import-export-section">
      <h4>個人連結與 QR 碼</h4>
      <p className="footnote">重發後舊連結失效</p>
      {event.participants.map((t) => (
        <div key={t.id} className="jungle-group">
          <h4>{t.name}</h4>
          {data.players
            .filter((p) => p.team === t.id)
            .map((p) => (
              <div className="jungle-row" key={p.id}>
                <span>{p.name}</span>
                <button
                  className="button subtle"
                  disabled={busy}
                  onClick={() => {
                    if (!links[p.id]) {
                      if (
                        !window.confirm(
                          `${p.name}\n重新簽發後，這位選手的舊連結將立即失效。確認重發？`,
                        )
                      )
                        return;
                      act({ type: 'issue', playerId: p.id });
                    }
                    setSelected(p);
                  }}
                >
                  {links[p.id] ? '個人連結' : '重發連結'}
                </button>
              </div>
            ))}
        </div>
      ))}
      {selected && links[selected.id] && (
        <Modal title={selected.name} onClose={() => setSelected(undefined)}>
          <PrivateLink link={location.origin + links[selected.id]} />
        </Modal>
      )}
    </section>
  );
}

function PrivateLink({ link }: { link: string }) {
  const [qr, setQr] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    QRCode.toDataURL(link, { width: 280, margin: 2 })
      .then(setQr)
      .catch(() => setMessage('無法產生 QR 碼，請複製連結。'));
  }, [link]);
  return (
    <div className="jungle-link">
      {qr && <img alt="個人收分 QR 碼" width={280} height={280} src={qr} />}
      <label className="field">
        私人連結，僅交給選手本人
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <button
        className="button primary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(link);
            setMessage('已複製');
          } catch {
            setMessage('請選取上方連結並手動複製');
          }
        }}
      >
        複製連結
      </button>
      <p role="status">{message}</p>
    </div>
  );
}
