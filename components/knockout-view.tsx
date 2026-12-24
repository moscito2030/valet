'use client';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, Check, Download, Printer } from 'lucide-react';
import type { PublicEvent } from '@/lib/model';
import { exportKnockoutCsv, knockoutPrintHtml } from '@/lib/knockout-report';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import type { Match, Round } from '@/lib/knockout-schema';
import {
  displayRange,
  knockoutSlots,
  matchProgress,
  matchTitle,
  placeLabel,
  roundTitle,
  tableProgress,
  teamName,
} from '@/lib/knockout-display';
import { matchPlaces } from '@/lib/knockout-status';
import { publicBracket } from '@/lib/read-models/public-bracket';
import { scoreboardRound } from '@/lib/scoreboard-round';
import { Modal } from './event-dialogs';
import { EmptyCompetition, MatchStatus } from './competition-widgets';
import { ScoreValue } from './score-value';
import { RoundPicker } from './round-picker';
import { KnockoutMatchSummary } from './knockout-match-summary';

type OpenTeam = (id: string, slot: number) => void;
type Slot = ReturnType<typeof knockoutSlots>[number];

function BracketCard({
  event,
  match,
  seeds,
  round,
  slot,
  onSelect,
  onTeam,
}: {
  event: PublicEvent;
  match: Match;
  seeds: Map<string, number>;
  round: Round;
  slot?: Slot;
  onSelect: () => void;
  onTeam?: OpenTeam;
}) {
  const { state } = matchProgress(event, match);
  const bye = state === '輪空' || state === '免賽';
  const segment = slot?.items.find((s) => s.match === match);
  const tables = event.assignments.filter((a) => a.matchId === segment?.id);
  const { received, expected } = tableProgress(event, tables);
  const score = knockoutScore(match, event.projection);
  const title = matchTitle(round, match);
  return (
    <article className="match-card knockout-card" data-state={state} data-place={match.place}>
      <header className="match-meta">
        {match.place === 3 && <strong>{title}</strong>}
        {!bye && segment && (
          <>
            <span>第 {match.table} 桌</span>
            <span>{slot?.part}</span>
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
            {id && onTeam && slot ? (
              <button className="match-team-link" onClick={() => onTeam(id, slot.slot)}>
                <strong className="tree-name tournament-name" title={name}>
                  {name}
                </strong>
              </button>
            ) : (
              <strong className="tree-name tournament-name" title={name}>
                {name}
              </strong>
            )}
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
            {event.teamMethod === 'bam' ? 'BAM' : 'IMP'}
          </small>
          <button
            type="button"
            className="match-results-link"
            aria-haspopup="dialog"
            aria-label={title + ' · 分節明細'}
            onClick={onSelect}
          >
            分節明細 <ArrowRight size={14} />
          </button>
        </div>
      )}
    </article>
  );
}

// Each column must fit a table number, segment, board range and status.
// Measure the actual panel, which may also be inside the director's dialog.
function useSingleRound(columns: number) {
  const panel = useRef<HTMLElement>(null);
  const [single, setSingle] = useState(false);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setSingle(el.clientWidth < Math.max(560, columns * 268 + 20));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [columns]);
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
  const { panel, single } = useSingleRound(input.knockout?.rounds.length ?? 0);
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
  for (const match of matches(ko))
    for (const s of [match.a, match.b]) if (s.kind === 'team') seeds.set(s.id, s.seed);
  const podium = matches(ko).flatMap((m) => {
    if (!m.decision) return [];
    const places = matchPlaces(m);
    return [m.decision.winner, m.decision.loser].flatMap((id, i) => {
      const place = places[i];
      return id && place ? [{ id, place }] : [];
    });
  });
  // A round selector moves between elimination rounds. A shared legacy URL
  // can still select an exact section, including a single match's overtime.
  function currentSlot(round: Round, match?: Match) {
    const options = slots.filter(
      (s) => s.items.some((i) => match ? i.match === match : round.matches.includes(i.match)),
    );
    const target = match && round === active ? selected : live;
    return options.findLast((s) => s.slot <= target) ?? options[0];
  }
  return (
    <section className="panel bracket-panel" ref={panel}>
      <h2 className="sr-only">對戰表</h2>
      {!!podium.length && (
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
      )}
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
          const card = (match: Match) => (
            <BracketCard
              key={match.id}
              event={event}
              match={match}
              round={round}
              seeds={seeds}
              onSelect={() => setDetail(match.id)}
              onTeam={onTeam}
              slot={currentSlot(round, match) ?? currentSlot(round)}
            />
          );
          const bronze = round.matches.length === 2 && round.matches.find((m) => m.place === 3);
          return (
            <section
              key={round.matches[0].id}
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
                    .filter((m) => m !== bronze)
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
      <div className="button-row">
        <button
          type="button"
          className="button subtle"
          aria-label="匯出淘汰賽成績 CSV"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([exportKnockoutCsv(event)], { type: 'text/csv;charset=utf-8' }),
            );
            const a = document.createElement('a');
            a.href = url;
            a.download = event.id + '-knockout.csv';
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          <Download size={15} />
          CSV
        </button>
        <button
          type="button"
          className="button subtle"
          aria-label="列印淘汰賽成績"
          onClick={() => {
            const page = window.open('', '_blank');
            if (!page) return;
            page.opener = null;
            page.document.write(knockoutPrintHtml(event));
            page.document.close();
            // A blank print window has no app stylesheet. Carry over the active palette
            // synchronously so the preview is ready when the print dialog opens.
            const palette = getComputedStyle(document.documentElement);
            for (const role of [
              '--text-primary',
              '--text-muted',
              '--border-control',
              '--border-default',
              '--action-secondary',
              '--surface-table-heading',
              '--surface-bg',
            ]) {
              page.document.documentElement.style.setProperty(role, palette.getPropertyValue(role));
            }
            page.focus();
            page.print();
          }}
        >
          <Printer size={15} />
          列印
        </button>
      </div>
      {detailMatch && detailRound && (
        <Modal
          title={matchTitle(detailRound, detailMatch) + ' · 分節明細'}
          onClose={() => setDetail('')}
        >
          <KnockoutMatchSummary event={event} matchId={detailMatch.id} />
        </Modal>
      )}
    </section>
  );
}
