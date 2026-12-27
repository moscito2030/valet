import { z } from 'zod';
import { DomainError } from './domain-error';

const points = '每家大牌點須為 0 到 40 的整數';
const seatPoints = z.number(points).int(points).min(0, points).max(40, points).optional();
const hcp = z.strictObject({ N: seatPoints, E: seatPoints, S: seatPoints, W: seatPoints });
export type RecordedHcp = z.infer<typeof hcp>;

export function hcpProblem(h: RecordedHcp = {}, required = true) {
  const values = [h.N, h.E, h.S, h.W].filter((v): v is number => v !== undefined);
  if (values.some(v => !Number.isInteger(v) || v < 0 || v > 40)) return points;
  const sum = values.reduce((a, b) => a + b, 0);
  if (values.length < 4 && !required && sum <= 40) return;
  if (sum !== 40 || values.length < 4) {
    const gap = sum < 40 ? `，還差 ${40 - sum} 點` : sum > 40 ? `，超出 ${sum - 40} 點` : '';
    return `請填齊四家大牌點，合計須為 40 點。目前 ${sum} 點${gap}。`;
  }
}

export function assertCompleteHcp(h?: RecordedHcp): asserts h is Record<keyof RecordedHcp, number> {
  const message = hcpProblem(h);
  if (message) throw new DomainError(message);
}

// The wire format is shared. Each stage enforces its own required seats and upper limit.
export const resultHcpSchema = hcp.superRefine((value, ctx) => {
  const message = hcpProblem(value, false);
  if (message) ctx.addIssue({ code: 'custom', message });
});
export const recordedHcpSchema = resultHcpSchema.refine(
  value => Object.values(value).every(v => (v ?? 0) <= 37), '每家大牌點最多 37 點',
);
export function hcpDeclarer(h: RecordedHcp, dealer: 'N'|'E'|'S'|'W') {
  if ([h.N,h.E,h.S,h.W].some(v => v === undefined)) return undefined;
  if (h.N! + h.S! === 20) return null;
  const side = h.N! + h.S! > 20 ? 'NS' : 'EW';
  const seats = ['N','E','S','W'] as const;
  const start = seats.indexOf(dealer);
  return [...seats.slice(start), ...seats.slice(0,start)].filter(s => side.includes(s)).sort((a,b) => h[b]! - h[a]!)[0];
}

export function dealHcp(deal?: Record<'N'|'E'|'S'|'W', string[]>): RecordedHcp | undefined {
  const seats = ['N','E','S','W'] as const;
  if (!deal || seats.some(s => deal[s]?.length !== 13) || new Set(seats.flatMap(s => deal[s])).size !== 52) return undefined;
  return Object.fromEntries(seats.map(s => [s, deal[s].reduce((sum, card) => sum + ({A:4,K:3,Q:2,J:1}[card.slice(1)] ?? 0), 0)]));
}
export function hcpMismatches(h: RecordedHcp, expected?: RecordedHcp) {
  return (['N','E','S','W'] as const).filter(s => h[s] !== undefined && expected?.[s] !== undefined && h[s] !== expected[s]);
}
