import { useState, type ReactNode } from 'react';
import {
  jungleName,
  jungleRegistration,
  jungleRoster,
  type JungleAdminInput,
  type JungleEdits,
  type JungleSettings,
} from '@/lib/jungle';
import type { DirectorJungleRoster } from '@/lib/read-models/jungle-registration';
import { PublicRegistrationCard } from '../admin/ClubRegistration';
import { Modal } from '../event-dialogs';
import { JungleFields, readScoring } from './Settings';

type Save = (input: JungleAdminInput, revision: number) => Promise<boolean | void>;
type Draft = { base: DirectorJungleRoster; edits: JungleEdits; text?: string };
type Target = { id: string; name: string; index?: number };
const empty: JungleEdits = { add: [], rename: [], remove: [] };
const split = (text: string) =>
  text
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter(Boolean);

export function PublicJungleQr({
  stageName,
  path,
  open,
  setOpen,
  issue,
  busy,
  error,
}: {
  stageName: string;
  path?: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  issue: () => Promise<boolean | void>;
  busy: boolean;
  error: string;
}) {
  return (
    <>
      <button
        type="button"
        className="button subtle"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        公開報名 QR
      </button>
      {open && (
        <Modal title="公開報名 QR" onClose={() => setOpen(false)}>
          <PublicRegistrationCard
            stageName={stageName}
            path={path}
            busy={busy}
            issue={async () => {
              await issue();
              return undefined;
            }}
          />
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
        </Modal>
      )}
    </>
  );
}

