'use client';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check } from 'lucide-react';
import type { PublicEvent } from '@/lib/model';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import type { Match, Round } from '@/lib/knockout-schema';
import {
  bracketTotals,
  displayRange,
  knockoutSlots,
  matchProgress,
  matchTitle,
  placeLabel,
  roundTitle,
  tableProgress,
  teamName,
} from '@/lib/knockout-display';
import { formatImp } from '@/lib/score-format';
import { participantNumber } from '@/lib/participant-number';
import { comparedBoards, MatchCard, MatchResultsLink, MatchTeam } from './scoreboard/MatchCard';
import { publicBracket } from '@/lib/read-models/public-bracket';
import { scoreboardRound } from '@/lib/scoreboard-round';
import { Modal } from './event-dialogs';
import { EmptyCompetition, MatchStatus } from './competition-widgets';
import { ScoreValue } from './score-value';
import { RoundPicker } from './round-picker';
import { KnockoutMatchSummary } from './knockout-match-summary';

type OpenTeam = (id: string, slot: number) => void;
type Slot = ReturnType<typeof knockoutSlots>[number];

type CardProps = {
  event: PublicEvent;
  match: Match;
  round: Round;
  slot: Slot;
  onSelect: () => void;
};

function BracketCard({
  event,
  match,
  round,
  slot,
  onSelect,
  onTeam,
}: CardProps & { onTeam?: OpenTeam }) {
  const { decision } = match;
  const bye = decision?.method === 'bye' || decision?.method === 'walkover';
  const ended = !!decision || event.status === 'finished';
  const score = bracketTotals(match, event.projection, slot.slot);
  const progress = bye
    ? decision.method === 'bye'
      ? '輪空'
      : '免賽'
    : ended
      ? '已結束'
      : score.current
        ? comparedBoards(score.current.completed, score.current.total)
        : '待排桌';
  const extra = round.overtime.filter((s) => s.matchId === match.id).length;
  const notes = [
    extra && `加賽 ${extra}`,
    score.asymmetric && '不對稱裁定分',
    decision?.method === 'director' && (match.place ? '裁判決勝' : '裁決晉級'),
    decision?.loser &&
      (decision.method === 'forfeit' || decision.method === 'withdrawal') &&
      participantNumber(decision.loser, event.kind) +
        (decision.method === 'forfeit' ? ' 棄權' : ' 退賽'),
  ].filter(Boolean);
  const title =
    match.place === 1 ? '冠軍賽' : match.place === 3 ? '季軍賽' : `第 ${match.table} 桌`;
  return (
    <MatchCard
      className="knockout-card"
      data-place={match.place}
      data-state={bye ? progress : undefined}
      title={title}
      progress={progress}
      bottom={
        !bye && (
          <>
            {!!notes.length && <span>{notes.join(' · ')}</span>}
            <MatchResultsLink dialog={title + ' · 分節明細'} onClick={onSelect} />
          </>
        )
      }
    >
      {(['a', 'b'] as const).map((key) => {
        const id = sourceTeam(event.knockout!, match[key]);
        if (bye && !id) return null;
        const { before, adjustment, total } = score[key];
        return (
          <MatchTeam
            key={key}
            away={key === 'b'}
            name={teamName(event, id)}
            nameClass="tree-name tournament-name"
            onSelect={id && onTeam && !bye ? () => onTeam(id, slot.slot) : undefined}
            won={!!id && !bye && decision?.winner === id}
            score={!bye && <ScoreValue value={total} />}
          >
            {id && (
              <>
                {participantNumber(id, event.kind)}
                {!ended && before !== null && ` / 本節之前 ${before} IMP`}
                {!!adjustment && ` / 調整 ${formatImp(adjustment, 2)} IMP`}
              </>
            )}
          </MatchTeam>
        );
      })}
    </MatchCard>
  );
}

