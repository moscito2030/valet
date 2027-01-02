import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { isAccessDenied } from '@/lib/access-response';
import QRCode from 'qrcode';
import type { JungleAdminInput, JunglePlayer } from '@/lib/jungle';
import { resultKey, type PublicEvent, type ResultInput } from '@/lib/model';
import { isCancelled } from '@/lib/result-status';
import { emptyScoreForm, parsedResult, scoreFormFromResult } from '@/lib/contract-choice';
import { validJungleLead } from '@/lib/jungle-lead';
import { ContractEntry } from '../contract-entry';
import { ScoreSaveButton } from '../score-entry';
import { JungleBoards } from './Scoreboard';
import { Modal } from '../event-dialogs';
import { api } from '../scoreboard-shared';
import type { RegistrationLink } from '../admin/registration-link';
import type { DirectorJungleRoster } from '@/lib/read-models/jungle-registration';
import { JungleRoster, PublicJungleQr, ScoringForm } from './Roster';

const Deals = dynamic(() => import('./Deals'));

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

type Scores = Pick<PublicEvent, 'revision' | 'results'> & { scoreVersions: Record<string, number> };
type BoardEdit = {
  assignmentId: string;
  board: number;
  revision: number;
  saved?: PublicEvent['results'][string];
};

function BoardEditor({
  event,
  edit,
  scoreVersions,
  busy,
  onClose,
  submit,
}: {
  event: PublicEvent;
  edit: BoardEdit;
  scoreVersions: Scores['scoreVersions'];
  busy: boolean;
  onClose: () => void;
  submit: (input: JungleAdminInput) => void;
}) {
  const { assignmentId, board, saved } = edit;
  const [mode, setMode] = useState<'score' | 'cancelled' | 'reenter'>(
    isCancelled(saved) ? 'cancelled' : 'score',
  );
  const [draft, setDraft] = useState(() =>
    saved && !isCancelled(saved) ? scoreFormFromResult(saved) : emptyScoreForm(assignmentId, board),
  );
  const [first, setFirst] = useState<ResultInput>();
  const slot = event.boards.find((b) => b.number === board)!;
  const room = event.assignments.find((a) => a.id === draft.assignmentId)!;
  const other = event.assignments.find((a) => a.matchId === room.matchId && a.id !== room.id)!;
  const title = `第 ${room.round} 圈 · 牌 ${slot.number}`;
  // A new deal advances both cells even if neither room has a result yet.
  const changed = [room, other].some(
    (a) => (scoreVersions[resultKey(a.id, board)] ?? 0) > edit.revision,
  );
  if (changed)
    return (
      <Modal title={title} onClose={onClose}>
        <p role="alert">進度已變更，請關閉後重新確認。</p>
      </Modal>
    );
  if (mode === 'cancelled')
    return (
      <Modal title={title + ' · 已取消'} onClose={onClose}>
        <div className="button-row score-actions">
          <button
            className="button primary"
            disabled={busy}
            onClick={() => submit({ type: 'restore', assignmentId, board })}
          >
            恢復取消前狀態
          </button>
          <button className="button subtle" disabled={busy} onClick={() => setMode('reenter')}>
            重新登記
          </button>
        </div>
      </Modal>
    );

  const result = parsedResult(draft);
  function save() {
    if (!result) return;
    if (mode === 'score') return submit({ type: 'score', result });
    // Publish both rooms in a single revision so a settled board never becomes incomplete.
    if (first) return submit({ type: 'restore', assignmentId, board, results: [first, result] });
    setFirst(result);
    setDraft(emptyScoreForm(other.id, board));
  }
  return (
    <Modal
      key={room.id}
      title={`第 ${room.round} 圈 · ${room.room === 'open' ? '開室' : '閉室'} · 牌 ${slot.number}`}
      onClose={onClose}
    >
      <ContractEntry
        jungleCup
        value={draft.choice}
        showLead="required"
        disabled={busy}
        onChange={(choice) => setDraft({ ...draft, choice })}
      />
      <div className="button-row score-actions">
        <ScoreSaveButton
          result={result}
          vulnerability={slot.vulnerability}
          disabled={busy || !result || !validJungleLead(result)}
          onClick={save}
          actionLabel={mode === 'score'
            ? undefined
            : first
              ? '儲存兩室成績'
              : room.room === 'open'
                ? '下一步：閉室'
                : '下一步：開室'}
        />
        {mode === 'score' && (
          <button
            className="button danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`${title} · 取消爭議牌\n開室、閉室一併取消，雙方 BAM 均為 0 分。`))
                submit({ type: 'cancel', assignmentId, board });
            }}
          >
            取消爭議牌
          </button>
        )}
        {first && (
          <button
            className="button subtle"
            disabled={busy}
            onClick={() => {
              setDraft(scoreFormFromResult(first));
              setFirst(undefined);
            }}
          >
            上一步
          </button>
        )}
      </div>
    </Modal>
  );
}

