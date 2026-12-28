import { useState } from 'react';
import type { Participant } from '@/lib/model';
import { pairNames } from '@/lib/table-names';
import { Modal } from './event-dialogs';

export function hasUnregisteredSeat(name: string, pair?: Participant) {
  const draft = pair ? { ...pair, name } : { id: '', name, players: '' };
  return !!name.trim() && !pairNames(draft).every(Boolean);
}

export function usePairNameWarning(
  busy: boolean,
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>,
) {
  const [pending, setPending] = useState<{ affected: string; payload: Record<string, unknown> }>();
  const close = () => setPending(undefined);

  function submit(payload: Record<string, unknown>, affected: string) {
    if (affected) setPending({ affected, payload });
    else void save(payload);
  }

  return {
    submit,
    dialog: pending && (
      <Modal title="入座時會顯示「未登記」" onClose={close}>
        <p style={{ overflowWrap: 'anywhere' }}>{pending.affected}無法拆成兩個姓名，請用「/」隔開。</p>
        <div className="button-row">
          <button className="button subtle" onClick={close}>取消</button>
          <button className="button primary" disabled={busy} onClick={() => {
            close();
            void save(pending.payload);
          }}>仍要儲存</button>
        </div>
      </Modal>
    ),
  };
}
