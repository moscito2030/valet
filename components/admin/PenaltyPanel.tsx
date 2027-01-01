import { canCorrectScores } from '@/lib/stage-lifecycle';
import { useState, type ChangeEvent } from 'react';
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
  const [jungleRound, setJungleRound] = useState<number>();
  const [selected, setSelected] = useState<{ id: string; key: string } | null>(null);
  if (isImpKnockout(event)) return <p>淘汰賽請至「淘汰賽」分頁選擇對局，由裁判調整 IMP 或處理棄權。</p>;
  const locked = busy || !canCorrectScores(event);
  const unit = penaltyUnit(event);
  const pairMethod = event.kind === 'pairs' && !event.chicago ? event.pairMethod ?? 'mp' : undefined;
  const participant = event.participants.find(p => p.id === participantId) ?? event.participants[0];
  const draftKey = (id?: string) => canonical([event.id, scoringRulesKey(event), event.pairMethodChangedAfter,
    participantIdentityKey(event.participants.find(p => p.id === id)), id && event.penalties?.[id]]);
  const round = event.club?.enabled || event.clubEnabled ? event.currentRound : roundProgress(event).round;
  // The Jungle tab can open a round before the admin snapshot refreshes.
  const roundProps = event.teamFormat === 'jungle' ? {
    value: jungleRound && jungleRound <= event.rounds ? jungleRound : round || 1,
    onChange: (e: ChangeEvent<HTMLSelectElement>) => setJungleRound(Number(e.target.value)),
  } : { defaultValue: round || 1 };
  const rows = event.participants.flatMap(({ id, name }) =>
    (event.penalties?.[id] ?? []).map(entry => ({
      ...entry, participantId: id, name: `${participantNumber(id)} ${name}`,
    })),
  ).sort((a, b) => b.round - a.round);
  const target = selected && rows.find(row => row.id === selected.id && draftKey(row.participantId) === selected.key);
  return (
    <div className="penalty-panel">
      <form key={draftKey(participant?.id)} className="penalty-form" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save({
          action: 'penalty', pairMethod,
          participantId: form.get('participantId'),
          round: Number(form.get('round')),
          amount: Number(form.get('amount')) * (form.get('direction') === 'add' ? -1 : 1),
          reason: form.get('reason'),
        });
      }}>
        <label className="field">
          對象
          <select name="participantId" required value={participant?.id ?? ''} onChange={e => setParticipantId(e.target.value)}>
            {event.participants.map(p => (
              <option key={p.id} value={p.id}>{participantNumber(p.id)} {p.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          圈次
          <select name="round" {...roundProps} required>
            {!event.rounds && <option value="">尚未編排</option>}
            {Array.from({ length: event.rounds }, (_, i) => (
              <option key={i} value={i + 1}>{penaltyRound(i + 1)}</option>
            ))}
          </select>
        </label>
        <label className="field">
          調整
          <select name="direction">
            <option value="deduct">扣分</option>
            <option value="add">加分</option>
          </select>
        </label>
        <label className="field">
          分數（{unit}）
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
              <span className="mono">{formatScore(-row.amount, { signed: true })}</span>
              <span title={row.reason}>{row.reason}</span>
              <button className="button subtle" disabled={locked} onClick={() => setSelected({ id: row.id, key: draftKey(row.participantId) })}>撤銷</button>
            </li>
          ))}
        </ul>
      )}
      {target && (
        <Modal title="撤銷判罰" onClose={() => setSelected(null)}>
          <p>{target.name} · {penaltyRound(target.round)} · {formatScore(-target.amount, { signed: true })} {unit}<br />{target.reason}</p>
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