export default function JungleAdmin({
  event,
  refresh,
  onAccessLost,
  busy,
  setBusy,
  onSaved,
  initialRegistration,
}: {
  initialRegistration?: RegistrationLink;
  event: PublicEvent;
  refresh: (signal?: AbortSignal, force?: boolean) => Promise<void>;
  onAccessLost: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSaved: () => void;
}) {
  const { settings, playerCount, voted, voting } = event.jungleCup!;
  const [roster, setRoster] = useState<DirectorJungleRoster>();
  const [publicLink, setPublicLink] = useState(initialRegistration);
  const [showQr, setShowQr] = useState(!!initialRegistration);
  const [scoringDirty, setScoringDirty] = useState(false);
  const [showSpies, setShowSpies] = useState(false);
  const [error, setError] = useState('');
  const [links, setLinks] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<JunglePlayer>();
  const [ballot, setBallot] = useState<
    | { type: 'proxy'; player: JunglePlayer; revision: number }
    | { type: 'pending'; revision: number }
  >();
  type Snapshot = Scores & DirectorJungleRoster & {
    players: JunglePlayer[];
    spies: Record<string, string>;
    submitted: string[];
  };
  const [scores, setScores] = useState<Snapshot>();
  const { players = [], spies = {}, submitted = [] } = scores ?? {};
  const [selectedRound, setRound] = useState<number>();
  const [team, setTeam] = useState<string>();
  const [editor, setEditor] = useState<BoardEdit>();
  const [manageDeals, setManageDeals] = useState(false);
  const url = `/api/admin/club/${encodeURIComponent(event.id)}/jungle`;
  const finished = event.status === 'finished';

  function acceptRoster(data: DirectorJungleRoster) {
    setRoster(old => old && old.revision > data.revision ? old : data);
  }

  function accept(data: Snapshot) {
    setScores(old => old && old.revision > data.revision ? old : data);
    acceptRoster(data);
  }

  useEffect(() => {
    let active = true;
    async function poll() {
      if (document.hidden) return;
      try {
        const data = await api<Snapshot>(url, { cache: 'no-store' });
        if (!active) return;
        accept(data);
        if (data.revision > event.revision) await refresh(undefined, true);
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

  async function act(input: JungleAdminInput, draftRevision?: number, revision = event.revision) {
    setBusy(true);
    setError('');
    try {
      const data = await api<DirectorJungleRoster & {
        links: Record<string, string>; path?: string; issueVersion?: number;
      }>(url, {
        method: 'POST',
        body: JSON.stringify({ revision, draftRevision, input }),
      });
      acceptRoster(data);
      if (data.path && data.issueVersion) {
        setPublicLink({ id: event.id, path: data.path, issueVersion: data.issueVersion });
        setShowQr(true);
      }
      setLinks((old) => ({ ...old, ...data.links }));
      if (input.type === 'reveal') setLinks({});
      setEditor(undefined);
      setBallot(undefined);
      onSaved();
      await refresh().catch(() => setError('已儲存，重新載入失敗，請手動更新。'));
      return true;
    } catch (e) {
      const { status, message } = e as Error & { status: number };
      if (status === 403 || status === 401) return onAccessLost();
      setSelected(undefined);
      setEditor(undefined);
      setBallot(undefined);
      setError(message);
      if (status === 409) {
        try {
          accept(await api<Snapshot>(url, { cache: 'no-store' }));
          await refresh(undefined, true);
        } catch {
          setError('重新載入失敗，請手動更新。');
        }
      }
    } finally {
      setBusy(false);
    }
  }
  const alert = error && (
    <p role="alert" className="alert error">
      {error}
    </p>
  );
  const dealsButton = (
    <button
      type="button"
      className="button subtle"
      aria-haspopup="dialog"
      disabled={busy}
      onClick={() => setManageDeals(true)}
    >
      {playerCount ? '牌局管理' : '賽程與牌局管理'}
    </button>
  );
  const deals = manageDeals && (
    <Deals
      event={event}
      refresh={refresh}
      onAccessLost={onAccessLost}
      onClose={() => setManageDeals(false)}
    />
  );
  const save = (input: JungleAdminInput, revision: number) => act(input, undefined, revision);
  const qr = roster?.registration && (
    <PublicJungleQr
      stageName={event.stageName}
      path={publicLink?.id === event.id && publicLink.issueVersion === roster.registration.issueVersion ? publicLink.path : undefined}
      open={showQr}
      setOpen={setShowQr}
      busy={busy}
      error={error}
      issue={() => {
        setPublicLink(undefined);
        return save({ type: 'issue-registration' }, roster.revision);
      }}
    />
  );
  if (!playerCount)
    return (
      <>
        {deals}
        <div className="admin-content">
          {roster && <JungleRoster
            data={roster}
            qr={qr}
            save={save}
            busy={busy || roster.revision < event.revision}
            scoringDirty={scoringDirty}
            alert={alert}
          />}
          {!roster && alert}
          <div className="round-workflow-heading jungle-settings-heading">
            <h3>叢林盃設定</h3>
            {dealsButton}
          </div>
          <ScoringForm settings={settings} busy={busy} onDirty={setScoringDirty}
            save={input => act(input)} />
        </div>
      </>
    );

  const current = event.currentRound ?? 0;
  const round = selectedRound ?? current;
  const first = event.assignments.find((a) => a.round === round && a.room === 'open');
  const playing = current > 0 && event.roundPhase === 'playing';
  const pending = players.filter((p) => !submitted.includes(p.id));
  const results = scores?.revision === event.revision ? scores.results : undefined;
  const dialog = voting && results && ballot?.revision === event.revision ? ballot : undefined;
  const proxy = dialog?.type === 'proxy' && dialog.player;
  const closeBallot = () => setBallot(undefined);
  const beginProxy = (player: JunglePlayer) =>
    setBallot({ type: 'proxy', player, revision: event.revision });
  function confirmReveal(forceReveal: boolean) {
    const title = forceReveal ? '例外強制揭曉' : '揭曉結果';
    const warning = forceReveal ? `未投票的 ${pending.length} 人視為棄權。` : '';
    closeBallot();
    if (window.confirm(`${title}\n已投票 ${voted} / ${playerCount} 人。${warning}揭曉後公開身分與指認，無法更改。`))
      void act({ type: 'reveal', forceReveal });
  }
  // Public progress can lag the director's scores by one poll.
  const complete =
    results &&
    event.assignments
      .filter((a) => a.round === current)
      .every((a) => a.boards.every((n) => results[resultKey(a.id, n)]));
  const advance = current === event.rounds ? 'open' : playing ? 'finish' : 'next';
  const advanceTitle = {
    next: '產生下一圈（瑞士配對）',
    finish: '結束本圈並公開成績',
    open: playing ? '結束本圈並開放指認投票' : '開放指認投票',
  }[advance];
  return (
    <div className="jungle">
      {deals}
      <section className="panel jungle-section">
        <div className="round-workflow-heading">
          <h3>
            {finished
              ? '已揭曉結果'
              : voting
                ? `已投票 ${voted} / ${playerCount} 人`
                : event.currentRound
                  ? `第 ${event.currentRound} 圈 · ${!playing ? '圈間休息' : complete ? '成績已收齊' : '收分中'}`
                  : '分隊完成'}
          </h3>
          <div className="button-row">{!finished && qr}{dealsButton}</div>
        </div>
        {alert}
        {!finished &&
          (voting ? (
            <button
              className="button primary"
              disabled={busy || !results}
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
              disabled={busy || (playing && !complete)}
              onClick={() => {
                if (window.confirm(advanceTitle)) void act({ type: advance });
              }}
            >
              {advanceTitle}
            </button>
          ))}
      </section>
      {event.assignments.length > 0 && results && (
        <JungleBoards
          event={{ ...event, results }}
          round={round}
          rounds={current}
          setRound={setRound}
          team={team ?? first?.ns ?? event.participants[0].id}
          selectTeam={setTeam}
          onEdit={
            finished
              ? undefined
              : (assignmentId, board) =>
                  setEditor({
                    assignmentId,
                    board,
                    revision: event.revision,
                    saved: results[resultKey(assignmentId, board)],
                  })
          }
        />
      )}
      {editor && scores && !finished && (
        <BoardEditor
          event={event}
          edit={editor}
          scoreVersions={scores.scoreVersions}
          busy={busy || !results}
          onClose={() => setEditor(undefined)}
          submit={(input) => act(input, editor.revision)}
        />
      )}
      {!finished && (
        <section className="panel jungle-section">
          <div className="round-workflow-heading">
            <h3>{voting ? '指認進度與裁判代登' : '個人連結與 QR 碼'}</h3>
            <button
              className="button subtle"
              disabled={!players.length}
              onClick={() => setShowSpies(true)}
            >
              查看身分
            </button>
          </div>
          <p className="footnote">重發後舊連結失效</p>
          {event.participants.map((t) => {
            const members = players.filter((p) => p.team === t.id);
            return (
              <div key={t.id} className="jungle-group">
                <h4>
                  {t.name}
                  {voting &&
                    ` · 已投票 ${members.filter((p) => submitted.includes(p.id)).length} / 4 人`}
                </h4>
                {members.map((p) => (
                  <div className="jungle-row" key={p.id}>
                    <span>
                      {p.name}
                      {voting && <small>{submitted.includes(p.id) ? '已投票' : '未投票'}</small>}
                    </span>
                    <button
                      className="button subtle"
                      disabled={busy}
                      onClick={() => {
                        if (!links[p.id]) {
                          if (!window.confirm(`${p.name}\n重新簽發後，這位選手的舊連結將立即失效。確認重發？`))
                            return;
                          void act({ type: 'issue', playerId: p.id });
                        }
                        setSelected(p);
                      }}
                    >
                      {links[p.id] ? '個人連結' : '重發連結'}
                    </button>
                    {voting && (
                      <button
                        className="button subtle"
                        disabled={busy || !results}
                        onClick={() => beginProxy(p)}
                      >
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
      {!finished && showSpies && (
        <Modal title="各隊間諜" onClose={() => setShowSpies(false)}>
          {event.participants.map((t) => (
            <div key={t.id} className="jungle-row">
              {t.name} · {players.find((p) => p.id === spies[t.id])!.name}
            </div>
          ))}
        </Modal>
      )}
      {!finished && selected && links[selected.id] && (
        <Modal title={selected.name} onClose={() => setSelected(undefined)}>
          <PrivateLink link={location.origin + links[selected.id]} />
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
    </div>
  );
}
