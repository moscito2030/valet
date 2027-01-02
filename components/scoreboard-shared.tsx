'use client';
import { adjustedLabel } from '@/lib/adjusted-score';
import { seatNames, sideNames } from '@/lib/board-labels';
import { formatCardText } from '@/lib/card-text';
import { stageVenue } from '@/lib/competitions';
import { normalizeLead } from '@/lib/lead-mismatches';
import { displayScoreError, formatScore, pairScoreFormat, resultPlaceholder, signed } from '@/lib/score-format';
import { SuitSymbol } from './suit-symbol';
import type { Audit, Board, BridgeEvent, Kind, PublicEvent, Result, ResultInput } from '@/lib/model';
export { seatNames, vulNames } from '@/lib/board-labels';
export { signed };
export type EventSummary = {
  id: string;
  name: string;
  updatedAt?: string;
  competitionRevision?: number;
  kind: Kind;
  pairMethod?: 'mp' | 'crossimp' | 'butler';
  date: string;
  venue: string;
  status: string;
  demo: boolean;
  participants: number;
  rounds: number;
  boards: number;
  received: number;
  expected: number;
};
export type Tab = 'standings' | 'rounds' | 'boards' | 'players' | 'spies' | 'admin';

// The two revisions are independent in both directions. PATCH may have read
// the competition before a rename, and public standings can lag private scores.
export function latestSnapshot<T extends Pick<PublicEvent, 'id' | 'revision' | 'competition' | 'venue' | 'venueOverride'>>(
  current: T | null, incoming: T,
): T {
  if (!current || current.id !== incoming.id) return incoming;
  const stage = incoming.revision < current.revision ? current : incoming;
  const other = stage === current ? incoming : current;
  const { competition } = other;
  if (!competition || competition.revision <= (stage.competition?.revision ?? 0)) return stage;
  if (stage.revision === other.revision) return other;
  return { ...stage, competition, venue: stageVenue(competition.venue, stage.venueOverride) };
}
export type AdminEvent = Omit<PublicEvent, 'boards' | 'penalties'> & Pick<BridgeEvent, 'penalties' | 'publicTiming' | 'clearedScoreRounds'> & {
  club?: BridgeEvent['club'] & { hasOpenRegistration?: boolean };
  boards: (Omit<Board, 'deal'> & { deal?: Board['deal'] })[];
  stageRevision?: number;
  audit?: Audit[];
  canDirect?: boolean;
};
export const methodNames = { mp: 'MP', crossimp: 'CrossIMP', butler: 'ButlerIMP' };
export function pairValue(value: number | null | undefined, top: number, method = 'mp') {
  const { value: score, ...options } = pairScoreFormat(value, top, method);
  return formatScore(score, options);
}
export const suitSymbols: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣', NT: 'NT' };
export function pairTone(value: number | null | undefined, top: number, method: string) {
  if (value == null || (method === 'mp' && top <= 0)) return 'score-neutral';
  const score = method === 'mp' ? (value / top) * 100 : value;
  return score < (method === 'mp' ? 40 : -2)
    ? 'score-low'
    : score > (method === 'mp' ? 60 : 2)
      ? 'score-high'
      : 'score-neutral';
}
export function hasDeal(b: PublicEvent['boards'][number]): b is Board {
  return 'deal' in b;
}
export function number(n: number | null, places = 2) {
  return formatScore(n, { decimals: places });
}
export function displayContract(r: Pick<ResultInput, 'level' | 'strain' | 'doubled'>) {
  return r.level === 0
    ? 'Pass'
    : `${r.level}${suitSymbols[r.strain]}${r.doubled === 2 ? 'x' : r.doubled === 4 ? 'xx' : ''}`;
}
export function resultText(r: Pick<ResultInput, 'level' | 'tricks'>) {
  const delta = r.tricks - r.level - 6;
  return r.level === 0 ? '' : delta === 0 ? '=' : signed(delta);
}
export function contractRecord(r: Pick<ResultInput, 'level' | 'strain' | 'doubled' | 'declarer' | 'tricks'>) {
  return r.level ? `${displayContract(r)} ${r.declarer} ${resultText(r)}` : displayContract(r);
}
export async function responseError(response: Response) {
  // An empty or non-JSON gateway response must not hide the HTTP status.
  const body = await response.json().catch(() => null);
  const fallback = response.status === 404 ? '找不到賽事' : '連線失敗，請再試一次。';
  return Object.assign(new Error(displayScoreError(String(body?.error || fallback))), {
    status: response.status,
    code: body?.code,
    scoredConfirmation: body?.scoredConfirmation,
    boardNumberChange: body?.boardNumberChange,
    reviewPublicationGroups: body?.reviewPublicationGroups,
    reviewKnockout: body?.reviewKnockout,
  });
}
export async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
      ...options?.headers,
    },
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}
export function download(name: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function OpeningLead({ lead }: { lead?: string }) {
  const card = lead && normalizeLead(formatCardText(lead));
  if (!card) return null;
  return (
    <span data-suit={card[0]} className={card[0] === 'H' || card[0] === 'D' ? 'red' : undefined}>
      <SuitSymbol suit={card[0]} />{card[1]}
    </span>
  );
}
type ContractResult = Pick<Result, 'level' | 'strain' | 'doubled' | 'declarer' | 'tricks' | 'status' | 'adjusted'> & {
  split?: Result['split'] | boolean;
};
export function Contract({ result, hasResult, labels = sideNames }: {
  result?: Result | ContractResult;
  hasResult?: boolean;
  labels?: typeof sideNames;
}) {
  const adjustment = adjustedLabel(result, labels);
  if (adjustment) return <span className="adjusted-contract">{adjustment}</span>;
  if (result?.status === 'cancelled') return <span className="cancelled-contract">取消</span>;
  if (result?.level === 0) return <span className="contract">
    {displayContract(result)}{result.split && <small> · 判</small>}
  </span>;
  return result ? (
    <span data-suit={result.strain} className={`contract ${result.strain === 'H' || result.strain === 'D' ? 'red' : ''}`}>
      {displayContract(result).split(/([♠♥♦♣])/).map((part, index) => {
        const suit = ({ '♠': 'S', '♥': 'H', '♦': 'D', '♣': 'C' } as Record<string, string>)[part];
        return suit ? <SuitSymbol key={index} suit={suit} /> : part;
      })}{' '}
      <small>
        {seatNames[result.declarer]} {resultText(result)}
        {result.split && ' · 判'}
      </small>
    </span>
  ) : (
    <span className="muted">{resultPlaceholder(hasResult)}</span>
  );
}
