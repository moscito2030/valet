import { useId, useRef, useState } from 'react';
import { Diff as PlusMinus } from 'lucide-react';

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
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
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

  function toggleSign() {
    const input = field.current!;
    input.focus();
    const negative = input.value.startsWith('−');
    const { selectionStart, selectionEnd, selectionDirection } = input;
    const offset = negative ? -1 : 1;
    input.value = negative ? input.value.slice(1) : '−' + input.value;
    input.setSelectionRange(
      Math.max(0, selectionStart! + offset),
      Math.max(0, selectionEnd! + offset),
      selectionDirection ?? 'none',
    );
    update(input);
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="signed-number">
        <input
          ref={field}
          id={id}
          inputMode={step === 1 ? 'numeric' : 'decimal'}
          required
          readOnly={readOnly}
          value={raw.replaceAll('-', '−')}
          onChange={(e) => update(e.currentTarget)}
        />
        <input type="hidden" name={name} value={raw} />
        {!readOnly && (
          <button
            className="icon-button"
            type="button"
            aria-label="切換正負號"
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleSign}
          >
            <PlusMinus size={18} />
          </button>
        )}
      </span>
    </div>
  );
}
