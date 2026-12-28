import { sideNames } from '@/lib/board-labels';
import { formatCardText } from '@/lib/card-text';
import { canCorrectScores } from '@/lib/stage-lifecycle';
import { recorderName } from '@/lib/table-seating';
import { MiniScoreReference } from '@/components/mini-score-reference';
import { ContractEntry } from '@/components/contract-entry';
import {
  applyHcp,
  applyMiniContract,
  asResult,
  miniFieldsValue,
  parsedResult,
  storedContract,
  type ScoreFormState,
} from '@/lib/contract-choice';
import { canonical } from '@/lib/canonical-json';
import { tableIdentityKey } from '@/lib/scoring-context';
import { adjustedGrades, resultKey, type Result } from '@/lib/model';
import { adjustedLabel } from '@/lib/adjusted-score';
import { clubAssignmentFinalized } from '@/lib/club-confirmation';
import { dealHcp, hcpProblem } from '@/lib/recorded-hcp';
import { participantNumber } from '@/lib/participant-number';
import { contractScore } from '@/lib/scoring';
import { knockoutSlots } from '@/lib/knockout-display';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { roundLabel } from '@/lib/team-movement';
import { RoundPicker } from '../round-picker';
import { amount } from '../chicago-result';
import { Check } from 'lucide-react';
import { ChicagoHcpFields, DeclarerWarning, HcpFields } from '../hcp-fields';
import { MiniContractFields } from '../mini-contract-fields';
import {
  AdminEvent,
  displayContract,
  number,
  resultText,
  signed,
  vulNames,
} from '../scoreboard-shared';
import { SplitContractEditor } from '../split-contract-editor';

const chicagoAmount = (value: number | null | undefined) =>
  value == null ? undefined : amount(value);