// The director's final review still shows seeds, receipts and signed margins.
function DirectorBracketCard({
  event,
  match,
  seeds,
  round,
  slot,
  onSelect,
}: CardProps & { seeds: Map<string, number> }) {
  const { state } = matchProgress(event, match);
  const bye = state === '輪空' || state === '免賽';
  const segment = slot.items.find((s) => s.match === match);
  const tables = event.assignments.filter((a) => a.matchId === segment?.id);
  const { received, expected } = tableProgress(event, tables);
  const score = knockoutScore(match, event.projection);
  const title = matchTitle(round, match);
  return (
    <article className="match-card ko-review-card" data-state={state} data-place={match.place}>
      <header className="match-meta">
        {match.place === 3 && <strong>{title}</strong>}
        {!bye && segment && (
          <>
            <span>第 {match.table} 桌</span>
            <span>{slot.part}</span>
            <span>牌號 {displayRange(event, segment.boards)}</span>
          </>
        )}
        <MatchStatus state={state} badge />
      </header>
      {[match.a, match.b].map((source, i) => {
        const id = sourceTeam(event.knockout!, source);
        const won = !!id && id === match.decision?.winner && !bye;
        const name = teamName(event, id);
        const imp = i === 0 ? score.a : score.b;
        return (
          <div
            key={i}
            className={`match-team ${i ? 'team-away' : 'team-home'}${won ? ' won' : ''}`}
          >
            <small
              className="tree-seed muted"
              aria-label={id ? '第 ' + seeds.get(id) + ' 種子' : undefined}
            >
              {id ? seeds.get(id) : '–'}
            </small>
            <strong className="tree-name tournament-name" title={name}>
              {name}
            </strong>
            {won && <Check className="winner-tick" size={14} aria-label={'勝方 ' + name} />}
            <b>
              <ScoreValue
                value={score.hasScore && !bye ? imp : null}
                decimals={Number.isInteger(imp) ? 0 : 2}
                signed={imp > 0}
              />
            </b>
          </div>
        );
      })}
      {!bye && (
        <div className="match-bottom">
          <small>{expected ? `已收 ${received} / ${expected} 筆` : '待排桌'}</small>
          <small>
            {score.hasScore
              ? score.complete
                ? '合計'
                : `暫計 ${score.counted} 副`
              : received
                ? '未公開'
                : ''}{' '}
            IMP
          </small>
          <MatchResultsLink dialog={title + ' · 分節明細'} onClick={onSelect} />
        </div>
      )}
    </article>
  );
}

