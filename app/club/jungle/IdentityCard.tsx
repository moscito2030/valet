import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { api } from '@/components/scoreboard-shared';

type Press = {
  id: number | 'keyboard';
  x: number;
  y: number;
  timer?: number;
  moved?: boolean;
  multi?: boolean;
  shown?: boolean;
};

type CardAction = 'seen' | 'destroy';
type Props = { url: string; token: string; playerId: string; identitySeen: boolean };

export function IdentityCard({ url, token, playerId, identitySeen }: Props) {
  const press = useRef<Press | null>(null);
  const card = useRef<HTMLButtonElement>(null);
  const [face, setFace] = useState<'spy' | 'agent'>();
  const shown = face !== undefined;
  const spyFace = face === 'spy';
  const seen = useRef(identitySeen);
  const key = `valet:jungle:${url}:${playerId}`;
  const pending = useRef<CardAction | null>(null);
  const sending = useRef<CardAction | null>(null);

  // A swipe supersedes an in-flight reveal. Its acknowledgement must stand on its own.
  const save = useCallback(
    async (action?: CardAction) => {
      if (action) {
        pending.current = action;
        try {
          localStorage.setItem(key, action);
        } catch {
          // Storage may be disabled. Keep retrying in this page.
        }
      }
      const type = pending.current;
      if (!type || sending.current === type) return;
      sending.current = type;
      try {
        await api(url, {
          method: 'PATCH',
          headers: { Authorization: 'Bearer ' + token },
          body: JSON.stringify(type === 'destroy' ? { type, seen: true } : { type }),
          keepalive: true,
          signal: AbortSignal.timeout(12000),
        });
        if (pending.current !== type) return;
        pending.current = null;
        if (localStorage.getItem(key) === type) localStorage.removeItem(key);
      } catch {
        // Retry on reconnect, on the next interval, or when the link is opened again.
      } finally {
        if (sending.current === type) sending.current = null;
      }
    },
    [url, token, key],
  );

  useEffect(() => {
    if (!face || seen.current) return;
    const current = press.current;
    const active = card.current?.querySelector('.jungle-face[data-active="true"]');
    if (!current || !active) return;
    // data-active starts the fade at zero opacity. Wait for a visible frame to be painted.
    let frame: number;
    const check = () => {
      if (press.current !== current || document.hidden) return;
      if (Number(getComputedStyle(active).opacity) > 0) {
        frame = requestAnimationFrame(() => {
          if (press.current !== current || document.hidden) return;
          seen.current = true;
          void save('seen');
        });
      } else frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [face, save]);

  async function reveal(current: Press) {
    const result =
      pending.current === 'destroy'
        ? { face: 'agent' as const }
        : await api<{ face: 'spy' | 'agent' }>(url + '?identity', {
            headers: { Authorization: 'Bearer ' + token },
            cache: 'no-store',
            signal: AbortSignal.timeout(12000),
          }).catch(() => null);
    if (!result || press.current !== current || current.moved) return;
    current.shown = true;
    setFace(result.face);
  }

  const hide = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
    setFace(undefined);
  };
  const cancel = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId === press.current?.id) hide();
  };
  useEffect(() => {
    const retry = () => void save();
    const restore = (event?: StorageEvent) => {
      if (event && (event.key !== key || event.newValue !== 'destroy')) return;
      try {
        const saved = event ? event.newValue : localStorage.getItem(key);
        if (saved !== 'seen' && saved !== 'destroy') return;
        if (event) hide(); // Cancel any reveal started before a swipe in another tab.
        seen.current = true;
        pending.current = saved;
        retry();
      } catch {
        // Storage may be disabled.
      }
    };
    restore();
    const timer = window.setInterval(retry, 3000);
    window.addEventListener('online', retry);
    window.addEventListener('storage', restore);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('storage', restore);
    };
  }, [key, save]);

  useEffect(() => {
    window.addEventListener('blur', hide);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      hide();
      window.removeEventListener('blur', hide);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
  return (
    <button
      type="button"
      ref={card}
      className="jungle-card"
      aria-pressed={shown}
      aria-label={shown ? (spyFace ? '間諜' : '探員') : '按住看身分'}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (press.current) {
          press.current.multi = true;
          return;
        }
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const current: Press = { id: e.pointerId, x: e.clientX, y: e.clientY };
        press.current = current;
        current.timer = window.setTimeout(() => void reveal(current), 500);
      }}
      onPointerMove={(e) => {
        const current = press.current;
        if (current?.id !== e.pointerId || current.shown) return;
        if (Math.hypot(e.clientX - current.x, e.clientY - current.y) > 10) {
          current.moved = true;
          window.clearTimeout(current.timer);
        }
      }}
      onPointerUp={(e) => {
        const current = press.current;
        if (current?.id !== e.pointerId) return;
        const dx = Math.abs(e.clientX - current.x);
        if (
          (seen.current || identitySeen) &&
          !current.shown &&
          !current.multi &&
          dx >= 48 &&
          dx > Math.abs(e.clientY - current.y)
        )
          void save('destroy');
        hide();
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (e.repeat || press.current) return;
          press.current = { id: 'keyboard', x: 0, y: 0 };
          void reveal(press.current);
        }
      }}
      onKeyUp={(e) => {
        if (press.current?.id === 'keyboard' && (e.key === ' ' || e.key === 'Enter')) hide();
      }}
    >
      <svg viewBox="0 0 366 140" aria-hidden="true">
        <defs>
          <path
            id="jungle-diamonds"
            fill="none"
            stroke="var(--jungle-lattice)"
            strokeWidth=".7"
            d="M0 7 7 0 14 7 7 14Z M3.5 7 7 3.5 10.5 7 7 10.5Z M0 3.5 3.5 0M10.5 0 14 3.5M14 10.5 10.5 14M3.5 14 0 10.5"
          />
          <path id="jungle-grid" d="M0 7H14M7 0V14" stroke="var(--jungle-light)" strokeWidth=".6" />
          <pattern id="jungle-lattice" width="14" height="14" patternUnits="userSpaceOnUse">
            <use href="#jungle-diamonds" strokeOpacity=".264" />
            <use href="#jungle-grid" strokeOpacity=".0396" />
          </pattern>
          <pattern
            id="jungle-faceLattice"
            width="14"
            height="14"
            patternUnits="userSpaceOnUse"
            patternTransform="translate(1 0)"
          >
            <use href="#jungle-diamonds" strokeOpacity=".14" />
            <use href="#jungle-grid" strokeOpacity=".021" />
          </pattern>
          <radialGradient id="jungle-agent-tint" r=".68">
            <stop offset=".35" stopColor="var(--jungle-blue)" />
            <stop offset="1" stopColor="var(--jungle-navy)" />
          </radialGradient>
          <radialGradient id="jungle-spy-tint" r=".68">
            <stop offset=".35" stopColor="var(--jungle-red)" />
            <stop offset="1" stopColor="var(--jungle-wine)" />
          </radialGradient>
          <linearGradient id="jungle-champagne">
            <stop stopColor="var(--jungle-frame)" />
            <stop offset=".23" stopColor="var(--jungle-frame-shade)" />
            <stop offset=".5" stopColor="var(--jungle-frame-center)" />
            <stop offset=".77" stopColor="var(--jungle-frame-shade)" />
            <stop offset="1" stopColor="var(--jungle-frame)" />
          </linearGradient>
          <linearGradient
            id="jungle-foil"
            gradientUnits="userSpaceOnUse"
            x1="-27"
            y1="-29"
            x2="19"
            y2="36"
          >
            <stop stopColor="var(--jungle-foil)" />
            <stop offset=".23" stopColor="var(--jungle-foil-light)" />
            <stop offset=".45" stopColor="var(--jungle-foil-middle)" />
            <stop offset=".68" stopColor="var(--jungle-foil-low)" />
            <stop offset=".86" stopColor="var(--jungle-foil-glint)" />
            <stop offset="1" stopColor="var(--jungle-foil-edge)" />
          </linearGradient>
          <linearGradient
            id="jungle-silk"
            gradientUnits="userSpaceOnUse"
            x1="25"
            y1="21"
            x2="62"
            y2="117"
          >
            <stop stopColor="var(--jungle-silk)" />
            <stop offset=".32" stopColor="var(--jungle-silk-light)" />
            <stop offset=".67" stopColor="var(--jungle-silk-middle)" />
            <stop offset="1" stopColor="var(--jungle-silk-edge)" />
          </linearGradient>
          <g id="jungle-agent-corner">
            <path d="M17 39V27L27 17H40" strokeWidth=".7" />
            <g stroke="var(--jungle-gold)" strokeWidth=".95" strokeLinecap="butt">
              <circle cx="28" cy="28" r="5.5" />
              <path d="M28 20V24.5M28 31.5V36M20 28H24.5M31.5 28H36" />
              <circle cx="28" cy="28" r="1.15" fill="var(--jungle-gold)" stroke="none" />
            </g>
            <g strokeWidth="1.1">
              <circle cx="114.5" cy="18.5" r="2.5" />
              <circle cx="134.5" cy="26.5" r="2.5" />
              <circle cx="154.5" cy="34.5" r="2.5" />
            </g>
          </g>
          <g id="jungle-agent-mark">
            <g fill="var(--jungle-pip)" stroke="none">
              <path d="M12.9 7.8C11.7 9.8 8 11.3 8 13.5C8 16 10.9 16.8 12.35 14.7Q12.25 16.6 10.9 17.8H14.9 Q13.55 16.6 13.45 14.7C14.9 16.8 17.8 16 17.8 13.5C17.8 11.3 14.1 9.8 12.9 7.8Z" />
              <path d="M12 125.6A2.3 2.3 0 1 1 15 125.6C17.8 123.7 20 127.6 17.4 129.2Q15 130.5 14.05 128.1 Q14.2 130 15.5 131.4H11.5Q12.8 130 12.95 128.1Q12 130.5 9.6 129.2C7 127.6 9.2 123.7 12 125.6Z" />
            </g>
            <use href="#jungle-agent-corner" />
            <use href="#jungle-agent-corner" transform="translate(0 140) scale(1 -1)" />
            <path
              strokeWidth=".95"
              strokeLinejoin="miter"
              strokeLinecap="butt"
              d="M49.8 39.2L70.5 18.5H112 M56.9 42.1L72.5 26.5H132 M64.9 44.1L74.5 34.5H152 M49.1 100.1L70.5 121.5H112 M54.9 95.9L72.5 113.5H132 M60.2 91.2L74.5 105.5H152"
            />
            <path
              d="M46 37Q57 44 72 45V62Q72 87 46 102Q20 87 20 62V45Q35 44 46 37Z"
              strokeWidth="1.25"
            />
            <path
              d="M42 44Q34 48 24 48.5V60M50 44Q58 48 68 48.5V60M25 72Q28 86 43 95M67 72Q64 86 49 95"
              strokeWidth=".75"
            />
            <circle cx="46" cy="66" r="15" strokeWidth=".8" />
            <path d="M34 54L46 62 58 54 50 66 58 78 46 70 34 78 42 66Z" strokeWidth=".8" />
            <path
              d="M46 43L50 62 67 66 50 70 46 91 42 70 25 66 42 62Z"
              fill="var(--jungle-compass)"
            />
            <path
              d="M46 43V66L50 62Z M67 66H46L50 70Z M46 91V66L42 70Z M25 66H46L42 62Z"
              fill="var(--jungle-compass-light)"
              stroke="none"
            />
            <circle cx="46" cy="66" r="2.5" fill="var(--jungle-compass-center)" />
          </g>
          <linearGradient
            id="jungle-thorn"
            href="#jungle-silk"
            x1="52"
            y1="0"
            x2="100"
            y2="0"
            spreadMethod="reflect"
          />
          <g id="jungle-spy-corner">
            <path d="M17 43V31L31 17H38M22 36L35 23" strokeWidth=".75" />
            <path fill="var(--jungle-gold)" stroke="none" d="M20 47L24 37 34 31 26 39Z" />
          </g>
          <g id="jungle-spy-mark">
            <g fill="var(--jungle-pip)" stroke="none">
              <path d="M13.8 18.6C12.5 17.1 8.8 15.1 8.8 12.4C8.8 9.5 12.3 8.4 13.8 11.6 C15.3 8.4 18.8 9.5 18.8 12.4C18.8 15.1 15.1 17.1 13.8 18.6Z" />
              <path d="M13 121.2Q15 124.6 17.6 126.9Q15 129.2 13 132.6Q11 129.2 8.4 126.9Q11 124.6 13 121.2Z" />
            </g>
            <use href="#jungle-spy-corner" />
            <use href="#jungle-spy-corner" transform="translate(0 140) scale(1 -1)" />
            <g fill="url(#jungle-thorn)" stroke="none">
              <path d="M50 114C61 126 80 113.2 95 107Q101 104.5 105.5 97Q101.9 105.1 106.4 104.1 C119 101.7 128 106.8 140 107.6Q146.7 108.1 154 101.7Q148.6 107.7 151.5 107.4 Q163 106.7 175 99Q162 109.7 142 109C133 108.7 126 106 121 105.6 Q117 105.1 124 112.5Q114.5 104.2 106 105.9Q95 108 81 115C69 121 58 125 50 114Z" />
              <path d="M54 118Q63 121.7 68.5 106Q67 115.4 72 109 C78 101.4 81 94.4 98 91.2Q85 94.8 79 102.6Q76.3 106.6 87 101.5 Q78 106 73.5 110.5Q62.7 122.4 54 118Z" />
              <path d="M66 119.9C79 117.1 86 109.7 100 113.8C109 116.4 117 120.6 129 120 Q135 119.7 141 113.7Q137 119 139.5 118.6Q152 116.6 164 109.5 Q148 121.6 127 121.4C110 121.4 103.7 114.6 92 114.3Q85.5 114.1 91.5 121.6 Q84.7 115.4 78.5 117.6Q71 120.2 66 119.9Z" />
              <path d="M52 24Q63 14.3 83 23Q88.7 25.5 94 17Q90.6 25.8 94.6 28.2 C105 33.9 114 35.1 118.4 29.3C122.5 23.9 116.9 18.4 111.5 21.3 C106.6 24 111.3 30.7 115.1 25.2Q114.3 27.4 117.3 27 C111.2 31.2 105.6 25.4 110.5 21C115.5 16.6 123 20.4 121.5 27 Q121.1 29.5 128 25.3Q119.3 33.2 112.5 34.1Q108 34.7 115 40 Q106.5 35.2 101.3 33C86 26.8 70 13.4 52 24Z" />
              <path d="M56 21.6Q68.5 15.9 79 27.2Q82.7 31.7 90 31.5Q82 31.8 86.2 35Q91 39.2 99 41 Q86.7 39.6 79 29.6Q70 18.8 56 21.6Z" />
              <path
                fill="var(--jungle-wine)"
                opacity=".8"
                d="M56 21.6Q67 16.7 80 22.4Q67 17.6 56 21.6Z M54 117.6Q62 124.3 88 111Q64 125.1 54 117.6Z M60 119Q66 117.5 72 110Q66 118.4 60 119Z"
              />
            </g>
            <path d="M46 16L50 21 46 26 42 21Z M43.5 24V42M48.5 24V42M43.5 30L48.5 27M43.5 35L48.5 32M43.5 40L48.5 37" />
            <path d="M28 49L32 42 46 43 60 42 64 49 57 46 46 49 35 46Z" />
            <path d="M40 48L41 95 46 117 51 95 52 48M46 49V117" />
            <path
              fill="url(#jungle-silk)"
              stroke="none"
              d="M46 16L46 26 42 21Z M46 117L50.5 95 51 49 48 53 48 94Z"
            />
            <path
              d="M46 60C36 53 28 58 16 51C19 61 17 71 26 77Q33 82 42 74Q46 70 50 74Q59 82 66 77C75 71 73 61 76 51C64 58 56 53 46 60Z"
              strokeWidth="1.25"
              fill="var(--jungle-mask)"
            />
            <path
              d="M24 62Q34 62 41 70Q29 74 24 62Z M68 62Q58 62 51 70Q63 74 68 62Z"
              fill="var(--jungle-mask-eye)"
            />
            <path
              d="M20 56C26 60 37 57 43 63M72 56C66 60 55 57 49 63M25 71Q30 77 37 74M67 71Q62 77 55 74"
              strokeWidth=".7"
            />
            <path d="M46 61L48 65 46 70 44 65Z" fill="var(--jungle-mask-jewel)" stroke="none" />
          </g>
        </defs>
        <rect className="jungle-back" width="366" height="140" fill="url(#jungle-lattice)" />
        <path
          fill="var(--jungle-corner)"
          d="M13 9.5l3.5 3.5-3.5 3.5-3.5-3.5Z M353 9.5l3.5 3.5-3.5 3.5-3.5-3.5Z M13 123.5l3.5 3.5-3.5 3.5-3.5-3.5Z M353 123.5l3.5 3.5-3.5 3.5-3.5-3.5Z"
        />
        <g transform="translate(183 70)" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path
            stroke="url(#jungle-champagne)"
            d="M-15.5-32.5H-24.5a8 8 0 0 0-8 8V-15.5 M15.5-32.5H24.5a8 8 0 0 1 8 8V-15.5 M-15.5 32.5H-24.5a8 8 0 0 1-8-8V15.5 M15.5 32.5H24.5a8 8 0 0 0 8-8V15.5"
          />
          <g stroke="url(#jungle-foil)" strokeWidth="1.18" transform="rotate(8)" opacity=".97">
            <path d="M-16.3-14.65C-12.8-19.65-6.5-22.9.1-22.9C10.9-22.9 19.5-14.6 20.1-4.3M20.18.6Q20.2 4.45 21 7.1" />
            <path d="M-20.6 3.45C-19.8-.1-20.45-5.7-18.67-10.05" />
            <path d="M-18.4 10.05C-16.2 5.65-16.1 1.82-16.1-3.05C-16.1-11.88-8.85-19.05.05-19.05C4.05-19.05 7.95-17.46 10.62-15.02M13.9-11.05C15.52-8.7 16.22-5.22 16.16-1.5C16.07 6.6 17.4 10.25 18.3 12.6" />
            <path d="M-15.55 14.3C-13 10.4-12.02 5.6-12.15.6M-12.1-4C-11.7-10.2-6.46-15.15.06-15.15C6.83-15.15 12.22-9.65 12.22-3.1C12.22 1.5 12.1 4.9 12.98 8.25M14.3 12.9L15.7 16.3" />
            <path d="M-12.57 17.54C-9.5 13.3-8.04 7.8-8.13-2.95C-8.15-7.5-4.54-11.19.07-11.19C4.55-11.19 8.18-7.67 8.18-3.12C8.18.82 8.25 4.31 8.9 8C9.52 12.17 10.78 15.61 12.55 19.2" />
            <path d="M-9.25 20.25Q-6.05 15.66-4.87 9.2M-4.22 4.47Q-4.05 1.65-4.12-2.96C-4.12-8.48 4.17-8.58 4.2-3.05C4.25 1.23 3.57 5.02 2.95 8.6C2.2 13.43 2.53 18.83 4.42 22.33" />
            <path d="M-.01-2.98C.65 8.45-1.72 15.9-5.56 22M6.8 11.83Q6.77 16.28 8.91 21.28M-.4 17Q-1.2 20.12-1.09 23.24" />
          </g>
        </g>

        <g className="jungle-face" data-active={shown && !spyFace}>
          <rect width="366" height="140" fill="url(#jungle-agent-tint)" />
          <rect width="366" height="140" fill="url(#jungle-faceLattice)" opacity=".55" />
          <g fill="none" stroke="url(#jungle-silk)" strokeLinejoin="round" strokeLinecap="round">
            <use href="#jungle-agent-mark" />
            <use href="#jungle-agent-mark" transform="translate(366 0) scale(-1 1)" />
          </g>
        </g>
        <g className="jungle-face spy" data-active={shown && spyFace}>
          <rect width="366" height="140" fill="url(#jungle-spy-tint)" />
          <rect width="366" height="140" fill="url(#jungle-faceLattice)" opacity=".55" />
          <g fill="none" stroke="url(#jungle-silk)" strokeLinejoin="round" strokeLinecap="round">
            <use href="#jungle-spy-mark" />
            <use href="#jungle-spy-mark" transform="rotate(180 183 70)" />
          </g>
        </g>
        <g fill="none" stroke="url(#jungle-champagne)">
          <path
            vectorEffect="non-scaling-stroke"
            d="M12 5.5H354L360.5 12V128L354 134.5H12L5.5 128V12Z"
          />
          <path
            strokeWidth=".65"
            strokeOpacity=".72"
            d="M24 11H342L355 24V116L342 129H24L11 116V24Z"
          />
        </g>
      </svg>
    </button>
  );
}
