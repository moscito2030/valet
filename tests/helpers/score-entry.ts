import assert from 'node:assert/strict';
import { act } from 'react';

export function selectedLead(scope: ParentNode) {
  const lead = scope.querySelector('.contract-lead');
  if (!lead) return null;
  const suit = lead.querySelector('.lead-suits [aria-checked=true]')?.getAttribute('data-suit');
  const rank = lead.querySelector('.lead-ranks [aria-checked=true]')?.textContent;
  return (suit ?? '') + (rank ?? '');
}

export async function draftSpadeAce(scope: ParentNode) {
  for (const label of ['1 階', '無將', '北', '首引黑桃', '首引 A']) {
    const button = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(button && !button.disabled, label);
    await act(async () => button.click());
  }
  assert.equal(selectedLead(scope), 'SA');
}

export function correctionSave(scope: ParentNode) {
  return scope.querySelector<HTMLButtonElement>('.score-actions button[type="submit"]');
}
