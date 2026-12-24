'use client';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronRight, Download, Medal, Printer, Trophy } from 'lucide-react';
import { formatImp } from '@/lib/score-format';
import type { PublicEvent } from '@/lib/model';
import { exportKnockoutCsv, knockoutPrintHtml } from '@/lib/knockout-report';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import type { Match, Round } from '@/lib/knockout-schema';
import {
  matchProgress,
  matchTitle,
  placeLabel,
  roundBoards,
  roundTitle,
  teamName,
} from '@/lib/knockout-display';
import { publicBracket } from '@/lib/read-models/public-bracket';
import { Modal } from './event-dialogs';
import { EmptyCompetition, MatchStatus } from './competition-widgets';
import { ScoreValue } from './score-value';
import { KnockoutMatchSummary } from './knockout-match-summary';

function BracketCard({
  event,
  match,
  seeds,
  onSelect,
  round,
  extra,
}: {
  round: Round;
  extra: number;
  event: PublicEvent;
  match: Match;
  seeds: Map<string, number>;
  onSelect: () => void;
}) {
  const { decision, carryover, adjustment } = match;
  const { state, received, expected, complete } = matchProgress(event, match);
  const score = knockoutScore(match, event.projection);
  const bye = state === '輪空' || state === '免賽';
  const numberOfSections = round.segments.length;
  const title = matchTitle(round, match);
  const winner = decision?.winner;
  const visible = score.hasScore && !bye;
  return (
    <article className="knockout-card" data-state={state} data-place={match.place}>
      <header>
        <strong>
          {match.place === 1 ? (
            <Trophy size={15} />
          ) : match.place === 3 ? (
            <Medal size={15} />
          ) : null}
          {title}
        </strong>
        <MatchStatus state={state} />
      </header>
      {[match.a, match.b].map((source, i) => {
        const id = sourceTeam(event.knockout!, source);
        const won = !!id && id === winner && !bye;
        const name = teamName(event, id);
        const imp = i === 0 ? score.a : score.b;
        return (
          <div key={i} className={'tree-team' + (won ? ' won' : '') + (!id ? ' awaiting' : '')}>
            <span
              className="tree-seed"
              aria-label={id ? '第 ' + seeds.get(id) + ' 種子' : undefined}
            >
              {id ? seeds.get(id) : '–'}
            </span>
            <span className="tree-name" title={name}>
              {name}
            </span>
            {won && (
              <span className="winner-tick" aria-label={'勝方 ' + name}>
                <Check size={14} strokeWidth={3} />
              </span>
            )}
            <b>
              <ScoreValue
                value={visible ? imp : null}
                decimals={Number.isInteger(imp) ? 0 : 2}
                signed={imp > 0}
              />
            </b>
          </div>
        );
      })}
      {!bye && (
        <button
          type="button"
          className="tree-foot"
          onClick={onSelect}
          aria-label={title + '比數明細'}
        >
          <span>
            {complete ? '已收齊' : expected ? `${received} / ${expected} 筆` : '待排桌'}
            {numberOfSections > 1 && ` · ${numberOfSections} 節`}
            {extra > 0 && ` · 加賽 ${extra}`}
          </span>
          {carryover && (
            <span>
              帶分 {formatImp(carryover.a, 1)} / {formatImp(carryover.b, 1)}
            </span>
          )}
          {adjustment && (
            <span>
              調整 {formatImp(adjustment.a)} / {formatImp(adjustment.b)}
            </span>
          )}
          <span className="tree-more">
            {visible && !score.complete
              ? `暫計 ${score.counted} 副`
              : !visible && received > 0
                ? '未公開'
                : ''}{' '}
            IMP <ChevronRight size={14} />
          </span>
        </button>
      )}
    </article>
  );
}

function jumpToRound(pane: HTMLDivElement, column: HTMLElement) {
  const first = pane.querySelector<HTMLElement>('.knockout-stage');
  if (first) pane.scrollLeft = column.offsetLeft - first.offsetLeft;
}

