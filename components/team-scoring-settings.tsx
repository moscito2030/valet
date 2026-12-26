'use client';
import { stageRules } from '@/lib/stage-lifecycle';
import type { AdminEvent } from './scoreboard-shared';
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
  event: AdminEvent;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  if (event.kind !== 'teams') return null;
  const { scoringLock } = stageRules(event);
  const locked = !!scoringLock;
  return (
    <form
      className="setting-row event-description-settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (locked || busy) return;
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
        <p className="footnote">{scoringLock}，計分規則已鎖定。</p>
      ) : (
        <button className="button subtle" disabled={busy}>
          儲存隊制計分
        </button>
      )}
    </form>
  );
}