function KnockoutStandings({
  event,
  slots,
  director,
  onTeam,
}: {
  event: PublicEvent;
  slots: Slot[];
  director: boolean;
  onTeam?: OpenTeam;
}) {
  const ko = event.knockout!;
  const podium = matches(ko).flatMap((match) => {
    const { place, decision } = match;
    if (!place || !decision) return [];
    const slot =
      slots.findLast((s) => s.items.some((i) => i.match === match))?.slot ?? event.rounds;
    const score = bracketTotals(match, event.projection, slot);
    const teamA = sourceTeam(ko, match.a);
    return [decision.winner, decision.loser].flatMap((id, i) =>
      id ? [{ id, place: place + i, slot, score: score[id === teamA ? 'a' : 'b'] }] : [],
    );
  });
  if (!podium.length) return null;
  if (director || event.status !== 'finished')
    return (
      <ol className="tree-podium" aria-label={director ? '裁判名次' : '已公布名次'}>
        {podium.map(({ id, place }) => (
          <li className="match-card" key={place}>
            <span className={`rank rank-${place}`}>{placeLabel(place)}</span>
            <strong className="tournament-name" title={teamName(event, id)}>
              {teamName(event, id)}
            </strong>
          </li>
        ))}
      </ol>
    );

  return (
    <div className="league-panel knockout-standings">
      <div className="panel-heading">
        <div>
          <h3>
            總排名<span className="badge">最終成績</span>
          </h3>
          <p>總分為冠軍賽或季軍賽的 IMP，含調整。</p>
        </div>
      </div>
      <table className="ranking-table team-ranking-table" aria-label="已公布名次">
        <thead>
          <tr>
            <th className="rank-col">頭銜</th>
            <th>隊伍</th>
            <th className="penalty-col">調整</th>
            <th className="score-col">總分</th>
          </tr>
        </thead>
        <tbody>
          {podium.map(({ id, place, slot, score: { adjustment, total } }) => {
            const name = teamName(event, id);
            return (
              <tr key={place}>
                <td>
                  <span className={`rank rank-${place}`}>{placeLabel(place)}</span>
                </td>
                <td>
                  <button className="participant-link" onClick={() => onTeam?.(id, slot)}>
                    <span>
                      <span className="tournament-name" title={name}>
                        {name}
                      </span>
                      <small>{participantNumber(id, event.kind)}</small>
                    </span>
                  </button>
                </td>
                <td className="mono penalty">
                  {adjustment ? <ScoreValue value={adjustment} signed /> : null}
                </td>
                <td className="big-score">
                  <ScoreValue value={total} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Measure the actual panel, which may also be inside the director's dialog.
function useSingleRound(columns: number, director: boolean) {
  const panel = useRef<HTMLElement>(null);
  const [single, setSingle] = useState(false);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // Include the panel padding and the same gutters used by the feeder lines.
    const measure = () => {
      const end = parseFloat(getComputedStyle(el).getPropertyValue('--bracket-end')) || 22;
      const minimum = columns * (director ? 244 : 264) + (columns - 1) * 24 + 22 + end;
      setSingle(el.clientWidth < Math.max(560, minimum));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [columns, director]);
  return { panel, single };
}

export function KnockoutView({
  event: input,
  director = false,
  selectedRound,
  setRound,
  onTeam,
}: {
  event: PublicEvent;
  director?: boolean;
  selectedRound?: number | null;
  setRound?: (slot: number) => void;
  onTeam?: OpenTeam;
}) {
  const [detail, setDetail] = useState('');
  const [localRound, setLocalRound] = useState<number | null>(null);
  const { panel, single } = useSingleRound(input.knockout?.rounds.length ?? 0, director);
  if (!input.knockout) return <EmptyCompetition title="待設定淘汰賽對戰表" />;
  const ko = director ? input.knockout : publicBracket(input.knockout).knockout;
  const event = { ...input, knockout: ko };
  const slots = knockoutSlots(ko);
  const live = scoreboardRound(event, null);
  const selected = scoreboardRound(event, selectedRound ?? localRound);
  const active = slots.find((s) => s.slot === selected)?.round ?? ko.rounds[0];
  const detailRound = ko.rounds.find((r) => r.matches.some((m) => m.id === detail));
  const detailMatch = detailRound?.matches.find((m) => m.id === detail);
  const seeds = new Map<string, number>();
  if (director)
    for (const match of ko.rounds[0].matches)
      for (const s of [match.a, match.b]) if (s.kind === 'team') seeds.set(s.id, s.seed);
  // A round selector moves between elimination rounds. A shared round URL
  // can still select an exact section, including a single match's overtime.
  function currentSlot(round: Round, match?: Match, target = live) {
    const options = slots.filter(
      (s) => s.round === round && (!match || s.items.some((i) => i.match === match)),
    );
    return options.findLast((s) => s.slot <= target) ?? options[0];
  }
  return (
    <section
      className={director ? 'panel bracket-panel' : 'panel bracket-panel public-bracket'}
      ref={panel}
    >
      <h2 className="sr-only">{director ? '對戰表' : '對戰表，累積 IMP'}</h2>
      <KnockoutStandings event={event} slots={slots} director={director} onTeam={onTeam} />
      {single && (
        <RoundPicker
          unit="輪"
          labels={ko.rounds.map(roundTitle)}
          round={ko.rounds.indexOf(active) + 1}
          live={
            event.roundPhase === 'playing'
              ? ko.rounds.indexOf(slots[live - 1]?.round) + 1
              : undefined
          }
          onSelect={(index) => {
            const slot = currentSlot(ko.rounds[index - 1]);
            if (slot) (setRound ?? setLocalRound)(slot.slot);
          }}
        />
      )}
      <div
        className={single ? 'knockout-grid single' : 'knockout-grid tree'}
        style={
          { '--columns': ko.rounds.length, '--rows': ko.rounds[0].matches.length } as CSSProperties
        }
      >
        {(single ? [active] : ko.rounds).map((round, i) => {
          const card = (match: Match) => {
            const props = {
              event,
              match,
              round,
              onSelect: () => setDetail(match.id),
              slot: currentSlot(round, match) ?? currentSlot(round),
            };
            if (director) return <DirectorBracketCard key={match.id} {...props} seeds={seeds} />;
            // A bookmarked segment affects navigation, never the live progress
            // or the subtotal shown beside the cumulative score.
            const linked =
              round === active && selected !== live
                ? currentSlot(round, match, selected)
                : undefined;
            return (
              <BracketCard
                key={match.id}
                {...props}
                onTeam={linked && onTeam ? (id) => onTeam(id, linked.slot) : onTeam}
              />
            );
          };
          const bronze = round.matches.find((m) => m.place === 3);
          return (
            <section
              key={round.size}
              className={single ? 'knockout-stage match-grid' : 'knockout-stage'}
              style={{ '--span': 2 ** i } as CSSProperties}
            >
              {single ? (
                round.matches.map(card)
              ) : (
                <>
                  <h4>
                    <span className="tournament-name" title={roundTitle(round)}>
                      {roundTitle(round)}
                    </span>
                  </h4>
                  {round.matches
                    .filter((m) => m.place !== 3)
                    .map((match) => (
                      <div key={match.id} className={'tree-node' + (bronze ? ' with-third' : '')}>
                        {card(match)}
                        {bronze && card(bronze)}
                      </div>
                    ))}
                </>
              )}
            </section>
          );
        })}
      </div>
      {detailMatch && detailRound && (
        <Modal
          title={matchTitle(detailRound, detailMatch) + ' · 分節明細'}
          onClose={() => setDetail('')}
        >
          <KnockoutMatchSummary
            event={event}
            matchId={detailMatch.id}
            totals={director ? undefined : bracketTotals(detailMatch, event.projection, live)}
          />
        </Modal>
      )}
    </section>
  );
}
