'use client';
import type { PublicEvent } from '@/lib/model';
import { exportKnockoutCsv, knockoutPrintHtml } from '@/lib/knockout-report';
import { sourceTeam, matchName } from '@/lib/knockout';
import { KnockoutMatchSummary } from './knockout-match-summary';

export function KnockoutView({ event }: { event: PublicEvent }) {
  const ko = event.knockout;
  if (!ko) return null;
  const name = (id?: string | null) =>
    event.participants.find((p) => p.id === id)?.name ?? (id === null ? '輪空' : '待定');
  return (
    <section className="panel">
      <h2>淘汰賽對戰表</h2>
      <div className="button-row">
        <button
          className="button subtle"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([exportKnockoutCsv(event)], { type: 'text/csv;charset=utf-8' }),
            );
            const a = document.createElement('a');
            a.href = url;
            a.download = `${event.id}-knockout.csv`;
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          匯出淘汰賽成績 CSV
        </button>
        <button
          className="button subtle"
          onClick={() => {
            const page = window.open('', '_blank');
            if (!page) return;
            page.opener = null;
            page.document.write(knockoutPrintHtml(event));
            page.document.close();
            page.focus();
            page.print();
          }}
        >
          列印淘汰賽成績
        </button>
      </div>
      <div className="knockout-grid">
        {ko.rounds.map((round, index) => (
          <section key={index} className="knockout-stage">
            <h3>第 {index + 1} 輪</h3>
            {round.matches.map((m) => (
              <article key={m.id} className="knockout-card">
                <h4>{matchName(round, m)}</h4>
                <p>
                  {name(sourceTeam(ko, m.a))} / {name(sourceTeam(ko, m.b))}
                </p>
                <KnockoutMatchSummary event={event} matchId={m.id} />
              </article>
            ))}
          </section>
        ))}
      </div>
    </section>
  );
}
