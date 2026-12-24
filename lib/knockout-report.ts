import type { PublicEvent } from './model';
import { knockoutScore, matchName, segments, sourceTeam } from './knockout';
import { csvCell } from './csv-cell';

type ReportEvent = Pick<
  PublicEvent,
  'name' | 'stageName' | 'participants' | 'knockout' | 'projection' | 'boards'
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
      'IMP A',
      'IMP B',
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
  const numbers = new Map(event.boards.map((b) => [b.number, b.displayNumber]));
  const name = (id?: string | null) => event.participants.find((p) => p.id === id)?.name ?? '';
  for (const [index, round] of ko.rounds.entries())
    for (const match of round.matches) {
      const base = [
        event.stageName ?? event.name,
        index + 1,
        match.id,
        matchName(round, match),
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
          score?.completed ? score.marginA : '',
          score?.completed ? score.marginB : '',
          ...Array(9).fill(''),
        ]);
      }
      const score = knockoutScore(match, event.projection);
      const { decision, carryover, adjustment, place } = match;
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
        decision?.loser && place ? place + 1 : '',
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
  const [header, ...rows] = knockoutReportRows(event);
  return `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>${escape(event.stageName ?? event.name)} 淘汰賽成績</title><style>@page{size:A3 landscape;margin:10mm}body{font:12px system-ui}table{border-collapse:collapse;width:100%}th,td{border:1px solid #aaa;padding:5px;text-align:left}thead{display:table-header-group}tr{break-inside:avoid}</style><h1>${escape(event.stageName ?? event.name)} 淘汰賽成績</h1><p>未打牌局不補造結果；未確認名次保留空白。</p><table><thead><tr>${header.map((c) => `<th>${escape(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escape(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></html>`;
}
