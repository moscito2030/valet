import { seats, type Board } from './model';

export type NumberedDeal = Pick<Board, 'number'> & Partial<Pick<Board, 'deal'>>;

// PBN can start at any seat. Neither the order of cards within a hand nor
// the box metadata changes who holds the cards.
export function dealKey(deal: Board['deal']) {
  if (!seats.every(seat => deal[seat]?.length === 13)) return undefined;
  return seats.map(seat => [...deal[seat]].sort().join('')).join('/');
}

export function duplicateDeals(boards: NumberedDeal[]) {
  const byDeal = new Map<string, number[]>();
  for (const { number, deal } of boards) {
    const key = deal && dealKey(deal);
    if (!key) continue;
    if (!byDeal.has(key)) byDeal.set(key, []);
    byDeal.get(key)!.push(number);
  }
  return [...byDeal.values()].filter(numbers => numbers.length > 1)
    .map(numbers => numbers.sort((a, b) => a - b));
}
