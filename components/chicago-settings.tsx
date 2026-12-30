import { useState } from 'react';
import {
  chicagoFields,
  chicagoSchema,
  type ChicagoConfig,
  type ChicagoRules,
} from '@/lib/chicago-schema';
import { SignedNumberField } from './signed-number-field';
import { displayScoreError } from '@/lib/score-format';
import type { AdminEvent } from './scoreboard-shared';

const keys = Object.keys(chicagoFields) as (keyof typeof chicagoFields)[];

type StoredConfig = ChicagoRules & Pick<ChicagoConfig, 'totalRounds' | 'boardsPerRound'>;

export function readChicagoConfig(form: FormData, locked?: StoredConfig) {
  return chicagoSchema.safeParse({
    // Stored stages may include retired fields that the strict command schema rejects.
    ...Object.fromEntries(
      keys.map((key) => [key, locked ? locked[key] : Number(form.get(key) || NaN)]),
    ),
    liveStandings: form.has('liveStandings'),
  });
}

export function ChicagoFields({ config, locked }: { config?: StoredConfig; locked?: boolean }) {
  return (
    <>
      <div className="form-grid create-details-grid chicago-fields">
        {keys.map((key) => {
          const { label, value, ...limits } = chicagoFields[key];
          const stored = config?.[key];
          if (locked && stored === undefined)
            return (
              <label key={key + '-locked'} className="field">
                {label}
                <input readOnly value="未設限" />
              </label>
            );
          if (key === 'debtFloor')
            return (
              <SignedNumberField
                key={key + (locked ? '-locked' : '')}
                name={key}
                {...chicagoFields.debtFloor}
                defaultValue={stored ?? value}
                readOnly={locked}
              />
            );
          return (
            <label key={key} className="field">
              {label}
              <input
                type="number"
                name={key}
                {...limits}
                required
                defaultValue={stored ?? value}
                readOnly={locked}
              />
            </label>
          );
        })}
      </div>
      <label className="checkbox-label">
        <input name="liveStandings" type="checkbox" defaultChecked={config?.liveStandings} />
        即時更新排行榜（僅裁判）
      </label>
      <p className="footnote">開啟後逐副計入，關閉時等各桌收齊。</p>
    </>
  );
}

export function ChicagoSettings({
  event,
  busy,
  save,
}: {
  event: AdminEvent;
  busy: boolean;
  save: (input: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const [error, setError] = useState('');
  if (!event.chicago || !event.canDirect) return null;
  const config = {
    ...event.chicago,
    totalRounds: event.rounds,
    boardsPerRound: event.boardsPerRound,
  };
  return (
    <form
      className="import-export-section"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const parsed = readChicagoConfig(form, event.currentRound ? config : undefined);
        if (!parsed.success) return setError(displayScoreError(parsed.error.issues[0].message));
        setError('');
        void save({ action: 'chicago-config', chicago: parsed.data, reason: '儲存芝加哥設定' });
      }}
    >
      <h4>芝加哥設定</h4>
      <ChicagoFields config={config} locked={!!event.currentRound} />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <button className="button subtle" disabled={busy}>
        儲存芝加哥設定
      </button>
    </form>
  );
}