export function KnockoutView({
  event: input,
  director = false,
}: {
  event: PublicEvent;
  director?: boolean;
}) {
  const [detail, setDetail] = useState('');
  const [scrollIndex, setScrollIndex] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  // Start at live play on narrow screens. Refreshes must not move spectators
  // back while they're looking at a different round.
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane || pane.scrollWidth <= pane.clientWidth) return;
    const active = pane.querySelector<HTMLElement>('.knockout-stage:has([data-state="進行中"])');
    if (active) {
      jumpToRound(pane, active);
      setScrollIndex([...pane.querySelectorAll('.knockout-stage')].indexOf(active));
    }
  }, [input.id]);
  if (!input.knockout) return <EmptyCompetition title="待設定淘汰賽對戰表" />;
  const ko = director ? input.knockout : publicBracket(input.knockout).knockout;
  const event = { ...input, knockout: ko };
  const all = matches(ko);
  const selectedRound = ko.rounds.find((r) => r.matches.some((m) => m.id === detail));
  const selected = selectedRound?.matches.find((m) => m.id === detail);
  const seeds = new Map<string, number>();
  for (const match of ko.rounds[0].matches)
    for (const s of [match.a, match.b]) if (s.kind === 'team') seeds.set(s.id, s.seed);
  const podium = all.flatMap((m) => {
    if (!m.place || !m.decision) return [];
    return [m.decision.winner, m.decision.loser].flatMap((id, i) =>
      id ? [{ id, place: m.place! + i }] : [],
    );
  });
  const single = ko.rounds.length === 1;
  const visibleRound = Math.min(scrollIndex, ko.rounds.length - 1);
  return (
    <section className="panel bracket-panel">
      <div className="competition-heading">
        <h3>淘汰賽對戰表</h3>
        <div className="tree-actions">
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
                page.document.documentElement.style.setProperty(
                  role,
                  palette.getPropertyValue(role),
                );
              }
              page.focus();
              page.print();
            }}
          >
            <Printer size={15} />
            列印
          </button>
        </div>
      </div>
      {!!podium.length && (
        <ol className="tree-podium" aria-label={director ? '裁判名次' : '已公布名次'}>
          {podium.map(({ id, place }) => (
            <li key={place} data-rank={place}>
              <span>
                {place === 1 ? <Trophy size={18} /> : <Medal size={16} />}
                {placeLabel(place)}
              </span>
              <strong>{teamName(event, id)}</strong>
            </li>
          ))}
        </ol>
      )}
      {!single && (
        <nav className="tree-jumps" aria-label="跳至淘汰輪">
          {ko.rounds.map((r, i) => (
            <button
              key={r.size}
              type="button"
              aria-current={visibleRound === i ? 'step' : undefined}
              onClick={() => {
                const pane = viewport.current;
                const column = pane?.querySelectorAll<HTMLElement>('.knockout-stage')[i];
                if (pane && column) {
                  jumpToRound(pane, column);
                  setScrollIndex(i);
                }
              }}
            >
              {roundTitle(r)}
            </button>
          ))}
        </nav>
      )}
      <div
        className="bracket-scroll"
        ref={viewport}
        onScroll={({ currentTarget: pane }) => {
          const [first, second] = pane.querySelectorAll<HTMLElement>('.knockout-stage');
          if (!second) return;
          const step = second.offsetLeft - first.offsetLeft;
          if (step > 0) setScrollIndex(Math.max(0, Math.round(pane.scrollLeft / step)));
        }}
        role="region"
        aria-label="晉級路徑"
        tabIndex={0}
      >
        <div
          className={'knockout-grid' + (single ? ' single' : '')}
          style={
            {
              '--columns': ko.rounds.length,
              '--rows': ko.rounds[0].matches.length,
            } as CSSProperties
          }
        >
          {ko.rounds.map((r, i) => {
            const card = (m: Match) => (
              <BracketCard
                event={event}
                match={m}
                seeds={seeds}
                onSelect={() => setDetail(m.id)}
                round={r}
                extra={r.overtime.filter((o) => o.matchId === m.id).length}
              />
            );
            const bronze = r.matches.find((m) => m.place === 3);
            return (
              <section
                key={r.size}
                className="knockout-stage"
                data-visible={i === visibleRound || undefined}
                style={{ '--span': 2 ** i } as CSSProperties}
              >
                <h4>
                  <span>{roundTitle(r)}</span>
                  <small>
                    {r.segments.length > 1
                      ? r.segments.join(' + ') + ' 牌'
                      : roundBoards(r) + ' 牌'}
                  </small>
                </h4>
                {r.matches
                  .filter((m) => m.place !== 3)
                  .map((m) => (
                    <div key={m.id} className={'tree-node' + (bronze ? ' with-third' : '')}>
                      {card(m)}
                      {bronze && card(bronze)}
                    </div>
                  ))}
              </section>
            );
          })}
        </div>
      </div>
      {selected && selectedRound && (
        <Modal
          title={matchTitle(selectedRound, selected) + ' · 比數明細'}
          onClose={() => setDetail('')}
        >
          <KnockoutMatchSummary event={event} matchId={selected.id} />
        </Modal>
      )}
    </section>
  );
}
