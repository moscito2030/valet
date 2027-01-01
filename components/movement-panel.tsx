'use client';
import { displayNumber } from '@/lib/score-format';
import { MAX_PLAYER_BOARDS, playerBoardError, playerBoardWarning } from '@/lib/schedule-limits';
import { boardRange } from '@/lib/board-groups';
import { importedNumbers } from '@/lib/pbn-import';
import { displayedBoardRange } from '@/lib/board-navigation';

import { stageRules } from '@/lib/stage-lifecycle';
import { seatPairingProblem } from '@/lib/club-seats';
import { useState } from 'react';
import type { BridgeEvent } from '@/lib/model';
import { defaultInterleavedGroups, roundLabel, type InterleavedGroups } from '@/lib/team-movement';
import { buildMovement, movementOptions, movementBoardError } from '@/lib/movement-plans';
import { directionLabels } from './admin/direction-labels';
import { RoundPicker } from './round-picker';
import { Modal } from './event-dialogs';

export function MovementPanel({
  deskCount,
  event,
  busy,
  save,
}: {
  deskCount?: number;
  event: Pick<
    BridgeEvent,
    | 'swiss'
    | 'knockout'
    | 'teamFormat'
    | 'kind'
    | 'participants'
    | 'assignments'
    | 'roundTimes'
    | 'movementDescription'
    | 'currentRound'
    | 'club'
    | 'rounds'
    | 'boardsPerRound'
    | 'maxBoardNumber'
    | 'boards'
    | 'results'
    | 'status'
    | 'byeVp'
    | 'teamMethod'
    | 'bam'
  >;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switchChoice, setSwitchChoice] = useState<number | null>(null);
  const [choice, setChoice] = useState('');
  const [barometer, setBarometer] = useState(false);
  const [phantom, setPhantom] = useState<number | undefined>();
  const [pairOrder, setPairOrder] = useState<string[] | undefined>();
  const [groupOrderText, setGroupOrderText] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState(false);
  const [rounds, setRounds] = useState(event.rounds || 3);
  const [boardsPerRound, setBoardsPerRound] = useState(
    event.boardsPerRound || (event.kind === 'teams' ? 8 : 2),
  );
  const [byeVp, setByeVp] = useState(event.byeVp ?? (event.teamMethod === 'bam' ? 0 : 12));
  const [customGroups, setCustomGroups] = useState<{
    key: string;
    groups: InterleavedGroups;
  } | null>(null);
  const draft = { ...event, rounds, boardsPerRound, byeVp };
  const registrationProblem = seatPairingProblem(event, deskCount);
  const options = registrationProblem ? [] : movementOptions(draft);
  const switchable =
    event.kind === 'pairs' &&
    (['mitchell', 'mitchell-relay'].includes(choice) || choice.startsWith('acbl-APPENDIX-T'));
  const arrowSwitchRound = switchChoice ?? Math.floor(rounds / 2) + 1;
  const selectedOption = options.find((p) => p.id === choice);
  const size = selectedOption?.interleavedSize;
  const boardError =
    playerBoardError(rounds, boardsPerRound) ??
    (selectedOption ? movementBoardError(boardsPerRound) : null);
  const groupKey = choice + ':' + rounds + ':' + event.participants.map((p) => p.id).join(',');
  const groups = size
    ? customGroups?.key === groupKey
      ? customGroups.groups
      : defaultInterleavedGroups(draft, size)
    : undefined;
  const pairMovement =
    event.kind === 'pairs'
      ? {
          barometer,
          phantom,
          pairOrder,
          ...(groupOrderText.trim()
            ? {
                groupOrder: groupOrderText
                  .trim()
                  .split(/[\s,，、]+/)
                  .map(Number),
              }
            : {}),
        }
      : undefined;
  let plan: ReturnType<typeof buildMovement> | null = null;
  let planError = '';
  try {
    if (selectedOption && !boardError)
      plan = buildMovement(
        draft,
        choice,
        groups,
        switchable ? arrowSwitchRound : undefined,
        pairMovement,
      );
  } catch (error) {
    planError = (error as Error).message;
  }
  const previewEvent = {
    assignments: plan?.assignments ?? [],
    teamMovement: size ? ('interleaved' as const) : undefined,
  };
  function changeGroup(cycle: number, group: number, position: number, id: string) {
    const next = structuredClone(groups!);
    const old = next[cycle][group][position];
    for (const row of next[cycle])
      for (let i = 0; i < row.length; i++) if (row[i] === id) row[i] = old;
    next[cycle][group][position] = id;
    setCustomGroups({ key: groupKey, groups: next });
    setPreview(false);
  }
  const removed = plan ? event.boards.filter(b => b.number > plan.boardCount) : [];
  const blocked = importedNumbers(removed);
  const lineups = event.assignments.filter(a => Object.values(a.playerNames ?? {}).some(Boolean)).length;
  const times = Object.keys(event.roundTimes ?? {}).length;
  const confirmations = Object.keys(event.club?.confirmations ?? {}).length;
  const published = event.club?.publishedAssignments?.length;
  const rules = stageRules(event);
  const locked = !rules.canReplaceMovement;
  async function applyPlan() {
    if (!plan || locked || registrationProblem) return;
    setConfirming(false);
    if (await save({
      action: 'movement-plan',
      ...(switchable ? { arrowSwitchRound } : {}),
      plan: choice,
      ...(pairMovement ? { pairMovement } : {}),
      rounds,
      boardsPerRound,
      ...(groups ? { interleavedGroups: groups } : {}),
      ...(plan.byes.length ? { byeVp } : {}),
      reason: `指定 ${plan.option.label}`,
    })) setPreview(false);
  }
  const name = (id: string) => event.participants.find((p) => p.id === id)?.name ?? id;
  return (
    <section className="import-export-section">
      <h4>{event.kind === 'teams' ? '循環賽' : '指定賽程編排'}</h4>
      <p className="mono">
        {event.participants.length} {event.kind === 'teams' ? '隊' : '對'} ·{' '}
        {event.rounds ? `目前 ${event.rounds} 圈，每圈 ${event.boardsPerRound} 牌` : '待設定賽程'}
      </p>
      {registrationProblem && <p role="status" className="footnote">{registrationProblem}</p>}
      {locked && (
        <p className="footnote">
          {rules.canImportMovement
            ? '賽段已開始，不能重新套用編排。未開始的圈次仍可用賽程編排 CSV 修改。'
            : '賽程已鎖定，不能重新套用編排或匯入賽程。'}
        </p>
      )}
      <div className="form-grid">
        <label className="field">
          圈數
          <input
            type="number"
            min={1}
            max={MAX_PLAYER_BOARDS}
            value={rounds || ''}
            disabled={locked}
            onChange={(e) => {
              setRounds(Number(e.target.value));
              setSwitchChoice(null);
              setPreview(false);
            }}
          />
        </label>

        <label className="field">
          每圈牌數
          <input
            type="number"
            min={1}
            max={16}
            value={boardsPerRound || ''}
            disabled={locked}
            onChange={(e) => {
              setBoardsPerRound(Number(e.target.value));
              setPreview(false);
            }}
          />
        </label>
      </div>
      {event.kind === 'teams' && [3, 5].some((n) => event.participants.length % n === 0) && (
        <p className="footnote">
          全員打牌的交錯循環：隊數須被 3 或 5 整除；三隊模式請設 2 的倍數圈，五隊模式請設 4
          的倍數圈；每圈牌數也是每場對戰的比較牌數。
        </p>
      )}
      <label className="field">
        適用的編排方式
        <select
          value={choice}
          disabled={locked || !!registrationProblem}
          onChange={(e) => {
            setChoice(e.target.value);
            setPhantom(undefined);
            setPreview(false);
          }}
        >
          <option value="">請選擇賽程編排</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {directionLabels(option.label)}
            </option>
          ))}
        </select>
      </label>
      {event.kind === 'pairs' && selectedOption && (
        <>
          <button
            type="button"
            className="button secondary"
            aria-haspopup="dialog"
            onClick={() => setSettingsOpen(true)}
          >
            共牌、輪空與搭檔對照
          </button>
          {settingsOpen && (
            <Modal title="共牌、輪空與搭檔對照" onClose={() => setSettingsOpen(false)}>
              <p className="footnote">設定保留於本次編排草稿；關閉後請預覽並套用賽程。</p>
              <label className="field">
                牌組對照（選填）
                <input
                  className="mono"
                  value={groupOrderText}
                  disabled={locked}
                  placeholder="例如：3, 1, 2"
                  onChange={(e) => {
                    setGroupOrderText(e.target.value);
                    setPreview(false);
                  }}
                />
                <small>
                  依原牌組順序填入實際牌組，須完整且不重複。每組依每圈牌數展開；留空沿用原編排。
                </small>
              </label>
              <label className="field">
                牌組安排
                <select
                  value={barometer ? 'same' : 'original'}
                  disabled={locked}
                  onChange={(e) => {
                    setBarometer(e.target.value === 'same');
                    setPreview(false);
                  }}
                >
                  <option value="original">依原編排輪轉牌組</option>
                  <option value="same">全場共牌（Barometer）：每圈各桌使用相同新牌</option>
                </select>
              </label>
              {plan?.hasPhantom && (
                <label className="field">
                  輪空搭檔位置
                  <select
                    value={phantom ?? plan.capacity}
                    disabled={locked}
                    onChange={(e) => {
                      setPhantom(Number(e.target.value));
                      setPreview(false);
                    }}
                  >
                    {Array.from({ length: plan.capacity }, (_, i) => (
                      <option key={i} value={i + 1}>
                        編排位置 {i + 1}
                      </option>
                    ))}
                  </select>
                  <small>
                    此位置不安排賽員；遇到此位置的搭檔輪空。其餘位置依下方名單順序填入。
                  </small>
                </label>
              )}
              <div className="form-grid">
                {(pairOrder ?? event.participants.map((p) => p.id)).map((id, index) => (
                  <label className="field mono" key={index}>
                    名單順序 {index + 1}
                    <select
                      value={id}
                      disabled={locked}
                      onChange={(e) => {
                        const next = [...(pairOrder ?? event.participants.map((p) => p.id))];
                        const previous = next.indexOf(e.target.value);
                        [next[index], next[previous]] = [next[previous], next[index]];
                        setPairOrder(next);
                        setPreview(false);
                      }}
                    >
                      {event.participants.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id} · {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {planError && <p role="alert">{planError}</p>}
              <button
                type="button"
                className="button secondary"
                onClick={() => setSettingsOpen(false)}
              >
                完成設定
              </button>
            </Modal>
          )}
        </>
      )}
      {planError && <p role="alert">{planError}</p>}
      <p className="footnote">
        依本賽段人數、圈數列出適用選項。
        {event.kind === 'pairs' && '縮短循環對戰的圈數依編排表而定，並非固定為完整循環的四分之三。'}
      </p>
      {switchable && (
        <div className="field">
          交換方位時機
          <div className="arrow-switch-round">
            <label>
              <input
                type="checkbox"
                checked={arrowSwitchRound === 0}
                disabled={locked || busy}
                onChange={(e) => {
                  setSwitchChoice(e.target.checked ? 0 : null);
                  setPreview(false);
                }}
              />
              不交換方位
            </label>
            {arrowSwitchRound > 0 && rounds > 0 && (
              <RoundPicker
                labels={Array.from({ length: rounds }, (_, i) => String(i + 1))}
                round={arrowSwitchRound}
                disabled={locked || busy}
                onSelect={(r) => {
                  setSwitchChoice(r);
                  setPreview(false);
                }}
              />
            )}
          </div>
          <small>
            預設從第一次超過半場的圈次起，各桌交換南北/東西。搭檔移動與牌組輪轉仍依原編排，請以預覽方向為準。
          </small>
        </div>
      )}
      {boardError && <p role="alert">{boardError}</p>}
      {playerBoardWarning(rounds, boardsPerRound) && (
        <p role="alert">{playerBoardWarning(rounds, boardsPerRound)}</p>
      )}
      {plan && (
        <>
          <p>{directionLabels(plan.option.note)}</p>
          {plan.option.sessionNote && (
            <div className="movement-session-note" role="note">
              <strong>兩賽段搭配</strong>
              <p>{plan.option.sessionNote}</p>
            </div>
          )}
          {groups && size && event.participants.length > size && (
            <div>
              <p className="footnote">
                分組預設依名單順序。各循環可獨立調整；選擇隊伍時會與原位置互換。跨循環可重遇對手，系統不自動避開。圈次顯示為「循環－圈次」，CSV
                仍使用連續圈號。
              </p>
              {groups.map((cycle, c) => (
                <fieldset className="mono" key={c} disabled={locked || busy}>
                  <legend>
                    第 {c + 1} 循環（{c + 1}-1 至 {c + 1}-{size - 1}）
                  </legend>
                  {cycle.map((group, g) => (
                    <div key={g} className="form-grid">
                      {group.map((id, i) => (
                        <label className="field" key={i}>
                          第 {g + 1} 組 · 位置 {i + 1}
                          <select
                            aria-label={
                              '第 ' + (c + 1) + ' 循環第 ' + (g + 1) + ' 組位置 ' + (i + 1)
                            }
                            value={id}
                            onChange={(e) => changeGroup(c, g, i, e.target.value)}
                          >
                            {event.participants.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  ))}
                </fieldset>
              ))}
            </div>
          )}
          {plan.byes.length > 0 && (
            <label className="field">
              輪空 VP（每圈，0–20）
              <input
                type="number"
                min={0}
                max={event.teamMethod === 'bam' ? 160000 : 20}
                step={0.01}
                value={byeVp}
                disabled={locked}
                onChange={(e) => {
                  setByeVp(Number(e.target.value));
                  setPreview(false);
                }}
              />
              <span className="footnote">
                該圈收分完成後計入排名；不計 IMP、實打牌數或個人統計。
              </span>
            </label>
          )}
          {choice.startsWith('double-') && (
            <div className="form-grid">
              {(['NS', 'EW'] as const).map((group) => (
                <div key={group}>
                  <strong>{group === 'NS' ? '南北' : '東西'}組</strong>
                  <p>
                    {plan.participants
                      .filter((p) => p.group === group)
                      .map((p) => p.name)
                      .join('、')}
                  </p>
                </div>
              ))}
            </div>
          )}
          <p className="mono">
            共 {plan.option.groups} 組牌、{plan.boardCount} 副。
            {plan.byes.length
              ? '每圈有一隊輪空。'
              : event.kind === 'pairs' && event.participants.length % 2
                ? '每圈有一對輪空。'
                : ''}
            {plan.setCopies.every((set) => set.copies === plan.copies)
              ? `不共牌需準備 ${plan.copies} 套完整牌，每套 ${plan.boardCount} 副，共 ${plan.physicalBoards} 副實體牌。`
              : `不共牌需準備 ${plan.physicalBoards} 副：${plan.setCopies
                  .filter((set) => set.copies > 1)
                  .map((set) => `第 ${set.group} 組 ${set.copies} 份`)
                  .join('、')}${plan.setCopies.some((set) => set.copies === 1) ? '，其餘各 1 份' : ''}。`}
            {plan.shared ? '各套相同牌號的牌型須一致；也可安排共牌。' : ''}
          </p>
          {blocked.length ? (
            <p role="alert">牌號 {boardRange(blocked)} 已有牌型，超出新賽程的範圍。請增加牌數，原賽程和牌型會保留。</p>
          ) : plan.boardCount !== event.boards.length && (
            <p className="footnote">
              套用後牌數將由 {event.boards.length} 改為 {plan.boardCount}
              ；保留相同牌號的牌型，移除範圍外的牌號。
            </p>
          )}
          <button className="button subtle" onClick={() => setPreview(!preview)}>
            {preview ? '收起預覽' : '預覽完整賽程'}
          </button>
          {preview && (
            <>
              <div className="table-scroll">
                <table className="movement-preview">
                  <thead>
                    <tr>
                      <th>圈次</th>
                      <th>桌號/室</th>
                      <th>南北</th>
                      <th>東西</th>
                      <th>牌號</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.assignments.map((a) => (
                      <tr key={a.id}>
                        <td>{roundLabel(previewEvent, a.round)}</td>
                        <td>
                          {a.table}
                          {event.kind === 'teams' && !size
                            ? `/${a.room === 'open' ? '開' : '閉'}`
                            : ''}
                        </td>
                        <td>{name(a.ns)}</td>
                        <td>{name(a.ew)}</td>
                        <td>{displayedBoardRange(a.boards, event)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {plan.byes.length > 0 && (
                <ul className="mono">
                  {plan.byes.map((bye) => (
                    <li key={bye.round}>
                      第 {bye.round} 圈：{name(bye.participantId)} 輪空，{displayNumber(bye.vp)} VP
                    </li>
                  ))}
                </ul>
              )}
              <button
                className="button subtle"
                disabled={busy || locked || !!blocked.length}
                onClick={event.rounds ? () => setConfirming(true) : applyPlan}
              >
                {event.rounds ? '重新套用編排' : '確認套用賽程編排'}
              </button>
              {confirming && (
                <Modal title="重新套用編排？" onClose={() => setConfirming(false)}>
                  <p className="mono">{directionLabels(plan.option.label)} · {rounds} 圈，每圈 {boardsPerRound} 副</p>
                  <ul>
                    <li>重新安排桌次、對戰和牌號{event.movementDescription && '，取代原有賽程說明'}。</li>
                    {event.kind === 'pairs' && event.participants.some((p, i) => p.group !== plan.participants[i]?.group) &&
                      <li>依新編排重新分組與排名。</li>}
                    {!!lineups && <li>清除 {lineups} 筆入座名單。</li>}
                    {!!times && <li>清除 {times} 圈的起訖時間。</li>}
                    {!!confirmations && <li>清除 {confirmations} 桌的確認紀錄。</li>}
                    {!!published && <li>清除 {published} 桌的個別公開紀錄。</li>}
                    {!!removed.length && (
                      <li>
                        移除範圍外的空白牌號 {boardRange(removed.map(b => b.number))}
                        {removed.some(b => b.published || b.publishedContract || b.publishedVp) && ' 和這些牌的公開設定'}。
                      </li>
                    )}
                  </ul>
                  <div className="button-row">
                    <button className="button subtle" onClick={() => setConfirming(false)}>取消</button>
                    <button className="button primary" disabled={busy || locked} onClick={applyPlan}>
                      確認套用賽程編排
                    </button>
                  </div>
                </Modal>
              )}
            </>
          )}
          {plan.option.source && (
            <p className="footnote">
              <a href={plan.option.source} target="_blank" rel="noreferrer">
                查看編排表來源
              </a>
            </p>
          )}
        </>
      )}
    </section>
  );
}
