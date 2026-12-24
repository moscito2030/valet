import type { PublicEvent } from './model';
import { matchPlaces } from './knockout-status';
import { knockoutScore, segments, sourceTeam } from './knockout';
import { displayRange, knockoutSlots, matchTitle, teamName } from './knockout-display';
import { formatImp } from './score-format';
import { csvCell } from './csv-cell';

type ReportEvent = Pick<
  PublicEvent,
  'name' | 'teamMethod' | 'stageName' | 'participants' | 'knockout' | 'projection' | 'boards'
>;
export const knockoutDecisionLabel = (method?: string) =>
  ({
    score: '累積成績',
    director: '裁判決勝',
    forfeit: '本場棄權',
    withdrawal: '退賽',
    bye: '輪空',
    walkover: '免賽',
  })[method ?? ''] ?? '裁判確認';

export function knockoutReportRows(event: ReportEvent) {
  const rows: unknown[][] = [
    [
      '賽段',
      '輪',
      '對局ID',
      '對局',
      'A隊',
      'B隊',
      '紀錄',
      '收分圈',
      '牌號',
      '已比較',
      '副數',
      event.teamMethod === 'bam' ? 'BAM A' : 'IMP A',
      event.teamMethod === 'bam' ? 'BAM B' : 'IMP B',
      '帶分 A',
      '帶分 B',
      '調整 A',
      '調整 B',
      '勝隊',
      '敗隊',
      '決勝方式',
      '勝方名次',
      '敗方名次',
    ],
  ];
  const ko = event.knockout;
  if (!ko) return rows;
  const plan = segments(ko);
  const numbers = new Map(event.boards.map((b) => [b.number, b.displayNumber ?? b.number]));
  const name = (id?: string | null) => event.participants.find((p) => p.id === id)?.name ?? '';
  for (const [index, round] of ko.rounds.entries())
    for (const match of round.matches) {
      const base = [
        event.stageName ?? event.name,
        index + 1,
        match.id,
        matchTitle(round, match),
        name(sourceTeam(ko, match.a)),
        name(sourceTeam(ko, match.b)),
      ];
      for (const segment of plan.filter((s) => s.match === match)) {
        const score = event.projection.matches.find((m) => m.id === segment.id);
        rows.push([
          ...base,
          segment.overtime ? '加賽節' : '正規節',
          segment.slot,
          segment.boards.map((n) => numbers.get(n)).join(';'),
          score?.completed ?? 0,
          segment.boards.length,
          score?.completed ? score.bamA ?? score.marginA : '',
          score?.completed ? score.bamB ?? score.marginB : '',
          ...Array(9).fill(''),
        ]);
      }
      const score = knockoutScore(match, event.projection);
      const { decision, carryover, adjustment } = match;
      const [place, loserPlace] = matchPlaces(match);
      rows.push([
        ...base,
        '對局合計',
        '',
        '',
        '',
        '',
        score.hasScore ? score.a : '',
        score.hasScore ? score.b : '',
        carryover?.a ?? '',
        carryover?.b ?? '',
        adjustment?.a ?? '',
        adjustment?.b ?? '',
        name(decision?.winner),
        name(decision?.loser),
        decision ? knockoutDecisionLabel(decision.method) : '',
        decision?.winner && place ? place : '',
        decision?.loser && loserPlace ? loserPlace : '',
      ]);
    }
  return rows;
}

export function exportKnockoutCsv(event: ReportEvent) {
  return (
    '\uFEFF' +
    knockoutReportRows(event)
      .map((r) => r.map(csvCell).join(','))
      .join('\n')
  );
}

