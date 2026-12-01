import { resultKey, seats, type Board, type BridgeEvent } from './model';
import { isPlayed } from './result-status';

const suitLetters: Record<string, string> = {
  '♠': 'S', '♤': 'S', '♥': 'H', '♡': 'H', '♦': 'D', '♢': 'D', '♣': 'C', '♧': 'C',
};
const tableOrder = new Intl.Collator('zh-TW', { numeric: true });

function normalizeLead(lead?: string) {
  const card = lead?.trim().toUpperCase()
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/^[♠♤♥♡♦♢♣♧]/, (suit) => suitLetters[suit])
    .replace(/10$/, 'T');
  return card && /^[SHDC][AKQJT2-9]$/.test(card) ? card : undefined;
}

export function hasLeadComparisonDeal(deal?: Board['deal']): deal is Board['deal'] {
  return !!deal && seats.every((seat) => deal[seat]?.length === 13);
}

type LeadComparison = Pick<BridgeEvent, 'assignments' | 'results'> & {
  boards: { number: number; deal?: Board['deal'] }[];
};

export function openingLeadMismatches({ assignments, results, boards }: LeadComparison) {
  const deals = new Map<number, Board['deal']>();
  for (const { number, deal } of boards) {
    if (hasLeadComparisonDeal(deal)) deals.set(number, deal);
  }

  const mismatches = [];
  for (const assignment of assignments) {
    for (const board of assignment.boards) {
      const deal = deals.get(board);
      const result = results[resultKey(assignment.id, board)];
      if (!deal || !isPlayed(result) || result.level <= 0) continue;
      const lead = normalizeLead(result.lead);
      if (!lead) continue;

      const leader = seats[(seats.indexOf(result.declarer) + 1) % seats.length];
      if (!deal[leader].includes(lead)) mismatches.push({ assignment, result, lead, leader });
    }
  }
  return mismatches.sort((a, b) =>
    a.assignment.round - b.assignment.round ||
    tableOrder.compare(String(a.assignment.table), String(b.assignment.table)) ||
    a.result.board - b.result.board,
  );
}
