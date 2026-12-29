import { useState } from 'react';

type Props = {
  label: string;
  name: string;
  defaultValue: number;
  min: number;
  max: number;
  step: 1 | 0.1 | 0.01;
  readOnly?: boolean;
};

export function SignedNumberField({ label, name, defaultValue, min, max, step, readOnly }: Props) {
  const [draft, setDraft] = useState<string>();
  const raw = draft ?? String(defaultValue);

  function update(input: HTMLInputElement) {
    const value = input.value.replaceAll('−', '-');
    const display = value.replaceAll('-', '−');
    if (input.value !== display) {
      // Both signs occupy one UTF-16 code unit. Keep even a backwards selection.
      const { selectionStart, selectionEnd, selectionDirection } = input;
      input.value = display;
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? 'none');
    }

    // Let the browser check the original number constraints, with errors on the visible field.
    const number = document.createElement('input');
    number.type = 'number';
    number.min = String(min);
    number.max = String(max);
    number.step = String(step);
    number.required = true;
    number.value = value;
    input.setCustomValidity(number.validationMessage.replaceAll('-', '−'));
    setDraft(value);
  }

  return (
    <label className="field signed-number">
      {label}
      <input
        inputMode={step === 1 ? 'numeric' : 'decimal'}
        required
        readOnly={readOnly}
        value={raw.replaceAll('-', '−')}
        onChange={(e) => update(e.currentTarget)}
      />
      <input type="hidden" name={name} value={raw} />
    </label>
  );
}
