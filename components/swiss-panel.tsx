'use client';
import { stageRules } from '@/lib/stage-lifecycle';
import { RoundPicker } from './round-picker';
import { Modal } from './event-dialogs';
import { useState } from 'react';
import type { BridgeEvent } from '@/lib/model';
import { swissBasisChanged, swissPreview, swissRoundComplete } from '@/lib/swiss';
import { displayNumber, formatScore } from '@/lib/score-format';
import { boardRange } from '@/lib/board-groups';
import { displayedBoardRange } from '@/lib/board-navigation';
import { importedNumbers } from '@/lib/pbn-import';
import { playerBoardError, playerBoardWarning } from '@/lib/schedule-limits';

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short', hour12: false,
});

export function SwissPanel({
  event,
  busy,
  save,
}: {
  event: BridgeEvent;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mode, setMode] = useState<'current' | 'delayed'>(event.swiss?.mode ?? 'current');
  const [rounds, setRounds] = useState(event.rounds || (event.participants.length === 2 ? 1 : 3));
  const [boards, setBoards] = useState(event.boardsPerRound || 8);
  const [byeVp, setByeVp] = useState(event.byeVp ?? (event.teamMethod === 'bam' ? 0 : 12));
  const published = event.swiss
    ? Array.from({ length: event.rounds }, (_, i) => swissRoundComplete(event, i + 1))
    : [];
  const [round, setRound] = useState(published.indexOf(false) + 1 || event.rounds);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState<ReturnType<typeof swissPreview> | null>(null);
  const [error, setError] = useState('');
  if (event.participants.length < 2 || event.kind !== 'teams' || (!event.swiss && event.assignments.length)) return null;
  const { canConfigureSwiss, canControlRounds } = stageRules(event);
  const removedTimes = Object.entries(event.roundTimes ?? {}).filter(([n]) => Number(n) > rounds);
  const removedBoards = editing ? event.boards.filter(b => b.number > rounds * boards) : [];
  const blocked = importedNumbers(removedBoards);
  const removesPublication = removedBoards.some(b => b.published || b.publishedContract || b.publishedVp);
  function configure() {
    setConfirming(false);
    void save({
      action: 'swiss-config', mode, rounds, boardsPerRound: boards, byeVp,
      reason: '設定瑞士制逐圈配對',
    });
  }
  const name = (id: string) => event.participants.find((p) => p.id === id)?.name ?? id;
  const changed = event.swiss?.publications.filter((p) => swissBasisChanged(event, p)) ?? [];
  const plannedBoards = Array.from(
    { length: Math.max(0, Math.min(16, event.boardsPerRound)) },
    (_, i) => (round - 1) * event.boardsPerRound + i + 1,
  );
  return (
    <section className="import-export-section">
      <h4>瑞士制</h4>
      {!event.swiss || editing ? (
        <>
          <p>依未計入判罰的累計 VP 逐圈配對。</p>
          <div className="form-grid">
            <label className="field">
              安排模式
              <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
                <option value="current">當圈安排</option>
                <option value="delayed">隔圈安排</option>
              </select>
            </label>
            <label className="field">
              圈數
              <input
                type="number"
                min={1}
                max={
                  event.participants.length % 2
                    ? event.participants.length
                    : event.participants.length - 1
                }
                value={rounds || ''}
                onChange={(e) => setRounds(Number(e.target.value))}
              />
            </label>
            <label className="field">
              每圈牌數
              <input
                type="number"
                min={1}
                max={16}
                value={boards || ''}
                onChange={(e) => setBoards(Number(e.target.value))}
              />
            </label>
            <label className="field">
              輪空 VP
              <input
                type="number"
                min={0}
                max={event.teamMethod === 'bam' ? 160000 : 20}
                step={0.01}
                value={byeVp}
                onChange={(e) => setByeVp(Number(e.target.value))}
              />
            </label>
          </div>
          <p className="footnote">
            {mode === 'current' ? '依本圈成績安排下一圈。' : '依本圈成績安排下下圈。'}
            首圈依名單順序配對，奇數隊由最後一隊輪空。
          </p>
          {(playerBoardError(rounds, boards) || playerBoardWarning(rounds, boards)) && (
            <p role="alert">
              {playerBoardError(rounds, boards) || playerBoardWarning(rounds, boards)}
            </p>
          )}
          {!!blocked.length && (
            <p role="alert">牌號 {boardRange(blocked)} 已有牌型，超出新賽程的範圍。請增加牌數，原賽程和牌型會保留。</p>
          )}
          <button
            className="button subtle"
            disabled={
              busy ||
              !canConfigureSwiss ||
              !!blocked.length ||
              rounds < 1 ||
              boards < 1 ||
              boards > 16 ||
              !!playerBoardError(rounds, boards)
            }
            onClick={removedTimes.length || removesPublication ? () => setConfirming(true) : configure}
          >
            {editing ? '儲存瑞士制設定' : '設定瑞士制'}
          </button>
          {editing && <button className="button subtle" onClick={() => setEditing(false)}>取消</button>}
          {confirming && (
            <Modal title="修改瑞士制設定？" onClose={() => setConfirming(false)}>
              <p className="mono">{mode === 'current' ? '當圈安排' : '隔圈安排'} · {rounds} 圈，每圈 {boards} 副</p>
              <ul>
                {removedTimes.map(([n, time]) => (
                  <li key={n}>
                    清除第 {n} 圈的起訖時間（{taipeiTime.formatRange(new Date(time.startAt), new Date(time.endAt))}）。
                  </li>
                ))}
                {!!removedBoards.length && (
                  <li>
                    移除範圍外的空白牌號 {boardRange(removedBoards.map(b => b.number))}
                    {removesPublication && ' 和這些牌的公開設定'}。
                  </li>
                )}
              </ul>
              <div className="button-row">
                <button className="button subtle" onClick={() => setConfirming(false)}>取消</button>
                <button className="button primary" disabled={busy || !canConfigureSwiss} onClick={configure}>確認儲存</button>
              </div>
            </Modal>
          )}
        </>
      ) : (
        <>
          <p className="mono">
            {event.swiss.mode === 'current' ? '當圈安排' : '隔圈安排'} · {event.rounds} 圈，每圈 {event.boardsPerRound} 副
          </p>
          {!event.swiss.publications.length && (
            <button className="button subtle" disabled={busy || !canConfigureSwiss} onClick={() => setEditing(true)}>
              修改瑞士制設定
            </button>
          )}
          {!!changed.length && (
            <p role="alert" className="alert error">
              已公布配對所依據的成績曾被更正（第{' '}
              {[...new Set(changed.map((p) => p.round))].join('、')}{' '}
              圈）。請裁判檢視操作紀錄；已公布對戰保持不變。
            </p>
          )}
          <div className="field">
            編排圈次{published[round - 1] && '（已完整公布）'}
            <RoundPicker
              labels={published.map((_, i) => String(i + 1))}
              round={round}
              published={published}
              onSelect={(r) => {
                setRound(r);
                setPreview(null);
                setError('');
              }}
            />
          </div>
          <button
            className="button subtle"
            disabled={busy || !canControlRounds}
            onClick={() => {
              try {
                setPreview(swissPreview(event, round, false));
                setError('');
              } catch (e) {
                setError((e as Error).message);
                setPreview(null);
              }
            }}
          >
            預覽配對
          </button>
          {error && <p role="alert">{error}</p>}
          {preview && (
            <>
              <p className="mono">
                依據：
                {preview.sourceRound
                  ? `第 ${preview.sourceRound} 圈及之前成績`
                  : round === 1
                    ? '名單順序 1–2、3–4'
                    : '賽前同分配對（避免重複對手）'}{' '}
                · 本圈牌號 {displayedBoardRange(plannedBoards, event)}
              </p>
              <div className="table-scroll">
                <table className="swiss-pairings">
                  <thead>
                    <tr>
                      <th>隊伍</th>
                      <th>對手</th>
                      <th colSpan={2}>配對 VP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.pairs.map(([a, b]) => (
                      <tr key={a}>
                        <td>{name(a)}</td>
                        <td>{name(b)}</td>
                        <td>{formatScore(preview.scores.find((s) => s.id === a)!.score)} / </td>
                        <td>{formatScore(preview.scores.find((s) => s.id === b)!.score)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.bye && (
                <p className="mono">
                  輪空：{name(preview.bye)} · {displayNumber(event.byeVp ?? 12)} VP
                  {preview.repeatedBye
                    ? '（無法為較少輪空的隊伍找到完整合法配對，這隊將再次輪空）'
                    : ''}
                </p>
              )}
              <button
                className="button primary"
                disabled={busy || !canControlRounds || (!preview.pairs.length && !preview.bye)}
                onClick={async () => {
                  if (
                    await save({
                      action: 'swiss-publish',
                      round,
                      partial: false,
                      reason: '公布瑞士制整圈對戰',
                    })
                  )
                    setPreview(null);
                }}
              >
                確認公布以上對戰
              </button>
            </>
          )}
          {!!event.swiss.publications.length && (
            <>
              <button
                type="button"
                className="button secondary"
                aria-haspopup="dialog"
                onClick={() => setHistoryOpen(true)}
              >
                配對公布紀錄
              </button>
              {historyOpen && (
                <Modal title="配對公布紀錄" onClose={() => setHistoryOpen(false)}>
                  {event.swiss.publications.map((p, i) => (
                    <p className="mono" key={i}>
                      第 {p.round} 圈 · {p.sourceRound > 0 && `依據第 ${p.sourceRound} 圈 · `}
                      {p.pairs.map(([a, b]) => `${name(a)} vs ${name(b)}`).join('；')}
                      {p.bye ? `；${name(p.bye)} 輪空` : ''}
                    </p>
                  ))}
                </Modal>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
