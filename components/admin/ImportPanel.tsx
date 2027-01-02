import { chicagoMovementCsv, directorResultsCsv, directorStageData, type JungleExport } from '@/lib/director-exports';
import { hasCompleteDeal } from '@/lib/deal-sheet-boards';
import { displayNumber } from '@/lib/score-format';
import { supportsSheets } from '@/lib/sheets';
import { exportTeamSetup, planTeamSetup, supportsTeamSetup } from '@/lib/team-setup';
import { planMovementImport } from '@/lib/movement-import';
import { stageRules } from '@/lib/stage-lifecycle';
import { seatPairingProblem } from '@/lib/club-seats';
import { stageExport } from '@/lib/read-models/club-registration';
import { ParticipantsSetup } from '../participants-setup';

import { dealSetOptions, displayRange, knockoutSlots } from '@/lib/knockout-display';
import { boardRange } from '@/lib/board-groups';
import { importedNumbers } from '@/lib/pbn-import';
import {
  exportMovement,
  exportPbn,
  exportResultsCsv,
} from '@/lib/imports';
import { exportLineups, lineupRosterAdditions, parseLineups } from '@/lib/lineup-import';
import type { BridgeEvent } from '@/lib/model';
import { exportRosters, parseRosters } from '@/lib/roster-import';
import { exportRoundTimes, parseRoundTimes } from '@/lib/round-times-import';
import { isInterleaved, roundLabel, teamByes } from '@/lib/team-movement';
import { ArrowDownToLine, Printer } from 'lucide-react';
import { useRef, useState } from 'react';
import { Modal } from '../event-dialogs';
import { MovementPanel } from '../movement-panel';
import { PbnImportReview, usePbnImport } from '../pbn-import-review';
import { RandomDealsPanel } from '../random-deals-panel';
import { AdminEvent, download } from '../scoreboard-shared';
import { SwissPanel } from '../swiss-panel';
import { DirectorDealSheetDownload } from './DirectorDealSheetDownload';

