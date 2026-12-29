export type DateRange = { date: string; endDate?: string | null };

const taipei = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function taipeiDateTime(at = new Date()) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    taipei.formatToParts(at).map(({ type, value }) => [type, value]),
  );
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

export function formatDateField(date: string) {
  return date.replaceAll('-', '/');
}

export function dateRangeLabel(range: DateRange): string {
  return range.endDate && range.endDate !== range.date
    ? `${range.date} ～ ${range.endDate}`
    : range.date;
}

export function includesDate(range: DateRange, date: string): boolean {
  return range.date <= date && date <= (range.endDate || range.date);
}

// Enumerate months, not every day, for the calendar's month selector.
export function dateRangeMonths(ranges: DateRange[]): string[] {
  const months = new Set<string>();
  for (const range of ranges) {
    const [year, month] = range.date.split('-').map(Number);
    const [endYear, endMonth] = (range.endDate || range.date).split('-').map(Number);
    for (let i = year * 12 + month - 1; i <= endYear * 12 + endMonth - 1; i++)
      months.add(`${String(Math.floor(i / 12)).padStart(4, '0')}-${String(i % 12 + 1).padStart(2, '0')}`);
  }
  return [...months].sort();
}
