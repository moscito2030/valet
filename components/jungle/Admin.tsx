import { useEffect, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import { Identity, Links, type DirectorPlayers } from './DirectorPlayers';
import type { JungleAdminInput, JungleSettings } from '@/lib/jungle';
import { jungleExportData, type DirectorJungleRoster } from '@/lib/read-models/jungle-registration';
import type { RegistrationLink } from '../admin/registration-link';
import { PublicJungleQr, Registration } from './Roster';
import { openingLeadMismatches } from '@/lib/lead-mismatches';
import { resultKey, type PublicEvent, type ResultInput } from '@/lib/model';
import { isCancelled } from '@/lib/result-status';
import { emptyScoreForm, parsedResult, scoreFormFromResult } from '@/lib/contract-choice';
import { validJungleLead } from '@/lib/jungle-lead';
import { ContractEntry } from '../contract-entry';
import { ScoreSaveButton } from '../score-entry';
import { JungleBoards } from './Scoreboard';
import { Modal } from '../event-dialogs';
import { api, OpeningLead, type AdminEvent } from '../scoreboard-shared';
import { JungleFields, readScoring } from './Settings';
import Deals from './Deals';
import { ExportPanel } from '../admin/ImportPanel';
import { InformationPanel } from '../admin/InformationPanel';
import { PublicationPanel } from '../admin/PublicationPanel';

type DirectorData = DirectorPlayers &
  DirectorJungleRoster & {
    scoreVersions: Record<string, number>;
    incomplete: string[];
  };
type BoardEdit = {
  assignmentId: string;
  board: number;
  revision: number;
  saved?: PublicEvent['results'][string];
};

const loadingScores = <p role="status">載入成績中…</p>;

function BoardEditor({
  event,
  edit,
  data,
  settled,
  busy,
  onClose,
  submit,
}: {
  event: PublicEvent;
  edit: BoardEdit;
  data?: DirectorData;
  settled: boolean;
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
  // Keep both rooms' drafts mounted while waiting to check their versions.
  if (!data)
    return (
      <Modal key={room.id} title={title} onClose={onClose}>
        {loadingScores}
      </Modal>
    );
  // A new deal advances both cells even if neither room has a result yet.
  const changed = [room, other].some(
    (a) => (data.scoreVersions[resultKey(a.id, board)] ?? 0) > edit.revision,
  );
  if (changed)
    return (
      <Modal title={title} onClose={onClose}>
        <p role="alert">進度已變更，請關閉後重新確認。</p>
      </Modal>
    );
  const needsBoth =
    settled && [room, other].some((a) => data.incomplete.includes(resultKey(a.id, board)));
  if (mode === 'cancelled')
    return (
      <Modal title={title + ' · 已取消'} onClose={onClose}>
        <div className="button-row score-actions">
          {!needsBoth && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() => submit({ type: 'restore', assignmentId, board })}
            >
              恢復取消前狀態
            </button>
          )}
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
          actionLabel={
            mode === 'score'
              ? undefined
              : first
                ? '儲存兩室成績'
                : room.room === 'open'
                  ? '下一步：閉室'
                  : '下一步：開室'
          }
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

type Save = (payload: Record<string, unknown>) => Promise<boolean | undefined>;
type ScoringDraft = { revision: number; settings: JungleSettings };

// Once opened, keep the forms and their original revisions across tab changes.
function SetupTab({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (!visited && active) setVisited(true);
  if (!visited) return null;
  return (
    <div className="jungle-setup" hidden={!active}>
      {children}
    </div>
  );
}

function Scoring({
  cup,
  revision,
  draft,
  setDraft,
  busy,
  act,
}: {
  cup: NonNullable<PublicEvent['jungleCup']>;
  revision: number;
  draft?: ScoringDraft;
  setDraft: (draft?: ScoringDraft) => void;
  busy: boolean;
  act: (input: JungleAdminInput) => Promise<boolean | void>;
}) {
  const [error, setError] = useState('');
  return (
    <form
      className="import-export-section"
      onChange={() => {
        if (!draft) setDraft({ revision, settings: cup.settings });
      }}
      onReset={() => {
        setError('');
        setDraft();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          setError('');
          const settings = readScoring(new FormData(e.currentTarget));
          if (draft && draft.revision !== revision && !window.confirm('儲存計分設定')) return;
          if (await act({ type: 'scoring', settings })) setDraft();
        } catch (error) {
          setError((error as Error).message);
        }
      }}
    >
      <h4>叢林盃計分</h4>
      <JungleFields
        section="scoring"
        settings={draft?.settings ?? cup.settings}
        disabled={busy || !!cup.playerCount}
      />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {!cup.playerCount && (
        <div className="button-row registration-actions">
          <button className="button subtle" disabled={busy}>
            儲存計分設定
          </button>
          {draft && (
            <button type="reset" className="button subtle" disabled={busy}>
              放棄草稿
            </button>
          )}
        </div>
      )}
    </form>
  );
}

export default function JungleAdmin({
  event,
  snapshot,
  initialRegistration,
  error = '',
  progressRevision = event.revision,
  section,
  showScores,
  refresh,
  reload,
  onSaved,
  onAccessLost,
  busy,
  setBusy,
  setError,
  save,
}: {
  event: PublicEvent;
  snapshot: AdminEvent;
  initialRegistration?: RegistrationLink;
  error?: string;
  progressRevision?: number;
  section: string;
  showScores: () => void;
  refresh: (signal?: AbortSignal, force?: boolean) => Promise<void>;
  reload: () => Promise<AdminEvent>;
  onSaved: () => void;
  onAccessLost: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: React.Dispatch<React.SetStateAction<string>>;
  save: Save;
}) {
  const [data, setData] = useState<DirectorData>();
  const [writtenRevision, setWrittenRevision] = useState(0);
  const [scoringDraft, setScoringDraft] = useState<ScoringDraft>();
  const [publicLink, setPublicLink] = useState(initialRegistration);
  const [showQr, setShowQr] = useState(!!initialRegistration);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [selectedRound, setRound] = useState<number>();
  const [team, setTeam] = useState<string>();
  const [editor, setEditor] = useState<BoardEdit>();
  const url = `/api/admin/club/${encodeURIComponent(event.id)}/jungle`;
  const cup = event.jungleCup!;
  const finished = event.status === 'finished';

  useEffect(() => {
    let active = true;
    async function poll() {
      if (document.hidden) return;
      try {
        const next = await api<DirectorData>(url, { cache: 'no-store' });
        if (!active) return;
        setData((old) => (old && old.revision > next.revision ? old : next));
        await Promise.all([
          next.revision > event.revision && refresh(undefined, true),
          next.revision > snapshot.revision && reload(),
        ]);
      } catch (error) {
        if (!active) return;
        if (isAccessDenied((error as { status: number }).status)) onAccessLost();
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
  }, [url, event.revision, snapshot.revision, refresh, reload, onAccessLost, setError]);

  // Progress can announce a newer revision before the standings arrive.
  const synced =
    data?.revision === snapshot.revision &&
    event.revision === snapshot.revision &&
    Math.max(progressRevision, writtenRevision) <= snapshot.revision;
  const disabled = busy || !synced;
  async function act(input: JungleAdminInput, revision = event.revision, draftRevision?: number) {
    if (disabled) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<
        DirectorJungleRoster & {
          links: Record<string, string>;
          path?: string;
          issueVersion?: number;
        }
      >(url, {
        method: 'POST',
        body: JSON.stringify({ revision, draftRevision, input }),
      });
      setWrittenRevision(result.revision);
      if (result.path && result.issueVersion) {
        setPublicLink({ id: event.id, path: result.path, issueVersion: result.issueVersion });
        setShowQr(true);
      }
      setLinks((old) => (input.type === 'reveal' ? {} : { ...old, ...result.links }));
      setEditor(undefined);
      const saved =
        input.type === 'roster' || input.type === 'scoring' || input.type === 'schedule';
      if (saved) onSaved();
      await Promise.all([reload(), !saved && refresh(undefined, true)]).catch(() =>
        setError('已儲存，重新載入失敗，請手動更新。'),
      );
      return true;
    } catch (e) {
      const { status, message } = e as Error & { status: number };
      if (isAccessDenied(status)) return onAccessLost();
      setEditor(undefined);
      setError(message);
      if (status === 409)
        await Promise.all([reload(), refresh(undefined, true)]).catch(() =>
          setError('重新載入失敗，請手動更新。'),
        );
    } finally {
      setBusy(false);
    }
  }
  if (!data) return null;
  const session = { event, busy: disabled, act, data };
  const draft = cup.playerCount ? undefined : scoringDraft;
  const qr = section === 'import' && data.registration && !finished && (
    <PublicJungleQr
      stageName={event.stageName}
      path={
        publicLink?.id === event.id && publicLink.issueVersion === data.registration.issueVersion
          ? publicLink.path
          : undefined
      }
      open={showQr}
      setOpen={setShowQr}
      busy={disabled}
      error={error}
      issue={() => act({ type: 'issue-registration' }, data.revision)}
    />
  );
  return (
    <>
      <SetupTab active={section === 'publish'}>
        <InformationPanel
          event={snapshot}
          busy={disabled}
          save={save}
          jungleScoring={
            <Scoring
              key={JSON.stringify([draft?.settings ?? cup.settings, cup.playerCount])}
              cup={cup}
              revision={event.revision}
              draft={draft}
              setDraft={setScoringDraft}
              busy={disabled}
              act={act}
            />
          }
        />
      </SetupTab>
      <SetupTab active={section === 'import'}>
        {cup.playerCount ? (
          <section className="import-export-section">
            <div className="registration-row">
              <h4>分隊完成</h4>
              {qr}
            </div>
            {event.participants.map((t) => (
              <div key={t.id} className="jungle-row">
                {t.name} · {t.players}
              </div>
            ))}
          </section>
        ) : (
          <Registration data={data} qr={qr} busy={disabled} save={act} scoringDirty={!!draft} />
        )}
        <Deals
          key={`${snapshot.rounds}-${snapshot.boardsPerRound}-${cup.playerCount}`}
          event={snapshot}
          busy={disabled}
          save={save}
          setError={setError}
          act={act}
        />
        {section === 'import' && (
          <ExportPanel
            event={snapshot}
            jungle={disabled ? undefined : jungleExportData(cup.settings, data, !!cup.playerCount)}
          />
        )}
      </SetupTab>
      {['score', 'identity', 'club'].includes(section) && renderPlay()}
    </>
  );

  function renderPlay() {
    const current = event.currentRound ?? 0;
    const round = selectedRound ?? current;
    const { results } = snapshot;
    function edit(assignmentId: string, board: number) {
      if (disabled || finished) return;
      setEditor({
        assignmentId,
        board,
        revision: snapshot.revision,
        saved: snapshot.results[resultKey(assignmentId, board)],
      });
    }
    if (section === 'score') {
      if (!synced && !editor) return loadingScores;
      if (!cup.playerCount) return <p className="footnote">尚未分隊</p>;
      if (!current) return <p className="footnote">尚未安排桌次</p>;
      const first = event.assignments.find((a) => a.round === round && a.room === 'open');
      const target = editor && event.assignments.find((a) => a.id === editor.assignmentId);
      return (
        <div className="jungle">
          {synced && (
            <JungleBoards
              event={{ ...event, results }}
              round={round}
              rounds={current}
              setRound={setRound}
              team={team ?? first?.ns ?? event.participants[0].id}
              selectTeam={setTeam}
              onEdit={finished || busy ? undefined : edit}
            />
          )}
          {editor && target && !finished && (
            <BoardEditor
              event={event}
              edit={editor}
              data={synced ? data : undefined}
              settled={!!snapshot.club?.finalized.includes(target.round)}
              busy={disabled}
              onClose={() => setEditor(undefined)}
              submit={(input) => act(input, snapshot.revision, editor.revision)}
            />
          )}
        </div>
      );
    }

    const assignments = snapshot.assignments
      .filter((a) => a.round === current)
      .sort((a, b) => Number(a.table) - Number(b.table));
    const missing = assignments.flatMap((a) =>
      a.boards
        .filter((n) => !results[resultKey(a.id, n)])
        .map((board) => ({ assignment: a, board })),
    );
    if (section === 'identity')
      return cup.playerCount ? (
        <Identity {...session} complete={!missing.length} />
      ) : (
        <p className="footnote">尚未分隊</p>
      );

    const playing = !!current && event.roundPhase === 'playing';
    const title = playing ? '結束本圈並公開成績' : '產生下一圈（瑞士配對）';
    function roundHeading() {
      if (finished) return '已揭曉結果';
      if (!current) return cup.playerCount ? '分隊完成' : '尚未分隊';
      const state = playing
        ? missing.length
          ? '收分中'
          : '成績已收齊'
        : current === event.rounds
          ? '已結算'
          : '圈間休息';
      return `第 ${current} 圈 · ${state}`;
    }
    const mismatches = finished ? [] : openingLeadMismatches({ ...snapshot, assignments });
    function editButton(a: PublicEvent['assignments'][number], board: number, lead?: string) {
      return (
        <button
          key={resultKey(a.id, board)}
          className="button subtle"
          disabled={disabled}
          onClick={() => {
            setRound(a.round);
            setTeam(a.ns);
            edit(a.id, board);
            showScores();
          }}
        >
          第 {a.round} 圈 · 第 {a.table} 桌 · {a.room === 'open' ? '開室' : '閉室'} · 牌 {board}
          {lead && <OpeningLead lead={lead} />}
        </button>
      );
    }
    return (
      <>
        <section className="round-workflow">
          <div className="round-workflow-heading">
            <h4>{roundHeading()}</h4>
          </div>
          {!!cup.playerCount && !finished && (playing || current < event.rounds) && (
            <div className="button-row round-workflow-actions">
              <button
                className="button primary"
                disabled={disabled || !!missing.length}
                onClick={() => {
                  if (window.confirm(title)) void act({ type: playing ? 'finish' : 'next' });
                }}
              >
                {title}
              </button>
            </div>
          )}
        </section>
        {playing && missing.length > 0 && (
          <section className="import-export-section">
            <h4>缺分</h4>
            <div className="button-row">
              {missing.map(({ assignment, board }) => editButton(assignment, board))}
            </div>
          </section>
        )}
        <section className="import-export-section">
          <h4>牌型公開</h4>
          <PublicationPanel event={snapshot} busy={disabled} save={save} />
        </section>
        {mismatches.length > 0 && (
          <section className="import-export-section">
            <h4>首引不符</h4>
            <div className="button-row">
              {mismatches.map(({ assignment, result, lead }) =>
                editButton(assignment, result.board, lead),
              )}
            </div>
          </section>
        )}
        {!!cup.playerCount && !finished && <Links {...session} links={links} />}
      </>
    );
  }
}
