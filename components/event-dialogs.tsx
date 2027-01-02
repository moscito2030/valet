'use client';
import { useRouter } from 'next/navigation';
import { rememberRegistrationLink, type RegistrationLink } from './admin/registration-link';
import { directionLabels } from './admin/direction-labels';
import { TeamScoringFields, teamScoringPayload } from './team-scoring-settings';
import { ChicagoFields, readChicagoConfig } from './chicago-settings';
import { seatCountProblem } from '@/lib/club-seats';
import { JungleFields, readSettings } from './jungle/Settings';
import type { Kind } from '@/lib/model';
import { Info, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { StageDateFields } from './event-calendar';
import { api } from './scoreboard-shared';
import { reportWriteError } from './admin/write-conflict';
export function Modal({
  title,
  children,
  closeLabel,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  closeLabel?: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={(e) => {
        // React also delivers a nested dialog's Escape to its parent.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div className="modal-heading">
        <h2>{title}</h2>
        <button
          className={closeLabel ? 'button subtle' : 'icon-button'}
          aria-label={closeLabel ?? '關閉'}
          onClick={onClose}
        >
          {closeLabel ?? <X size={20} />}
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function CreateCompetitionDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title="建立賽事" onClose={onClose}><form onSubmit={async e => {
    e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setError('');
    try {
      const result = await api<{ id: string }>('/api/competitions', { method: 'POST', body: JSON.stringify({ name: form.get('name'), venue: form.get('venue') }) });
      await onCreated(result.id);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }}>
    <p>先保存賽事共用資訊，之後再新增賽段、名單與賽程。</p>
    <label className="field">賽事名稱<input name="name" required minLength={2} maxLength={80} /></label>
    <label className="field">場館（選填）<input name="venue" maxLength={80} placeholder="例如：臺灣大學 第二學生活動中心" /></label>
    {error && <p className="error-text" role="alert">{error}</p>}
    <button className="button primary full" disabled={busy}>{busy ? '建立中…' : '建立賽事'}</button>
  </form></Modal>;
}

function OpenRegistrationAdmin({ link }: { link: RegistrationLink }) {
  const router = useRouter();
  useEffect(() => {
    rememberRegistrationLink(link);
    router.push('/?event=' + encodeURIComponent(link.id));
  }, [link, router]);
  return <p role="status">正在開啟公開報名 QR…</p>;
}

export function CreateStageDialog({
  onClose,
  onCreated,
  onRefresh,
  competition,
}: {
  onClose: () => void;
  onCreated: (id: string) => Promise<void>;
  onRefresh: (signal?: AbortSignal) => Promise<void>;
  competition: import('@/lib/model').CompetitionInfo;
}) {
  const [kind, setKind] = useState<Kind | 'jungle'>('teams'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [method, setMethod] = useState('mp');
  const [rankingMode, setRankingMode] = useState<'single' | 'double'>('single');
  const [gameMode, setGameMode] = useState<'bridge' | 'minibridge' | 'chicago'>('bridge');
  const [registration, setRegistration] = useState<'manual' | 'seat' | 'open'>('manual');
  const [issued, setIssued] = useState<RegistrationLink>();
  const pairs = gameMode === 'chicago' || kind === 'pairs';
  async function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    setBusy(true);
    setError('');
    try {
      const chicago = gameMode === 'chicago' ? readChicagoConfig(form) : null;
      if (chicago && !chicago.success) return setError(chicago.error.issues[0].message);
      const count = pairs && registration === 'seat' ? Number(form.get('seatCount')) : undefined;
      if (count !== undefined) {
        const problem = seatCountProblem(count, !!chicago, !chicago && rankingMode === 'double');
        if (problem) return setError(problem);
      }
      const stage = {
        gameMode,
        seatCount: count,
        ...(pairs && registration === 'open' && {
          clubOpenRegistrationMaxPairs: Number(form.get('maxPairs')),
        }),
        ...(chicago ? { kind: 'pairs', chicago: chicago.data } : {
          kind: kind === 'jungle' ? 'teams' : kind,
          ...(kind === 'jungle' ? {
            teamFormat: 'jungle', jungle: readSettings(form),
            ...(form.get('jungleEntry') === 'open' && { jungleOpenRegistration: true }),
          } : {}),
          ...(kind === 'teams' ? teamScoringPayload(form) : {}),
          ...(kind === 'pairs' ? { rankingMode } : {}),
          pairMethod: kind === 'pairs' ? method : 'mp',
          neuberg: kind === 'pairs' && method === 'mp' && form.get('neuberg') === 'true',
          trim: kind === 'pairs' && method !== 'mp' ? form.get('trim') : 'none',
        }),
        name: form.get('name'),
        date: form.get('date'),
        ...(form.get('endDate') ? { endDate: form.get('endDate') } : {}),
        venue: '',
        ...(String(form.get('venueOverride') ?? '').trim() ? { venueOverride: String(form.get('venueOverride')).trim() } : {}),
        names: [],
      };
      const res = await api<{ id: string } & Partial<RegistrationLink>>(`/api/competitions/${competition.id}/stages`, {
        method: 'POST',
        body: JSON.stringify({ stage, revision: competition.revision }),
      });
      if (res.path && res.issueVersion) {
        setIssued({ id: res.id, path: res.path, issueVersion: res.issueVersion });
      } else await onCreated(res.id);
    } catch (e) {
      await reportWriteError(e, onRefresh, setError);
    } finally {
      setBusy(false);
    }
  }
  if (issued) return <OpenRegistrationAdmin link={issued} />;
  return (
    <Modal title="新增賽段" onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">
          橋牌模式
          <select
            value={gameMode}
            onChange={(e) => {
              setGameMode(e.target.value as typeof gameMode);
              if (kind === 'jungle') setKind('teams');
            }}
          >
            <option value="bridge">一般橋牌</option>
            <option value="minibridge">迷你橋牌</option>
            <option value="chicago">芝加哥（俱樂部收分）</option>
          </select>
        </label>
        {gameMode === 'minibridge' && <p>五種花色 × 一線/成局，共 10 種合約；無身價、不加倍。</p>}
        <p>
          {competition.name} · {competition.venue || '未填地點'}
          <br />
          此賽段使用獨立日期、名單、賽制與成績。
        </p>
        {gameMode === 'chicago' ? <ChicagoFields /> : <>
        <div className="segmented">
          <button
            type="button"
            className={kind === 'teams' ? 'selected' : ''}
            onClick={() => setKind('teams')}
          >
            隊制賽
          </button>
          <button
            type="button"
            className={kind === 'pairs' ? 'selected' : ''}
            onClick={() => setKind('pairs')}
          >
            雙人賽
          </button>
          {gameMode === 'bridge' && <button type="button" className={kind === 'jungle' ? 'selected' : ''}
            onClick={() => setKind('jungle')}>叢林盃</button>}
        </div>
        {kind === 'jungle' && <JungleFields />}
        {kind === 'teams' && <TeamScoringFields allowKnockout />}
        {kind === 'pairs' && (
          <div className="form-grid create-details-grid">
            <div className="field">
              <div className="scoring-label">
                <label htmlFor="create-scoring-mode">計分模式</label>
                <button
                  type="button"
                  className="scoring-info-button"
                  aria-label="計分模式說明"
                  popoverTarget="create-scoring-help"
                >
                  <Info size={16} />
                </button>
              </div>
              <select
                id="create-scoring-mode"
                aria-label="計分模式"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                <option value="mp">MP 百分比</option>
                <option value="crossimp">CrossIMP</option>
                <option value="butler">ButlerIMP</option>
              </select>
            </div>
            <label className="field">
              <span className="scoring-label">去頭去尾</span>
              <select name="trim" disabled={method === 'mp'} defaultValue="none">
                <option value="none">不去除</option>
                <option value="one">最高、最低各去一筆</option>
                <option value="ten-percent">最高、最低各去 10%（向下取整）</option>
              </select>
            </label>
            {method === 'mp' && <label className="field create-details-wide">
              Neuberg 修正
              <select name="neuberg" defaultValue="false">
                <option value="false">關閉：依各副實際滿分計算</option>
                <option value="true">開啟：統一各副滿分</option>
              </select>
              <small>各副比較桌數不同時修正 MP；不足兩筆有效成績不計分。</small>
            </label>}
            <div
              id="create-scoring-help"
              popover="auto"
              className="scoring-help"
              role="dialog"
              aria-label="計分模式說明"
            >
              <div className="scoring-help-heading">
                <strong>計分模式說明</strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="關閉計分模式說明"
                  popoverTarget="create-scoring-help"
                  popoverTargetAction="hide"
                >
                  <X size={16} />
                </button>
              </div>
              <p>
                <strong>MP：</strong>比較各桌成績，以百分比計分。
              </p>
              <p>
                <strong>Butler：</strong>樣本算術平均取最近 10 分（恰為 5
                時遠離零），各桌與此基準分比較 IMP。
              </p>
              <p>
                <strong>CrossIMP：</strong>每桌對其他桌的 IMP 取平均。
              </p>
              <p>
                去尾僅影響比較樣本，所有有效桌次仍計分；樣本少於三筆不去尾。IMP 排名採累計總分。
              </p>
            </div>
          </div>
        )}
        </>}
        <label className="field">
          新賽段名稱
          <input
            name="name"
            required
            minLength={2}
            maxLength={80}
            placeholder="例如：上午場"
          />
        </label>
        <div className="form-grid create-details-grid">
          <StageDateFields describedBy="create-date-help" />
          <p className="footnote create-details-help" id="create-date-help">單日比賽只需填開始日期。</p>
          <label className="field create-details-wide">
            賽場位置（選填）
            <input name="venueOverride" maxLength={80} placeholder="例如：704" />
          </label>
        </div>
        {gameMode !== 'chicago' && kind === 'pairs' && <label className="field">排名方式
          <select value={rankingMode} onChange={e => setRankingMode(e.target.value as 'single' | 'double')}>
            <option value="single">Single Winner（合併排名）</option>
            <option value="double">Double Winner（南北/東西分別排名）</option>
          </select>
          <span className="footnote">建立後再至裁判「賽程與牌局管理 → 指定賽程編排」選擇具體編排、圈數與每圈牌數。</span>
        </label>}
        {pairs && <>
          <label className="field">俱樂部收分 · 登錄方式
            <select value={registration} onChange={e => setRegistration(e.target.value as typeof registration)}>
              <option value="manual">裁判輸入名單</option>
              <option value="seat">位子 QR</option>
              <option value="open">自由報名＋配對區</option>
            </select>
          </label>
          {registration === 'seat' && <label className="field">
            位子數
            <input name="seatCount" type="number" required
              min={gameMode === 'chicago' ? 2 : rankingMode === 'double' ? 6 : 4} max={80} />
          </label>}
          {registration === 'open' && <label className="field">
            最大搭檔數
            <input name="maxPairs" type="number" required min={1} max={80} defaultValue={20} />
          </label>}
        </>}
        {kind === 'jungle' && !pairs && (
          <label className="field">登錄方式
            <select name="jungleEntry" defaultValue="manual">
              <option value="manual">裁判輸入名單</option>
              <option value="open">共用 QR 自助登錄</option>
            </select>
          </label>
        )}
        {kind !== 'jungle' && (!pairs || registration === 'manual') && <p className="footnote">
          {gameMode === 'chicago' ? '建立後至裁判後台設定參賽名單，再產生第一圈配對。'
            : '先建立空賽段，不需填名單或人數，也不產生牌號或桌次；進入賽段後至裁判「賽程與牌局管理」，先設定名單，再一起設定圈數、每圈牌數與編排，預覽並套用後才能開始收分。'}
        </p>}
        {error && (
          <p className="error-text" role="alert">
            {directionLabels(error)}
          </p>
        )}
        <button className="button primary full" disabled={busy}>
          {busy ? '建立中…' : '建立賽段'}
        </button>
      </form>
    </Modal>
  );
}
