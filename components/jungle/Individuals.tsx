import { displayNumber } from '@/lib/score-format';
import { useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import type { PublicEvent } from '@/lib/model';
import { Modal } from '../event-dialogs';

export default function Individuals({
  event,
  showSpies,
}: {
  event: PublicEvent;
  showSpies: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const { reveal, playerCount, voted } = event.jungleCup!;
  if (!reveal)
    return (
      <section className="panel jungle-section jungle-locked">
        <LockKeyhole size={24} aria-label="尚未揭曉" />
        <p>
          已投票 {voted} / {playerCount} 人
        </p>
        <div
          className="progress-track"
          role="progressbar"
          aria-label="已投票"
          aria-valuenow={voted}
          aria-valuemax={playerCount}
        >
          <span style={{ width: `${playerCount && (voted / playerCount) * 100}%` }} />
        </div>
      </section>
    );
  const { regular, agents: spies, votes } = reveal;
  const team = (id: string) => event.participants.find((t) => t.id === id)!.name;
  const players = showSpies ? spies : regular;
  const agent = regular.find((p) => p.id === selected);
  const spy = spies.find((p) => p.id === selected || p.team === agent?.team);
  return (
    <section className="panel">
      <table className="ranking-table jungle-players">
        <thead>
          <tr>
            <th>名次</th>
            <th>姓名</th>
            <th>得分</th>
          </tr>
        </thead>
        <tbody>
          {players.map((p) => {
            const teamName = team(p.team);
            const formula =
              'multiplier' in p
                ? p.multiplier > 0 &&
                  p.multiplier < 100 &&
                  `${displayNumber(p.opponents)}×${p.multiplier}%`
                : p.bonus > 0 && `${displayNumber(p.bam)}+${p.bonus}`;
            return (
              <tr
                key={p.id}
                className={'multiplier' in p && !p.multiplier ? 'jungle-out' : undefined}
                onClick={() => setSelected(p.id)}
              >
                <td className={p.rank === 1 ? 'jungle-number rank-1' : 'jungle-number'}>
                  {p.rank || '—'}
                </td>
                <td>
                  <button
                    type="button"
                    className="participant-link"
                    aria-haspopup="dialog"
                    aria-label={`${p.name} · ${teamName}投票明細`}
                    title={p.name}
                  >
                    <span className="jungle-name">{p.name}</span>{' '}
                    <small className="muted">{teamName}</small>
                  </button>
                </td>
                <td className="jungle-number">
                  {formula && <span className="muted">{formula} = </span>}
                  <b>{displayNumber(p.score)}</b>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {spy && (
        <Modal title={`${team(spy.team)} · 投票明細`} onClose={() => setSelected(undefined)}>
          <div className="jungle-votes">
            <strong>
              間諜 {spy.name} · {spy.count} 票{!spy.multiplier && ' · 三燈獎出局'}
            </strong>
            {votes
              .filter((v) => v.team === spy.team)
              .map((v) => (
                <div key={v.name}>
                  <span>{v.name === agent?.name ? <b>{v.name}</b> : v.name}</span> →{' '}
                  <span>{v.target ?? '未投票'}</span>
                </div>
              ))}
            <p>
              對手 BAM {displayNumber(spy.opponents)} × {spy.multiplier}% ={' '}
              {displayNumber(spy.score)}
            </p>
            {agent && (
              <p>
                <b>{agent.name}</b>　本隊 BAM {displayNumber(agent.bam)} + 指認獎金 {agent.bonus} ={' '}
                {displayNumber(agent.score)}
              </p>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}
