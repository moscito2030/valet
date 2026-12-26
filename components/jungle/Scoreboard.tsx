import { useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { resultKey, type PublicEvent, type Result } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import { Contract, signed, type Tab } from '../scoreboard-shared';
import { ScoreValue } from '../score-value';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';

function Teams({ event }: { event: PublicEvent }) {
  const [query, setQuery] = useState('');
  const { standings, matches, byes } = event.projection;
  const filtered = standings.filter((row) =>
    [row.name, row.id, row.players].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const rounds = Array.from({ length: event.rounds }, (_, i) => i + 1);
  return (
    <section className="panel jungle-section">
      <div className="jungle-heading">
        <h3>隊伍總排名{event.status === 'live' && event.currentRound ? ' · 暫定' : ''}</h3>
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜尋隊名、隊號或隊員"
            placeholder="搜尋隊名或隊員…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {!filtered.length ? (
        <p>{standings.length ? '找不到符合的隊伍' : '尚未分隊'}</p>
      ) : (
        <table className={rounds.length > 3 ? 'jungle-long' : ''}>
          <thead>
            <tr>
              <th>排名</th>
              <th>隊伍</th>
              {rounds.map((n) => (
                <th key={n}>第{n}圈</th>
              ))}
              <th>總分</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => (
              <tr key={row.id}>
                <td>{row.score === null ? '—' : row.rank}</td>
                <td>
                  {row.name}
                  {row.provisional && <small>暫計</small>}
                </td>
                {rounds.map((n) => {
                  const bye = byes?.find((b) => b.round === n && b.participantId === row.id);
                  const match = matches.find((m) => m.round === n && (m.a === row.id || m.b === row.id));
                  const score = bye?.vp ?? (match?.a === row.id ? match.vpA : match?.vpB);
                  return (
                    <td key={n} data-round={`第 ${n} 圈`}>
                      {score ?? '—'}
                      {bye && <small>輪空</small>}
                    </td>
                  );
                })}
                <td>
                  <strong>
                    <ScoreValue value={row.score} decimals={0} />
                  </strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {filtered.map((row) => (
        <div key={row.id} className="jungle-roster">
          <b>{row.name}</b>
          {row.players}
        </div>
      ))}
    </section>
  );
}

function Room({ result }: { result?: Result }) {
  return (
    <td>
      {result ? (
        <>
          <Contract result={result} />
          <small>南北 {signed(result.nsScore)}</small>
        </>
      ) : (
        '—'
      )}
    </td>
  );
}

function Rounds({
  event,
  round,
  setRound,
}: {
  event: PublicEvent;
  round: number;
  setRound: (n: number) => void;
}) {
  const name = (id: string) => event.participants.find((team) => team.id === id)!.name;
  const bye = event.projection.byes?.find((b) => b.round === round);
  return (
    <>
      <RoundPicker
        round={round}
        onSelect={setRound}
        live={event.currentRound}
        labels={Array.from({ length: event.rounds }, (_, i) => String(i + 1))}
      />
      {round > (event.currentRound ?? 0) && <p className="empty">本圈尚未配對</p>}
      {bye && (
        <p>
          {name(bye.participantId)} 輪空 · {bye.vp} 分
        </p>
      )}
      {event.projection.matches
        .filter((m) => m.round === round)
        .map((match) => {
          const rooms = event.assignments.filter((a) => a.matchId === match.id);
          const open = rooms.find((a) => a.room === 'open')!;
          const closed = rooms.find((a) => a.room === 'closed')!;
          return (
            <section key={match.id} className="panel jungle-section">
              <h3>
                {name(match.a)} 對 {name(match.b)}
              </h3>
              <p>
                開室南北 {name(match.a)} · 閉室南北 {name(match.b)}
              </p>
              <table>
                <thead>
                  <tr>
                    <th>牌號</th>
                    <th>開室</th>
                    <th>閉室</th>
                    <th>主隊淨差</th>
                    <th>
                      BAM<small>主 / 客</small>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {open.boards.map((n, i) => {
                    const a = event.results[resultKey(open.id, n)],
                      b = event.results[resultKey(closed.id, n)];
                    const points = a && b && comparison(event, a, b);
                    return (
                      <tr key={n}>
                        <td>{i + 1}</td>
                        <Room result={a} />
                        <Room result={b} />
                        <td>{points ? signed(points.diff) : '—'}</td>
                        <td>{points ? `${points.home} / ${points.away}` : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          );
        })}
    </>
  );
}

function Individuals({ event }: { event: PublicEvent }) {
  const [showSpies, setShowSpies] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const { reveal, playerCount, voted } = event.jungleCup!;
  if (!reveal)
    return (
      <section className="panel jungle-section">
        <h3>尚待裁判揭曉身分與個人排名</h3>
        <p>
          已投票 {voted} / {playerCount} 人
        </p>
      </section>
    );
  const { regular, agents, votes } = reveal;
  const team = (id: string) => event.participants.find((t) => t.id === id)!.name;
  const normalize = (name: string) => name.replace(/\s/g, '').toLowerCase();
  const search = normalize(query);
  const players = (showSpies ? agents : regular).filter((p) =>
    [p.name, team(p.team)].some((name) => normalize(name).includes(search)),
  );
  const spy = agents.find((p) => p.team === selected);
  return (
    <section className="panel jungle-section">
      <div className="jungle-heading">
        <div className="segmented">
          <button
            className={!showSpies ? 'selected' : ''}
            aria-pressed={!showSpies}
            onClick={() => setShowSpies(false)}
          >
            非間諜
          </button>
          <button
            className={showSpies ? 'selected' : ''}
            aria-pressed={showSpies}
            onClick={() => setShowSpies(true)}
          >
            間諜
          </button>
        </div>
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜尋姓名或隊名"
            placeholder="搜尋姓名或隊名…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {players.length ? (
        <table className="jungle-players">
          <thead>
            <tr>
              <th>排名</th>
              <th>選手</th>
              <th>{showSpies ? '對手 BAM' : '隊伍 BAM'}</th>
              <th>{showSpies ? '得票' : '加分'}</th>
              <th>總分</th>
            </tr>
          </thead>
          <tbody>
            {players.map((p) => (
              <tr key={p.id}>
                <td>{p.rank || '—'}</td>
                <td>
                  <button
                    aria-haspopup="dialog"
                    aria-label={`${p.name} · ${team(p.team)}投票明細`}
                    title={p.name}
                    onClick={() => setSelected(p.team)}
                  >
                    <span className="jungle-name">{p.name}</span>
                    {'multiplier' in p && !p.multiplier ? (
                      <small className="jungle-out">三燈獎出局</small>
                    ) : (
                      <small>{team(p.team)}</small>
                    )}
                  </button>
                </td>
                <td>{'opponents' in p ? p.opponents : p.bam}</td>
                <td>{'count' in p ? p.count : signed(p.bonus)}</td>
                <td>
                  <b>{p.score}</b>
                  <ChevronRight size={14} aria-hidden="true" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>找不到符合的選手</p>
      )}
      {spy && (
        <Modal title={`${team(spy.team)} · 投票明細`} onClose={() => setSelected(undefined)}>
          <div className="jungle-votes">
            <strong>
              間諜 {spy.name} · {spy.count} 票{!spy.multiplier && ' · 三燈獎出局'}
            </strong>
            {spy.multiplier > 0 && (
              <p>
                對手 BAM {spy.opponents} × {spy.multiplier}% = {spy.score}
              </p>
            )}
            {votes
              .filter((v) => v.team === spy.team)
              .map((v) => (
                <div key={v.name}>
                  <span>{v.name}</span> → <span>{v.target ?? '未投票'}</span>
                </div>
              ))}
          </div>
        </Modal>
      )}
    </section>
  );
}

export default function JungleView({
  event,
  tab,
  round,
  setRound,
}: {
  event: PublicEvent;
  tab: Tab;
  round: number;
  setRound: (n: number) => void;
}) {
  return (
    <div className="jungle">
      {tab === 'standings' ? (
        <Teams event={event} />
      ) : tab === 'rounds' ? (
        <Rounds event={event} round={round} setRound={setRound} />
      ) : (
        <Individuals event={event} />
      )}
    </div>
  );
}
