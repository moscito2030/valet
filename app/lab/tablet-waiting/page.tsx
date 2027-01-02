'use client';

import { useState } from 'react';
import ClubPage from '@/app/club/page';
import { ClubFooterLinks } from '@/app/club/footer-links';
import { ScorecardPreview, type WaitingPreview } from '@/app/club/scorecard-preview';
import '@/public/lab/tablet-waiting.css';

const view = {
  id: 'lab-tablet', name: '主盃初賽', kind: 'teams', gameMode: 'bridge',
  mode: 'table', deviceLabel: '第 1 桌 · 開室', pair: 'table-1', pairName: '',
  status: 'live', round: 0, roundLabel: '0', phase: undefined, role: null,
  assignment: undefined, maxBoardNumber: undefined, boards: [],
  guide: null, tableGuide: null, locked: false, accepted: false, finalized: false, reviewVersion: '',
  names: { ns: '山嵐聯隊', ew: '海風俱樂部' },
} satisfies WaitingPreview['view'];

const assignment = { ns: 't1', ew: 't7' };
const teams = [
  { side: 'ns', label: '南北', players: ['林初晴', '何雲澈', '蘇曉岳', '方庭松', '葉青禾', '陸映川'] },
  { side: 'ew', label: '東西', players: ['余沐洋', '江晴帆', '許晨汐', '周予澄', '沈映潮', '杜海禾'] },
] as const;

function WaitingScreen() {
  return (
    <main className="club-page">
      <header className="club-page-heading">
        <h1>{view.deviceLabel}</h1>
        <p className="club-event-name">{view.name} · 第 1 圈 · 尚未開始</p>
      </header>
      <section className="panel seating-panel waiting-card">
        <div className="seating-rows">
          {teams.map(({ side, label, players }) => (
            <section className="seating-row" key={side} aria-label={label}>
              <h2>
                {label} <b>{assignment[side].toUpperCase()}</b> <b className="seating-team-name">{view.names[side]}</b>
              </h2>
              <p className="waiting-roster">{players.join('、')}</p>
            </section>
          ))}
        </div>
      </section>
      <button type="button" className="button subtle device-qr" aria-disabled="true">裝置 QR</button>
      <ClubFooterLinks eventId={undefined} />
    </main>
  );
}

export default function TabletWaitingPage() {
  const [after, setAfter] = useState(true);
  return (
    <div className={after ? 'waiting-after' : undefined}>
      <div className="segmented waiting-comparison" role="group" aria-label="待機畫面對照">
        <button type="button" className={!after ? 'selected' : ''} aria-pressed={!after}
          onClick={() => setAfter(false)}>修改前</button>
        <button type="button" className={after ? 'selected' : ''} aria-pressed={after}
          onClick={() => setAfter(true)}>修改後</button>
      </div>
      {after ? <WaitingScreen /> : (
        <ScorecardPreview.Provider value={{ view }}>
          <ClubPage />
        </ScorecardPreview.Provider>
      )}
    </div>
  );
}
