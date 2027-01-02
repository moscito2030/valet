'use client';
import { useState } from 'react';
import type { ClubSeat, Participant } from '@/lib/model';
import { seatFill, seatLabel } from './admin/ClubSeats';
import { ClubSeatNames } from './club-seat-names';
import { hasUnregisteredSeat, usePairNameWarning } from './pair-name-warning';

type Props = {
  participants: Participant[];
  seats?: ClubSeat[];
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

export function PairNames({ participants, seats, busy, save }: Props) {
  const [selected, setSelected] = useState(seats?.[0]?.participantId ?? participants[0]?.id ?? '');
  const seat = seats?.find(s => s.participantId === selected) ?? seats?.[0];
  const id = seat?.participantId ?? selected;
  const pair = participants.find(p => p.id === id);
  const key = `${id}:${seat?.nameVersion ?? pair?.name}`;
  return <section className="import-export-section">
    <h4>搭檔姓名/名稱</h4>
    {!seats && <p>修改這對搭檔的顯示名稱；搭檔編號、賽程、成績與收分連結保留。已結束的賽段也可以更正名稱。</p>}
    <label className="field">選擇搭檔<select value={id} disabled={busy} onChange={e => setSelected(e.target.value)}>
      {seats
        ? seats.map(s => <option key={s.participantId} value={s.participantId}>{seatLabel(s, participants)}</option>)
        : participants.map(p => <option key={p.id} value={p.id}>{p.id.toUpperCase()} · {p.name}</option>)}
    </select></label>
    {pair ? <PairNameForm key={key} pair={pair} busy={busy} save={save} /> : seat && (
      <ClubSeatNames key={key} names={null} busy={busy} onSave={names => save(seatFill(id, names))} />
    )}
  </section>;
}

export function PairNameForm({ pair, busy, save }: Pick<Props, 'busy' | 'save'> & { pair: Participant }) {
  const { submit, dialog } = usePairNameWarning(busy, save);
  return <>
    <form onSubmit={e => {
      e.preventDefault();
      const name = String(new FormData(e.currentTarget).get('name'));
      submit({
        action: 'pair-name', participantId: pair.id, name, reason: '更正雙人賽搭檔名稱',
      }, hasUnregisteredSeat(name, pair) ? `「${name.trim()}」` : '');
    }}>
      <label className="field">搭檔姓名/名稱<input name="name" required maxLength={60} defaultValue={pair.name} disabled={busy} /></label>
      <button className="button subtle" disabled={busy}>儲存搭檔名稱</button>
    </form>
    {dialog}
  </>;
}
