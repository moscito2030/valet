'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, X } from 'lucide-react';
import type { BridgeEvent } from '@/lib/model';
import { isInterleaved, roundLabel } from '@/lib/team-movement';
import { knockoutSlots } from '@/lib/knockout-display';
import { ScoreValue } from './score-value';
import { teamButlerStats } from '@/lib/team-butler';

type Props = {
  event: Pick<BridgeEvent, 'teamMovement' | 'kind' | 'rounds' | 'assignments' | 'results' | 'participants' | 'knockout'>;
  teamId: string;
  inline?: boolean;
};
export function TeamButlerPopover({ event, teamId, inline = false }: Props) {
  const id = useId();
  const [mounted, setMounted] = useState(false);
  const [mode, setMode] = useState<'individual' | 'pairs'>('individual');
  const [team, setTeam] = useState(teamId);
  useEffect(() => setMounted(true), []);
  const stats = useMemo(() => teamButlerStats(event), [event]);
  const slots = event.knockout ? knockoutSlots(event.knockout) : [];
  const rows = stats[mode].filter((r) => !team || r.teamId === team);
  const pairs = mode === 'pairs';
  const selectedTeam = event.participants.find((participant) => participant.id === team);
  return (
    <>
      <button
        type="button"
        className={inline ? 'team-butler-title-link' : 'button subtle team-butler-trigger'}
        popoverTarget={id}
        onClick={() => setTeam(teamId)}
      >
        {!inline && <BarChart3 size={16} />}
        {inline ? <><span className="team-butler-title-prefix">選手、搭檔 Butler </span>統計</> : 'Butler 統計'}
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
              <div>
                <h3 id={`${id}-title`}>個人/搭檔 Butler 統計</h3>
                <p>Individual/Pair Butler Score</p>
              </div>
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
                <button type="button" aria-pressed={!pairs} onClick={() => setMode('individual')}>
                  個人 Individual
                </button>
                <button type="button" aria-pressed={pairs} onClick={() => setMode('pairs')}>
                  搭檔 Pair
                </button>
              </div>
              <label className="field">
                查看隊伍
                <select value={team} onChange={(e) => setTeam(e.target.value)}>
                  <option value="">全場隊伍</option>
                  {event.participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {selectedTeam && <section className="team-butler-roster" aria-label="隊伍成員資訊">
              <strong>{selectedTeam.name}</strong>
              <dl>
                <div><dt>隊長</dt><dd>{selectedTeam.captain || '尚未提供'}</dd></div>
                <div><dt>隊員</dt><dd>{selectedTeam.players || '尚未提供'}</dd></div>
              </dl>
            </section>}
            <p className="team-butler-scope">
              {stats.rounds.length
                ? event.knockout
                  ? '已納入' + stats.rounds.map(r => slots[r - 1]?.label).join('、')
                  : `已納入第 ${stats.rounds.map(r => roundLabel(event, r)).join('、')} 圈 · 共 ${stats.rounds.length} 圈`
                : '尚無已完成圈次'}
              <span>排名以全場計算，同分並列；預設依每牌 IMP 排序。</span>
            </p>
            {rows.length ? (
              <div
                className="team-butler-scroll"
                tabIndex={0}
                role="region"
                aria-label="Butler 統計表，可左右捲動"
              >
                <table>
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
                        <td>{r.mp}</td>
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
            <footer className="team-butler-notes">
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
            </footer>
          </div>,
          document.body,
        )}
    </>
  );
}