export function knockoutPrintHtml(event: ReportEvent) {
  const escape = (value: unknown) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]!,
    );
  const title = escape(event.stageName ?? event.name) + (event.teamMethod === 'bam' ? ' · 對戰成績 (BAM)' : ' · 對戰成績 (IMP)');
  const ko = event.knockout;
  const slots = ko ? knockoutSlots(ko) : [];
  const name = (id?: string | null) => escape(teamName(event, id));
  const teamHeader = (id?: string | null) => `<th title="${name(id)}">${name(id)}</th>`;
  const tables = ko?.rounds.flatMap((round, index) =>
    round.matches.map((match) => {
      const { decision, carryover, adjustment } = match;
      const [place, loserPlace] = matchPlaces(match);
      const total = knockoutScore(match, event.projection);
      const rows = slots.flatMap((slot) =>
        slot.items
          .filter((s) => s.match === match)
          .map((s) => {
            const score = event.projection.matches.find((m) => m.id === s.id);
            return `<tr><th>${s.overtime ? '加賽節 ' + slot.order : slot.part}</th>
        <td>${slot.slot}</td><td>${displayRange(event, s.boards)}</td>
        <td>${score?.completed ?? 0} / ${s.boards.length}</td>
        <td>${score?.completed ? formatImp(score.bamA ?? score.marginA) : '—'}</td>
        <td>${score?.completed ? formatImp(score.bamB ?? score.marginB) : '—'}</td></tr>`;
          }),
      );
      const sum = (label: string, value?: { a: number; b: number }, decimals?: number) =>
        value
          ? `<tr><th colspan="4">${label}</th>
        <td>${formatImp(value.a, decimals)}</td><td>${formatImp(value.b, decimals)}</td></tr>`
          : '';
      const outcome = decision
        ? [
            knockoutDecisionLabel(decision.method),
            decision.winner &&
              `勝方 <span title="${name(decision.winner)}">${name(decision.winner)}</span>` + (place ? `（第 ${place} 名）` : ''),
            decision.loser &&
              `敗方 <span title="${name(decision.loser)}">${name(decision.loser)}</span>` + (loserPlace ? `（第 ${loserPlace} 名）` : ''),
          ]
            .filter(Boolean)
            .join(' · ')
        : '';
      return `<section><h2>${escape(matchTitle(round, match))} <small>第 ${index + 1} 輪 · 第 ${match.table} 桌</small></h2>
      <table><thead><tr><th>分節</th><th>收分圈</th><th>牌號</th><th>已計/副數</th>
      ${teamHeader(sourceTeam(ko, match.a))}${teamHeader(sourceTeam(ko, match.b))}</tr></thead>
      <tbody>${rows.join('')}${sum('帶分', carryover, 1)}${sum('調整', adjustment)}</tbody>
      <tfoot>${sum(total.complete ? '合計' : '暫計', total.hasScore ? total : undefined)}</tfoot></table>
      ${outcome ? `<p>${outcome}</p>` : ''}</section>`;
    }),
  );
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title}</title>
    <style>
      @page { size: A3 landscape; margin: 10mm }
      body { background:var(--surface-bg); font: 14px/1.4 'DM Sans','Noto Sans TC',system-ui,sans-serif; color: var(--text-primary);
        font-variant-numeric: tabular-nums; overflow-wrap: anywhere; margin: 16px }
      main { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(min(100%,560px),1fr)); align-items:start }
      section { min-width:0; break-inside:avoid; border:1px solid var(--border-control); border-radius:8px }
      h1 { font-size:22px; border-bottom:2px solid var(--action-secondary); padding-bottom:8px }
      h2, p { padding:10px; margin:0 }
      h2 { font-size:16px }
      small { color:var(--text-muted); font-weight:400 }
      table { width:100%; border-collapse:collapse; table-layout:fixed }
      th, td { border-top:1px solid var(--border-default); padding:6px; text-align:right }
      th:first-child { text-align:left }
      thead th:first-child { width:5em }
      thead th:nth-child(2) { width:3em }
      thead th:nth-child(3), thead th:nth-child(4) { width:5em }
      thead, tfoot { background:var(--surface-table-heading); font-weight:600 }
      tfoot { color:var(--action-secondary) }
      tr { break-inside:avoid }
      @media screen {
        h1, h2, th, p span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
        p { display:flex; align-items:baseline; white-space:nowrap; gap:0.25em }
      }
      @media screen and (max-width:560px) { body { margin:8px; font-size:12px } th,td { padding:5px 2px } }
      @media print {
        body { margin:0; font-size:12px; color:CanvasText; background:Canvas }
        small, tfoot { color:inherit }
        thead, tfoot { background:Canvas }
        main { display:block; columns:2 }
        section { margin-bottom:12px }
      }
    </style></head><body><h1>${title}</h1><main>${tables?.join('') ?? ''}</main></body></html>`;
}
