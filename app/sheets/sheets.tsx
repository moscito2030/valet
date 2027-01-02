'use client';

import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { RoundPicker } from '@/components/round-picker';
import { parseSheetRounds, sheetPages, type SheetSchedule } from '@/lib/sheets';
import { ScoreSheet } from './score-sheet';

export function Sheets({ event, round }: { event?: string; round?: string }) {
  const [schedule, setSchedule] = useState<SheetSchedule>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!event) return;
    const controller = new AbortController();
    fetch('/api/sheets/' + encodeURIComponent(event), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.status === 404 ? '找不到賽段' : '無法載入賽程');
        const data: SheetSchedule = await response.json();
        if (!data.rounds.length) throw new Error('尚未排賽程');
        setSchedule(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [event]);

  return (
    <main className="sheets">
      <header>
        <h1>計分紙</h1>
        {event && (
          <a className="button subtle" href="/sheets">
            手動輸入
          </a>
        )}
      </header>
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {(!event || schedule) && <SheetForm schedule={schedule} round={round} />}
    </main>
  );
}

async function loadFonts(withName: boolean) {
  const fonts = [
    '400 12px "Sheet DM"',
    '400 12px "Sheet Number"',
    '500 12px "Sheet Mono"',
    '400 12px "Sheet TC"',
    '500 12px "Sheet TC"',
    '700 12px "Sheet TC"',
  ];
  if (withName) fonts.push('500 12px "Sheet Name"');
  const loaded = await Promise.all(fonts.map((font) => document.fonts.load(font)));
  return loaded.every((faces) => faces.length > 0);
}

const modes = ['單圈', '範圍', '全部'] as const;

function SheetForm({ schedule, round }: { schedule?: SheetSchedule; round?: string }) {
  const rounds = schedule?.rounds ?? [];
  const [input, setInput] = useState('');
  const [copies, setCopies] = useState('1');
  const [mode, setMode] = useState<(typeof modes)[number]>('單圈');
  const [first, setFirst] = useState(
    () => rounds.findIndex((r) => r.round === Number(round ?? schedule?.currentRound)) + 1 || 1,
  );
  const [last, setLast] = useState(rounds.length);
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    loadFonts(!!schedule).then(setReady, () => setReady(false));
  }, [schedule]);

  const labels = rounds.map((r) => r.label ?? String(r.round));
  const unit = schedule?.format === 'knockout' ? '節' : '圈';
  const manual = parseSheetRounds(input);
  const selected = !schedule
    ? manual.rounds
    : mode === '全部'
      ? rounds
      : rounds.slice(first - 1, mode === '單圈' ? first : last);
  const validCopies = Number.isInteger(Number(copies)) && Number(copies) > 0;
  const pages = validCopies ? sheetPages(selected, Number(copies)) : [];
  const error =
    ready === false
      ? '字型載入失敗，請重新載入'
      : (manual.error ?? (!validCopies ? '份數須為正整數' : ''));

  return (
    <>
      <div className="sheet-controls">
        {schedule ? (
          <>
            <div className="sheet-modes">
              {modes.map((m) => (
                <button
                  key={m}
                  className={m === mode ? 'button primary' : 'button subtle'}
                  aria-pressed={m === mode}
                  onClick={() => setMode(m)}
                >
                  {m}
                </button>
              ))}
            </div>
            {mode !== '全部' && (
              <div className="sheet-pickers">
                <RoundPicker
                  labels={labels}
                  round={first}
                  unit={unit}
                  onSelect={(n) => {
                    setFirst(n);
                    if (last < n) setLast(n);
                  }}
                />
                {mode === '範圍' && (
                  <>
                    <span>至</span>
                    <RoundPicker
                      labels={labels}
                      round={last}
                      unit={unit}
                      onSelect={(n) => {
                        setLast(n);
                        if (first > n) setFirst(n);
                      }}
                    />
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <label className="field">
            牌號
            <textarea
              rows={2}
              placeholder={'1-6\n7-12'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
        )}
        <div className="sheet-actions">
          <label className="field">
            份數
            <input
              type="number"
              min="1"
              inputMode="numeric"
              value={copies}
              onChange={(e) => setCopies(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="button primary"
            disabled={!ready || !pages.length}
            onClick={() => window.print()}
          >
            <Printer size={16} />
            列印（共 {pages.length} 張）
          </button>
        </div>
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
      </div>
      {ready && (
        <div className="sheet-pages">
          {pages.map((page, i) => (
            <ScoreSheet
              key={i}
              {...page}
              name={schedule?.competitionName}
              round={schedule && round ? page.round : undefined}
            />
          ))}
        </div>
      )}
    </>
  );
}
