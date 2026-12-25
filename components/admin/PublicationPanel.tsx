import { Fragment, useState } from 'react';
import { boardsStillInPlay, unfinishedHands } from '@/lib/board-in-play';
import { boardPublicationFlag, teamBoardPublication } from '@/lib/board-publication';
import { publicationGroups } from '@/lib/board-publication-ready';
import { boardRounds, displayedBoardRange } from '@/lib/board-navigation';
import { knockoutBoardGroups, knockoutSlots } from '@/lib/knockout-display';
import { roundProgress } from '@/lib/round-progress';
import { roundLabel } from '@/lib/team-movement';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';
import type { AdminEvent } from '../scoreboard-shared';

type Props = {
  busy: boolean;
  event: AdminEvent;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};

const items = [['vp', 'VP'], ['contract', '合約'], ['hands', '牌型']] as const;

function PublicationTimingForm({ knockout, timing, busy, save }: Pick<Props, 'busy' | 'save'> & {
  knockout?: boolean;
  timing: NonNullable<AdminEvent['publicTiming']>;
}) {
  const [draft, setDraft] = useState(timing);
  const switching = items.some(([key]) => timing[key] === 'manual' && draft[key] !== 'manual');
  return (
    <form className="import-export-section publication-timing" onSubmit={(e) => {
      e.preventDefault();
      void save({ action: 'public-timing', ...draft, reason: '設定公開時機' });
    }}>
      <div className="form-grid">
        {items.map(([item, label]) => (
          <label className="field" key={item}>
            {knockout && item === 'vp' ? 'IMP' : label}
            <select name={item} value={draft[item]} disabled={busy}
              onChange={(e) => setDraft({ ...draft, [item]: e.target.value })}>
              <option value="manual">手動公開</option>
              <option value="round">一圈打完公開</option>
              <option value="board">兩桌可比即公開</option>
            </select>
          </label>
        ))}
      </div>
      {switching && (
        <p className="footnote" role="status">
          儲存後立即套用。若牌桌提前送分，牌型或成績可能提早公開。
        </p>
      )}
      {items.some(([key]) => draft[key] !== 'manual') && (
        <p className="footnote">已排定的最後一圈仍須手動確認公開。</p>
      )}
      <button className="button subtle" disabled={busy}>儲存公開時機</button>
    </form>
  );
}

type Group = AdminEvent['boards'];
type Publication = ReturnType<typeof teamBoardPublication>;

function pagesFor(event: AdminEvent, groups: Group[]) {
  if (event.kind === 'pairs') return groups.map(group => ({
    label: displayedBoardRange(group.map(b => b.number), event, true),
    groups: [group],
  }));

  // Use the planned segments even before both teams have advanced. Keep each
  // publication group intact, including PBN groups spanning multiple rounds.
  const slots = event.knockout && knockoutSlots(event.knockout);
  const rounds = slots
    ? slots.map(s => ({ round: s.slot, boards: s.items.flatMap(item => item.boards) }))
    : boardRounds(event);
  const scheduled = new Set(rounds.flatMap(r => r.boards));
  return rounds.map(({ round, boards }) => {
    const numbers = new Set(boards);
    return {
      label: slots?.[round - 1]?.label ?? roundLabel(event, round),
      groups: groups.filter(group => group.some(({ number }) =>
        numbers.has(number) || (!scheduled.has(number) && Math.ceil(number / event.boardsPerRound) === round),
      )),
    };
  });
}

function defaultPage(event: AdminEvent, pages: ReturnType<typeof pagesFor>, publication?: Publication) {
  const current = roundProgress(event).round || 1;
  const waiting = boardsStillInPlay(event);
  const pending = (group: Group) => group.some(board => publication
    ? items.some(([item]) => publication.requiresFlag(board.number, item) &&
        publication.eligible(board.number, item) && !publication.isPublic(board, item))
    : !board.published);
  const completed = pages.findLastIndex(({ groups }, index) =>
    (!publication || index < current) && groups.some(pending) &&
    groups.every(group => group.every(b => !waiting.has(b.number))));
  return completed >= 0 ? completed + 1 : Math.min(current, pages.length);
}

