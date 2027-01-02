import { ChicagoSeating } from './chicago';
import { ArrowLeftRight, Check, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { amount } from '@/components/chicago-result';
import { boardRange } from '@/lib/board-groups';
import { seatNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import type { ClubView } from '@/lib/club-view';
import type { ScoreRecorder, Seat, SeatingSubmission } from '@/lib/model';
import { directions, sides } from '@/lib/table-names';
import { seatSide, type Side } from '@/lib/table-seating';

type Options = NonNullable<ClubView['seating']>;
type Picks = Partial<Record<Seat, number | null>>;
type Recorder = { seat: Seat; index: number | null };
type Backup = { picks: Picks; recorder?: Recorder };
const labels = { ns: '南北', ew: '東西' };

function visibleSides(options: Options) {
  return options.side ? [options.side] : sides;
}

function initialPicks(view: ClubView, options: Options, pending?: SeatingSubmission) {
  const choice = pending?.seating;
  if (choice && 'players' in choice) return choice.players;
  const swaps = choice && 'swapped' in choice ? choice.swapped : options.swapped;
  const picks: Picks = {};
  for (const side of visibleSides(options)) {
    directions[side].forEach((seat, position) => {
      if (swaps) {
        const swapped = choice && 'swap' in choice ? choice.swap : swaps[side];
        picks[seat] = swapped ? 1 - position : position;
      } else {
        const index = options[side].findIndex(p => p.name === view.assignment?.playerNames?.[seat]);
        if (index >= 0) picks[seat] = index;
      }
    });
  }
  return picks;
}

export function selectedRecorder(view: ClubView, pending?: SeatingSubmission): ScoreRecorder | undefined {
  const options = view.seating;
  const seat = pending?.recorderSeat ?? (options?.completed && options.recorderSeat);
  if (!options || !seat) return;
  const index = initialPicks(view, options, pending)[seat];
  const names = options[seatSide(seat)].map(p => p.name);
  const name = index == null ? undefined : names[index];
  return { seat, sortedIndex: name ? names.sort().indexOf(name) : null };
}

// A poll can take someone off the list or free them up. Preserve other picks.
// Only the shortfall is unregistered. An empty seat still needs a tap.
function availablePicks(options: Options, picks: Picks) {
  const current = { ...picks };
  for (const side of visibleSides(options)) {
    const roster = options[side];
    let missing = 2 - roster.filter(p => !p.occupied).length;
    for (const seat of [...directions[side]].reverse()) {
      const index = current[seat];
      if (index != null && roster[index] && !roster[index].occupied) continue;
      current[seat] = missing > 0 ? null : undefined;
      missing--;
    }
  }
  return current;
}

export function Seating({ view, options, pending, cancel, onDone }: {
  view: ClubView;
  options: Options;
  pending?: SeatingSubmission;
  cancel?: () => void;
  onDone: (submission: SeatingSubmission) => void;
}) {
  const [picks, setPicks] = useState<Picks>(() => initialPicks(view, options, pending));
  const [backups, setBackups] = useState<Partial<Record<Side, Backup>>>({});
  const current = availablePicks(options, picks);
  const [recorder, setRecorder] = useState<Recorder | undefined>(() => {
    const seat = pending?.recorderSeat ?? options.recorderSeat;
    if (seat && current[seat] !== undefined) return { seat, index: current[seat] };
  });
  const recorderSeat = recorder && directions[seatSide(recorder.seat)].find(seat =>
    recorder.index === null ? seat === recorder.seat && current[seat] === null : current[seat] === recorder.index);
  const axes = visibleSides(options);
  const missing = axes.filter(side => directions[side].some(seat => current[seat] === undefined));
  const ready = !missing.length && !!(options.side || recorderSeat);
  const prompt = missing.length ? `請選${missing.length === 2 ? '兩隊' : labels[missing[0]]}上場的人`
    : ready ? '入座完成' : '請點選負責輸入的人';

  function swap(side: Side) {
    const [left, right] = directions[side];
    setPicks({ ...current, [left]: current[right], [right]: current[left] });
  }

  function replace(side: Side) {
    const [left, right] = directions[side];
    const backup = backups[side];
    setBackups({ ...backups, [side]: backup ? undefined : { picks: current, recorder } });
    setPicks({ ...current, [left]: backup?.picks[left], [right]: backup?.picks[right] });
    if (backup) setRecorder(backup.recorder);
  }

  function pick(side: Side, index: number) {
    const seats = directions[side];
    const selected = seats.find(s => current[s] === index);
    const seat = selected ?? seats.find(s => current[s] === undefined);
    if (!seat) return;
    const next = { ...current, [seat]: selected ? undefined : index };
    setPicks(next);
    const full = seats.every(s => next[s] !== undefined);
    if (full) setBackups({ ...backups, [side]: undefined });
    if (recorder && seatSide(recorder.seat) === side && (full || !backups[side]) &&
        !seats.some(s => next[s] === recorder.index)) setRecorder(undefined);
  }

  function finish() {
    if (!ready) return;
    onDone({
      requestId: crypto.randomUUID(), round: view.round, assignmentId: view.assignment!.id,
      revision: options.revision, recorderSeat,
      seating: options.side ? { swap: current[directions[options.side][0]] === 1 }
        : options.swapped ? { swapped: { ns: current.N === 1, ew: current.E === 1 } }
        : { players: current as Record<Seat, number | null> },
    });
  }

  return <section className="seating-panel" aria-labelledby="seating-title">
    <div className="seating-heading">
      <small id="seating-title">入座</small>
      <span>{view.segmentLabel ?? `第 ${view.roundLabel} 圈`} · {view.gameMode === 'chicago'
        ? `底注 ${amount(view.assignment!.base!)}`
        : `牌號 ${boardRange(view.boards.map(b => displayedBoardNumber(b.number, view)))}`}</span>
    </div>
    {view.gameMode === 'chicago' && options.side && <ChicagoSeating view={view} side={options.side} />}
    <div className="seating-rows">
      {axes.map(side => {
        const label = labels[side];
        const roster = options[side];
        const choosing = missing.includes(side);
        const allOccupied = roster.length > 0 && roster.every(p => p.occupied);
        const backup = backups[side];
        const isTeam = view.kind === 'teams';
        const sideName = isTeam || !roster.some(p => p.name) ? view.names?.[side] : undefined;
        return <section key={side} className="seating-row" aria-label={label}>
          <h2>
            {label} <b>{view.assignment![side].toUpperCase()}</b> {sideName && <b className={isTeam ? 'seating-team-name' : undefined}>{sideName}</b>}
          </h2>
          <div className="seating-places" data-swapped={options.swapped && current[directions[side][0]] === 1}>
            {directions[side].map(seat => {
              const index = current[seat];
              const name = index === undefined ? '未選' : (index !== null && roster[index].name) || '未登記';
              const selected = recorderSeat === seat;
              const content = <>
                <span className="seating-direction">{seatNames[seat]}</span>
                <span className="seating-marker">{selected && <span><Check size={13} />輸入</span>}</span>
                <span className="seating-player" title={name}>{name}</span>
              </>;
              if (options.side) return <div key={seat} className="seating-seat">{content}</div>;
              return <button key={seat} type="button" className="seating-seat" disabled={index === undefined}
                aria-pressed={selected} aria-label={seatNames[seat] + '家 ' + name + (index === undefined ? '' : selected ? '，輸入者' : '，指定為輸入者')}
                onClick={() => index !== undefined && setRecorder({ seat, index })}>
                {content}
              </button>;
            })}
            {options.swapped
              ? <button type="button" className="seating-middle"
                  aria-label={label + '對調'} onClick={() => swap(side)}><ArrowLeftRight size={20} /><span>對調</span></button>
              : roster.length > 0 && !allOccupied && (!choosing || backup) && <button type="button" className="seating-middle"
                  aria-label={(backup ? '取消' : '') + label + '重選'} onClick={() => replace(side)}>
                  {backup ? '取消' : <><RotateCcw size={20} /><span>重選</span></>}
                </button>}
          </div>
          {(choosing || allOccupied) && <div className="seating-roster" data-columns={roster.length <= 4 ? 2 : 3}>
            {roster.map(({ name, occupied }, index) => <button type="button" className="button subtle" key={index}
              disabled={!!occupied} aria-pressed={directions[side].some(s => current[s] === index)} onClick={() => pick(side, index)}>
              <span className="seating-player" title={name}>{name}</span>
              {occupied && <small>{occupied}</small>}
            </button>)}
          </div>}
        </section>;
      })}
    </div>
    <button type="button" className="button primary full" disabled={!ready} onClick={finish}>{prompt}</button>
    {cancel && <button type="button" className="button subtle full" onClick={cancel}>取消更改</button>}
  </section>;
}
