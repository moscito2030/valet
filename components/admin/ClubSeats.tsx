import { useState } from 'react';
import { boardRange } from '@/lib/board-groups';
import { seatCountProblem, seatNames } from '@/lib/club-seats';
import type { BridgeEvent, ClubSeat, Participant } from '@/lib/model';
import { ClubSeatNames } from '../club-seat-names';
import { Modal } from '../event-dialogs';

type Props = {
  event: Pick<BridgeEvent, 'revision' | 'rankingMode' | 'chicago' | 'participants' | 'club'>;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

export function seatLabel(seat: ClubSeat, participants: Participant[]) {
  const pair = participants.find((p) => p.id === seat.participantId);
  return `位子 ${seat.number}${pair ? ' · ' + pair.name : ''}`;
}

export function seatFill(participantId: string, names: [string, string]) {
  return { action: 'club-seat-fill', participantId, names, reason: '代填搭檔姓名' };
}

function SeatCountForm({ event, busy, save, onCancel }: Props & { onCancel?: () => void }) {
  const seats = event.club?.seats ?? [];
  const [count, setCount] = useState(seats.length ? String(seats.length) : '');
  const [confirmation, setConfirmation] = useState<number | null>(null);
  const double = event.rankingMode === 'double';
  const seatCount = Number(count);
  const removed = seats.slice(seatCount);
  const problem = seatCountProblem(seatCount, !!event.chicago, double);
  const disabled = busy || !!problem || seatCount === seats.length;
  function apply() {
    setConfirmation(null);
    void save({
      action: 'club-seats-setup',
      seatCount,
      ...(!seats.length && !event.chicago && { rankingMode: event.rankingMode }),
      reason: '設定位子數',
    });
  }
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (disabled) return;
          if (removed.some((seat) => event.participants.some((p) => p.id === seat.participantId)))
            setConfirmation(event.revision);
          else apply();
        }}
      >
        <label className="field">
          位子數
          <input
            type="number"
            min={event.chicago ? 2 : double ? 6 : 4}
            max={80}
            value={count}
            required
            disabled={busy}
            onChange={(e) => setCount(e.target.value)}
          />
        </label>
        {count && problem && (
          <p role="alert" className="error-text">
            {problem}
          </p>
        )}
        <div className="button-row">
          {onCancel && (
            <button type="button" className="button subtle" onClick={onCancel}>
              取消
            </button>
          )}
          <button className="button primary" disabled={disabled}>
            儲存參賽名單
          </button>
        </div>
      </form>
      {confirmation === event.revision && (
        <Modal title="減少位子數？" onClose={() => setConfirmation(null)}>
          <p>移除位子 {boardRange(removed.map((seat) => seat.number))}，舊連結將立即失效。</p>
          <ul>
            {removed.map((seat) => (
              <li key={seat.participantId}>{seatLabel(seat, event.participants)}</li>
            ))}
          </ul>
          <div className="button-row">
            <button className="button subtle" onClick={() => setConfirmation(null)}>
              取消
            </button>
            <button className="button danger" disabled={disabled} onClick={apply}>
              確認移除
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function StartClubSeats(props: Props) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        className="button subtle"
        aria-haspopup="dialog"
        disabled={props.busy}
        onClick={() => setOpen(true)}
      >
        位子 QR 碼
      </button>
      {open && (
        <Modal title="位子 QR 碼" onClose={close}>
          <SeatCountForm {...props} onCancel={close} />
        </Modal>
      )}
    </>
  );
}

export function RegistrationControl({ event, busy, save }: Props) {
  const closed = !!event.club?.registrationClosed;
  const label = closed ? '重新開放報名' : '截止報名';
  if (event.club?.firstRoundPaired) return <strong role="status">已截止報名</strong>;
  return (
    <button type="button" className="button subtle" disabled={busy} onClick={() => {
      void save({ action: 'club-registration', registrationClosed: !closed, reason: label });
    }}>
      {label}
    </button>
  );
}

export function ClubSeats({ event, busy, save, error }: Props & { error?: string }) {
  const [editing, setEditing] = useState<ClubSeat | null>(null);
  const seats = event.club?.seats ?? [];
  const selected = seats.find(
    (seat) =>
      seat.participantId === editing?.participantId && seat.nameVersion === editing.nameVersion,
  );
  const close = () => setEditing(null);
  const nsCount = Math.ceil(seats.length / 2);
  const groups =
    event.rankingMode === 'double'
      ? [
          { label: '南北', rows: seats.slice(0, nsCount) },
          { label: '東西', rows: seats.slice(nsCount) },
        ]
      : [{ label: '', rows: seats }];

  return (
    <section className="import-export-section">
      <div className="registration-row">
        <h4>參賽名單</h4>
        <RegistrationControl event={event} busy={busy} save={save} />
      </div>
      <SeatCountForm key={seats.length} event={event} busy={busy} save={save} />
      {groups.map(({ label, rows }) => (
        <div key={label}>
          {label && <strong>{label}</strong>}
          <div className="club-pair-links">
            {rows.map((seat) => {
              const title = seatLabel(seat, event.participants);
              return (
                <button
                  key={seat.participantId}
                  type="button"
                  className="button subtle"
                  title={title}
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => setEditing(seat)}
                >
                  <span className="club-pair-label">{title}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {selected && (
        <Modal title={`位子 ${selected.number}`} onClose={close}>
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          <ClubSeatNames
            names={seatNames(event, selected)}
            busy={busy}
            onCancel={close}
            onSave={async (names) => {
              if (await save(seatFill(selected.participantId, names))) close();
            }}
          />
        </Modal>
      )}
    </section>
  );
}
