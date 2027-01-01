import { resultKey, seats, type Assignment, type Board, type BridgeEvent, type Result, type Seat } from './model';
import { isPlayed } from './result-status';

const suitLetters: Record<string, string> = {
  '♠': 'S', '♤': 'S', '♥': 'H', '♡': 'H', '♦': 'D', '♢': 'D', '♣': 'C', '♧': 'C',
};
const tableOrder = new Intl.Collator('zh-TW', { numeric: true });

export function normalizeLead(lead: string) {
  const card = lead.normalize('NFKC').toUpperCase()
    .replace(/[\uFE0E\uFE0F]/g, '')
    .replace(/[♠♤♥♡♦♢♣♧]/g, (suit) => suitLetters[suit])
    .replace('10', 'T')
    .trim()
    .replace(/^(\S)\s+(\S)$/, '$1$2');
  const suitFirst = card.replace(/^([AKQJT2-9])([SHDC])$/, '$2$1');
  return /^[SHDC][AKQJT2-9]$/.test(suitFirst) ? suitFirst : undefined;
}

export function hasLeadComparisonDeal(deal?: Board['deal']): deal is Board['deal'] {
  return !!deal && seats.every((seat) => {
    const hand = deal[seat];
    return Array.isArray(hand) && hand.length === 13;
  });
}

type LeadComparison = Pick<BridgeEvent, 'assignments' | 'results'> & {
  boards: { number: number; deal?: Board['deal'] }[];
};

type LeadComparisonIssue = { assignment: Assignment; result: Result; leader: Seat } & (
  | { kind: 'mismatch'; lead: string }
  | { kind: 'unparsed'; lead: string }
);

export function openingLeadMismatches({ assignments, results, boards }: LeadComparison): LeadComparisonIssue[] {
  const deals = new Map<number, Board['deal']>();
  for (const { number, deal } of boards) {
    if (hasLeadComparisonDeal(deal)) deals.set(number, deal);
  }

  const mismatches: LeadComparisonIssue[] = [];
  for (const assignment of assignments) {
    for (const board of assignment.boards) {
      const deal = deals.get(board);
      const result = results[resultKey(assignment.id, board)];
      if (!deal || !isPlayed(result) || result.level <= 0 || !result.lead?.trim()) continue;

      const leader = seats[(seats.indexOf(result.declarer) + 1) % seats.length];
      const lead = normalizeLead(result.lead);
      if (!lead) {
        mismatches.push({ kind: 'unparsed', assignment, result, lead: result.lead, leader });
      } else if (!deal[leader].includes(lead)) {
        mismatches.push({ kind: 'mismatch', assignment, result, lead, leader });
      }
    }
  }
  return mismatches.sort((a, b) =>
    a.assignment.round - b.assignment.round ||
    tableOrder.compare(String(a.assignment.table), String(b.assignment.table)) ||
    a.result.board - b.result.board,
  );
}

export function compactLeadMismatches(event: LeadComparison) {
  return openingLeadMismatches(event).map(({ assignment, result, kind, lead, leader }) => {
    const { board, level, strain, doubled, declarer, tricks, split } = result;
    return {
      assignmentId: assignment.id, kind, lead, leader,
      result: { board, level, strain, doubled, declarer, tricks, split: !!split },
    };
  });
}
