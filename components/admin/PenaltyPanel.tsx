import { useState } from 'react';
import { isImpKnockout } from '@/lib/knockout-status';
import { canonical } from '@/lib/canonical-json';
import { participantIdentityKey, scoringRulesKey } from '@/lib/scoring-context';
import { participantNumber } from '@/lib/participant-number';
import { penaltyRound, penaltyUnit } from '@/lib/penalties';
import { roundProgress } from '@/lib/round-progress';
import { formatScore } from '@/lib/score-format';
import { Modal } from '../event-dialogs';
import type { AdminEvent } from '../scoreboard-shared';

type Props = {
  busy: boolean;
  event: AdminEvent;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

export function PenaltyPanel({ busy, event, save }: Props) {
  const [participantId, setParticipantId] = useState<string>();
  const [selected, setSelected] = useState<string | null>(null);
  if (isImpKnockout(event)) return <p>淘汰賽請至「淘汰賽」分頁選擇對局，由裁判調整 IMP 或處理棄權。</p>;
  const locked = busy || event.status === 'finished';
  const unit = penaltyUnit(event);
  const pairMethod = event.kind === 'pairs' ? event.pairMethod ?? 'mp' : undefined;
  const participant = event.participants.find(p => p.id === participantId) ?? event.participants[0];
  const draftKey = (id?: string) => canonical([event.id, scoringRulesKey(event), event.pairMethodChangedAfter,
    participantIdentityKey(event.participants.find(p => p.id === id)), id && event.penalties?.[id]]);
  const round = event.club?.enabled ? event.currentRound : roundProgress(event).round;
  const rows = event.participants.flatMap(({ id, name }) =>
    (event.penalties?.[id] ?? []).map(entry => ({
      ...entry, participantId: id, name: `${participantNumber(id, event.kind)} ${name}`,
    })),
  ).sort((a, b) => (b.round ?? 0) - (a.round ?? 0));
  const target = rows.find(row => canonical([row.id, draftKey(row.participantId)]) === selected);
  return (
    <div className="penalty-panel">
      <form key={draftKey(participant?.id)} className="penalty-form" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save({
          action: 'penalty', pairMethod,
          ...(event.kind === 'pairs' && { pairMethod: event.pairMethod ?? 'mp' }),
          participantId: form.get('participantId'),
          round: Number(form.get('round')),
          amount: Number(form.get('amount')),
          reason: form.get('reason'),
        });
      }}>
        <label className="field">
          對象
          <select name="participantId" required value={participant?.id ?? ''} onChange={e => setParticipantId(e.target.value)}>
            {event.participants.map(p => (
              <option key={p.id} value={p.id}>{participantNumber(p.id, event.kind)} {p.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          圈次
          <select name="round" defaultValue={round || 1} required>
            {!event.rounds && <option value="">尚未編排</option>}
            {Array.from({ length: event.rounds }, (_, i) => (
              <option key={i} value={i + 1}>{penaltyRound(i + 1)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          扣分（{unit}）
          <input name="amount" type="number" min="0.01" max="10000" step="0.01" required />
        </label>
        <label className="field">
          原因
          <input name="reason" minLength={2} maxLength={200} required />
        </label>
        <button className="button primary" disabled={locked || !event.rounds || !event.participants.length}>
          新增判罰
        </button>
      </form>
      {rows.length > 0 && (
        <ul className="penalty-list">
          {rows.map(row => (
            <li key={row.id}>
              <span>{penaltyRound(row.round)}</span>
              <span title={row.name}>{row.name}</span>
              <span className="mono">−{formatScore(row.amount)}</span>
              <span title={row.reason}>{row.reason}</span>
              <button className="button subtle" disabled={locked} onClick={() => setSelected(canonical([row.id, draftKey(row.participantId)]))}>撤銷</button>
            </li>
          ))}
        </ul>
      )}
      {target && (
        <Modal title="撤銷判罰" onClose={() => setSelected(null)}>
          <p>{target.name} · {penaltyRound(target.round)} · −{formatScore(target.amount)} {unit}<br />{target.reason}</p>
          <form onSubmit={e => {
            e.preventDefault();
            const reason = new FormData(e.currentTarget).get('reason');
            setSelected(null);
            void save({ action: 'revoke-penalty', pairMethod, participantId: target.participantId, penaltyId: target.id, reason });
          }}>
            <label className="field">
              撤銷原因
              <input name="reason" minLength={2} maxLength={200} required />
            </label>
            <div className="button-row">
              <button type="button" className="button subtle" onClick={() => setSelected(null)}>取消</button>
              <button className="button danger" disabled={locked}>確認撤銷</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
