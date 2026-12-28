import { PenLine } from 'lucide-react';
import { seatNames } from '@/lib/board-labels';
import { formatCardText } from '@/lib/card-text';
import { formatDelta } from '@/lib/contract-choice';
import { normalizeLead } from '@/lib/lead-mismatches';
import type { ResultInput } from '@/lib/model';

const suitText = { C: '♣\uFE0E', D: '♦\uFE0E', H: '♥\uFE0E', S: '♠\uFE0E', NT: 'NT' };
function describeLead(r: ResultInput) {
  if (!r.level || !r.lead) return '';
  const lead = formatCardText(r.lead);
  const card = normalizeLead(lead);
  return card ? suitText[card[0] as keyof typeof suitText] + card[1] : lead;
}
function contractName(r: ResultInput) {
  const doubled = r.doubled === 2 ? 'x' : r.doubled === 4 ? 'xx' : '';
  return `${r.level}${suitText[r.strain]}${doubled}`;
}
export function contractWithoutLead(r: ResultInput) {
  return r.level === 0 ? 'Pass' : `${contractName(r)} ${r.declarer} · ${r.tricks} 墩`;
}
export function describeContract(r: ResultInput) {
  const lead = describeLead(r);
  return contractWithoutLead(r) + (lead ? ` · 首引 ${lead}` : '');
}
export function TeamLead({ result }: { result: ResultInput }) {
  const lead = describeLead(result);
  return lead ? <small role="img" aria-label={`首引 ${lead}`}> <span className="club-lead-separator">/</span> {lead}</small> : null;
}

export function ScorePencil({ canScore }: { canScore: boolean }) {
  return canScore ? <PenLine size={16} strokeWidth={1.75} aria-hidden="true" /> : <span aria-hidden="true" />;
}

export function saveScoreLabel(result?: ResultInput | null) {
  if (!result) return '儲存這副成績';
  if (!result.level) return '儲存 Pass';
  const delta = formatDelta(result.tricks - result.level - 6);
  return `儲存 ${contractName(result)} ${seatNames[result.declarer]} ${delta}`;
}
