'use client';

import { useState } from 'react';
import { PairDisplayName } from '@/components/pair-display-name';

const teams = [
  { side: '南北', name: '山嵐聯隊', color: 'var(--team-home)' },
  { side: '東西', name: '海風俱樂部', color: 'var(--team-away)' },
];

export default function TabletWaitingPage() {
  const [seated, setSeated] = useState(false);

  return (
    <main className="club-page club-seating" style={{ fontFamily: 'var(--font-numeric)' }}>
      <header className="club-page-heading">
        <h1>第 1 桌 · 開室</h1>
      </header>
      <div className="seating-panel" style={{ paddingTop: 0 }}>
        <dl className="seating-rows" style={{ marginTop: 0 }}>
          {teams.map(({ side, name, color }) => (
            <div key={side} className="seating-row" style={{
              display: 'flex', alignItems: 'center', color, fontSize: 'clamp(30px, 8vw, 48px)', lineHeight: 1.3,
            }}>
              <dt style={{ flex: 'none', fontSize: '0.55em', fontWeight: 600 }}>{side}</dt>
              <dd style={{ margin: '0 0 0 0.75em', fontWeight: 700 }}>
                <PairDisplayName name={name} />
              </dd>
            </div>
          ))}
        </dl>
        <button type="button" className={seated ? 'button subtle full' : 'button primary full'}
          onClick={() => setSeated(!seated)}>
          {seated ? '更改入座' : '入座完成'}
        </button>
      </div>
    </main>
  );
}
