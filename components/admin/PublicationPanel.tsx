import { useState } from 'react';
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
type Item = typeof items[number][0];
type Entry = { item: Item; boards: Group; automatic?: boolean };
type Page = { rounds: number[]; label: string; entries: Entry[] };

// A group with no scheduled round sorts last and is never a completed round.
const lastRound = (page: Page) => page.rounds.at(-1) ?? Infinity;

function pagesFor(event: AdminEvent, publication?: Publication): Page[] {
  const groups = publicationGroups(event);
  if (!publication) return groups.map((boards, index) => ({
    rounds: [index + 1],
    label: displayedBoardRange(boards.map(b => b.number), event, true),
    entries: [{ item: 'hands', boards }],
  }));

  // Use planned segments even before both teams have advanced.
  const slots = event.knockout && knockoutSlots(event.knockout);
  const rounds = slots
    ? slots.map(s => ({ round: s.slot, boards: s.items.flatMap(item => item.boards) }))
    : boardRounds(event);
  const pages = rounds.map(({ round, boards }) => ({
    rounds: [round],
    label: slots?.[round - 1]?.label ?? roundLabel(event, round),
    numbers: new Set(boards),
    entries: [] as Entry[],
  }));
  // Swiss reserves consecutive boards before pairing. In a CSV, a gap
  // in the serial numbers says nothing about which round owns a board.
  if (event.swiss) {
    for (const { number } of event.boards)
      pages[Math.ceil(number / event.boardsPerRound) - 1]?.numbers.add(number);
  }

  const shared = new Map<string, Page>();
  for (const group of groups) {
    const owners = pages.filter(page => group.some(b => page.numbers.has(b.number)));
    for (const [item] of items) {
      if (event.teamFormat === 'jungle' && item !== 'hands') continue;
      // Status can be scoped to a round. A button, however, changes the
      // entire flag group resolved by the server from its first board.
      for (const page of owners) {
        const boards = group.filter(b => page.numbers.has(b.number) && !publication.requiresFlag(b.number, item));
        if (boards.length) page.entries.push({ item, boards, automatic: true });
      }
      for (const boards of publication.flagGroups(group, item)) {
        const matches = owners.filter(page => boards.every(b => page.numbers.has(b.number)));
        if (matches.length) {
          for (const page of matches) page.entries.push({ item, boards });
          continue;
        }
        // Spare boards stay on the one round that uses the group.
        const affected = owners.filter(page => boards.some(b => page.numbers.has(b.number)));
        if (affected.length === 1) {
          affected[0].entries.push({ item, boards });
          continue;
        }
        // Keep a single selection for each set of rounds, including the
        // empty set when none of the boards appear in the new schedule.
        const ownerRounds = affected.flatMap(page => page.rounds);
        const key = ownerRounds.join(',');
        let page = shared.get(key);
        if (!page) {
          const label = affected.map(page => page.label).join('、') || '未排程';
          page = { rounds: ownerRounds, label, entries: [] };
          shared.set(key, page);
        }
        page.entries.push({ item, boards });
      }
    }
  }
  if (!shared.size) return pages;
  return [...pages.filter(p => p.entries.length), ...shared.values()]
    .sort((a, b) => lastRound(a) - lastRound(b));
}

function defaultPage(event: AdminEvent, pages: Page[], publication?: Publication) {
  const current = roundProgress(event).round || 1;
  const waiting = boardsStillInPlay(event);
  const pending = ({ item, boards, automatic }: Entry) => !automatic && boards.some(board => publication
    ? publication.eligible(board.number, item) && !publication.isPublic(board, item)
    : !board.published);
  const completed = pages.findLastIndex(page =>
    (!publication || lastRound(page) <= current) && page.entries.some(pending) &&
    page.entries.every(entry => entry.boards.every(b => !waiting.has(b.number))));
  if (completed >= 0) return completed + 1;
  const active = pages.findIndex(page => page.rounds.includes(current));
  if (active >= 0) return active + 1;
  const next = pages.findIndex(page => lastRound(page) >= current);
  return next >= 0 ? next + 1 : pages.length;
}

// Switching publication timing can add or remove shared pages before this one.
const pageKey = (page: Page) => `${page.rounds.join(',')}:${page.label}`;

