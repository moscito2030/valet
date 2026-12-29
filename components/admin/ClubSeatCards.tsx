import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import type { ClubSeat } from '@/lib/model';
import { Modal } from '../event-dialogs';
import { api, type AdminEvent } from '../scoreboard-shared';
import type { Reload } from './use-pending-snapshot';
import { isWriteConflict } from './write-conflict';

type Issued = Pick<ClubSeat, 'number' | 'issueVersion'> & { path: string };
type Printed = Pick<ClubSeat, 'number' | 'issueVersion'> & { qr: string };

async function renderCard({ number, issueVersion, path }: Issued): Promise<Printed> {
  const qr = await QRCode.toDataURL(path, { width: 280, margin: 2, errorCorrectionLevel: 'M' });
  const image = new window.Image();
  image.src = qr;
  await image.decode();
  return { number, issueVersion, qr };
}

export function ClubSeatCards({
  event,
  disabled,
  reload,
  writeFailed,
}: {
  event: AdminEvent;
  disabled: boolean;
  reload: Reload;
  writeFailed: (error: unknown) => Promise<void>;
}) {
  const [base, setBase] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<{ seat: ClubSeat; revision: number }>();
  const [cards, setCards] = useState<Record<number, Printed>>({});
  const [retry, setRetry] = useState<Issued[]>([]);
  const [refresh, setRefresh] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    setBase(location.origin);
    return () => {
      active.current = false;
    };
  }, []);

  // Only this visit has the private links. A fresh roster can invalidate one
  // card without discarding the others each time someone registers.
  const seats = event.club?.seats ?? [];
  const issued = seats.filter((seat) => event.club?.tokens[seat.participantId]);
  const printable = issued.flatMap((seat) => {
    const card = cards[seat.number];
    return card?.issueVersion === seat.issueVersion ? [card] : [];
  });
  const needsReissue = issued.filter(
    (seat) => cards[seat.number]?.issueVersion !== seat.issueVersion,
  );
  const busy = working || disabled || !event.club?.enabled;
  const ready = !busy && !refresh && !retry.length;

  async function generate(batch: Issued[]) {
    try {
      const images = await Promise.all(batch.map(renderCard));
      if (!active.current) return;
      setCards((current) => ({
        ...current,
        ...Object.fromEntries(images.map((card) => [card.number, card])),
      }));
      setRetry([]);
    } catch {
      setRetry(batch);
    }
  }

  async function refreshRoster() {
    try {
      await reload(AbortSignal.timeout(15000));
      setRefresh(false);
    } catch {
      setRefresh(true);
    }
  }

  async function issue(participantId?: string) {
    if (!ready) return;
    setSelected(undefined);
    let origin: string;
    try {
      const url = new URL(base);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
      origin = url.origin;
    } catch {
      setError('請填寫有效的 http/https 網址');
      return;
    }
    setWorking(true);
    setError('');
    try {
      const result = await api<{ cards: Issued[] }>(`/api/admin/club/${event.id}`, {
        method: 'POST',
        body: JSON.stringify({ action: 'issue-seats', participantId, revision: event.revision }),
      });
      if (!active.current) return;
      await Promise.all([
        generate(result.cards.map((card) => ({ ...card, path: origin + card.path }))),
        refreshRoster(),
      ]);
    } catch (e) {
      if (!active.current) return;
      if (isAccessDenied((e as { status?: number }).status)) setCards({});
      if (isWriteConflict(e)) await writeFailed(e);
      else {
        setError((e as Error).message);
        await refreshRoster();
      }
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="import-export-section">
      <label className="field">
        手機可連線的網站網址
        <input
          type="url"
          value={base}
          placeholder="https://…"
          disabled={busy || printable.length > 0 || retry.length > 0}
          onChange={(e) => setBase(e.target.value)}
        />
      </label>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {refresh && (
        <button
          type="button"
          className="button subtle"
          disabled={busy}
          onClick={() => void refreshRoster()}
        >
          重新載入
        </button>
      )}
      {retry.length > 0 && (
        <div className="alert error" role="alert">
          無法產生 QR 碼，請重試
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={() => void generate(retry)}
          >
            重試
          </button>
        </div>
      )}
      <div className="button-row">
        {issued.length < seats.length && (
          <button
            type="button"
            className="button primary"
            disabled={!ready}
            onClick={() => void issue()}
          >
            產生 QR 碼
          </button>
        )}
        {printable.length > 0 && (
          <button
            type="button"
            className="button primary"
            disabled={!ready}
            onClick={() => window.print()}
          >
            列印
          </button>
        )}
      </div>
      {!!needsReissue.length && !refresh && !retry.length && (
        <div className="club-pair-links">
          {needsReissue.map((seat) => (
            <button
              key={seat.participantId}
              type="button"
              className="button subtle"
              disabled={busy}
              onClick={() => setSelected({ seat, revision: event.revision })}
            >
              位子 {seat.number} · 重發連結
            </button>
          ))}
        </div>
      )}
      {selected?.revision === event.revision && (
        <Modal title={`位子 ${selected.seat.number}`} onClose={() => setSelected(undefined)}>
          <p>重新簽發位子 {selected.seat.number}，將使舊連結失效。</p>
          <div className="button-row">
            <button type="button" className="button subtle" onClick={() => setSelected(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="button danger"
              disabled={!ready}
              onClick={() => void issue(selected.seat.participantId)}
            >
              確認重發
            </button>
          </div>
        </Modal>
      )}
      {ready && printable.length > 0 && (
        <div className="club-seat-cards">
          {printable.map((card) => (
            <section className="club-link-card" key={card.number}>
              <strong>位子 {card.number}</strong>
              <img
                width={280}
                height={280}
                src={card.qr}
                alt={`位子 ${card.number} 收分 QR code`}
              />
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
