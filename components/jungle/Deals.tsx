import { useEffect, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import { exportPbn } from '@/lib/imports';
import type { PublicEvent } from '@/lib/model';
import { ImportPanel } from '../admin/ImportPanel';
import { PublicationPanel } from '../admin/PublicationPanel';
import { useAdminResource, type AdminSnapshot } from '../admin/use-admin-resource';
import { reportWriteError } from '../admin/write-conflict';
import { Modal } from '../event-dialogs';
import { RandomDealsPanel } from '../random-deals-panel';
import { api, download } from '../scoreboard-shared';

const tools = ['牌型 PBN', '隨機發牌', '牌型公開'] as const;

export default function Deals({
  event,
  refresh,
  onAccessLost,
  onClose,
}: {
  event: PublicEvent;
  refresh: (signal?: AbortSignal, force?: boolean) => Promise<void>;
  onAccessLost: () => void;
  onClose: () => void;
}) {
  // Keep the private inventory in this dialog. The scoreboard only refreshes its public snapshot.
  const { snapshot, load, beginRequest, acceptSnapshot, denyAccess, canApply } = useAdminResource(
    event.id,
    undefined,
    onAccessLost,
  );
  const [tool, setTool] = useState<(typeof tools)[number]>(
    event.currentRound ? '牌型公開' : '牌型 PBN',
  );
  const [importType, setImportType] = useState('pbn');
  const [importReason, setImportReason] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const stale = !snapshot || snapshot.revision < event.revision;
  const busy = saving || stale;

  useEffect(() => {
    if (!stale) return;
    const controller = new AbortController();
    load(controller.signal)
      .then((data) => {
        if (!data.canDirect) onAccessLost();
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [stale, event.revision, load, onAccessLost]);

  async function save(payload: Record<string, unknown>) {
    if (busy || !snapshot?.canDirect) return;
    setSaving(true);
    setError('');
    const request = beginRequest();
    try {
      const updated = await api<AdminSnapshot | { revision: number }>(
        `/api/events/${encodeURIComponent(event.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...payload,
            requestId: crypto.randomUUID(),
            revision: snapshot.revision,
          }),
        },
      );
      if (!canApply(request)) return;
      if ('id' in updated) acceptSnapshot(updated, request);
      else await load();
      await refresh(undefined, true);
      return true;
    } catch (err) {
      if (!canApply(request)) return;
      if (isAccessDenied((err as { status?: number }).status)) denyAccess(request);
      else await reportWriteError(err, load, setError);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="牌局管理" onClose={() => !saving && onClose()}>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {snapshot?.canDirect ? (
        <>
          <div className="segmented">
            {tools.map((label) => (
              <button
                key={label}
                className={tool === label ? 'selected' : ''}
                aria-pressed={tool === label}
                disabled={saving}
                onClick={() => {
                  setError('');
                  setTool(label);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {tool === '牌型公開' ? (
            <PublicationPanel event={snapshot} busy={busy} save={save} />
          ) : tool === '隨機發牌' ? (
            <RandomDealsPanel
              key={snapshot.revision}
              event={snapshot}
              locked={Object.keys(snapshot.results).length > 0}
              busy={busy}
              save={save}
            />
          ) : (
            <ImportPanel
              event={snapshot}
              busy={busy}
              save={save}
              setError={setError}
              importType={importType}
              setImportType={setImportType}
              importReason={importReason}
              setImportReason={setImportReason}
              text={text}
              setText={setText}
            />
          )}
          {tool === '牌型公開' && snapshot.boards.some((b) => b.deal.N.length) && (
            <button
              className="button subtle"
              onClick={() => download(snapshot.id + '.pbn', exportPbn(snapshot))}
            >
              下載全部牌型 PBN
            </button>
          )}
        </>
      ) : (
        !error && <p role="status">載入牌局中…</p>
      )}
    </Modal>
  );
}
