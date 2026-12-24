'use client';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

const narrowest = 0.85;
const holdMs = 2500;
const pixelsPerSecond = 60;

/** Keeps the font size: narrows a slightly long name, and scrolls a longer one at its natural width. */
export function FittedName({ children }: { children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const outer = box.current, inner = text.current;
    if (!outer || !inner || typeof ResizeObserver === 'undefined') return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let run: Animation | undefined;
    let measured = '';
    const fit = () => {
      const available = outer.clientWidth, natural = inner.offsetWidth;
      const key = `${available}/${natural}/${still.matches}`;
      if (!available || key === measured) return;
      measured = key;
      run?.cancel();
      const ratio = available / natural;
      const scrolls = ratio < narrowest;
      const scale = scrolls ? 1 : Math.min(1, ratio);
      // Without motion, a name that cannot fit falls back to an ellipsis.
      outer.toggleAttribute('data-fitted', ratio < 1 && !(scrolls && still.matches));
      inner.style.setProperty('--name-scale', String(scale));
      if (!scrolls || still.matches) return;
      const travel = natural / pixelsPerSecond * 1000;
      const at = (x: number) => `translateX(${x}px)`;
      run = inner.animate(
        [{ transform: at(0) }, { transform: at(0), offset: holdMs / (holdMs + travel) }, { transform: at(-natural) }],
        { duration: holdMs + travel, iterations: Infinity },
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    observer.observe(inner);
    still.addEventListener('change', fit);
    return () => { observer.disconnect(); still.removeEventListener('change', fit); run?.cancel(); };
  }, []);
  return <strong ref={box} className="tournament-name"><span ref={text} className="fitted-name">{children}</span></strong>;
}