type Props = {
  assignment: string;
  board: number;
  busy: boolean;
  correctionPending: boolean;
  refreshingStage: boolean;
  retryCorrection?: () => void;
  correctionConflict: boolean;
  correctionVersion: number;
  event: AdminEvent;
  existing?: Result;
  saveResult: Props['save'];
  input: ScoreFormState;
  reason: string;
  reloadCorrection: () => Promise<void>;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
  setAssignment: React.Dispatch<React.SetStateAction<string>>;
  setBoard: React.Dispatch<React.SetStateAction<number>>;
  setInput: (input: ScoreFormState) => void;
  setReason: (reason: string) => void;
};
export function ScorePanel({
  assignment,
  board,
  busy,
  correctionPending,
  refreshingStage,
  retryCorrection,
  correctionConflict,
  correctionVersion,
  event,
  existing,
  saveResult,
  input,
  reason,
  reloadCorrection,
  save,
  setAssignment,
  setBoard,
  setInput,
  setReason,
}: Props) {
  const selected = event.assignments.find((a) => a.id === assignment);
  const recorder = event.canDirect && selected && recorderName(event, selected);
  const round = selected?.round ?? 1;
  const rounds = [...new Set(event.assignments.map((a) => a.round))].sort((a, b) => a - b);
  const slots = event.knockout ? knockoutSlots(event.knockout) : [];
  function selectRound(r: number) {
    const first = event.assignments.find((a) => a.round === r)!;
    setAssignment(first.id);
    setBoard(first.boards[0]);
  }
  // Auxiliary editors initialize from this result, independent of other tables' writes.
  const editorKey = canonical([correctionVersion, assignment, board, existing]);
  const otherRoom = event.kind === 'teams' && selected && event.assignments.find(a =>
    a.matchId === selected.matchId && a.room !== selected.room && a.boards.includes(board));
  const adjustmentKey = otherRoom
    ? canonical([editorKey, tableIdentityKey(event, otherRoom), event.results[resultKey(otherRoom.id, board)]]) : editorKey;
  const name = (id: string) => event.participants.find((p) => p.id === id)?.name ?? id;
  const adjusted = existing?.status === 'adjusted';
  const canCorrect = canCorrectScores(event);
  const adjustmentLocked = busy || correctionPending || !canCorrect || !!existing?.split ||
    (!!selected && clubAssignmentFinalized(event, selected));
  const mini = event.gameMode === 'minibridge';
  const form = { ...input, assignmentId: assignment, board, miniBridge: mini };
  const fields = storedContract(form.choice, { passDefaults: form.passDefaults, miniBridge: mini });
  const scored = fields && assignment ? asResult(fields, form) : null;
  const savable = selected?.boards.includes(board) && (!event.chicago || !hcpProblem(form.hcp)) ? parsedResult(form) : null;
  const vulnerability = event.boards.find((b) => b.number === board)?.vulnerability ?? 'None';

  return (
    <>
      {event.canDirect && selected && event.projection.matches.some(match => match.id === selected.matchId && match.provisional) && (
        <button type="button" className="button danger" disabled={busy || !canCorrect}
          onClick={() => save({
            action: 'settings', status: event.status, reason: '移除暫定 VP',
            removeProvisionalVp: selected.matchId,
          })}>
          移除本場暫定 VP
        </button>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!canCorrect || busy || correctionPending || !savable || adjusted || correctionConflict) return;
          await saveResult({ action: 'results', results: [savable] });
        }}
      >
        <div className="form-grid score-selection">
          <div className="field">
            圈次
            {!rounds.length ? '尚未安排桌次' : (
              <RoundPicker
                borderless={!!event.chicago}
                unit={event.knockout ? '節' : '圈'}
                labels={rounds.map((r) => slots[r - 1]?.label ?? roundLabel(event, r))}
                round={rounds.indexOf(round) + 1}
                onSelect={(index) => selectRound(rounds[index - 1])}
              />
            )}
          </div>
          <label className="field">
            桌次
            <select
              value={assignment}
              onChange={(e) => {
                const a = event.assignments.find((a) => a.id === e.target.value)!;
                setAssignment(a.id);
                setBoard(a.boards[0]);
              }}
            >
              {event.assignments
                .filter((a) => a.round === round)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.table}
                    {event.kind === 'teams' && !event.teamMovement
                      ? a.room === 'open'
                        ? ' · 開室'
                        : ' · 閉室'
                      : ''}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            牌號
            <select value={board} onChange={(e) => setBoard(Number(e.target.value))}>
              {selected?.boards.map((b) => (
                <option key={b} value={b}>{displayedBoardNumber(b, event)}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="seating-note">
          {(['NS', 'EW'] as const).map((side) => {
            const id = selected?.[side === 'NS' ? 'ns' : 'ew'];
            const standing = event.projection.standings.find((s) => s.id === id);
            const method = event.pairMethod ?? 'mp';
            const score = standing?.score;
            const summary = id
              ? event.chicago ? `資產 ${chicagoAmount(score)} / 底注 ${chicagoAmount(selected?.base)}`
                : event.knockout ? participantNumber(id) : `${participantNumber(id)} / ${score == null ? '—' : `${score >= 0 && method !== 'mp' ? '+' : ''}${number(score, method === 'butler' && Number.isInteger(score) ? 0 : 2)}${event.kind === 'teams' ? ' VP' : method === 'mp' ? '%' : ' IMP'}`}${standing ? ` / #${standing.rank}` : ''}`
              : '—';
            return (
              <div className="seating-participant" key={side}>
                <div className="seating-name" title={id ? name(id) : ''}>
                  <b>{sideNames[side]}</b>
                  <span>{id ? name(id) : '—'}</span>
                </div>
                <small title={summary}>{summary}</small>
              </div>
            );
          })}
        </div>
        {recorder && <p className="footnote">輸入：{recorder}</p>}
        {retryCorrection && (
          <div role="alert">
            成績載入逾時，請重試。
            <button type="button" onClick={retryCorrection}>重試載入成績</button>
          </div>
        )}
        {correctionPending && !refreshingStage && !retryCorrection && <p role="status">載入成績中…</p>}
        {!correctionPending && <>
        {correctionConflict && (
          <div className="alert">
            <span role="alert">這副成績剛被其他裝置更新，表單仍保留未存檔的內容。重新載入會捨棄草稿並帶入最新成績。</span>
            <button type="button" disabled={busy} onClick={reloadCorrection}>重新載入此副成績</button>
          </div>
        )}
        {(!adjusted || correctionConflict) && <>
        {mini && (
          <>
            <HcpFields
              value={miniFieldsValue(form)}
              onChange={(value) => setInput(applyHcp(form, value))}
              dealer={event.boards.find((b) => b.number === board)?.dealer ?? 'N'}
            />
            <MiniContractFields value={miniFieldsValue(form)} onChange={(value) => setInput(applyMiniContract(form, value))} />
          </>
        )}
        {event.chicago && <ChicagoHcpFields value={form.hcp} onChange={hcp => setInput({ ...input, hcp })} />}
        <ContractEntry
          key={correctionVersion}
          value={input.choice}
          showLevel={!mini}
          showStrain={!mini}
          showDoubled={!mini}
          onChange={(choice) => setInput({ ...input, choice })}
        />
        <label className="field">
          首攻（選填）
          <input
            maxLength={4}
            value={formatCardText(input.choice.lead)}
            placeholder="例如 SA"
            onChange={(e) => {
              const lead = e.target.value.toUpperCase();
              setInput({ ...input, choice: { ...input.choice, lead } });
            }}
          />
        </label>
        <div className="score-preview" aria-live="polite">
          {mini && scored && <DeclarerWarning value={scored} actualHcp={dealHcp(event.boards.find(b => b.number === board)?.deal)} dealer={event.boards.find(b => b.number === board)?.dealer ?? 'N'} />}
          <span>南北原始分</span>
          <strong>{scored ? signed(contractScore(scored, vulnerability, mini)) : '—'}</strong>
          <small>{vulNames[vulnerability]}</small>
        </div>
        {mini && <MiniScoreReference value={scored} />}
        <label className="field">
          {existing ? '更正原因（選填）' : '紀錄說明（選填）'}
          <input maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {event.chicago && existing?.status === 'cancelled' ? <p>本副已取消，可補登完整成績。</p> : existing && (
          <p className="footnote mono">
            目前紀錄：{displayContract(existing)} {existing.declarer} {resultText(existing)}
            ，南北 {signed(existing.nsScore)}。提交後會保留前後差異。
          </p>
        )}
        {!adjusted && <div className="button-row score-actions">
          <button
            className="button subtle"
            disabled={
              busy || correctionConflict || !savable ||
              !canCorrect ||
              !!existing?.split ||
              (!event.chicago && existing?.status === 'cancelled')
            }
          >
            <Check size={16} />
            {busy ? '儲存中…' : existing ? '儲存更正並重算' : '提交成績'}
          </button>
          {!event.chicago && <button
            type="button"
            className={existing?.status === 'cancelled' ? 'button subtle' : 'button danger'}
            disabled={busy || correctionConflict || !canCorrect || !!existing?.split}
            onClick={() =>
              saveResult({
                action: 'ruling',
                assignmentId: assignment,
                board,
                cancelled: existing?.status !== 'cancelled',
                reason,
              })
            }
          >
            {existing?.status === 'cancelled' ? '恢復取消前狀態' : '取消此副'}
          </button>}
          {existing && (
            <button
              type="button"
              className="button danger"
              disabled={busy || correctionConflict || !canCorrect || !!existing.split || !!event.club?.finalized.includes(selected?.round ?? 0)}
              onClick={() => {
                if (!window.confirm('清除此桌第 ' + displayedBoardNumber(board, event) + ' 副成績，回到未收分？合約、首引與大牌點將清除，本桌須重新輸入及確認。原紀錄保留於操作紀錄。')) return;
                void saveResult({ action: 'clear-result', assignmentId: assignment, board, reason });
              }}
            >清除此副成績，回到未收分</button>
          )}
        </div>}
        </>}
        {adjusted && <p>{adjustedLabel(existing, sideNames)}</p>}
        {existing && event.club?.finalized.includes(selected?.round ?? 0) && (
          <p className="footnote">本圈已結算，不開放清除單副成績。</p>
        )}
        {!canCorrect && (
          <p className="footnote">賽段已結束，成績已定案，不再接受更正。</p>
        )}
        </>}
      </form>
      {!event.chicago && event.canDirect && selected?.boards.includes(board) && (
        <form
          key={`adjusted:${adjustmentKey}`}
          hidden={correctionPending}
          onSubmit={(e) => {
            e.preventDefault();
            const submitter = (e.nativeEvent as SubmitEvent).submitter;
            const form = new FormData(e.currentTarget);
            const clear = submitter instanceof HTMLButtonElement && submitter.value === 'clear';
            const reason = String(form.get('reason') ?? '').trim();
            if (adjustmentLocked || reason.length < 2) return;
            // The correction poll carries one room. A team award writes both.
            const saveAdjustment = event.kind === 'teams' ? save : saveResult;
            void saveAdjustment({
              action: 'adjusted-score', assignmentId: assignment, board, reason,
              award: clear ? null : { ns: form.get('ns'), ew: form.get('ew') },
            });
          }}
        >
          <fieldset className="score-section" disabled={adjustmentLocked}>
            <legend>調整分</legend>
            <div className="form-grid">
              {(['ns', 'ew'] as const).map((side) => (
                <label key={side} className="field">
                  {side === 'ns' ? '南北' : '東西'}
                  <select name={side} defaultValue={existing?.adjusted?.[side] ?? 'A'}>
                    {adjustedGrades.map((grade) => <option key={grade}>{grade}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <label className="field">
              裁定理由
              <input name="reason" minLength={2} maxLength={200} required />
            </label>
            {!correctionPending && <div className="button-row">
              <button className="button subtle">儲存調整分</button>
              {adjusted && <button className="button danger" value="clear">撤銷調整分</button>}
            </div>}
          </fieldset>
        </form>
      )}
      {event.canDirect &&
        !adjusted &&
        event.kind === 'teams' &&
        existing &&
        existing.status !== 'cancelled' &&
        selected && (
          <SplitContractEditor
            key={`split:${editorKey}`}
            pending={correctionPending}
            result={existing}
            names={{ ns: name(selected.ns), ew: name(selected.ew) }}
            vulnerability={event.boards.find((b) => b.number === board)?.vulnerability ?? 'None'}
            miniBridge={event.gameMode === 'minibridge'}
            disabled={busy || !canCorrect}
            save={saveResult}
          />
        )}
      {event.kind === 'teams' && selected && (
        <form key={tableIdentityKey(event, selected)} onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void save({
            action: 'table-lineup',
            assignmentId: selected.id,
            playerNames: Object.fromEntries(
              ['N', 'E', 'S', 'W'].map((s) => [s, String(data.get(`seat-${s}`) ?? '')]),
            ),
            reason: '更新本桌東南西北姓名',
          });
        }}>
          <fieldset className="score-section">
            <legend>本桌上場賽員</legend>
            <div className="form-grid">
              {(['N', 'E', 'S', 'W'] as const).map((seat) => {
                const team = event.participants.find(
                  (p) => p.id === (seat === 'N' || seat === 'S' ? selected.ns : selected.ew),
                );
                return (
                  <label className="field" key={seat}>
                    {{ N: '北', E: '東', S: '南', W: '西' }[seat]} · {team?.name}
                    <select name={`seat-${seat}`} defaultValue={selected.playerNames?.[seat] ?? ''}>
                      <option value="">尚未指定</option>
                      {team?.players
                        .split('、')
                        .filter(Boolean)
                        .map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                    </select>
                  </label>
                );
              })}
            </div>
            <button className="button subtle" disabled={busy}>儲存上場名單</button>
          </fieldset>
        </form>
      )}
    </>
  );
}
