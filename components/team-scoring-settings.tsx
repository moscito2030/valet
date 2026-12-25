'use client';
import type { BridgeEvent } from '@/lib/model';
import { teamScoringLabel, type TeamScoring } from '@/lib/team-method';
export function teamScoringPayload(form: FormData) {
  const teamMethod = form.get('teamMethod') === 'bam' ? ('bam' as const) : ('imp' as const);
  return {
    teamMethod,
    ...(form.get('teamMethod') === 'imp-ko' ? { teamFormat: 'knockout' as const } : {}),
  };
}
export function TeamScoringFields({
  event = {},
  disabled = false,
  allowKnockout = false,
}: {
  event?: TeamScoring;
  disabled?: boolean;
  allowKnockout?: boolean;
}) {
  return (
    <label className="field">
      隊制計分方式
      <select name="teamMethod" defaultValue={event.teamMethod ?? 'imp'} disabled={disabled}>
        <option value="imp">{event.teamFormat === 'knockout' ? '純 IMP 淘汰賽' : 'IMP/VP'}</option>
        {allowKnockout && <option value="imp-ko">純 IMP 淘汰賽</option>}
        {event.teamFormat !== 'knockout' && <option value="bam">Board-A-Match</option>}
      </select>
    </label>
  );
}
export function TeamScoringSettings({
  event,
  busy,
  save,
}: {
  event: Pick<
    BridgeEvent,
    'kind' | 'teamMethod' | 'bam' | 'results' | 'swiss' | 'knockout' | 'status' | 'teamFormat'
  >;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  if (event.kind !== 'teams') return null;
  const locked =
    Object.keys(event.results).length > 0 ||
    !!event.swiss?.publications.length ||
    !!event.knockout ||
    event.status === 'finished';
  return (
    <form
      className="setting-row event-description-settings"
      onSubmit={(e) => {
        e.preventDefault();
        void save({
          action: 'settings',
          status: event.status,
          ...teamScoringPayload(new FormData(e.currentTarget)),
          reason: '設定隊制計分方式',
        });
      }}
    >
      <h4>隊制計分</h4>
      <p>{teamScoringLabel(event)}</p>
      <TeamScoringFields key={event.teamMethod} event={event} disabled={locked || busy} />
      {locked ? (
        <p className="footnote">{event.swiss?.publications.length ? '已公布對戰' : event.knockout ? '已排好對戰表' : '已有成績'}，計分規則已鎖定。</p>
      ) : (
        <button className="button subtle" disabled={busy}>
          儲存隊制計分
        </button>
      )}
    </form>
  );
}
