import { useState } from 'react';
import { previewPbnImport } from '@/lib/imports';
import { dealSetOptions, displayRange, matchTitle, roundTitle } from '@/lib/knockout-display';
import { matchOf } from '@/lib/knockout-status';
import { resultKey } from '@/lib/model';
import type { Match, Round } from '@/lib/knockout-schema';
import type { KnockoutProps } from '../knockout-panel';

export function KnockoutReplacement({
  event,
  busy,
  save,
  round,
  match,
}: KnockoutProps & { round: Round; match?: Match }) {
  const ko = event.knockout!;
  const [extra, setExtra] = useState(0);
  const [fileError, setFileError] = useState('');
  const [files, setFiles] = useState<Record<string, string>>({});
  const targets = round.matches.filter((m) => m.dealSet && (!match || match === m));
  const overtime = round.overtime.filter((t) => t.matchId === match?.id);
  const ids = extra ? [overtime[extra - 1].dealSet] : targets.map((m) => m.dealSet);
  const options = dealSetOptions(ko).filter((o) => ids.includes(o.id));
  const sets = options.map((o) => ({ dealSetId: o.id, pbn: files[o.id] ?? '' }));
  const numbers = new Map(event.boards.map((b) => [b.number, b.displayNumber]));
  const affected = new Set<string>();
  const warnings: string[] = [];
  let selection = '',
    error = '';
  try {
    for (const { dealSetId, pbn } of sets) {
      if (!pbn.trim()) continue;
      const preview = previewPbnImport(pbn, {
        kind: 'teams',
        gameMode: event.gameMode,
        maxBoardNumber: 0,
      });
      warnings.push(...preview.mismatches);
      const chosen = preview.boards.map((b) => b.number).sort((a, b) => a - b);
      const label = chosen.join(', ');
      if (selection && selection !== label) throw new Error('整輪換牌須選擇相同牌號。');
      selection = label;
      const old = ko.dealSets[dealSetId].filter((n) => chosen.includes(numbers.get(n)!));
      if (old.length !== chosen.length) throw new Error('替補牌號超出目標牌組。');
      for (const a of event.assignments) {
        if (!targets.some((m) => m.id === matchOf(a))) continue;
        for (const b of old)
          if (a.boards.includes(b) && event.results[resultKey(a.id, b)])
            affected.add(resultKey(a.id, b));
      }
    }
  } catch (e) {
    error = (e as Error).message;
  }
  const valid = !fileError && !error && !!selection && sets.every((s) => s.pbn.trim());
  return (
    <form
      className="ko-command"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !valid) return;
        const data = new FormData(e.currentTarget);
        void save({
          action: 'knockout-replace',
          round: ko.rounds.indexOf(round) + 1,
          matchId: match?.id,
          overtime: extra || undefined,
          sets,
          confirmNonstandard: data.has('nonstandard'),
          reason: data.get('reason'),
        });
      }}
    >
      <p>
        {match ? matchTitle(round, match) : roundTitle(round) + ' · 整輪 ' + targets.length + ' 場'} ·{' '}
        {extra ? '加賽 ' + extra : '常規牌'}
      </p>
      {overtime.length > 0 && (
        <label className="field">
          換牌範圍
          <select value={extra} onChange={(e) => setExtra(Number(e.target.value))}>
            <option value="0">常規牌</option>
            {overtime.map((t, i) => (
              <option key={t.dealSet} value={i + 1}>
                加賽 {i + 1}
              </option>
            ))}
          </select>
        </label>
      )}
      {options.map((o) => (
        <div key={o.id}>
          <label className="field mono">
            {o.label} · 牌號 {displayRange(event, o.boards)}
            <textarea
              aria-label={o.label + '替補 PBN'}
              required
              rows={4}
              maxLength={200000}
              placeholder="貼上替補 PBN，Board 填原牌號"
              value={files[o.id] ?? ''}
              onChange={(e) => {
                setFileError('');
                setFiles({ ...files, [o.id]: e.target.value });
              }}
            />
          </label>
          <input
            aria-label={o.label + '替補檔案'}
            type="file"
            accept=".pbn"
            onChange={async (e) => {
              const input = e.currentTarget,
                file = input.files?.[0];
              if (!file) return;
              setFileError('');
              setFiles((prev) => ({ ...prev, [o.id]: '' }));
              if (file.size > 200000) return setFileError('替補檔案超過 200 KB。');
              try {
                const text = await file.text();
                if (input.isConnected && input.files?.[0] === file)
                  setFiles((prev) => (prev[o.id] ? prev : { ...prev, [o.id]: text }));
              } catch {
                if (input.isConnected) setFileError('無法讀取替補檔案。');
              }
            }}
          />
        </div>
      ))}
      {(fileError || error) && (
        <p role="alert" className="alert error">
          {fileError || error}
        </p>
      )}
      {valid && (
        <div className="mono" key={event.revision + ':' + selection + warnings.join('、')}>
          <p>
            牌號 {selection} · 原成績 {affected.size} 筆移至操作紀錄，改採重打成績。
          </p>
          {warnings.length > 0 && (
            <label>
              <input type="checkbox" name="nonstandard" required /> 確認非標準發牌者或身價（
              {warnings.join('、')}）
            </label>
          )}
        </div>
      )}
      <label className="field">
        換牌原因
        <input name="reason" required minLength={2} maxLength={200} />
      </label>
      <button className="button primary" disabled={!valid || busy}>
        確認換牌並開放重打
      </button>
    </form>
  );
}
