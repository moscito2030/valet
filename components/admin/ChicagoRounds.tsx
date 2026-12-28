import { useState } from 'react';
import { amount } from '../chicago-result';
import { Modal } from '../event-dialogs';
import type { AdminEvent } from '../scoreboard-shared';

export function ChicagoRounds({
  event,
  busy,
  save,
  collection,
}: {
  event: AdminEvent;
  busy: boolean;
  save: (input: Record<string, unknown>) => Promise<boolean | undefined>;
  collection: { pending: number; toggle: () => void; finish: () => void };
}) {
  const [pairingRevision, setPairingRevision] = useState<number | null>(null);
  const closeConfirmation = () => setPairingRevision(null);
  const round = event.currentRound ?? 0;
  const open = round > 0 && !event.club?.finalized.includes(round);
  const tables = event.assignments.filter((a) => a.round === round);
  const names = new Map(event.participants.map((p) => [p.id, p.name]));
  const pairingDisabled = busy || open || names.size < 2;
  const seated = new Set(tables.flatMap((a) => [a.ns, a.ew]));
  const bye = round ? event.participants.find((p) => !seated.has(p.id)) : null;
  return (
    <>
      <div className="button-row round-workflow-actions">
        {round < event.rounds && (
          <button
            type="button"
            className="button primary"
            disabled={pairingDisabled}
            aria-haspopup="dialog"
            onClick={() => setPairingRevision(event.revision)}
          >
            產生下一圈（瑞士配對）
          </button>
        )}
        {round > 0 && (
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={collection.toggle}
          >
            {collection.pending ? `待處理 ${collection.pending} 桌` : '桌次成績'}
          </button>
        )}
        {open && collection.pending > 0 && (
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={collection.finish}
          >
            核對並提前結束
          </button>
        )}
      </div>
      {pairingRevision === event.revision && (
        <Modal title={`產生第 ${round + 1} 圈配對？`} onClose={closeConfirmation}>
          <p>配對後立即開始收分，無法撤回。{round === 0 && '計分設定將鎖定。'}</p>
          <div className="button-row">
            <button type="button" className="button subtle" onClick={closeConfirmation}>
              取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={pairingDisabled}
              onClick={() => {
                closeConfirmation();
                void save({ action: 'chicago-next', reason: '產生瑞士配對並開始收分' });
              }}
            >
              確認配對
            </button>
          </div>
        </Modal>
      )}
      {open && collection.pending > 0 && (
        <p className="footnote" role="status">
          尚有 {collection.pending} 桌未收齊或待東西確認。結算後才能配對，提前結束會取消未收的牌。
        </p>
      )}
      {tables.length > 0 && (
        <table className="chicago-tables" aria-label="本圈配對">
          <thead>
            <tr>
              <th>桌次</th>
              <th>南北</th>
              <th>東西</th>
              <th>底注</th>
            </tr>
          </thead>
          <tbody>
            {tables.map((a) => (
              <tr key={a.id}>
                <td>{a.table}</td>
                <td title={names.get(a.ns)}>{names.get(a.ns)}</td>
                <td title={names.get(a.ew)}>{names.get(a.ew)}</td>
                <td>{a.base != null && amount(a.base)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bye && <p>輪空 · {bye.name}</p>}
    </>
  );
}