export function PublicationPanel({ busy, event, save }: Props) {
  const [selection, setSelection] = useState<string>();
  if (!event.canDirect) return null;
  const jungle = event.teamFormat === 'jungle';
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const pages = pagesFor(event, publication);
  const page = jungle ? 1 : pages.findIndex(p => pageKey(p) === selection) + 1 || defaultPage(event, pages, publication);
  const current = pages[page - 1];
  return (
    <section className="publication-panel" aria-label="公開">
      {!jungle && <h4>公開</h4>}
      {!jungle && (publication ? (
        <PublicationTimingForm knockout={!!event.knockout}
          key={event.revision}
          timing={publication.timing} busy={busy} save={save}
        />
      ) : (
        <p className="footnote">
          按牌號公開或隱藏整組牌型。這副牌打完並公開牌型後，各桌成績才會顯示並計入排名。牌組由 PBN
          指定，未指定時依每圈牌數自動分組。已下載的牌型無法收回。
        </p>
      ))}
      {current && <>
        {!jungle && <RoundPicker
          unit={!publication ? '牌組' : event.knockout ? '節' : '圈'}
          labels={pages.map(p => p.label)}
          round={page}
          onSelect={index => setSelection(pageKey(pages[index - 1]))}
          disabled={busy}
        />}
        <PublicationControls
          key={`${event.revision}-${page}`}
          event={event}
          busy={busy}
          publication={publication}
          entries={jungle ? pages.flatMap(p => p.entries) : current.entries}
          segment={event.knockout ? current.label : undefined}
          save={payload => {
            if (!jungle) setSelection(pageKey(current));
            return save(payload);
          }}
        />
      </>}
    </section>
  );
}

function PublicationControls({ busy, event, save, publication, entries, segment }: Props & {
  segment?: string;
  publication?: Publication;
  entries: Entry[];
}) {
  const [warning, setWarning] = useState<{ label: string; payload: Record<string, unknown> }>();
  const waiting = unfinishedHands(event);
  const schedule = event.knockout ? knockoutBoardGroups(event.knockout, true) : [];
  const columns = items.filter(([item]) => entries.some(entry => entry.item === item));

  // Keep the complete knockout label in warnings and audit entries. The picker
  // already names the segment, but an individual match or shared set still matters.
  function visibleRange(label: string) {
    return segment && label.startsWith(segment + ' · ') ? label.slice(segment.length + 3) : label;
  }

  function renderTarget(part: Group, item: Item, itemLabel: string, range: (boards: Group) => string) {
    const flag = boardPublicationFlag[item];
    const manual = !publication || publication.timing[item] === 'manual';
    const b = part[0];
    const selected = part.some(board => board[flag] === true);
    const mixed = selected && part.some(board => board[flag] !== true);
    // The entire PBN group must have settled in Jungle, even across multiple rounds.
    const jungle = event.teamFormat === 'jungle';
    const unfinished = !jungle && item === 'hands' && manual ? part.filter(board => waiting.has(board.number)) : [];
    const missing = jungle && !part.some(board => board.deal?.N.length);
    const ready = !publication || (jungle
      ? !missing && part.every(board => publication.eligible(board.number, item))
      : publication.eligible(b.number, item) || publication.isPublic(b, item));
    const state = jungle && event.participants.length === 1 ? '無對戰' :
      missing ? '未匯入' : jungle && !ready ? '待結算' :
      !ready && manual ? '共用牌仍在使用' : !selected ? '隱藏中' : !ready ? '待公開' : mixed ? '部分公開' : '已公開';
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
            {event.teamFormat !== 'jungle' && <h4>{itemLabel}</h4>}
            <div className="publication-grid">
              {entries.filter(entry => entry.item === item).map(({ boards, automatic }) => {
                const prefix = schedule.find(g => g.boards.includes(boards[0].number))?.label;
                const range = (part: Group) => (prefix ? prefix + ' · ' : '') +
                  displayedBoardRange(part.map(b => b.number), event, !event.knockout);
                if (!automatic) return renderTarget(boards, item, itemLabel, range);
                const visible = boards.filter(b => publication?.isPublic(b, item)).length;
                return (
                  <span key={boards[0].number} className="publication-status">
                    {visibleRange(range(boards))} · {visible === boards.length ? '已公開' : visible ? '部分公開' : '待公開'}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