export function ScoringForm({
  settings,
  busy,
  onDirty,
  save,
}: {
  settings: JungleSettings;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  save: (input: JungleAdminInput) => Promise<boolean | void>;
}) {
  const [error, setError] = useState('');
  return (
    <form
      className="jungle-scoring"
      key={JSON.stringify(settings)}
      onChange={() => onDirty(true)}
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        try {
          if (await save({ type: 'scoring', settings: readScoring(new FormData(e.currentTarget)) }))
            onDirty(false);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <JungleFields settings={settings} section="scoring" disabled={busy} />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      <div className="button-row registration-actions">
        <button className="button subtle" disabled={busy}>
          儲存計分
        </button>
      </div>
    </form>
  );
}

function EditNames({
  target,
  close,
  update,
}: {
  target: Target | 'add';
  close: () => void;
  update: (names: string[]) => void;
}) {
  const [error, setError] = useState('');
  return (
    <Modal title={target === 'add' ? '新增選手' : '更改姓名'} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const text = String(new FormData(e.currentTarget).get('names'));
          const result =
            target === 'add'
              ? jungleRegistration.safeParse(split(text))
              : jungleName.safeParse(text);
          if (!result.success) return setError(result.error.issues[0].message);
          update(typeof result.data === 'string' ? [result.data] : result.data);
        }}
      >
        {target === 'add' ? (
          <label className="field">
            報名選手（每行一人）
            <textarea name="names" rows={5} required autoFocus />
          </label>
        ) : (
          <label className="field">
            姓名
            <input name="names" defaultValue={target.name} required autoFocus />
          </label>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="button-row">
          <button className="button primary">{target === 'add' ? '新增' : '確定'}</button>
          {target !== 'add' && (
            <button
              type="button"
              className="button danger"
              onClick={() => {
                if (window.confirm(`確定移除「${target.name}」？儲存或分隊後，原手機連結將失效。`))
                  update([]);
              }}
            >
              移除選手
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

// A new poll can change the preview but cannot advance the draft's write revision.
// Reconcile by row ID. A deleted row is never a candidate for re-insertion.
function Changes({
  draft,
  data,
  setDraft,
}: {
  draft: Draft;
  data: DirectorJungleRoster;
  setDraft: (next?: Draft) => void;
}) {
  const { base, edits } = draft;
  const before = base.registration?.rows ?? [];
  const rows = data.registration?.rows ?? [];
  const added = rows.filter((row) => !before.some((old) => old.id === row.id));
  const removed = before.filter((old) => !rows.some((row) => row.id === old.id));
  const changed = rows.filter((row) =>
    before.some((old) => old.id === row.id && old.version !== row.version),
  );
  const switched = !base.registration && !!data.registration;
  return (
    <form
      className="alert jungle-changes"
      key={data.revision}
      onSubmit={(e) => {
        e.preventDefault();
        const choices = new FormData(e.currentTarget);
        const keep = (id: string) =>
          rows.some((row) => row.id === id) && choices.get(id) !== 'current';
        const remove = edits.remove.filter(keep);
        const names = rows.filter((row) => remove.includes(row.id)).map((row) => row.name);
        if (
          names.length &&
          !window.confirm(`確定仍要移除「${names.join('、')}」？儲存或分隊後，原手機連結將失效。`)
        )
          return;
        setDraft({
          ...draft,
          base: data,
          edits: { ...edits, remove, rename: edits.rename.filter((row) => keep(row.id)) },
        });
      }}
    >
      <strong>名單已更新，請核對變更</strong>
      {!!added.length && <div>新加入　{added.map((row) => row.name).join('、')}</div>}
      {!!removed.length && <div>已移除　{removed.map((row) => row.name).join('、')}</div>}
      {changed.map((row) => {
        const old = before.find((prev) => prev.id === row.id)!;
        const proposed = edits.remove.includes(row.id)
          ? '移除'
          : edits.rename.find((edit) => edit.id === row.id)?.name;
        return (
          <div key={row.id}>
            {old.name} → {row.name}
            {proposed && (
              <>
                <label className="checkbox-label">
                  <input type="radio" name={row.id} required value="current" />
                  保留現值　{row.name}
                </label>
                <label className="checkbox-label">
                  <input type="radio" name={row.id} value="draft" />
                  採用草稿　{proposed}
                </label>
              </>
            )}
          </div>
        );
      })}
      {!data.registration && <div>已存名單　{data.roster.join('、')}</div>}
      {switched && (
        <label className="field">
          共用 QR 已啟用，請另行核對草稿
          <textarea readOnly value={draft.text} />
        </label>
      )}
      <div className="button-row registration-actions">
        {!switched && <button className="button subtle">已核對變更</button>}
        <button className="button subtle" type="button" onClick={() => setDraft()}>
          放棄草稿
        </button>
      </div>
    </form>
  );
}

export function JungleRoster({
  data,
  save,
  busy,
  scoringDirty,
  qr,
  alert,
}: {
  data: DirectorJungleRoster;
  save: Save;
  busy: boolean;
  scoringDirty: boolean;
  qr: ReactNode;
  alert: ReactNode;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [editor, setEditor] = useState<Target | 'add'>();
  const [error, setError] = useState('');
  const { registration, revision } = data;
  const { base = data, edits = empty, text = data.roster.join('\n') } = draft ?? {};
  // In manual mode the director can prepare deals while typing. No identity
  // can change until QR is enabled, and the saved names must still match.
  const stale =
    draft &&
    base.revision !== revision &&
    (registration || JSON.stringify(base.roster) !== JSON.stringify(data.roster));
  const disabled = busy || !!stale;
  const rows: Target[] = [
    ...(registration?.rows ?? [])
      .filter((row) => !edits.remove.includes(row.id))
      .map((row) => ({
        id: row.id,
        name: edits.rename.find((edit) => edit.id === row.id)?.name ?? row.name,
      })),
    ...edits.add.map((name, index) => ({ id: 'add-' + index, index, name })),
  ];
  function edit(target: Target | 'add') {
    setError('');
    setDraft(draft ?? { base, edits });
    setEditor(target);
  }
  function update(names: string[]) {
    if (!editor) return;
    const next = structuredClone(edits);
    if (editor === 'add') next.add.push(...names);
    else if (editor.index !== undefined) next.add.splice(editor.index, 1, ...names);
    else {
      next.rename = next.rename.filter((edit) => edit.id !== editor.id);
      if (names.length) next.rename.push({ id: editor.id, name: names[0] });
      else next.remove.push(editor.id);
    }
    setDraft({ base, edits: next });
    setEditor(undefined);
  }
  async function submit(type: 'draw' | 'roster') {
    if (disabled) return;
    setError('');
    if (type === 'draw' && scoringDirty) return setError('請先儲存計分');
    const names = registration ? rows.map((row) => row.name) : split(text);
    if (names.length || !registration || type === 'draw') {
      const result = (type === 'draw' ? jungleRoster : jungleRegistration).safeParse(names);
      if (!result.success) return setError(result.error.issues[0].message);
    }
    if (!draft && registration) setDraft({ base, edits });
    if (
      await save(
        { type, ...(registration ? { edits } : { names }) },
        registration ? base.revision : revision,
      )
    )
      setDraft(undefined);
  }
  async function changeStatus(closed: boolean) {
    if (!draft) setDraft({ base, edits });
    if (await save({ type: 'registration', closed }, base.revision)) {
      if (!draft) setDraft(undefined);
    }
  }
  return (
    <section className="import-export-section registration-roster">
      <div className="registration-row">
        <strong>參賽名單 · {registration ? rows.length : split(text).length} 人</strong>
        <div className="button-row registration-actions">
          {registration ? (
            <>
              {qr}
              <button
                className="button subtle"
                disabled={disabled}
                onClick={() => void changeStatus(!registration.closed)}
              >
                {registration.closed ? '重新開放報名' : '截止報名'}
              </button>
            </>
          ) : (
            <button
              className="button subtle"
              disabled={disabled}
              onClick={() => {
                if (text !== data.roster.join('\n')) return setError('請先儲存名單或放棄草稿');
                if (window.confirm('啟用共用 QR 自助登錄？已存名單會保留，其他選手可接著報名。')) {
                  setError('');
                  setDraft(undefined);
                  void save({ type: 'issue-registration' }, revision);
                }
              }}
            >
              啟用共用 QR
            </button>
          )}
        </div>
      </div>
      {registration ? (
        <div className="club-pair-links">
          {rows.map((row) => (
            <button
              key={row.id}
              className="button subtle"
              aria-haspopup="dialog"
              disabled={disabled}
              title={row.name}
              onClick={() => edit(row)}
            >
              {row.name}
            </button>
          ))}
        </div>
      ) : (
        <label className="field">
          報名選手（每行一人）
          <textarea
            name="names"
            value={text}
            rows={8}
            disabled={busy}
            onChange={(e) => {
              setError('');
              setDraft({ base, edits, text: e.target.value });
            }}
          />
        </label>
      )}
      {editor && (
        <EditNames
          target={editor}
          update={update}
          close={() => {
            if (edits === empty) setDraft(undefined);
            setEditor(undefined);
          }}
        />
      )}
      {stale && !busy && <Changes draft={draft} data={data} setDraft={setDraft} />}
      {alert}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="button-row registration-actions">
        {registration && (
          <button className="button subtle" disabled={disabled} onClick={() => edit('add')}>
            新增選手
          </button>
        )}
        <button className="button subtle" disabled={disabled} onClick={() => void submit('roster')}>
          儲存名單
        </button>
        <button className="button primary" disabled={disabled} onClick={() => void submit('draw')}>
          隨機分 4 人隊並暗抽間諜
        </button>
        {draft && !stale && !editor && (
          <button
            className="button subtle"
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setError('');
            }}
          >
            放棄草稿
          </button>
        )}
      </div>
    </section>
  );
}
