import { useState } from 'react';
import { chicagoFields, chicagoSchema, type ChicagoConfig } from '@/lib/chicago-schema';
import type { AdminEvent } from './scoreboard-shared';

const keys = Object.keys(chicagoFields) as (keyof typeof chicagoFields)[];

export function readChicagoConfig(form: FormData) {
  return chicagoSchema.safeParse({
    ...Object.fromEntries(keys.map((key) => [key, Number(form.get(key) || NaN)])),
    liveStandings: form.has('liveStandings'),
  });
}

type Section = 'scoring' | 'schedule' | 'standings';

export function ChicagoFields({
  config,
  locked,
  section,
}: {
  config?: ChicagoConfig;
  locked?: boolean;
  section?: Section;
}) {
  const visible = keys.filter((key) => {
    const schedule = key === 'totalRounds' || key === 'boardsPerRound';
    return !section || section === (schedule ? 'schedule' : 'scoring');
  });
  return (
    <>
      {!!visible.length && (
        <div className="form-grid create-details-grid chicago-fields">
          {visible.map((key) => {
            const { label, value, ...limits } = chicagoFields[key];
            return (
              <label key={key} className="field">
                {label}
                <input
                  type="number"
                  name={key}
                  {...limits}
                  required
                  defaultValue={config?.[key] ?? value}
                  readOnly={locked}
                />
              </label>
            );
          })}
        </div>
      )}
      {(!section || section === 'standings') && (
        <>
          <label className="checkbox-label">
            <input name="liveStandings" type="checkbox" defaultChecked={config?.liveStandings} />
            即時更新排行榜（僅裁判）
          </label>
          <p className="footnote">開啟後逐副計入，關閉時等各桌收齊。</p>
        </>
      )}
    </>
  );
}

export function ChicagoSettings({
  section,
  event,
  busy,
  save,
}: {
  section: Section;
  event: AdminEvent;
  busy: boolean;
  save: (input: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const [error, setError] = useState('');
  if (!event.chicago || !event.canDirect) return null;
  const locked = section !== 'standings' && !!event.currentRound;
  const title = { scoring: '芝加哥設定', schedule: '賽程', standings: '排行榜設定' }[section];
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
        if (locked) return;
        const form = new FormData(e.currentTarget);
        for (const key of keys) if (!form.has(key)) form.set(key, String(config[key]));
        if (section !== 'standings' && config.liveStandings) form.set('liveStandings', 'on');
        const parsed = readChicagoConfig(form);
        if (!parsed.success) return setError(parsed.error.issues[0].message);
        setError('');
        void save({ action: 'chicago-config', chicago: parsed.data, reason: '儲存' + title });
      }}
    >
      {section !== 'standings' && <h4>{title}</h4>}
      <ChicagoFields config={config} locked={!!event.currentRound} section={section} />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {!locked && (
        <button className="button subtle" disabled={busy}>
          儲存{title}
        </button>
      )}
    </form>
  );
}
