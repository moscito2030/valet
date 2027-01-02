'use client';

import { displayNumber } from '@/lib/score-format';
import { Fragment, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, X } from 'lucide-react';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { resultKey, type PublicEvent, type Result } from '@/lib/model';
import { isPlayed } from '@/lib/result-status';
import { isInterleaved, roundLabel } from '@/lib/team-movement';
import { ScoreValue } from './score-value';
import { TeamRoomResult } from './team-room-result';
import { teamButlerStats } from '@/lib/team-butler';

type Props = {
  event: PublicEvent;
  teamId: string;
  inline?: boolean;
};

function boardImpTone(value: number | undefined) {
  if (value === undefined) return 'muted';
  return value > 0 ? 'score-high' : value < 0 ? 'score-low' : 'score-neutral';
}

type RoomScore = { result: Result; side: 'ns' | 'ew'; imp?: number };

function TeamButlerBoards({
  event,
  teamId,
  round,
  stats,
}: {
  event: PublicEvent;
  teamId: string;
  round: number;
  stats: ReturnType<typeof teamButlerStats>;
}) {
  // Start with the schedule so boards without a valid comparison still have a row.
  const scores = new Map<number, { open?: RoomScore; closed?: RoomScore }>();
  for (const a of event.assignments) {
    if (a.round !== round || a.room === 'pairs' || (a.ns !== teamId && a.ew !== teamId)) continue;
    const side = a.ns === teamId ? 'ns' : 'ew';
    for (const board of a.boards) {
      const row = scores.get(board) ?? {};
      const key = resultKey(a.id, board);
      const result = event.results[key];
      if (isPlayed(result)) row[a.room] = { result, side, imp: stats.boardImps[side].get(key) };
      scores.set(board, row);
    }
  }
  if (!scores.size) return <p className="team-butler-empty">本圈無對戰安排</p>;

  return (
    <div className="team-butler-scroll" tabIndex={0} role="region" aria-label="單副 Butler IMP">
      <table className="team-butler-boards">
        <thead>
          <tr>
            <th scope="col">牌號</th>
            <th scope="col">開室</th>
            <th scope="col">Butler</th>
            <th scope="col">閉室</th>
            <th scope="col">Butler</th>
          </tr>
        </thead>
        <tbody aria-label={`第 ${roundLabel(event, round)} 圈`}>
          {[...scores].sort(([a], [b]) => a - b).map(([board, row]) => (
            <tr key={board}>
              <td>{displayedBoardNumber(board, event)}</td>
              {(['open', 'closed'] as const).map((room) => {
                const score = row[room];
                const imp = score?.imp;
                return (
                  <Fragment key={room}>
                    <td>
                      {score ? <TeamRoomResult result={score.result} side={score.side} /> : '—'}
                    </td>
                    <td className={boardImpTone(imp)}>
                      <ScoreValue value={imp} signed={(imp ?? 0) > 0} decimals={0} compact={false} />
                    </td>
                  </Fragment>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TeamButlerPopover({ event, teamId, inline = false }: Props) {
  const id = useId();
  const [mounted, setMounted] = useState(false);
  const [mode, setMode] = useState<'individual' | 'pairs' | 'boards'>('individual');
  const [team, setTeam] = useState(teamId);
  const [selectedRound, setSelectedRound] = useState<number>();
  useEffect(() => setMounted(true), []);
  const stats = useMemo(() => teamButlerStats(event), [event]);
  const round = selectedRound !== undefined && stats.rounds.includes(selectedRound)
    ? selectedRound
    : stats.rounds.at(-1);
  const boards = mode === 'boards';
  const rows = boards ? [] : stats[mode].filter((r) => !team || r.teamId === team);
  const pairs = mode === 'pairs';
  const selectedId = boards && !team ? teamId : team;
  const selectedTeam = event.participants.find((participant) => participant.id === selectedId);
  return (
    <>
      <button
        type="button"
        className={inline ? 'team-butler-title-link' : 'button subtle team-butler-trigger'}
        popoverTarget={id}
        onClick={() => {
          setTeam(teamId);
          setSelectedRound(undefined);
        }}
      >
        {!inline && <BarChart3 size={16} />}
        {inline ? <><span className="team-butler-title-prefix">Butler </span>統計</> : 'Butler 統計'}
      </button>
      {mounted &&
        createPortal(
          <div
            id={id}
            popover="auto"
            role="dialog"
            aria-labelledby={`${id}-title`}
            className="team-butler-popover"
          >
            <header className="team-butler-heading">
              <h3 id={`${id}-title`}>Butler 統計</h3>
              <button
                type="button"
                className="icon-button"
                aria-label="關閉 Butler 統計"
                popoverTarget={id}
                popoverTargetAction="hide"
              >
                <X size={20} />
              </button>
            </header>
            <div className="team-butler-controls">
              <div className="team-butler-tabs" role="group" aria-label="統計類型">
                <button type="button" aria-pressed={mode === 'individual'} onClick={() => setMode('individual')}>
                  個人
                </button>
                <button type="button" aria-pressed={pairs} onClick={() => setMode('pairs')}>
                  搭檔
                </button>
                <button type="button" aria-pressed={boards} onClick={() => setMode('boards')}>
                  單副
                </button>
              </div>
              <div className={boards ? 'player-result-filters' : 'team-butler-filter'}>
                <label className="participant-picker">
                  查看隊伍
                  <select className="participant-picker-trigger" value={selectedId} onChange={(e) => setTeam(e.target.value)}>
                    {!boards && <option value="">全場隊伍</option>}
                    {event.participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                {boards && (
                  <label className="participant-picker">
                    查看圈次
                    <select
                      className="participant-picker-trigger"
                      value={round ?? ''}
                      disabled={round === undefined}
                      onChange={(e) => setSelectedRound(Number(e.target.value))}
                    >
                      {stats.rounds.map((r) => (
                        <option key={r} value={r}>第 {roundLabel(event, r)} 圈</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </div>
            {!boards && selectedTeam && <section className="team-butler-roster" aria-label="隊伍成員資訊">
              <strong>{selectedTeam.name}</strong>
              <dl>
                <div><dt>隊長</dt><dd>{selectedTeam.captain || '尚未提供'}</dd></div>
                <div><dt>隊員</dt><dd>{selectedTeam.players || '尚未提供'}</dd></div>
              </dl>
            </section>}
            {!boards && <p className="team-butler-scope">
              {stats.rounds.length
                ? `已納入第 ${stats.rounds.map(r => roundLabel(event, r)).join('、')} 圈 · 共 ${stats.rounds.length} 圈`
                : '尚無已完成圈次'}
              <span>排名以全場計算，同分並列；預設依每牌 IMP 排序。</span>
            </p>}
            {boards ? (
              round === undefined
                ? <p className="team-butler-empty">尚無已完成圈次</p>
                : <TeamButlerBoards key={round} event={event} teamId={selectedId} round={round} stats={stats} />
            ) : rows.length ? (
              <div
                className="team-butler-scroll"
                tabIndex={0}
                role="region"
                aria-label="Butler 統計表，可左右捲動"
              >
                <table className="team-butler-rankings">
                  <thead>
                    <tr>
                      <th className="butler-player" scope="col">{pairs ? '賽員 1' : '賽員'}</th>
                      {pairs && <th className="butler-player butler-player-second" scope="col">賽員 2</th>}
                      <th>有效牌數</th>
                      <th>每牌 IMP</th>
                      {pairs && (
                        <>
                          <th>正平均 IMP</th>
                          <th>負平均 IMP</th>
                          <th>總平均 IMP</th>
                          <th>總 IMP</th>
                          <th>總 IMP 排名</th>
                        </>
                      )}
                      <th>每牌 IMP 排名</th>
                      <th>正負 IMP 商數</th>
                      <th>IMP 商數排名</th>
                      <th>總序分 MP</th>
                      <th>序分 MP %</th>
                      <th>MP 排名</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key}>
                        <th className="butler-player" scope="row">{r.names[0]}</th>
                        {pairs && <td className="butler-player butler-player-second">{r.names[1]}</td>}
                        <td>{r.boards}</td>
                        <td className={r.average < 0 ? 'butler-negative' : 'butler-positive'}>
                          <ScoreValue value={r.average} signed />
                        </td>

                        {pairs && (
                          <>
                            <td><ScoreValue value={r.positiveAverage} signed /></td>
                            <td><ScoreValue value={r.negativeAverage} signed /></td>
                            <td><ScoreValue value={r.average} signed /></td>
                            <td><ScoreValue value={r.total} signed /></td>
                            <td>{r.totalRank}</td>
                          </>
                        )}
                        <td>{r.averageRank}</td>
                        <td>{r.ratio === Infinity ? '∞' : <ScoreValue value={r.ratio} />}</td>
                        <td>{r.ratioRank ?? '—'}</td>
                        <td>{displayNumber(r.mp)}</td>
                        <td><ScoreValue value={r.mpPercent} unit="%" /></td>
                        <td>{r.mpRank}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="team-butler-empty">
                {stats.rounds.length
                  ? '此範圍尚無可統計的有效成績與上場姓名。'
                  : '待整圈各桌收齊成績後，才會納入統計。'}
              </p>
            )}
            {!boards && <footer className="team-butler-notes">
              <p>
                {isInterleaved(event.assignments) ? '交錯循環須等同牌所有安排圈次收齊，再跨圈比較。' : '只統計整圈各桌已收齊的成績。'}取消牌與無其他桌可比較的牌不納入有效牌數。姓名依各桌實際上場名單；同隊相同姓名合併，搭檔交換座位仍視為同一組。
              </p>
              {stats.missingNames > 0 && (
                <p>
                  全場有 {stats.missingNames}{' '}
                  筆方向/牌次缺少完整或可區分的上場姓名，未納入搭檔統計；已知姓名仍計入個人統計。
                </p>
              )}
              <p>
                Butler：以{isInterleaved(event.assignments) ? '跨圈同牌' : '同圈同牌'}各方向有效獲判分平均，四捨五入至十位作為
                Datum，不去頭去尾。正/負平均各除以正/負分牌數；總平均與每牌 IMP 均為總 IMP ÷
                有效牌數。商數＝正 IMP 總和 ÷ 負 IMP 總和絕對值（無負分且有正分為 ∞，全零為 —）。
              </p>
              <p>
                MP：逐桌比較，勝 2 分、和 1 分、負 0 分；百分比＝總序分 ÷
                可得最高序分。取消牌不參與比較；不平衡合約依各方獲判分計算，不直接採隊伍對戰
                IMP。
              </p>
            </footer>}
          </div>,
          document.body,
        )}
    </>
  );
}
