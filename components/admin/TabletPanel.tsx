'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { taipeiDateTime } from '@/lib/date-range';
import type { TabletStatus } from '@/lib/storage/tablets';
import { pairingOrder } from '@/lib/table-device';
import { api } from '../scoreboard-shared';

type Status = { tablets: TabletStatus[] };
const clearAfterMs = 3000;

function Scanner({ onCode, onError }: { onCode: (code: string) => void; onError: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const scan = useEffectEvent(onCode);
  const failed = useEffectEvent(onError);
  useEffect(() => {
    const player = video.current!;
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval>;
    function stop() {
      stopped = true;
      clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (player.srcObject === stream) player.srcObject = null;
    }
    async function start() {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      if (stopped) return stop();
      player.srcObject = stream;
      await player.play();
      const { default: decode } = await import('jsqr');
      if (stopped) return;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let emptySince: number | undefined;
      let lastFrame = 0;
      timer = setInterval(() => {
        if (document.hidden || player.readyState < 2) return;
        const width = Math.min(640, player.videoWidth);
        const height = Math.round(width * player.videoHeight / player.videoWidth);
        if (!width || !height) return;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        ctx.drawImage(player, 0, 0, width, height);
        const qr = decode(ctx.getImageData(0, 0, width, height).data, width, height, { inversionAttempts: 'dontInvert' });
        // Glare, a paused camera or a background tab don't establish that
        // the director moved away. Require a continuous run of empty frames.
        const now = performance.now();
        if (now - lastFrame > 1000) emptySince = undefined;
        lastFrame = now;
        if (qr) {
          emptySince = undefined;
          if (/^VALET:[2-9A-HJKMNP-Z]{6}$/.test(qr.data)) scan(qr.data.slice(6));
        } else if (emptySince === undefined) {
          emptySince = now;
        } else if (now - emptySince >= clearAfterMs) {
          scan('');
        }
      }, 220);
    }
    void start().catch(() => { if (!stopped) failed(); });
    return stop;
  }, []);
  return <video aria-label="掃描平板 QR Code" ref={video} playsInline muted autoPlay />;
}

export function TabletPanel({ id, devices, disabled }: {
  id: string; devices: { key: string; label: string }[]; disabled: boolean;
}) {
  const url = '/api/admin/club/' + encodeURIComponent(id) + '/tablets';
  const tables = pairingOrder(devices);
  const [selected, select] = useState('');
  const current = tables.find(t => t.key === selected) ?? tables[0];
  const [status, setStatus] = useState<TabletStatus[]>([]);
  const [scanning, setScanning] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState('');
  const [readError, setReadError] = useState('');
  const last = useRef('');
  const version = useRef(0);
  const writing = useRef(false);
  const locked = busy || disabled || !current;

  useEffect(() => {
    async function refresh() {
      if (document.hidden || writing.current) return;
      const request = ++version.current;
      try {
        const data = await api<Status>(url, { cache: 'no-store' });
        if (request !== version.current) return;
        setStatus(data.tablets);
        setReadError('');
        setUnavailable('');
      } catch (err) {
        if (request !== version.current) return;
        const e = err as Error & { code?: string; status?: number };
        if (e.code === 'tablet-migration' || e.status === 403 || e.status === 401) {
          setScanning(false);
          setStatus([]);
          setUnavailable(e.message);
        } else setReadError(e.message);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 15000);
    return () => { version.current++; clearInterval(timer); };
  }, [url]);

  async function change(command: { action: 'assign' | 'release'; key: string; code: string } | { action: 'release-all' }) {
    if (locked || writing.current) return;
    if (command.action === 'release-all' && !window.confirm('確定退掉本賽段所有已派的平板？')) return;
    writing.current = true;
    setBusy(true);
    setError('');
    const request = ++version.current;
    try {
      const data = await api<Status>(url, { method: 'POST', body: JSON.stringify(command) });
      if (request !== version.current) return;
      setStatus(data.tablets);
      setReadError('');
      if (command.action === 'assign') {
        last.current = command.code;
        setInput('');
        const next = tables[tables.indexOf(current) + 1];
        if (next) select(next.key);
        else setScanning(false);
      }
    } catch (e) {
      if (request === version.current) setError((e as Error).message);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  if (!current) return null;
  if (unavailable) return <p className="footnote" role="status">{unavailable}</p>;
  const occupied = status.find(t => t.key === current.key);
  return <section className="tablet-panel" aria-label="平板派機">
    <div className="round-workflow-heading">
      <h4>平板派機</h4>
      <div className="button-row">
        {status.length > 0 && <button type="button" className="button subtle" disabled={locked}
          onClick={() => void change({ action: 'release-all' })}>全部退掉</button>}
        <button type="button" className={scanning ? 'button subtle' : 'button primary'}
          disabled={locked && !scanning} onClick={() => {
            setError('');
            last.current = '';
            setScanning(!scanning);
          }}>
          <ScanLine size={17} aria-hidden="true" />{scanning ? '停止掃描' : '開始掃描'}
        </button>
      </div>
    </div>
    {scanning && <Scanner onError={() => {
      setScanning(false);
      setError('無法開啟相機，請確認相機權限或輸入短碼。');
    }} onCode={code => {
      if (locked || writing.current || code === last.current) return;
      last.current = code;
      if (code) void change({ action: 'assign', key: current.key, code });
    }} />}
    <p className="tablet-target" role="status">{current.label}{occupied && ' · 將替換 ' + occupied.code}</p>
    <form onSubmit={e => { e.preventDefault(); void change({ action: 'assign', key: current.key, code: input }); }}>
      <input aria-label="裝置短碼" placeholder="裝置短碼" autoCapitalize="characters" autoComplete="off"
        maxLength={6} value={input} disabled={locked} onChange={e => setInput(e.target.value.trim().toUpperCase())} />
      <button type="submit" className="button subtle" disabled={locked || input.length !== 6}>
        {occupied ? '換機' : '指派'}
      </button>
    </form>
    {(error || readError) && <p className="alert error" role="alert">{error || readError}</p>}
    <div className="tablet-columns muted"><span>桌次</span><span>短碼</span><span>最後連線</span></div>
    {tables.map(({ key, label }) => {
      const tablet = status.find(t => t.key === key);
      const time = tablet?.lastSeen && taipeiDateTime(new Date(tablet.lastSeen));
      return <div className="tablet-row" key={key}>
        <button className="button subtle tablet-columns" type="button" disabled={locked}
          aria-label={label} aria-pressed={key === current.key}
          onClick={() => { select(key); setError(''); }}>
          <span>{label}</span>
          <strong>{tablet?.code ?? '—'}</strong>
          {time ? <time dateTime={tablet!.lastSeen!} title={time.date}>{time.time}</time> : <span>—</span>}
        </button>
        {tablet && <button type="button" className="button subtle" disabled={locked}
          aria-label={'退掉' + label + ' ' + tablet.code}
          onClick={() => void change({ action: 'release', key, code: tablet.code })}>退掉</button>}
      </div>;
    })}
  </section>;
}
