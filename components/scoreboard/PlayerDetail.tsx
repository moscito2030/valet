import { ChevronDown } from 'lucide-react';
import type { PublicEvent } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';

export function positionDetail(trigger: HTMLButtonElement, align: 'center' | 'start' = 'center') {
  const target = trigger.getAttribute('popovertarget');
  requestAnimationFrame(() => {
    const popup = target ? document.getElementById(target) : null;
    if (!popup || !popup.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    const start = align === 'start' ? anchor.left : anchor.left + (anchor.width - box.width) / 2;
    const left = Math.max(
      8,
      Math.min(start, window.innerWidth - box.width - 8),
    );
    const top =
      anchor.bottom + box.height + 8 <= window.innerHeight
        ? anchor.bottom + 6
        : Math.max(8, anchor.top - box.height - 6);
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;
    const scroller = popup.querySelector<HTMLElement>('.vp-scale-scroll');
    const current = popup.querySelector<HTMLElement>('.vp-scale-current');
    if (scroller) {
      scroller.scrollTop = current
        ? scroller.scrollTop + current.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          (scroller.clientHeight - current.offsetHeight) / 2
        : 0;
    }
  });
}

export function ParticipantPicker({
  id,
  event,
  playerId,
  setPerson,
}: {
  id: string;
  event: PublicEvent;
  playerId: string;
  setPerson: (id: string) => void;
}) {
  const selected = event.participants.find((p) => p.id === playerId)?.name ?? playerId;
  return (
    <>
      <button
        type="button"
        className="participant-picker-trigger"
        aria-label="選擇參賽者"
        aria-describedby={`${id}-selection`}
        popoverTarget={id}
        onClick={(e) => positionDetail(e.currentTarget, event.jungleCup ? 'start' : 'center')}
      >
        <span id={`${id}-selection`}>
          {!event.jungleCup && <span className="participant-picker-number">{participantNumber(playerId)}</span>}
          {event.kind === 'pairs' ? selected.trim().replace(/\s+/g, ' ') : selected}
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <span
        id={id}
        popover="auto"
        className="player-detail-popover participant-options"
        onToggle={(e) => {
          if (e.newState === 'open')
            e.currentTarget.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
        }}
      >
        {event.participants.map((p) => (
          <button
            type="button"
            key={p.id}
            aria-pressed={p.id === playerId}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const option = e.key === 'ArrowUp'
                ? e.currentTarget.previousElementSibling
                : e.currentTarget.nextElementSibling;
              (option as HTMLButtonElement | null)?.focus();
            }}
            onClick={(e) => {
              setPerson(p.id);
              e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
            }}
          >
            <span>
              {!event.jungleCup && <span className="participant-picker-number">{participantNumber(p.id)}</span>}
              {event.kind === 'pairs' ? p.name.trim().replace(/\s+/g, ' ') : p.name}
            </span>
          </button>
        ))}
      </span>
    </>
  );
}