type Props = {
  deskCount?: number;
  startRegistration?: React.ReactNode;
  target?: string;
  setTarget?: (value: string) => void;
  busy: boolean;
  event: AdminEvent;
  importReason: string;
  importType: string;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
  setError: React.Dispatch<React.SetStateAction<string>>;
  setImportReason: React.Dispatch<React.SetStateAction<string>>;
  setImportType: React.Dispatch<React.SetStateAction<string>>;
  setText: React.Dispatch<React.SetStateAction<string>>;
  text: string;
};
export function ImportPanel({
  deskCount, startRegistration,
  target = '', setTarget,
  busy,
  event,
  importReason,
  importType,
  save,
  setError,
  setImportReason,
  setImportType,
  setText,
  text,
}: Props) {
  const [additions, setAdditions] = useState<ReturnType<typeof lineupRosterAdditions>>([]);
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState('');
  const { canImportMovement: canImport, canCorrect, canReplaceMovement } = stageRules(event);
  const registrationProblem = seatPairingProblem(event, deskCount);
  const canImportMovement = canImport && !registrationProblem;
  const movementBlocked = (importType === 'movement' && !canImportMovement) ||
    (importType === 'team-setup' && !canReplaceMovement);
  const sets = event.knockout ? dealSetOptions(event.knockout) : [];
  const dealSetId = sets.find(s => s.id === target)?.id ?? sets[0]?.id;
  const pbnOpen = !event.knockout || importType === 'pbn';
  const [random, setRandom] = useState(false);
  const pbn = usePbnImport(event,dealSetId);
  const pendingFile = useRef<File | null>(null);

  function changeText(value: string) {
    pendingFile.current = null;
    setText(value);
    setAdditions([]);
    setPreview('');
    pbn.reset();
  }

  function previewImport() {
    if (movementBlocked) return;
    setError('');
    setPreview('');
    try {
      if (importType === 'team-setup') {
        const { rosters, movement, times, maxBoardNumber } = planTeamSetup(event as BridgeEvent, text);
        setPreview(
          `${rosters.length} 隊，${times.length} 圈，每圈 ${movement?.boardsPerRound ?? event.boardsPerRound} 副，` +
          `最大牌號 ${maxBoardNumber || '無上限'}，${movement ? '更新賽程' : '賽程不變'}`,
        );
      } else if (importType === 'rosters') {
        const rows = parseRosters(text, event);
        setPreview(
          '更新 ' +
            rows.length +
            ' 隊名單（未列出的隊伍保持不變）：\n' +
            rows
              .map(
                (r) =>
                  r.teamName +
                  '：隊長 ' +
                  (r.captain || '未設定') +
                  '；賽員 ' +
                  (r.players.join('、') || '清空'),
              )
              .join('\n'),
        );
      } else if (importType === 'lineups') {
        const rows = parseLineups(text, event);
        setAdditions(lineupRosterAdditions(rows, event));
        setPreview(
          `共 ${rows.length} 組入座名單；僅更新所列桌次。\n${rows.map((r) => `${r.assignmentId}：${(['N', 'E', 'S', 'W'] as const).map((s) => `${s} ${r.playerNames[s] || '未指定'}`).join(' / ')}`).join('\n')}`,
        );
      } else if (importType === 'round-times') {
        const rows = parseRoundTimes(text, event);
        const slots = event.knockout ? knockoutSlots(event.knockout) : [];
        const label = (r: number) => slots[r - 1]?.label ?? `第 ${roundLabel(event, r)} 圈`;
        const local = (value: string) =>
          new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
        setPreview(
          `共 ${rows.length} 圈時間（臺灣時間），僅更新所列圈次：\n${rows.map((row) => `${label(row.round)}：${row.startAt && row.endAt ? `${local(row.startAt)} — ${local(row.endAt)}` : '清除時間'}`).join('\n')}`,
        );
      } else if (importType === 'pbn') {
        pbn.validate(text);
      } else {
        const { rows, byeVp, replaceDefault } = planMovementImport(event as BridgeEvent, text);
        const byes = teamByes({
          ...event,
          assignments: rows,
          byeVp: byeVp ?? event.byeVp,
        });
        setPreview(
          `共 ${rows.length} 組桌次安排。${isInterleaved(rows) ? '交錯循環依同一對戰的兩桌實際圈次比較。' : replaceDefault ? '首次匯入會取代預設賽程。' : '僅更新所列圈次，已開始及未列出的圈次保持不變。'}${byes.length ? '\n輪空：' + byes.map((b) => `第 ${b.round} 圈 ${event.participants.find((p) => p.id === b.participantId)?.name}，${displayNumber(b.vp)} VP`).join('；') : ''}`,
        );
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function submitImport() {
    if (movementBlocked) return;
    setConfirming(false);
    try {
      const payload =
        importType === 'rosters' || importType === 'team-setup'
          ? { action: importType + '-import', csv: text }
          : importType === 'lineups'
            ? { action: 'lineups-import', csv: text, confirmAdditions: !!additions.length }
            : importType === 'pbn'
              ? pbn.payload
              : importType === 'round-times'
                ? { action: 'round-times-import', csv: text }
                : { action: 'movement', csv: text };
      if (payload && await save({ ...payload, reason: importReason })) {
        changeText('');
        setImportReason('');
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const boardNumberSettings = (
    <form
      className="round-settings-form import-export-section"
      key={`board-number-${event.maxBoardNumber}`}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        void save({
          action: 'settings',
          status: event.status,
          maxBoardNumber: Number(data.get('maxBoardNumber')),
          reason: '變更最大牌號',
        });
      }}
    >
      <label className="field">
        最大牌號
        <input
          name="maxBoardNumber"
          type="number"
          min="0"
          disabled={busy || !canCorrect}
          defaultValue={event.maxBoardNumber ?? (event.kind === 'pairs' ? 0 : 32)}
        />
      </label>
      <p className="footnote">
        超過上限後從牌號 1 重新開始。留空或填 0 表示不設上限。
      </p>
      <button className="button subtle" disabled={busy || !canCorrect}>
        儲存最大牌號
      </button>
    </form>
  );

  if (event.teamFormat === 'knockout' && !event.knockout) return event.canDirect ? <ParticipantsSetup key={event.revision} event={event as BridgeEvent} busy={busy} save={save} /> : null;
  const schedule = (
    <>
      {event.canDirect && deskCount === undefined && !event.club?.seats && <ParticipantsSetup startRegistration={startRegistration} key={event.revision} event={event} busy={busy} save={save} />}
      {event.kind === 'teams' && event.teamFormat !== 'knockout' && !event.swiss && !event.assignments.length && event.participants.length > 0 && (
        <p className="footnote">請選擇瑞士制或循環賽。排好賽程後，若要換賽制，請另建賽段。</p>
      )}
      {!event.knockout && event.teamFormat !== 'knockout' && (
        <SwissPanel
          key={`swiss-${event.id}-${event.revision}`}
          event={event as BridgeEvent}
          busy={busy}
          save={save}
        />
      )}
      {!event.swiss && !event.knockout && event.teamFormat !== 'knockout' && (
        <MovementPanel
          deskCount={deskCount}
          key={`movement-${event.id}-${event.revision}`}
          event={event as BridgeEvent}
          busy={busy}
          save={save}
        />
      )}
      {event.teamFormat !== 'knockout' && boardNumberSettings}
      {pbnOpen && event.knockout && (
        <label className="field">
          目標牌組
          <select
            value={dealSetId}
            onChange={(e) => {
              setTarget?.(e.target.value);
              changeText('');
            }}
          >
            {sets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} · 牌號 {displayRange(event, s.boards)}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
  const upload = (
      <section className="import-export-section">
        {event.teamFormat === 'jungle' ? <h4>牌型 PBN</h4> : <>
        <h4>匯入資料</h4>
        <label className="field">
          匯入類型
          <select
            value={importType}
            onChange={(e) => {
              setImportType(e.target.value);
              changeText('');
            }}
          >
            <option value="pbn">牌型 PBN</option>
            <option value="round-times">各圈時間區間 CSV</option>
            {!event.swiss && event.teamFormat !== 'knockout' && <option value="movement" disabled={!canImportMovement}>賽程編排 CSV</option>}
            {supportsTeamSetup(event) && <option value="team-setup" disabled={!canReplaceMovement}>賽前設定 CSV</option>}
            {event.kind === 'teams' && <option value="rosters">隊伍賽員名單 CSV</option>}
            {event.kind === 'teams' && <option value="lineups">入座名單 CSV</option>}
          </select>
        </label>
        </>}
        {!!deskCount && <p role="status" className="footnote">無法匯入賽程編排，{registrationProblem}</p>}
        {importType === 'pbn' && (
          <p className="footnote">
            {dealSetId ? 'Board 請填所選牌組的顯示牌號。' : '可逐圈或整場匯入，Board 請填流水牌號。'}
            {event.gameMode === 'minibridge' && '迷你橋牌一律無身價。'}
            <br />
            <strong className="mono">已匯入 {(dealSetId && event.knockout ? displayRange(event, importedNumbers(event.boards).filter(n => event.knockout!.dealSets[dealSetId].includes(n))) : boardRange(importedNumbers(event.boards))) || '無'}</strong>
          </p>
        )}
        <label className="field">
          選擇檔案（最多 200 KB）
          <input
            key={importType}
            type="file"
            accept={importType === 'pbn' ? '.pbn' : '.csv'}
            onChange={async (e) => {
              const input = e.target;
              const file = input.files?.[0];
              pendingFile.current = file ?? null;
              if (file) {
                pbn.reset();
                setPreview('');
                setError('');
                if (file.size > 200000) {
                  setError('檔案超過 200 KB');
                  return;
                }
                try {
                  const contents = await file.text();
                  if (input.isConnected && pendingFile.current === file) changeText(contents);
                } catch {
                  if (input.isConnected && pendingFile.current === file) setError('無法讀取檔案');
                }
              }
            }}
          />
        </label>
        <label className="field">
          或貼上內容
          <textarea
            rows={importType === 'pbn' ? 5 : 8}
            value={text}
            onChange={(e) => changeText(e.target.value)}
            placeholder={importType === 'team-setup' ? undefined :
              importType === 'rosters'
                ? `teamId,teamName,captain,players\n${event.participants[0]?.id ?? 't1'},隊伍名稱,隊長姓名,賽員甲;賽員乙`
                : importType === 'lineups'
                  ? 'assignmentId,N,E,S,W\nr1m1o,北家姓名,東家姓名,南家姓名,西家姓名'
                  : importType === 'movement'
                    ? event.kind === 'teams'
                      ? 'round,table,room,ns,ew,boards\n1,1,open,p1,p2,1;2\n1,1,closed,p2,p1,1;2'
                      : 'round,table,ns,ew,boards\n1,1,p1,p2,1;2'
                    : importType === 'round-times'
                      ? 'round,startAt,endAt\n1,09:00,09:30\n2,09:35,10:05'
                      : '[Board "1"]\n[Dealer "N"]\n[Vulnerable "None"]\n[Deal "N:..."]'
            }
          />
        </label>
        <label className="field">
          匯入說明（選填）
          <input
            maxLength={200}
            value={importReason}
            onChange={(e) => setImportReason(e.target.value)}
          />
        </label>
        {importType === 'pbn' && <PbnImportReview review={pbn} disabled={busy} />}
        <div className="button-row">
          <button className="button subtle" disabled={movementBlocked} onClick={previewImport}>
            驗證並預覽
          </button>
          <button
            className="button primary"
            disabled={busy || movementBlocked || (importType === 'pbn' ? !pbn.payload : !preview)}
            onClick={() => additions.length ? setConfirming(true) : void submitImport()}
          >
            {busy ? '匯入中…' : '確認匯入'}
          </button>
        </div>
        {confirming && (
          <Modal title="加入名單外的隊員？" onClose={() => setConfirming(false)}>
            {additions.map(({ teamId, teamName, names }) => (
              <p key={teamId}><strong>{teamName}</strong>　{names.join('、')}</p>
            ))}
            <div className="button-row">
              <button className="button subtle" onClick={() => setConfirming(false)}>取消</button>
              <button className="button primary" disabled={busy} onClick={submitImport}>加入並匯入</button>
            </div>
          </Modal>
        )}
        {preview && <pre className="import-preview">{preview}</pre>}
        {importType !== 'pbn' && importType !== 'team-setup' && <p className="footnote">
          {importType === 'rosters'
            ? '每隊一列，以 teamId 對應現有隊伍。賽員以頓號或分號（;/；）分隔；取代所列隊伍的完整名單與隊長，留白表示清空。未列出的隊伍保持不變；仍在入座名單中的賽員不可移除。'
            : importType === 'lineups'
              ? '欄位：assignmentId,N,E,S,W。名單外的姓名經確認後加入所屬隊伍。空白座位表示清除，未列出的桌次保持不變。'
              : importType === 'round-times'
                ? '欄位：round,startAt,endAt。時間使用 HH:mm（賽段開始日期）或 YYYY-MM-DD HH:mm，皆為臺灣時間。只更新所列圈次；開始與結束皆留空可清除該圈時間。時間不會自動切換圈次。'
                : `可先匯出賽程再修改，逐圈匯入時每圈須包含完整賽程；已開始的圈次不可更改。${event.kind === 'teams' ? '一般隊制賽填 room：open/closed，同桌兩室方向相反、牌組相同。交錯循環另填 matchId 配對跨圈兩桌，須一次匯入完整賽程。奇數隊輪空可附 byeVp，預設 12。' : ''}`}
        </p>}
      </section>
  );
  // Jungle draws its own schedule and uses only the PBN upload here.
  if (event.teamFormat === 'jungle') return upload;
  return (
    <>
      {schedule}
      {upload}
      {pbnOpen && event.knockout && (
        <button
          type="button"
          className="button subtle"
          aria-expanded={random}
          onClick={() => setRandom(!random)}
        >
          {random ? '收合隨機發牌' : '隨機發牌'}
        </button>
      )}
      {pbnOpen && (!event.knockout || random) && (
        <RandomDealsPanel
          key={`deals-${event.id}-${event.revision}-${dealSetId}`}
          dealSetId={dealSetId}
          event={event}
          locked={
            dealSetId
              ? Object.values(event.results).some((r) =>
                  event.knockout?.dealSets[dealSetId].includes(r.board),
                )
              : Object.keys(event.results).length > 0
          }
          busy={busy}
          save={save}
        />
      )}
      <ExportPanel event={event} pbnOpen={pbnOpen} dealSetId={dealSetId} />
    </>
  );
}

export function ExportPanel({ event, pbnOpen, dealSetId, jungle }: {
  event: AdminEvent;
  pbnOpen?: boolean;
  dealSetId?: string;
  jungle?: JungleExport;
}) {
  const special = !!event.chicago || event.teamFormat === 'jungle';
  if (special && !event.canDirect) return null;
  // Jungle supplies its roster and settings only once all reads cover the same save.
  const disabled = event.teamFormat === 'jungle' && !jungle;
  const hasDeals = !event.chicago && (event.teamFormat !== 'jungle' || event.boards.some(hasCompleteDeal));

  function csv(label: string, name: string, contents: () => string) {
    return (
      <button
        className="button subtle"
        disabled={disabled}
        onClick={() => download(`${event.id}-${name}.csv`, contents(), 'text/csv')}
      >
        <ArrowDownToLine size={16} />
        {label} CSV
      </button>
    );
  }
  function downloadDeals() {
    const selected = event.knockout && pbnOpen && dealSetId ? event.knockout.dealSets[dealSetId] : undefined;
    const boards = selected ? selected.map(id => event.boards.find(b => b.number === id)!) : event.boards;
    download(event.id + (selected ? '-' + dealSetId : '') + '.pbn', exportPbn({ boards: boards as BridgeEvent['boards'] }));
  }
  function stageData() {
    return special ? directorStageData(event, jungle) : stageExport(event);
  }
  return (
    <section className="import-export-section">
      <h4>匯出資料</h4>
      {!special && <p>下載目前賽事的成績、賽程或牌型。</p>}
      <div className="button-row export-row">
        {event.kind === 'teams' && csv('隊伍賽員名單', 'rosters', () => exportRosters(event))}
        {event.kind === 'teams' && csv('入座名單', 'lineups', () => exportLineups(event))}
        {!event.chicago && csv('各圈時間區間', 'round-times', () => exportRoundTimes(event))}
        {csv('成績', 'results', () => special ? directorResultsCsv(event) : exportResultsCsv(event as BridgeEvent))}
        {csv('賽程編排', 'movement', () => event.chicago ? chicagoMovementCsv(event) : exportMovement(event as BridgeEvent))}
        {supportsTeamSetup(event) && csv('賽前設定', 'team-setup', () => exportTeamSetup(event as BridgeEvent))}
        {hasDeals && (
          <>
            <button className="button subtle" disabled={disabled} onClick={downloadDeals}>
              <ArrowDownToLine size={16} />
              {event.knockout && pbnOpen ? '所選牌組 PBN' : '牌型 PBN'}
            </button>
            <DirectorDealSheetDownload key={event.id} event={event} disabled={disabled} />
          </>
        )}
        {supportsSheets(event) && (!event.knockout || pbnOpen) && (event.rounds ? (
          <a
            className="button subtle"
            href={`/sheets?event=${encodeURIComponent(event.id)}&round=${event.currentRound || 1}`}
            target="_blank"
            rel="noopener"
          >
            <Printer size={16} />
            計分紙
          </a>
        ) : (
          <button className="button subtle" disabled><Printer size={16} />計分紙</button>
        ))}
        <button
          className="button subtle"
          disabled={disabled}
          onClick={() =>
            download(
              `${event.id}-backup.json`,
              JSON.stringify(stageData(), (key, value) => key === 'recorderName' ? undefined : value, 2),
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={16} />
          賽段資料匯出
        </button>
      </div>
    </section>
  );
}

export function ArchivePanel({ event, busy, save }: Pick<Props, 'event' | 'busy' | 'save'>) {
  if (!event.canDirect) return null;
  return (
    <section className="import-export-section" aria-label="封存賽段">
      <h3>封存賽段</h3>
      <p>{event.stageArchived ? '此賽段已封存，僅裁判可見。' : '封存後僅裁判可見，觀眾、賽務與收分裝置無法存取；不影響同賽事其他賽段。'}</p>
      <button type="button" className="button subtle" disabled={busy} onClick={() => {
        if (!event.stageArchived && !window.confirm('封存此賽段？觀眾、賽務與收分裝置將無法存取，裁判可隨時解除封存。')) return;
        void save({action:'stage-archive', archived:!event.stageArchived, reason:event.stageArchived ? '解除封存賽段' : '封存賽段'});
      }}>{event.stageArchived ? '解除封存賽段' : '封存賽段'}</button>
    </section>
  );
}
