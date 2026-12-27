import { normalizeLead } from './lead-mismatches';

export function formatCardText(value: string): string {
  const text = value.normalize('NFKC').trim();
  if (text === '10') return 'T';
  return text.includes('10') ? normalizeLead(text) ?? value : value;
}
