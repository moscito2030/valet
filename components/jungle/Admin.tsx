import { useEffect, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import QRCode from 'qrcode';
import { jungleRoster, type JungleAdminInput, type JunglePlayer } from '@/lib/jungle';
import { resultKey, type PublicEvent } from '@/lib/model';
import {
  emptyScoreForm,
  parsedResult,
  scoreFormFromResult,
  type ScoreFormState,
} from '@/lib/contract-choice';
import { validJungleLead } from '@/lib/jungle-lead';
import { contractScore } from '@/lib/scoring';
import { ContractEntry } from '../contract-entry';
import { RoundPicker } from '../round-picker';
import { JungleBoards } from './Scoreboard';
import { Modal } from '../event-dialogs';
import { api, signed } from '../scoreboard-shared';
import { JungleFields, readSettings } from './Settings';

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

export default function JungleAdmin({
  event,
  refresh,
  onAccessLost,
  initialEdit,
}: {
  event: PublicEvent;
  refresh: () => Promise<void>;
  onAccessLost: () => void;
  initialEdit?: { assignmentId: string; board: number };
}) {
  const { settings, playerCount, voted, voting } = event.jungleCup!;
  const [players, setPlayers] = useState<JunglePlayer[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<string[]>([]);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<JunglePlayer>();
  const [proxy, setProxy] = useState<JunglePlayer>();
  const [confirm, setConfirm] = useState<number>();
  const [scores, setScores] = useState<Pick<PublicEvent, 'revision' | 'results'>>();
  const [selectedRound, setRound] = useState(
    () => event.assignments.find((a) => a.id === initialEdit?.assignmentId)?.round,
  );
  const [board, setBoard] = useState(initialEdit?.board ?? 1);
  const [editor, setEditor] = useState<{ draft: ScoreFormState; revision: number } | undefined>(() => {
    if (!initialEdit) return;
    const saved = event.results[resultKey(initialEdit.assignmentId, initialEdit.board)];
    return { draft: scoreFormFromResult(saved), revision: event.revision };
  });
  const url = `/api/admin/club/${encodeURIComponent(event.id)}/jungle`;
  const finished = event.status === 'finished';

  useEffect(() => {
    let active = true;
    async function poll() {
      if (document.hidden) return;
      try {
        const data = await api<{
          revision: number;
          results: PublicEvent['results'];
          players: JunglePlayer[];
          submitted: string[];
        }>(url, {
          cache: 'no-store',
        });
        if (!active) return;
        setScores({ revision: data.revision, results: data.results });
        setPlayers(data.players);
        setSubmitted(data.submitted);
        if (data.revision > event.revision) await refresh();
      } catch (e) {
        if (!active) return;
        if (isAccessDenied((e as { status: number }).status)) onAccessLost();
        else setError('進度更新失敗，請手動更新。');
      }
    }
    void poll();
    const timer = setInterval(poll, 4000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [url, refresh, event.revision, onAccessLost]);

  async function act(input: JungleAdminInput, revision = event.revision) {
    setBusy(true);
    setError('');
    try {
      const data = await api<{ links: Record<string, string> }>(url, {
        method: 'POST',
        body: JSON.stringify({ revision, input }),
      });
      setLinks((old) => ({ ...old, ...data.links }));
      if (input.type === 'reveal') setLinks({});
      setEditor(undefined);
      setProxy(undefined);
      setConfirm(undefined);
      await refresh();
    } catch (e) {
      const { status, message } = e as Error & { status: number };
      if (status === 403 || status === 401) return onAccessLost();
      setSelected(undefined);
      setEditor(undefined);
      setProxy(undefined);
      setConfirm(undefined);
      setError(message);
      if (status === 409) await refresh().catch(() => setError('重新載入失敗，請手動更新。'));
    } finally {
      setBusy(false);
    }
  }
  const alert = error && (
    <p role="alert" className="alert error">
      {error}
    </p>
  );
  if (!playerCount)
    return (
      <form
        className="panel jungle-section"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const roster = jungleRoster.safeParse(
            String(form.get('names'))
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean),
          );
          if (!roster.success) return setError(roster.error.issues[0].message);
          try {
            void act({ type: 'draw', names: roster.data, settings: readSettings(form) });
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <h3>叢林盃設定</h3>
        <JungleFields settings={settings} />
        <label className="field">
          報名選手（每行一人）
          <textarea name="names" rows={8} required />
        </label>
        {alert}
        <p className="footnote">每 4 人一隊。分隊後鎖定名單與設定。</p>
        <button className="button primary" disabled={busy}>
          隨機分 4 人隊並暗抽間諜
        </button>
      </form>
    );

  const current = event.currentRound ?? 0;
  const playing = current > 0 && event.roundPhase === 'playing';
  const progress = event.collectionProgress;
  const complete = progress?.round === current && progress.received === progress.expected;
  const last = current === event.rounds;
  const draft = editor?.draft;
  const result = draft && parsedResult(draft);
  const selectedBoard = event.boards.find((b) => b.number === draft?.board);
  const assignment = event.assignments.find((a) => a.id === draft?.assignmentId);
  return (
    <div className="jungle">
      <section className="panel jungle-section">
        <h3>
          {finished
            ? '已揭曉結果'
            : voting
              ? `已投票 ${voted} / ${playerCount} 人`
              : event.currentRound
                ? `第 ${event.currentRound} 圈 · ${!playing ? '圈間休息' : complete ? '成績已收齊' : '收分中'}`
                : '分隊完成'}
        </h3>
        {alert}
        {!finished &&
          (voting ? (
            <button className="button primary" disabled={busy} onClick={() => setConfirm(event.revision)}>
              揭曉結果
            </button>
          ) : last ? (
            <button
              className="button primary"
              disabled={busy || (playing && !complete)}
              onClick={() => act({ type: 'open' })}
            >
              {playing ? '結束本圈並開放指認投票' : '開放指認投票'}
            </button>
          ) : playing ? (
            <button
              className="button primary"
              disabled={busy || !complete}
              onClick={() => act({ type: 'finish' })}
            >
              結束本圈並公開成績
            </button>
          ) : (
            <button className="button primary" disabled={busy} onClick={() => act({ type: 'next' })}>
              產生下一圈（瑞士配對）
            </button>
          ))}
      </section>
      {event.assignments.length > 0 && scores?.revision === event.revision && (
        <>
          {current > 1 && (
            <RoundPicker
              round={selectedRound ?? current}
              live={current}
              onSelect={setRound}
              labels={Array.from({ length: current }, (_, i) => String(i + 1))}
            />
          )}
          <JungleBoards
            event={{ ...event, results: scores.results }}
            round={selectedRound ?? current}
            board={board}
            selectBoard={setBoard}
            onEdit={
              finished
                ? undefined
                : (id, number) => {
                    const saved = scores.results[resultKey(id, number)];
                    setEditor({
                      draft: saved ? scoreFormFromResult(saved) : emptyScoreForm(id, number),
                      revision: scores.revision,
                    });
                  }
            }
          />
        </>
      )}
      {editor && draft && selectedBoard && assignment && !finished && (
        <Modal
          title={`第 ${assignment.round} 圈 · ${assignment.room === 'open' ? '開室' : '閉室'} · 牌 ${selectedBoard.displayNumber}`}
          onClose={() => setEditor(undefined)}
        >
          <ContractEntry
            jungleCup
            value={draft.choice}
            showLead="required"
            disabled={busy}
            onChange={(choice) => setEditor({ ...editor, draft: { ...draft, choice } })}
          />
          <p>南北原始分 {result ? signed(contractScore(result, selectedBoard.vulnerability)) : '—'}</p>
          <button
            className="button primary"
            disabled={busy || !result || !validJungleLead(result)}
            onClick={() => result && act({ type: 'score', result }, editor.revision)}
          >
            儲存這副成績
          </button>
        </Modal>
      )}
      {!finished && (
        <section className="panel jungle-section">
          <h3>{voting ? '指認進度與裁判代登' : '個人連結與 QR 碼'}</h3>
          <p className="footnote">離開後台後須重新簽發個人連結，舊連結將失效。</p>
          {event.participants.map((t) => {
            const members = players.filter((p) => p.team === t.id);
            return (
              <div key={t.id} className="jungle-group">
                <h4>
                  {t.name}
                  {voting && ` · 已投票 ${members.filter((p) => submitted.includes(p.id)).length} / 4 人`}
                </h4>
                {members.map((p) => (
                  <div className="jungle-row" key={p.id}>
                    <span>
                      {p.name}
                      {voting && <small>{submitted.includes(p.id) ? '已投票' : '未投票'}</small>}
                    </span>
                    <button className="button subtle" disabled={busy} onClick={() => setSelected(p)}>
                      {links[p.id] ? '個人連結' : '重發連結'}
                    </button>
                    {voting && (
                      <button className="button subtle" disabled={busy} onClick={() => setProxy(p)}>
                        代登
                      </button>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}
      {!finished && selected && (
        <Modal title={selected.name} onClose={() => setSelected(undefined)}>
          {links[selected.id] ? (
            <PrivateLink link={location.origin + links[selected.id]} />
          ) : (
            <>
              <p>重新簽發後，這位選手的舊連結將立即失效。</p>
              <button
                className="button primary"
                disabled={busy}
                onClick={() => act({ type: 'issue', playerId: selected.id })}
              >
                確認重發
              </button>
            </>
          )}
        </Modal>
      )}
      {voting && proxy && (
        <Modal title={`代登 · ${proxy.name}`} onClose={() => setProxy(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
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
      {voting && confirm !== undefined && (
        <Modal title="揭曉結果" onClose={() => setConfirm(undefined)}>
          <p>
            已投票 {voted} / {playerCount} 人。未投票視為棄權，揭曉後公開身分與指認，無法更改。
          </p>
          {confirm !== event.revision && <p role="alert">進度已變更，請關閉後重新確認。</p>}
          <button
            className="button primary"
            disabled={busy || confirm !== event.revision}
            onClick={() => act({ type: 'reveal' })}
          >
            確認揭曉
          </button>
        </Modal>
      )}
    </div>
  );
}
