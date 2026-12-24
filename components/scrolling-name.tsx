'use client';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

const holdMs = 2500;
const blankMs = 1000;
const pixelsPerSecond = 60;

/** Scrolls a name only when it does not fit; the font itself never changes. */
export function ScrollingName({ children }: { children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const outer = box.current, inner = text.current;
    if (!outer || !inner || typeof ResizeObserver === 'undefined') return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let run: Animation | undefined;
    let measured = '';
    const update = () => {
      const available = outer.clientWidth, natural = inner.offsetWidth;
      const key = `${available}/${natural}/${still.matches}`;
      if (!available || key === measured) return;
      measured = key;
      run?.cancel();
      // Without motion, a name that cannot fit keeps its ellipsis.
      const scrolls = natural > available && !still.matches;
      outer.toggleAttribute('data-scrolls', scrolls);
      if (!scrolls) return;
      const travel = natural / pixelsPerSecond * 1000, duration = holdMs + travel + blankMs;
      const at = (x: number) => `translateX(${x}px)`;
      run = inner.animate(
        [{ transform: at(0) }, { transform: at(0), offset: holdMs / duration }, { transform: at(-natural), offset: (holdMs + travel) / duration }, { transform: at(-natural) }],
        { duration, iterations: Infinity },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(outer);
    observer.observe(inner);
    still.addEventListener('change', update);
    return () => { observer.disconnect(); still.removeEventListener('change', update); run?.cancel(); };
  }, []);
  return <strong ref={box} className="tournament-name"><span ref={text} className="scrolling-name">{children}</span></strong>;
}
