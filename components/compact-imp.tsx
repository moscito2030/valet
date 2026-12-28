import { displayNumber } from '@/lib/score-format';

export function CompactImp({ text }: { text: string }) {
  const label = displayNumber(text);
  const [whole, fraction] = label.split('.');
  return (
    <span className="compact-imp" aria-label={label}>
      <span aria-hidden="true">
        {whole}
        {fraction !== undefined && (
          <>
            <span className="compact-imp-separator">.</span>
            <span className="compact-imp-fraction">{fraction}</span>
          </>
        )}
      </span>
    </span>
  );
}
