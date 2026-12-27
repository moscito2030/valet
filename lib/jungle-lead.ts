import { normalizeLead } from './lead-mismatches';
import type { ResultInput } from './model';

export function validJungleLead({ level, lead }: ResultInput) {
  return level === 0 ? !lead : !!normalizeLead(lead);
}
