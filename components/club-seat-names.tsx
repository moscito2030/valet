import { useState } from 'react';
import { seatNameProblem } from '@/lib/club-seats';

export function ClubSeatNames({
  names,
  busy,
  player = false,
  onSave,
  onCancel,
}: {
  names: [string, string] | null;
  busy: boolean;
  player?: boolean;
  onSave: (names: [string, string]) => void;
  onCancel?: () => void;
}) {
  const [first, setFirst] = useState(names?.[0] ?? '');
  const [second, setSecond] = useState(names?.[1] ?? '');
  const ready = first.trim() && second.trim();
  const problem = ready && seatNameProblem([first, second]);
  const actions = (
    <>
      <button
        className={player ? 'button primary full' : 'button primary'}
        disabled={busy || !ready || !!problem}
      >
        儲存搭檔名稱
      </button>
      {onCancel && (
        <button
          type="button"
          className={player ? 'button subtle full' : 'button subtle'}
          disabled={busy}
          onClick={onCancel}
        >
          {player ? '取消更改' : '取消'}
        </button>
      )}
    </>
  );
  return (
    <form
      className={player ? 'seating-panel' : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && ready && !problem) onSave([first.trim(), second.trim()]);
      }}
    >
      <div className="form-grid">
        <label className="field">
          姓名 1
          <input
            required
            value={first}
            disabled={busy}
            onChange={(e) => setFirst(e.target.value)}
          />
        </label>
        <label className="field">
          姓名 2
          <input
            required
            value={second}
            disabled={busy}
            onChange={(e) => setSecond(e.target.value)}
          />
        </label>
      </div>
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
      {player ? actions : <div className="button-row">{actions}</div>}
    </form>
  );
}
