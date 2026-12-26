import { useState } from 'react';
import { Search } from 'lucide-react';
import { resultKey, type PublicEvent, type Result } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import { Contract, signed, type Tab } from '../scoreboard-shared';
import { ScoreValue } from '../score-value';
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
                第 {open.table} 桌 · {name(match.a)} 對 {name(match.b)}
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
  const { reveal, players, voted } = event.jungleCup!;
  if (!reveal)
    return (
      <section className="panel jungle-section">
        <h3>尚待裁判揭曉身分與個人排名</h3>
        <p>
          已投票 {voted} / {players.length} 人
        </p>
      </section>
    );
  const { regular, agents, votes } = reveal;
  const team = (id: string) => event.participants.find((t) => t.id === id)!.name;
  return (
    <>
      <section className="panel jungle-section">
        <h3>非間諜組個人榜</h3>
        <table>
          <thead>
            <tr>
              <th>排名</th>
              <th>選手</th>
              <th>隊伍 BAM</th>
              <th>加分</th>
              <th>總分</th>
            </tr>
          </thead>
          <tbody>
            {regular.map((p) => (
              <tr key={p.id}>
                <td>{p.rank}</td>
                <td>
                  <span className="jungle-name" title={p.name}>
                    {p.name}
                  </span>
                  <small>{team(p.team)}</small>
                </td>
                <td>{p.bam}</td>
                <td>{signed(p.bonus)}</td>
                <td>
                  <b>{p.score}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="panel jungle-section">
        <h3>間諜組個人榜</h3>
        <table>
          <thead>
            <tr>
              <th>排名</th>
              <th>選手</th>
              <th>對手 BAM</th>
              <th>得票</th>
              <th>倍率</th>
              <th>總分</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((p) => (
              <tr key={p.id}>
                <td>{p.rank || '—'}</td>
                <td>
                  <span className="jungle-name" title={p.name}>
                    {p.name}
                  </span>
                  <small>{p.multiplier ? team(p.team) : '三燈獎出局'}</small>
                </td>
                <td>{p.opponents}</td>
                <td>{p.count}</td>
                <td>{p.multiplier}%</td>
                <td>
                  <b>{p.score}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="footnote">對手 BAM 乘以倍率後四捨五入，輪空以和分計。</p>
      </section>
      <section className="panel jungle-section">
        <h3>各隊身分與投票揭曉</h3>
        {event.participants.map((t) => {
          const spy = agents.find((p) => p.team === t.id)!;
          return (
            <div key={t.id} className="jungle-group">
              <h4>
                {t.name} · 間諜 {spy.name} · {spy.count} 票{!spy.multiplier && ' · 三燈獎出局'}
              </h4>
              {players
                .filter((p) => p.team === t.id)
                .map((p) => (
                  <p key={p.id}>
                    {p.name} → {players.find((target) => target.id === votes[p.id])?.name ?? '未投票'}
                  </p>
                ))}
            </div>
          );
        })}
      </section>
    </>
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
