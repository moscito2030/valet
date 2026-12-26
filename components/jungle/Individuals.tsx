import { useState } from 'react';
import { ChevronRight, LockKeyhole, Search } from 'lucide-react';
import type { PublicEvent } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { Modal } from '../event-dialogs';

export default function Individuals({ event }: { event: PublicEvent }) {
  const [showSpies, setShowSpies] = useState(false);
  const [query, setQuery] = useState('');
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
  const normalize = (name: string) => name.replace(/\s/g, '').toLowerCase();
  const search = normalize(query);
  const players = (showSpies ? spies : regular).filter((p) =>
    [p.name, team(p.team), participantNumber(p.team)].some((name) =>
      normalize(name).includes(search),
    ),
  );
  const agent = regular.find((p) => p.id === selected);
  const spy = spies.find((p) => p.id === selected || p.team === agent?.team);
  return (
    <section className="jungle-section jungle-reveal">
      <div className="jungle-heading">
        <button aria-pressed={!showSpies} onClick={() => setShowSpies(false)}>
          探員
        </button>
        <button aria-pressed={showSpies} onClick={() => setShowSpies(true)}>
          間諜
        </button>
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜尋姓名、隊名或隊號"
            placeholder="搜尋姓名或隊號"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {players.length ? (
        <div className="panel">
          <table className="jungle-players">
            <thead>
              <tr>
                <th>名次</th>
                <th>隊</th>
                <th>姓名</th>
                <th>{showSpies ? '對手' : '本隊'}</th>
                <th>{showSpies ? '得票' : '指認'}</th>
                <th>總分</th>
              </tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr
                  key={p.id}
                  className={'multiplier' in p && !p.multiplier ? 'jungle-out' : undefined}
                >
                  <td className={p.rank === 1 ? 'rank-1' : undefined}>{p.rank || '—'}</td>
                  <td>{p.team.slice(1)}</td>
                  <td>
                    <button
                      aria-haspopup="dialog"
                      aria-label={`${p.name} · ${team(p.team)}投票明細`}
                      title={p.name}
                      onClick={() => setSelected(p.id)}
                    >
                      <span className="jungle-name">{p.name}</span>
                    </button>
                  </td>
                  {'multiplier' in p ? (
                    <>
                      <td>{p.opponents}</td>
                      <td>{p.count} 票</td>
                    </>
                  ) : (
                    <>
                      <td>{p.bam}</td>
                      <td>{p.bonus ? <b>+{p.bonus}</b> : '—'}</td>
                    </>
                  )}
                  <td>
                    <b>{p.score}</b>
                    <ChevronRight size={14} aria-hidden />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>找不到符合的選手</p>
      )}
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
              對手 BAM {spy.opponents} × {spy.multiplier}% = {spy.score}
            </p>
            {agent && (
              <p>
                <b>{agent.name}</b>　本隊 BAM {agent.bam} + 指認獎金 {agent.bonus} = {agent.score}
              </p>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}
