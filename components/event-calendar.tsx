'use client';

import { useId, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { dateRangeMonths, includesDate, type DateRange } from '@/lib/date-range';

function taipeiToday() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts();
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}`;
}

export function StageDateFields({ date, endDate, describedBy }: {
  date?: string;
  endDate?: string | null;
  describedBy: string;
}) {
  const [start, setStart] = useState(() => date || taipeiToday());
  const [end, setEnd] = useState(endDate ?? '');
  return <>
    <div className="field">
      <span>開始日期</span>
      <input name="date" type="hidden" value={start} />
      <EventCalendar label="開始日期" value={start} onChange={setStart} max={end || undefined} />
    </div>
    <div className="field">
      <span>結束日期（選填）</span>
      <input name="endDate" type="hidden" value={end} />
      <EventCalendar label="結束日期（選填）" value={end} onChange={setEnd} min={start}
        describedBy={describedBy} clearable />
    </div>
  </>;
}

export function EventCalendar({ dateRanges, value, onChange, label, min, max, describedBy, clearable }: {
  dateRanges?: DateRange[][];
  value: string;
  onChange: (date: string) => void;
  label?: string;
  min?: string;
  max?: string;
  describedBy?: string;
  clearable?: boolean;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const calendarId = useId();
  const months = dateRanges ? dateRangeMonths(dateRanges.flat()) : [];
  const initialMonth = (value || min || months.at(-1) || '').slice(0, 7);
  const [month, setMonth] = useState('');
  const shown = dateRanges
    ? months.includes(month) ? month : months.at(-1)
    : month || initialMonth;
  const first = new Date(`${shown || '0000-01'}-01`);
  const year = first.getUTCFullYear();
  const monthNumber = first.getUTCMonth() + 1;
  const last = new Date(first);
  last.setUTCMonth(monthNumber, 0);
  const index = shown ? months.indexOf(shown) : -1;
  function shiftMonth(delta: number) {
    const next = new Date(first);
    next.setUTCMonth(next.getUTCMonth() + delta);
    setMonth(next.toISOString().slice(0, 7));
  }
  function select(date: string) {
    onChange(date);
    popup.current?.hidePopover();
  }
  const formatted = value.replaceAll('-', '/');
  const name = label ? `${label} ${formatted}`.trim() : '選擇賽事日期';
  return <>
    <button type="button" className={dateRanges ? 'hub-date-toggle' : 'calendar-date-field'}
      aria-label={name} aria-describedby={describedBy} popoverTarget={calendarId}
      onClick={() => setMonth(initialMonth)}>
      {!dateRanges && <span>{formatted}</span>}<CalendarDays size={20} />
    </button>
    <div ref={popup} id={calendarId} popover="auto" className="event-calendar" role="dialog" aria-label={label ?? '選擇賽事日期'}>
      <div className="calendar-heading"><strong>賽事日曆</strong><button type="button" aria-label="關閉日曆" popoverTarget={calendarId} popoverTargetAction="hide"><X size={18} /></button></div>
      {shown ? <>
        <div className="calendar-month">
          <button type="button" aria-label={dateRanges ? '上一個有賽事的月份' : '上一個月'}
            disabled={dateRanges ? index <= 0 : shown <= (min?.slice(0, 7) ?? '0000-01')}
            onClick={() => dateRanges ? setMonth(months[index - 1]) : shiftMonth(-1)}><ChevronLeft size={20} /></button>
          {dateRanges ? <select aria-label="選擇月份" value={shown} onChange={e => setMonth(e.target.value)}>{months.map(m => <option key={m} value={m}>{Number(m.slice(0, 4))} 年 {Number(m.slice(5))} 月</option>)}</select> : <strong>{year} 年 {monthNumber} 月</strong>}
          <button type="button" aria-label={dateRanges ? '下一個有賽事的月份' : '下一個月'}
            disabled={dateRanges ? index >= months.length - 1 : shown >= (max?.slice(0, 7) ?? '9999-12')}
            onClick={() => dateRanges ? setMonth(months[index + 1]) : shiftMonth(1)}><ChevronRight size={20} /></button>
        </div>
        <div className="calendar-week" aria-hidden="true">{'日一二三四五六'.split('').map(day => <span key={day}>{day}</span>)}</div>
        <div className="calendar-days">
          {Array.from({ length: first.getUTCDay() }, (_, i) => <span key={`blank-${i}`} />)}
          {Array.from({ length: last.getUTCDate() }, (_, i) => {
            const day = i + 1;
            const date = `${shown}-${String(day).padStart(2, '0')}`;
            const count = dateRanges?.filter(ranges => ranges.some(range => includesDate(range, date))).length ?? 0;
            const enabled = dateRanges ? count > 0 : (!min || min <= date) && (!max || date <= max);
            return <button type="button" key={date} disabled={!enabled} className={enabled ? 'has-events' : ''} aria-pressed={value === date} aria-label={`${year} 年 ${monthNumber} 月 ${day} 日${dateRanges ? `，${count ? `${count} 場賽事` : '無賽事'}` : ''}`} onClick={() => select(date)}><span>{day}</span>{count > 0 && <i aria-hidden="true" />}</button>;
          })}
        </div>
        {dateRanges && <p className="calendar-legend"><i />有賽事的日期可選取</p>}
      </> : <p>目前沒有可選的賽事日期。</p>}
      {value && (dateRanges || clearable) && <button type="button" className="button subtle calendar-clear" onClick={() => select('')}>{dateRanges ? '清除日期篩選' : '清除日期'}</button>}
    </div>
  </>;
}
