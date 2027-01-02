'use client';

import { useState } from 'react';
import ClubPage from '@/app/club/page';
import { ScorecardPreview, type WaitingPreview } from '@/app/club/scorecard-preview';
import { MatchStatus } from '@/components/competition-widgets';
import { PairDisplayName } from '@/components/pair-display-name';
import '@/public/lab/tablet-waiting.css';

const view = {
  id: 'lab-tablet', name: '主盃初賽', kind: 'teams', gameMode: 'bridge',
  mode: 'table', deviceLabel: '第 1 桌 · 開室', pair: 'table-1', pairName: '',
  status: 'live', round: 0, roundLabel: '0', phase: undefined, role: null,
  assignment: undefined, maxBoardNumber: undefined, boards: [],
  guide: null, tableGuide: null, locked: false, accepted: false, finalized: false, reviewVersion: '',
  names: { ns: '山嵐聯隊', ew: '海風俱樂部' },
} satisfies WaitingPreview['view'];

const teams = [
  { side: '南北', name: view.names.ns, players: ['林初晴', '何雲澈', '蘇曉岳', '方庭松', '葉青禾', '陸映川'] },
  { side: '東西', name: view.names.ew, players: ['余沐洋', '江晴帆', '許晨汐', '周予澄', '沈映潮', '杜海禾'] },
];

function WaitingCard() {
  return (
    <section className="panel club-section club-team-card waiting-card">
      <div className="round-workflow-heading">
        <h2>{view.name}</h2>
        <MatchStatus state="尚未開始" badge />
      </div>
      <div className="club-matchup">
        {teams.map(({ side, name, players }) => (
          <section className="waiting-team" key={side}>
            <h3>
              <span className="club-seat-label">{side}</span>
              <PairDisplayName name={name} />
            </h3>
            <ul className="waiting-roster">
              {players.map(player => <li key={player}>{player}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </section>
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
      <ScorecardPreview.Provider value={{ view, card: after ? <WaitingCard /> : undefined }}>
        <ClubPage />
      </ScorecardPreview.Provider>
    </div>
  );
}
