/** Display-only formatting; never round values used by scoring calculations. */
export type ScoreUnit = '%' | 'IMP' | 'MP' | 'VP' | '';
export type ScoreFormat = {
  decimals?: number;
  signed?: boolean;
  unit?: ScoreUnit;
  showUnit?: boolean;
};

// Apply only to the final number shown in the UI, never to inputs or export data.
export function displayNumber(value: number | string) {
  return String(value).replace(/^-(?=\d)/, '−');
}

export function signed(value: number) {
  return value > 0 ? `+${value}` : displayNumber(value);
}

export function resultPlaceholder(hasResult?: boolean) {
  return hasResult ? '未公開' : '待收分';
}

// Knockout validation can return a signed numeric limit.
export function displayScoreError(message: string) {
  return message.replace(
    /^(Too small: expected number to be >=)(-\d+)$/,
    (_, prefix, min) => prefix + displayNumber(min),
  );
}

export function scoreParts(
  value: number | null | undefined,
  { decimals = 2, signed = false, unit = '', showUnit = true }: ScoreFormat = {},
) {
  if (value == null || !Number.isFinite(value)) return { number: '—', unit: '' };
  const rounded = Number(value.toFixed(decimals));
  return {
    number:
      (signed && rounded >= 0 ? '+' : '') +
      displayNumber((Object.is(rounded, -0) ? 0 : rounded).toFixed(decimals)),
    unit: showUnit ? unit : '',
  };
}
export function formatScore(value: number | null | undefined, options: ScoreFormat = {}) {
  const parts = scoreParts(value, options);
  return parts.number + (parts.unit ? ' ' + parts.unit : '');
}
export function formatImp(
  value: number,
  decimals = Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2,
) {
  return formatScore(value, { decimals, signed: value > 0 });
}
export function pairScoreDecimals(value: number | null | undefined, method?: string) {
  return method === 'butler' && Number.isInteger(value) ? 0 : 2;
}
export function pairScoreFormat(value: number | null | undefined, top: number, method = 'mp') {
  return {
    value: method === 'mp' ? (value != null && top > 0 ? (value / top) * 100 : null) : value,
    decimals: pairScoreDecimals(value, method),
    signed: method !== 'mp',
    unit: (method === 'mp' ? '%' : '') as ScoreUnit,
  };
}
