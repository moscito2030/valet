import { collectionScoreText } from '@/lib/collection-score';
import {
  applyHcp,
  applyMiniContract,
  asResult,
  miniFieldsValue,
  parsedResult,
  storedContract,
  type ScoreFormState,
} from '@/lib/contract-choice';
import { normalizeLead } from '@/lib/lead-mismatches';
import type { ResultInput, Seat, Vulnerability } from '@/lib/model';
import { hcpProblem, type RecordedHcp } from '@/lib/recorded-hcp';
import { contractScore } from '@/lib/scoring';
import { saveScoreLabel } from './club-contract';
import { ContractEntry } from './contract-entry';
import { ChicagoHcpFields, HcpFields } from './hcp-fields';
import { MiniContractFields } from './mini-contract-fields';

// The contract can be scored while a suit or rank is still being selected.
// Never submit a partial lead, even when the form is submitted with Enter.
export function scoreEntry(form: ScoreFormState | null | undefined, chicago: boolean) {
  if (!form?.assignmentId) return { scored: null, savable: null };
  const fields = storedContract(form.choice, form);
  const completeLead = form.choice.level === 0 || !form.choice.lead || !!normalizeLead(form.choice.lead);
  const scored = fields ? asResult(completeLead ? fields : { ...fields, lead: '' }, form) : null;
  const savable = completeLead && (!chicago || !hcpProblem(form.hcp)) ? parsedResult(form) : null;
  return { scored, savable };
}

export function ScoreEntryFields({
  form, onChange, chicago, dealer, expectedHcp, disabled,
}: {
  form: ScoreFormState;
  onChange: (form: ScoreFormState) => void;
  chicago: boolean;
  dealer: Seat;
  expectedHcp?: RecordedHcp;
  disabled?: boolean;
}) {
  const mini = form.miniBridge && miniFieldsValue(form);
  return (
    <>
      {mini && (
        <div className="form-grid">
          <HcpFields value={mini} onChange={value => onChange(applyHcp(form, value))}
            dealer={dealer} expected={expectedHcp} />
          <MiniContractFields value={mini} onChange={value => onChange(applyMiniContract(form, value))} />
        </div>
      )}
      {chicago && <ChicagoHcpFields value={form.hcp} onChange={hcp => onChange({ ...form, hcp })} />}
      <ContractEntry
        value={form.choice}
        onChange={choice => onChange({ ...form, choice })}
        disabled={disabled}
        showLead
        showLevel={!mini}
        showStrain={!mini}
        showDoubled={!mini}
      />
    </>
  );
}

export function ScoreSaveButton({
  result, vulnerability, side = 'NS', disabled, saving, actionLabel, onClick,
}: {
  result: ResultInput | null;
  vulnerability: Vulnerability;
  side?: 'NS' | 'EW';
  disabled: boolean;
  saving?: boolean;
  actionLabel?: string;
  onClick?: () => void;
}) {
  const score = result?.level
    ? collectionScoreText({ nsScore: contractScore(result, vulnerability) }, side)
    : null;
  return (
    <button type={onClick ? 'button' : 'submit'} className="button primary" disabled={disabled}
      aria-live="polite" onClick={onClick}>
      {saving ? '儲存中…' : (actionLabel ?? saveScoreLabel(result)) + (score === null ? '' : ' · ' + score)}
    </button>
  );
}
