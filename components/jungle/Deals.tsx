import { useState } from 'react';
import type { JungleAdminInput } from '@/lib/jungle';
import { ImportPanel } from '../admin/ImportPanel';
import { RandomDealsPanel } from '../random-deals-panel';
import type { AdminEvent } from '../scoreboard-shared';
import { JungleFields, readSchedule } from './Settings';

export default function Deals({
  event,
  busy,
  save,
  setError,
  act,
}: {
  event: AdminEvent;
  busy: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
  setError: React.Dispatch<React.SetStateAction<string>>;
  act: (input: JungleAdminInput) => void;
}) {
  const [importType, setImportType] = useState('pbn');
  const [importReason, setImportReason] = useState('');
  const [text, setText] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  const locked = event.participants.length > 0;
  const settings = { totalRounds: event.rounds, boardsPerRound: event.boardsPerRound };
  const disabled = busy || unsaved;
  return (
    <section className="import-export-section">
      <h4>賽程</h4>
      <form
        className="jungle-schedule"
        onChange={(e) => {
          const draft = readSchedule(new FormData(e.currentTarget));
          setUnsaved(
            draft.totalRounds !== event.rounds || draft.boardsPerRound !== event.boardsPerRound,
          );
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!locked && unsaved)
            act({ type: 'schedule', ...readSchedule(new FormData(e.currentTarget)) });
        }}
      >
        <JungleFields section="schedule" settings={settings} disabled={busy || locked} />
        {!locked && (
          <button className="button subtle" disabled={busy || !unsaved}>
            儲存賽程
          </button>
        )}
      </form>
      <fieldset className="jungle-deal-tools" disabled={disabled}>
        <ImportPanel
          key={'pbn-' + event.revision}
          event={event}
          busy={disabled}
          save={save}
          setError={setError}
          importType={importType}
          setImportType={setImportType}
          importReason={importReason}
          setImportReason={setImportReason}
          text={text}
          setText={setText}
        />
        <RandomDealsPanel
          key={'random-' + event.revision}
          event={event}
          locked={Object.keys(event.results).length > 0}
          busy={disabled}
          save={save}
        />
      </fieldset>
    </section>
  );
}
