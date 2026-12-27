'use client';

import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

type Props = {
  labels: string[];
  round: number;
  onSelect: (round: number) => void;
  unit?: '圈' | '輪' | '節' | '牌組';
  live?: number;
  disabled?: boolean;
  borderless?: boolean;
  published?: boolean[];
};

// The schedule supplies the labels (including interleaved round numbers).
// The value is always the one-based position in that schedule.
export function RoundPicker({
  labels,
  round,
  onSelect,
  unit = '圈',
  live,
  disabled,
  borderless,
  published,
}: Props) {
  const id = useId();
  const controls = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const buttonClass = borderless ? 'icon-button' : 'button subtle';
  const named = unit !== '圈';
  const title = (label: string) => (named || !/^\d/.test(label) ? label : `第 ${label} 圈`);
  const last = labels.length;
  const clamp = (n: number) => Math.max(1, Math.min(last, n));

  useLayoutEffect(() => {
    if (!open) return;
    const grid = panel.current!;
    const place = () => {
      const anchor = controls.current!.getBoundingClientRect();
      const { width, height } = grid.getBoundingClientRect();
      const center = anchor.left + anchor.width / 2;
      const left = Math.min(center - width / 2, window.innerWidth - width - 8);
      const above = anchor.bottom + 6 + height > window.innerHeight - 8 && anchor.top > height + 14;
      grid.style.left = Math.max(8, left) + 'px';
      grid.style.top =
        (above
          ? anchor.top - height - 6
          : Math.max(8, Math.min(anchor.bottom + 6, window.innerHeight - height - 8))) + 'px';
    };
    place();
    const selected = grid.querySelector<HTMLButtonElement>('[aria-current]');
    selected?.focus({ preventScroll: true });
    if (selected)
      grid.scrollTop = selected.offsetTop - (grid.clientHeight - selected.offsetHeight) / 2;
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  function close() {
    panel.current?.hidePopover();
    controls.current
      ?.querySelector<HTMLButtonElement>('[aria-controls]')
      ?.focus({ preventScroll: true });
  }
  function keyDown(e: KeyboardEvent) {
    if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    if (open && e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    if (open) {
      const grid = panel.current!;
      const focused = Array.from(grid.children).indexOf(document.activeElement!);
      grid
        .querySelectorAll('button')
        [clamp((focused < 0 ? round : focused + 1) + step) - 1].focus();
    } else {
      onSelect(clamp(round + step));
    }
  }
  return (
    <div
      className={borderless ? 'round-picker round-picker-flat' : 'round-picker'}
      ref={controls}
      role="group"
      aria-label={unit === '牌組' ? '切換牌組' : '切換' + unit + '次'}
      onKeyDown={keyDown}
    >
      <button
        type="button"
        className={buttonClass}
        aria-label={'上一' + unit}
        disabled={disabled || round <= 1}
        onClick={() => onSelect(round - 1)}
      >
        <ChevronLeft size={18} aria-hidden />
      </button>
      <button
        className="icon-button round-picker-trigger"
        type="button"
        title={title(labels[round - 1])}
        disabled={disabled}
        popoverTarget={id}
        aria-controls={id}
        aria-expanded={open}
      >
        <span>{title(labels[round - 1])}</span>
      </button>
      <button
        type="button"
        className={buttonClass}
        aria-label={'下一' + unit}
        disabled={disabled || round >= last}
        onClick={() => onSelect(round + 1)}
      >
        <ChevronRight size={18} aria-hidden />
      </button>
      <div
        id={id}
        popover="auto"
        ref={panel}
        className={'player-detail-popover round-picker-grid' + (named ? ' named-rounds' : '')}
        role="group"
        aria-label={unit === '牌組' ? '選擇牌組' : '選擇' + unit + '次'}
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        {labels.map((label, i) => (
          <button
            type="button"
            key={i}
            disabled={disabled}
            className={round === i + 1 ? 'button primary' : buttonClass}
            title={named ? label : undefined}
            aria-label={`${title(label)}${published?.[i] ? '（已完整公布）' : ''}`}
            aria-current={round === i + 1 ? 'step' : undefined}
            onClick={() => {
              onSelect(i + 1);
              close();
            }}
          >
            <span>{label}</span>
            {published?.[i] && <Check size={12} aria-hidden />}
            {live === i + 1 && <i aria-label="進行中" />}
          </button>
        ))}
      </div>
    </div>
  );
}
