'use client';

import { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { api } from '@/components/scoreboard-shared';
import { publicCatalog, type Competition } from '@/lib/competitions';
import { parseSheetRounds, sheetPages, supportsSheets, type SheetSchedule } from '@/lib/sheets';
import { ScoreSheet } from './score-sheet';

const modes = ['單圈', '範圍', '全部'] as const;

export function Sheets({ event = '', round }: { event?: string; round?: string }) {
  const [competitions, setCompetitions] = useState<Competition[]>();
  const [choice, setChoice] = useState<{ event: string; round?: number }>();
  const [schedule, setSchedule] = useState<SheetSchedule>();
  const [error, setError] = useState('');
  const [mode, setMode] = useState<(typeof modes)[number]>('單圈');
  const [last, setLast] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<{ competitions: Competition[] }>('/api/competitions', {
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(({ competitions }) => {
        setCompetitions(
          publicCatalog(competitions)
            .map((c) => ({ ...c, stages: c.stages.filter((s) => s.rounds && supportsSheets(s)) }))
            .filter((c) => c.stages.length),
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('無法載入比賽');
      });
    return () => controller.abort();
  }, []);

  const stageId = choice?.event ?? event;
  const competition = competitions?.find((c) => c.stages.some((s) => s.id === stageId));
  const stage = competition?.stages.find((s) => s.id === stageId);

  useEffect(() => {
    if (!stage) return;
    const controller = new AbortController();
    fetch('/api/sheets/' + encodeURIComponent(stage.id), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.status === 404 ? '找不到賽段' : '無法載入賽程');
        const data: SheetSchedule = await response.json();
        controller.signal.throwIfAborted();
        if (!data.rounds.length) throw new Error('尚未排賽程');
        setSchedule(data);
        setLast(data.rounds.length - 1);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [stage]);

  const rounds = schedule?.rounds ?? [];
  const requested = (choice ? choice.round : round) ?? schedule?.currentRound;
  const first = Math.max(
    0,
    rounds.findIndex((r) => r.round === Number(requested)),
  );
  const current = rounds[first]?.round;

  useEffect(() => {
    if (!choice) return;
    const url = new URL(window.location.href);
    if (stageId) url.searchParams.set('event', stageId);
    else url.searchParams.delete('event');
    if (current) url.searchParams.set('round', String(current));
    else url.searchParams.delete('round');
    window.history.replaceState(null, '', url);
  }, [choice, stageId, current]);

  function chooseStage(id: string) {
    setSchedule(undefined);
    setError('');
    setMode('單圈');
    setChoice({ event: id });
  }

  function chooseRound(index: number) {
    setChoice({ event: stageId, round: rounds[index].round });
    if (last < index) setLast(index);
  }

  const labels = rounds.map((r) => r.label ?? `第 ${r.round} 圈`);
  const roundOptions = rounds.map((r, i) => (
    <option key={r.round} value={r.round}>
      {labels[i]}
    </option>
  ));
  const selected =
    mode === '全部' ? rounds : rounds.slice(first, (mode === '單圈' ? first : last) + 1);
  const message = error || (competitions && stageId && !stage ? '找不到賽段' : '');

  return (
    <main className="sheets">
      <h1>計分紙</h1>
      <div className="sheet-controls no-print">
        <div className={mode === '範圍' ? 'sheet-pickers range' : 'sheet-pickers'}>
          <label className="participant-picker">
            比賽
            <select
              className="participant-picker-trigger"
              title={competition?.name}
              value={stageId ? (competition?.id ?? 'pending') : ''}
              onChange={(e) =>
                chooseStage(competitions?.find((c) => c.id === e.target.value)?.stages[0].id ?? '')
              }
            >
              {stageId && !competition && (
                <option value="pending" disabled>
                  —
                </option>
              )}
              <option value="">手動輸入</option>
              {competitions?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="participant-picker">
            賽段
            <select
              className="participant-picker-trigger"
              title={stage?.name}
              value={stage?.id ?? ''}
              disabled={!competition}
              onChange={(e) => chooseStage(e.target.value)}
            >
              {competition?.stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="participant-picker">
            圈次
            <select
              className="participant-picker-trigger"
              title={labels[first]}
              value={current ?? ''}
              disabled={!schedule || mode === '全部'}
              onChange={(e) => chooseRound(e.target.selectedIndex)}
            >
              {roundOptions}
            </select>
          </label>
          {mode === '範圍' && (
            <label className="participant-picker">
              至
              <select
                className="participant-picker-trigger"
                title={labels[last]}
                value={rounds[last].round}
                onChange={(e) => {
                  const index = e.target.selectedIndex;
                  setLast(index);
                  if (first > index) chooseRound(index);
                }}
              >
                {roundOptions}
              </select>
            </label>
          )}
        </div>
        {message && (
          <p role="alert" className="error-text">
            {message}
          </p>
        )}
        {schedule && (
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
        )}
      </div>
      {(!stageId || schedule) && (
        <SheetForm schedule={schedule} rounds={selected} printRound={!!choice || !!round} />
      )}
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

function SheetForm({
  schedule,
  rounds,
  printRound,
}: {
  schedule?: SheetSchedule;
  rounds: SheetSchedule['rounds'];
  printRound: boolean;
}) {
  const [input, setInput] = useState('');
  const [copies, setCopies] = useState('1');
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    loadFonts(!!schedule).then(setReady, () => setReady(false));
  }, [schedule]);

  const manual = parseSheetRounds(input);
  const selected = schedule ? rounds : manual.rounds;
  const validCopies = Number.isInteger(Number(copies)) && Number(copies) > 0;
  const pages = validCopies ? sheetPages(selected, Number(copies)) : [];
  const error =
    ready === false
      ? '字型載入失敗，請重新載入'
      : (manual.error ?? (!validCopies ? '份數須為正整數' : ''));

  return (
    <>
      <div className="sheet-controls">
        {!schedule && (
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
              round={schedule && printRound ? page.round : undefined}
            />
          ))}
        </div>
      )}
    </>
  );
}
