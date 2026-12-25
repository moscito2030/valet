'use client';
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';

const holdMs = 2500;
const blankMs = 1000;
const fadeMs = 250;
const pixelsPerSecond = 60;

/** Scrolls the names inside that do not fit, in one shared cycle so they all reappear together. */
export function ScrollingNames({ children, ...props }: ComponentProps<'div'>) {
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!group.current || typeof ResizeObserver === 'undefined') return;
    const names = [...group.current.querySelectorAll<HTMLElement>('.scrolling-name')];
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let runs: Animation[] = [];
    let measured = '';
    const update = () => {
      const sizes = names.map(name => ({ name, box: name.parentElement!, natural: name.offsetWidth, available: name.parentElement!.clientWidth }));
      const key = [still.matches, ...sizes.map(size => `${size.available}/${size.natural}`)].join();
      if (key === measured) return;
      measured = key;
      runs.forEach(run => run.cancel());
      // Without motion, a name that cannot fit keeps its ellipsis.
      const long = sizes.filter(size => size.available && size.natural > size.available && !still.matches);
      for (const { name, box } of sizes) box.toggleAttribute('data-scrolls', long.some(size => size.name === name));
      const travel = (natural: number) => natural / pixelsPerSecond * 1000;
      const gone = holdMs + Math.max(...long.map(size => travel(size.natural)));
      const back = gone + blankMs, duration = back + fadeMs;
      const start = 'translateX(0)';
      // Every name moves at the same speed, so a shorter one sets off later and leaves with the longest.
      runs = long.map(({ name, natural }) => {
        const end = `translateX(${-natural}px)`;
        return name.animate([
          { transform: start, opacity: 1 },
          { transform: start, opacity: 1, offset: (gone - travel(natural)) / duration },
          { transform: end, opacity: 1, offset: gone / duration },
          { transform: end, opacity: 0, offset: back / duration },
          { transform: start, opacity: 0, offset: back / duration },
          { transform: start, opacity: 1 },
        ], { duration, iterations: Infinity });
      });
    };
    update();
    const observer = new ResizeObserver(update);
    for (const name of names) { observer.observe(name); observer.observe(name.parentElement!); }
    still.addEventListener('change', update);
    return () => { observer.disconnect(); still.removeEventListener('change', update); runs.forEach(run => run.cancel()); };
  }, []);
  return <div ref={group} {...props}>{children}</div>;
}

export function ScrollingName({ children }: { children: ReactNode }) {
  return <strong className="tournament-name"><span className="scrolling-name">{children}</span></strong>;
}
