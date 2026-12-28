import { displayNumber, scoreParts, pairScoreFormat, type ScoreFormat } from '@/lib/score-format';
import { CompactImp } from './compact-imp';

// Keep the original precision and sign while aligning ordinary decimals in tables.
export function DecimalScore({ text }: { text: string | number }) {
  const [whole, fraction] = displayNumber(text).split('.');
  return (
    <span className="decimal-score" data-decimals={fraction?.length}>
      {whole}{fraction && <span>.{fraction}</span>}
    </span>
  );
}

export function ScoreValue({
  value,
  compact = true,
  ...options
}: ScoreFormat & { value: number | null | undefined; compact?: boolean }) {
  const parts = scoreParts(value, options);
  return (
    <span className="score-value" aria-label={parts.number + (parts.unit ? ' ' + parts.unit : '')}>
      <span aria-hidden="true">
        {compact ? <CompactImp text={parts.number} /> : <DecimalScore text={parts.number} />}
        {parts.unit && <span className="score-unit">{parts.unit}</span>}
      </span>
    </span>
  );
}
export function PairScoreValue({
  value,
  top,
  method = 'mp',
}: {
  value: number | null | undefined;
  top: number;
  method?: string;
}) {
  return <ScoreValue {...pairScoreFormat(value, top, method)} />;
}
