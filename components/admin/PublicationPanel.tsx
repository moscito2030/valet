import { Modal } from '../event-dialogs';
import { unfinishedHands } from '@/lib/board-in-play';
import { PairNames } from '../pair-names';
import { PairScoringSettings } from '../pair-scoring-settings';
import { TeamScoringSettings } from '../team-scoring-settings';
import { awardPlacesFor, hasDirectionalAwards } from '@/lib/awards';
import { knockoutBoardGroups } from '@/lib/knockout-display';
import { publicationGroups } from '@/lib/board-publication-ready';
import { displayedBoardRange } from '@/lib/board-navigation';
import { boardPublicationFlag, teamBoardPublication } from '@/lib/board-publication';
import { Fragment, useState } from 'react';

import { AdminEvent } from '../scoreboard-shared';

type Props = {
  section?: 'information' | 'boards' | 'all';
  busy: boolean;
  event: AdminEvent;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

const items = [['vp', 'VP'], ['contract', '合約'], ['hands', '牌型']] as const;

function PublicationTimingForm({ knockout, timing, busy, save }: Pick<Props, 'busy' | 'save'> & {
  knockout?: boolean;
  timing: NonNullable<AdminEvent['publicTiming']>;
}) {
  const [draft, setDraft] = useState(timing);
  const switching = items.some(([key]) => timing[key] === 'manual' && draft[key] !== 'manual');
  return (
    <form className="import-export-section publication-timing" onSubmit={(e) => {
      e.preventDefault();
      void save({ action: 'public-timing', ...draft, reason: '設定公開時機' });
    }}>
      <div className="form-grid">
        {items.map(([item, label]) => (
          <label className="field" key={item}>
            {knockout && item === 'vp' ? 'IMP' : label}
            <select name={item} value={draft[item]} disabled={busy}
              onChange={(e) => setDraft({ ...draft, [item]: e.target.value })}>
              <option value="manual">手動公開</option>
              <option value="round">一圈打完公開</option>
              <option value="board">兩桌可比即公開</option>
            </select>
          </label>
        ))}
      </div>
      {switching && (
        <p className="footnote" role="status">
          儲存後立即套用。若牌桌提前送分，牌型或成績可能提早公開。
        </p>
      )}
      {items.some(([key]) => draft[key] !== 'manual') && (
        <p className="footnote">已排定的最後一圈仍須手動確認公開。</p>
      )}
      <button className="button subtle" disabled={busy}>儲存公開時機</button>
    </form>
  );
}

export function PublicationPanel({
  section = 'all',
  busy,
  event,
  save,
}: Props) {
  const [warning, setWarning] = useState<{ label: string; payload: Record<string, unknown> }>();
  const waiting = section !== 'information' && event.canDirect ? unfinishedHands(event) : undefined;
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const schedule = event.knockout ? knockoutBoardGroups(event.knockout, true) : [];
  const groups = publicationGroups(event);
  const grids = (publication ? items : [['hands', '']] as const).map(([item, label]) => ({
    item, label: event.knockout && item === 'vp' ? 'IMP' : label,
    groups: publication ? groups.flatMap(group => publication.flagGroups(group, item)) : groups,
  })).filter(grid => grid.groups.length);
  return (
    <>
      {section !== 'boards' && <>
      <TeamScoringSettings event={event} busy={busy} save={save} />
      <PairScoringSettings event={event} busy={busy} save={save} />
      {event.canDirect && <form className="import-export-section" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save({ action: 'settings', status: event.status, danmakuDefaultEnabled: form.get('danmakuDefaultEnabled') === 'on', showScoreCandles: form.get('showScoreCandles') === 'on', reason: '設定 K 棒與彈幕' });
      }}>
        <h4>ドパガキ限定</h4>
        <label className="checkbox-label">
          <input type="checkbox" name="showScoreCandles" key={String(event.showScoreCandles !== false)} defaultChecked={event.showScoreCandles !== false} disabled={busy} />
          展示 K 棒
        </label>
        <p className="footnote">適用於雙人賽。</p>
        <label className="checkbox-label">
          <input type="checkbox" name="danmakuDefaultEnabled" key={String(!!event.danmakuDefaultEnabled)} defaultChecked={!!event.danmakuDefaultEnabled} disabled={busy} />
          彈幕預設啟動
        </label>
        <p className="footnote">牌型公開後播放，觀眾可自行關閉。</p>
        <button className="button subtle" disabled={busy}>儲存 K 棒與彈幕設定</button>
      </form>}
      {event.canDirect && <form className="import-export-section" onSubmit={(e) => {
        e.preventDefault();
        void save({ action: 'settings', status: event.status, audienceRefreshSeconds: Number(new FormData(e.currentTarget).get('audienceRefreshSeconds')), reason: '設定觀眾端刷新頻率' });
      }}>
        <h4>觀眾端自動更新</h4>
        <label className="field">基本刷新間隔
          <select name="audienceRefreshSeconds" key={event.audienceRefreshSeconds ?? 30} defaultValue={event.audienceRefreshSeconds ?? 30} disabled={busy}>
            {[15, 30, 60, 120].map(seconds => <option key={seconds} value={seconds}>{seconds} 秒{seconds === 30 ? '（預設）' : ''}</option>)}
          </select>
        </label>
        <p className="footnote">套用於此賽段的觀眾計分版。</p>
        <button className="button subtle" disabled={busy}>儲存刷新間隔</button>
      </form>}

      {event.canDirect && (
        <form
          className="event-identity-form"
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
            開始日期
            <input name="date" type="date" required defaultValue={event.date} />
          </label>
          <label className="field">
            結束日期（選填）
            <input name="endDate" type="date" defaultValue={event.endDate ?? ''} />
          </label>
          <p className="footnote">單日賽段可將結束日期留空。</p>
          <label className="field">
            賽場位置（選填）
            <input
              name="venueOverride"
              maxLength={80}
              defaultValue={event.venueOverride ?? ''}
              placeholder="例如：704"
            />
          </label>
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
      {event.canDirect && event.kind === 'pairs' && event.participants.length > 0 && (
        <PairNames participants={event.participants} busy={busy} save={save} />
      )}
      </>}
      {section !== 'information' && event.canDirect && (
        <>
          {event.kind === 'pairs' && <>
            <h4>依牌組公開牌型</h4>
            <p>
              按牌號公開或隱藏整組牌型。這副牌打完並公開牌型後，各桌成績才會顯示並計入排名。牌組由 PBN
              指定，未指定時依每圈牌數自動分組。已下載的牌型無法收回。
            </p>
          </>}
          {publication && <PublicationTimingForm knockout={!!event.knockout}
            key={`${event.id}:${Object.values(publication.timing).join(':')}`}
            timing={publication.timing} busy={busy} save={save}
          />}
          {warning && (
            <Modal title="確定提前公開牌型？" onClose={() => setWarning(undefined)}>
              <p>牌號 {warning.label} 還沒打完，現在公開會洩題。已下載的牌型無法收回。</p>
              <div className="button-row">
                <button className="button subtle" onClick={() => setWarning(undefined)}>取消</button>
                <button className="button primary" disabled={busy} onClick={() => {
                  setWarning(undefined);
                  void save({ ...warning.payload, confirmEarly: true });
                }}>確認公開</button>
              </div>
            </Modal>
          )}
          {grids.map(({ item, label: itemLabel, groups }) => (
            <Fragment key={item}>
              {itemLabel && <h4>{itemLabel}</h4>}
              <div className="publication-grid">
                {groups.map((group) => {
                  const b = group[0];
                  const selected = group.some(board => board[boardPublicationFlag[item]] === true);
                  const mixed = selected && group.some(board => board[boardPublicationFlag[item]] !== true);
                  const manual = item === 'hands' && (!publication || publication.timing.hands === 'manual');
                  const unfinished = manual ? group.filter(board => waiting?.has(board.number)) : [];
                  const ready = !publication || publication.eligible(b.number, item) || publication.isPublic(b, item);
                  const state = !ready && publication?.timing[item] === 'manual' ? '共用牌仍在使用' : !selected ? '隱藏中' : !ready ? '待公開' : mixed ? '部分公開' : '已公開';
                  const prefix = schedule.find(g => g.boards.includes(b.number))?.label;
                  const label = (prefix ? prefix + ' · ' : '') + displayedBoardRange(group.map(board => board.number), event, !event.knockout);
                  return (
                    <button
                      key={b.number}
                      disabled={busy || (!ready && !selected && !unfinished.length)}
                      aria-pressed={mixed ? 'mixed' : selected}
                      className={`button ${selected && ready ? 'primary' : 'subtle'}`}
                      onClick={() => {
                        const payload = {
                          action: 'board-publication',
                          ...(event.kind === 'teams' ? { item } : {}),
                          board: b.number,
                          published: !selected,
                          reason: `牌 ${label} ${selected ? '隱藏' : '公開'}${itemLabel || '成績與牌型'}`,
                        };
                        if (!selected && unfinished.length) {
                          const range = displayedBoardRange(unfinished.map(board => board.number), event, !event.knockout);
                          setWarning({ label: prefix ? `${prefix} · ${range}` : range, payload });
                        } else void save(payload);
                      }}
                    >
                      {label} · {state}
                    </button>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </>
      )}
      {section !== 'boards' && <>
      <form
        className="setting-row event-description-settings"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void save({
            action: 'settings',
            status: event.status,
            ...(hasDirectionalAwards(event) ? { awardPlacesNS: Number(form.get('awardPlacesNS')), awardPlacesEW: Number(form.get('awardPlacesEW')) } : { awardPlaces: Number(form.get('awardPlaces')) }),
            awardDescription: String(form.get('awardDescription') ?? ''),
            winAward: { enabled: form.get('winAwardEnabled') === 'true', win: Number(form.get('winAwardWin')), loss: Number(form.get('winAwardLoss')), draw: Number(form.get('winAwardDraw')) },
            movementDescription: String(form.get('movementDescription') ?? ''),
            reason: '設定給獎與賽程說明',
          });
        }}
      >
        {(hasDirectionalAwards(event) ? ['NS', 'EW'] : ['']).map(side => (
          <label className="field" key={side}>
            {side && side + ' '}給獎至第幾名（0 表示不給獎）
            <input key={awardPlacesFor(event, side)} name={'awardPlaces' + side} type="number" min="0" max="32" required defaultValue={awardPlacesFor(event, side)} />
          </label>
        ))}
        <label className="field">
          勝場獎統計
          <select name="winAwardEnabled" key={String(event.winAward?.enabled)} defaultValue={String(event.winAward?.enabled ?? false)}>
            <option value="false">關閉</option><option value="true">開啟</option>
          </select>
        </label>
        <div className="form-grid">
          {([['Win', '勝', event.winAward?.win ?? 2], ['Draw', '和', event.winAward?.draw ?? 1], ['Loss', '負', event.winAward?.loss ?? 0]] as const).map(([key, label, value]) => (
            <label className="field" key={key}>每{label}一圈的獎勵倍數
              <input key={value} name={'winAward' + key} type="number" min="0" max="10000" step="any" required defaultValue={value} />
            </label>
          ))}
        </div>
        <p className="footnote">勝場獎與總排名無關。例：勝/和/負設為 2/1/0，或 2/0/0。</p>
        <label className="field">
          給獎內容
          <textarea
            name="awardDescription"
            maxLength={2000}
            defaultValue={event.awardDescription ?? ''}
          />
        </label>
        <label className="field">
          賽程編排說明
          <textarea
            name="movementDescription"
            maxLength={4000}
            defaultValue={event.movementDescription ?? ''}
          />
        </label>
        <button className="button subtle" disabled={busy}>
          儲存給獎與賽程說明
        </button>
      </form>
      </>}
      {section !== 'information' && event.canDirect && (
        <section className="import-export-section" aria-label="封存賽段">
          <h3>封存賽段</h3>
          <p>{event.stageArchived ? '此賽段已封存，僅裁判可見。' : '封存後僅裁判可見，觀眾、賽務與收分裝置無法存取；不影響同賽事其他賽段。'}</p>
          <button type="button" className="button subtle" disabled={busy} onClick={() => {
            if (!event.stageArchived && !window.confirm('封存此賽段？觀眾、賽務與收分裝置將無法存取，裁判可隨時解除封存。')) return;
            void save({action:'stage-archive', archived:!event.stageArchived, reason:event.stageArchived ? '解除封存賽段' : '封存賽段'});
          }}>{event.stageArchived ? '解除封存賽段' : '封存賽段'}</button>
        </section>
      )}
    </>
  );
}
