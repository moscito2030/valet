import { matchRecords } from '@/lib/match-records';
import { canSetupSeats } from '@/lib/club-seats';
import { ChicagoSettings } from '../chicago-settings';
import { StageDateFields } from '../event-calendar';
import { PairNames } from '../pair-names';
import { PairScoringSettings } from '../pair-scoring-settings';
import { TeamScoringSettings } from '../team-scoring-settings';
import { awardPlacesFor, hasDirectionalAwards } from '@/lib/awards';
import { sideNames } from '@/lib/board-labels';
import type { AdminEvent } from '../scoreboard-shared';

type Props = {
  busy: boolean;
  jungleScoring?: React.ReactNode;
  event: AdminEvent;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

// Textareas normalize line endings to LF. Keep the stored prefix verbatim
// when a director appends a note, and omit untouched fields from the patch.
function editedText(value: FormDataEntryValue | null, original = '') {
  const text = String(value ?? '');
  const normalized = original.replace(/\r\n?/g, '\n');
  if (text === normalized) return undefined;
  return text.startsWith(normalized) ? original + text.slice(normalized.length) : text;
}

export function InformationPanel({ busy, event, save, jungleScoring }: Props) {
  const seats = event.club?.seats && canSetupSeats(event) ? event.club.seats : undefined;
  return (
    <>
      {event.canDirect && (
        <form
          className="import-export-section event-identity-form"
          key={`${event.stageName}-${event.date}-${event.endDate}-${event.venueOverride}`}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void save({
              action: 'settings',
              status: event.status,
              stageName: String(form.get('name')),
              venueOverride: String(form.get('venueOverride') ?? '').trim() || null,
              date: String(form.get('date')),
              endDate: String(form.get('endDate')) || null,
              reason: '修改賽段資訊',
            });
          }}
        >
          <h4>賽段資訊</h4>
          <div className="form-grid">
            <label className="field">
              賽段名稱
              <input
                name="name"
                minLength={1}
                maxLength={80}
                required
                defaultValue={event.stageName}
              />
            </label>
            <label className="field">
              賽場位置（選填）
              <input
                name="venueOverride"
                maxLength={80}
                defaultValue={event.venueOverride ?? ''}
                placeholder="例如：704"
              />
            </label>
            <StageDateFields date={event.date} endDate={event.endDate} describedBy="stage-date-help" />
          </div>
          <p className="footnote" id="stage-date-help">單日賽段可將結束日期留空。</p>
          <button className="button subtle" disabled={busy}>
            儲存賽段資訊
          </button>
        </form>
      )}
      <p className="footnote">
        賽事名稱、主辦單位與場館，請至{' '}
        <a
          href={`/?competition=${encodeURIComponent(event.parentEventId!)}`}
        >
          賽事主頁
        </a>{' '}
        編輯。
      </p>
      {event.canDirect && event.kind === 'pairs' && (seats || event.participants.length > 0) && (
        <PairNames participants={event.participants} seats={seats} busy={busy} save={save} />
      )}
      <StageSettings key={event.teamFormat === 'jungle' ? event.id : event.revision} jungleScoring={jungleScoring} busy={busy} event={event} save={save} />
    </>
  );
}

function StageSettings({ busy, event, save, jungleScoring }: Props) {
  const isPairs = event.kind === 'pairs';
  const jungle = event.teamFormat === 'jungle';
  return (
    <>
      {jungle ? jungleScoring : event.chicago ? <ChicagoSettings section="scoring" event={event} busy={busy} save={save} /> : <>
      <TeamScoringSettings event={event} busy={busy} save={save} />
      <PairScoringSettings event={event} busy={busy} save={save} />
      </>}
      <form
        className="import-export-section event-description-settings"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void save({
            action: 'settings',
            status: event.status,
            ...(!jungle && {
              ...(hasDirectionalAwards(event)
                ? { awardPlacesNS: Number(form.get('awardPlacesNS')), awardPlacesEW: Number(form.get('awardPlacesEW')) }
                : { awardPlaces: Number(form.get('awardPlaces')) }),
              awardDescription: editedText(form.get('awardDescription'), event.awardDescription),
            }),
            movementDescription: editedText(form.get('movementDescription'), event.movementDescription),
            reason: jungle ? '設定賽程說明' : '設定給獎與賽程說明',
          });
        }}
      >
        {!jungle && (hasDirectionalAwards(event) ? (['NS', 'EW'] as const) : ([''] as const)).map(side => (
          <label className="field" key={side}>
            {side && sideNames[side] + ' '}給獎至第幾名（0 表示不給獎）
            <input key={awardPlacesFor(event, side)} name={'awardPlaces' + side} type="number" min="0" max="32" required defaultValue={awardPlacesFor(event, side)} />
          </label>
        ))}
        {!jungle && <label className="field">
          給獎內容
          <textarea
            name="awardDescription"
            maxLength={2000}
            defaultValue={event.awardDescription ?? ''}
          />
        </label>}
        <label className="field">
          賽程編排說明
          <textarea
            key={event.movementDescription}
            name="movementDescription"
            maxLength={4000}
            defaultValue={event.movementDescription ?? ''}
          />
        </label>
        <button className="button subtle" disabled={busy}>
          {jungle ? '儲存賽程說明' : '儲存給獎與賽程說明'}
        </button>
      </form>
      {!event.chicago && event.canDirect && <form className="import-export-section" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save({
          action: 'settings',
          status: event.status,
          danmakuDefaultEnabled: form.get('danmakuDefaultEnabled') === 'on',
          ...(isPairs && { showScoreCandles: form.get('showScoreCandles') === 'on' }),
          reason: isPairs ? '設定 K 棒與彈幕' : '設定彈幕',
        });
      }}>
        <h4>{isPairs && 'K 棒與'}彈幕（ドパガキ限定）</h4>
        {isPairs && (
          <>
            <label className="checkbox-label">
              <input type="checkbox" name="showScoreCandles" key={String(event.showScoreCandles !== false)} defaultChecked={event.showScoreCandles !== false} disabled={busy} />
              展示 K 棒
            </label>
            <p className="footnote">適用於雙人賽。</p>
          </>
        )}
        <label className="checkbox-label">
          <input type="checkbox" name="danmakuDefaultEnabled" key={String(!!event.danmakuDefaultEnabled)} defaultChecked={!!event.danmakuDefaultEnabled} disabled={busy} />
          彈幕預設啟動
        </label>
        <p className="footnote">牌型公開後播放，觀眾可自行關閉。</p>
        <button className="button subtle" disabled={busy}>{isPairs ? '儲存 K 棒與彈幕設定' : '儲存彈幕設定'}</button>
      </form>}
      {!jungle && !event.chicago && event.participants.length > 0 && (
        <table className="match-records" aria-label="勝和負場數">
          <thead>
            <tr><th>{event.kind === 'teams' ? '隊伍' : '搭檔'}</th><th>勝</th><th>和</th><th>負</th></tr>
          </thead>
          <tbody>
            {matchRecords(event).map(row => (
              <tr key={row.id}>
                <td title={row.name}>{row.group && (row.group === 'NS' ? '南北 · ' : '東西 · ')}{row.name}</td>
                <td>{row.win}</td><td>{row.draw}</td><td>{row.loss}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