export function PublicationPanel({ busy, event, save }: Props) {
  const [selection, setSelection] = useState<number>();
  if (!event.canDirect) return null;
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const pages = pagesFor(event, publicationGroups(event));
  const page = selection && selection <= pages.length ? selection : defaultPage(event, pages, publication);
  const current = pages[page - 1];
  return (
    <section className="publication-panel" aria-label="公開">
      <h4>公開</h4>
      {publication ? (
        <PublicationTimingForm knockout={!!event.knockout}
          key={event.revision}
          timing={publication.timing} busy={busy} save={save}
        />
      ) : (
        <p className="footnote">
          按牌號公開或隱藏整組牌型。這副牌打完並公開牌型後，各桌成績才會顯示並計入排名。牌組由 PBN
          指定，未指定時依每圈牌數自動分組。已下載的牌型無法收回。
        </p>
      )}
      {current && <>
        <RoundPicker
          unit={!publication ? '牌組' : event.knockout ? '節' : '圈'}
          labels={pages.map(p => p.label)}
          round={page}
          onSelect={setSelection}
          disabled={busy}
        />
        <PublicationControls
          key={event.revision}
          event={event}
          busy={busy}
          publication={publication}
          groups={current.groups}
          segment={event.knockout ? current.label : undefined}
          save={payload => {
            setSelection(page);
            return save(payload);
          }}
        />
      </>}
    </section>
  );
}

function PublicationControls({ busy, event, save, publication, groups, segment }: Props & {
  segment?: string;
  publication?: Publication;
  groups: Group[];
}) {
  const [warning, setWarning] = useState<{ label: string; payload: Record<string, unknown> }>();
  const waiting = unfinishedHands(event);
  const schedule = event.knockout ? knockoutBoardGroups(event.knockout, true) : [];
  const columns = items.filter(([item]) => publication || item === 'hands');

  // Keep the complete knockout label in warnings and audit entries. The picker
  // already names the segment, but an individual match or shared set still matters.
  function visibleRange(label: string) {
    return segment && label.startsWith(segment + ' · ') ? label.slice(segment.length + 3) : label;
  }

  function renderTarget(part: Group, item: typeof items[number][0], itemLabel: string, range: (boards: Group) => string) {
    const flag = boardPublicationFlag[item];
    const manual = !publication || publication.timing[item] === 'manual';
    const b = part[0];
    const selected = part.some(board => board[flag] === true);
    const mixed = selected && part.some(board => board[flag] !== true);
    const unfinished = item === 'hands' && manual ? part.filter(board => waiting.has(board.number)) : [];
    const ready = !publication || publication.eligible(b.number, item) || publication.isPublic(b, item);
    const state = !ready && manual ? '共用牌仍在使用' : !selected ? '隱藏中' : !ready ? '待公開' : mixed ? '部分公開' : '已公開';
    const label = range(part);
    return (
      <button
        key={b.number}
        disabled={busy || (!ready && !selected && !unfinished.length)}
        aria-pressed={mixed ? 'mixed' : selected}
        className={`button ${selected && ready ? 'primary' : 'subtle'}`}
        onClick={() => {
          const payload = {
            action: 'board-publication',
            ...(publication ? { item } : {}),
            board: b.number,
            published: !selected,
            reason: `牌 ${label} ${selected ? '隱藏' : '公開'}${publication ? itemLabel : '成績與牌型'}`,
          };
          if (!selected && unfinished.length) setWarning({ label: range(unfinished), payload });
          else void save(payload);
        }}
      >
        {visibleRange(label)} · {state}
      </button>
    );
  }

  return (
    <div className="publication-columns">
      {warning && (
        <Modal title="確定提前公開牌型？" onClose={() => setWarning(undefined)}>
          <p>牌號 {warning.label} 還沒打完，現在公開會洩題。已下載的牌型無法收回。</p>
          <div className="button-row">
            <button className="button subtle" onClick={() => setWarning(undefined)}>取消</button>
            <button className="button primary" disabled={busy} onClick={() => {
              setWarning(undefined);
              void save({ ...warning.payload, confirmEarly: true });
            }}>確認公開</button>
          </div>
        </Modal>
      )}
      {columns.map(([item, name]) => {
        const itemLabel = event.knockout && item === 'vp' ? 'IMP' : name;
        return (
          <div key={item} role="group" aria-label={itemLabel}>
            <h4>{itemLabel}</h4>
            <div className="publication-grid">
              {groups.map(group => {
                const automatic = publication ? group.filter(b => !publication.requiresFlag(b.number, item)) : [];
                const visible = automatic.filter(b => publication?.isPublic(b, item)).length;
                const targets = publication ? publication.flagGroups(group, item) : [group];
                const prefix = schedule.find(g => g.boards.includes(group[0].number))?.label;
                const range = (boards: Group) => (prefix ? prefix + ' · ' : '') +
                  displayedBoardRange(boards.map(b => b.number), event, !event.knockout);
                return (
                  <Fragment key={group[0].number}>
                    {!!automatic.length && (
                      <span className="publication-status">
                        {visibleRange(range(automatic))} · {visible === automatic.length ? '已公開' : visible ? '部分公開' : '待公開'}
                      </span>
                    )}
                    {targets.map(part => renderTarget(part, item, itemLabel, range))}
                  </Fragment>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
