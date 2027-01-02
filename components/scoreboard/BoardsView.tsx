import { useMemo } from 'react';
import { analysisKey } from '@/lib/deal-analysis';
import { normalizeLead } from '@/lib/lead-mismatches';
import { isPlayed } from '@/lib/result-status';
import { DiscussionProvider } from '../board-discussion-context';
import { DecimalScore, PairScoreValue } from '../score-value';
import { BoardDanmaku } from '../board-danmaku';
import { BoardDiscussion } from '../board-discussion';
import { knockoutBoardGroups } from '@/lib/knockout-display';
import { displayedBoardNumber, neighboringBoard, boardRounds as getBoardRounds } from '@/lib/board-navigation';
import { getBoardDatums } from '@/lib/datum';

import type { Assignment, Board, PublicEvent, Result } from '@/lib/model';
import { resultKey } from '@/lib/model';
import { awardedResult, imps, teamBoardPoints } from '@/lib/scoring';
import { tableNames } from '@/lib/table-names';
import { isInterleaved, roundLabel } from '@/lib/team-movement';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { BoardInformation, DealExplorer } from '../deal-explorer';
import { HcpSummary } from '../hcp-fields';
import { BoardShareActions } from '../board-share-actions';
import { Contract, hasDeal, pairTone, signed } from '../scoreboard-shared';
import { DealDiagram } from '../scoreboard-widgets';

type Props = {
  awayPerspective: boolean;
  board: number;
  director: boolean;
  event: PublicEvent;
  previewDeal: () => Promise<void>;
  previewing: boolean;
  privateDeal: {
    eventId: string;
    board: Board;
    results: PublicEvent['results'];
    pairScores: PublicEvent['projection']['pairScores'];
  } | null;
  resultSelection: number;
  resultSort: string;
  selectedResult: string;
  setAwayPerspective: React.Dispatch<React.SetStateAction<boolean>>;
  setBoard: React.Dispatch<React.SetStateAction<number>>;
  setPrivateDeal: React.Dispatch<
    React.SetStateAction<{
      eventId: string;
      board: Board;
      results: PublicEvent['results'];
      pairScores: PublicEvent['projection']['pairScores'];
    } | null>
  >;
  setResultSelection: React.Dispatch<React.SetStateAction<number>>;
  setResultSort: React.Dispatch<React.SetStateAction<string>>;
  setSelectedResult: React.Dispatch<React.SetStateAction<string>>;
  setTravellerSide: React.Dispatch<React.SetStateAction<'ns' | 'ew'>>;
  travellerSide: 'ns' | 'ew';
};
export function BoardsView({
  awayPerspective,
  board,
  director,
  event: snapshot,
  previewDeal,
  previewing,
  privateDeal,
  resultSelection,
  resultSort,
  selectedResult,
  setAwayPerspective,
  setBoard,
  setPrivateDeal,
  setResultSelection,
  setResultSort,
  setSelectedResult,
  setTravellerSide,
  travellerSide,
}: Props) {
  const jungle = snapshot.jungleCup;
  // Jungle publishes table numbers separately from the redacted schedule.
  // Use only those numbers for table order, controls and the review export.
  const event = useMemo(() => jungle ? {
    ...snapshot,
    assignments: snapshot.assignments.map(a => ({ ...a, table: jungle.tables[a.id].number })),
  } : snapshot, [snapshot, jungle]);
  function chooseResult(id: string) {
    setSelectedResult((current) => (current === id ? '' : id));
    setResultSelection((value) => value + 1);
  }
  function sortHeading(key: 'table' | 'score' | 'points', label: string) {
    const active = resultSort.startsWith(key);
    const descending = resultSort.endsWith('desc');
    return (
      <th aria-sort={active ? (descending ? 'descending' : 'ascending') : 'none'}>
        <button
          type="button"
          className="traveller-sort"
          onClick={() =>
            setResultSort(
              `${key}-${active ? (descending ? 'asc' : 'desc') : key === 'table' ? 'asc' : 'desc'}`,
            )
          }
        >
          {label}
        </button>
      </th>
    );
  }
  const name = (pid: string) => event?.participants.find((p) => p.id === pid)?.name ?? pid;
  const boardRounds = event.knockout ? knockoutBoardGroups(event.knockout) : getBoardRounds(event).map(r => ({
    ...r,
    label: '第 ' + roundLabel(event, r.round) + ' 圈',
  }));
  const schedule = boardRounds.flatMap(r => r.boards);
  const selectedBoard = event.boards.find(b => b.number === board) ?? event.boards[0];
  const displayBoard =
    director &&
    privateDeal &&
    privateDeal.eventId === event?.id &&
    privateDeal.board.number === selectedBoard?.number &&
    privateDeal.board.dealer === selectedBoard.dealer &&
    privateDeal.board.vulnerability === selectedBoard.vulnerability &&
    (!hasDeal(selectedBoard) || analysisKey(privateDeal.board) === analysisKey(selectedBoard))
      ? privateDeal.board
      : selectedBoard;
  const privatePreview = displayBoard !== selectedBoard ? privateDeal : null;
  const boardResults = privatePreview?.results ?? event?.results ?? {};
  const hasResult = privatePreview ? undefined : event.hasResult;
  const boardPairScores = privatePreview?.pairScores ?? event?.projection.pairScores ?? {};
  const neighbor = (id: number, step: 1 | -1) => event.knockout ? schedule[schedule.indexOf(id) + step] : neighboringBoard(event.boards.map(b => b.number), id, step);
  const boardRound =
    boardRounds.find((r) => r.boards.includes(selectedBoard?.number ?? 0)) ?? boardRounds[0];
  const selectedAssignment = event.assignments.find((a) => a.id === selectedResult);
  const activeAssignment = selectedAssignment?.boards.includes(selectedBoard?.number ?? 0)
    ? selectedAssignment : undefined;
  // Only Jungle follows the live board into a new round despite a stale table selection.
  const resultRound = (jungle ? activeAssignment : selectedAssignment)?.round ?? boardRound?.round;
  const completedBoardScores =
    event && selectedBoard
      ? event.assignments
          .filter(
            (a) =>
              a.boards.includes(selectedBoard.number) &&
              (event.kind !== 'teams' ||
                isInterleaved(event.assignments) ||
                a.round === resultRound),
          )
          .map((a) => boardResults[resultKey(a.id, selectedBoard.number)])
          .filter(isPlayed)
      : [];
  const boardDatums = getBoardDatums(event, completedBoardScores);
  const datumDetails = {
    ns: boardDatums.ns.datum,
    ew: boardDatums.ew.datum,
    split: boardDatums.split,
  };
  const pairMethod = event?.pairMethod ?? 'mp';
  const displayBoardNumber = (n: number) => displayedBoardNumber(n, event ?? undefined);
  const butlerHint = (r: Result | undefined, side: 'ns' | 'ew') =>
    isPlayed(r) && boardDatums[side].datum !== null ? (
      <span className="muted butler-imp" title={`Butler IMP（${side === 'ns' ? '南北' : '東西'}視角）`}>
        (
        {signed(
          imps(
            awardedResult(r, side)!.nsScore * (side === 'ns' ? 1 : -1) - boardDatums[side].datum!,
          ),
        )}
        )
      </span>
    ) : null;
  const scoreSide = event?.kind === 'pairs' ? travellerSide : 'ns';
  const sideSign = scoreSide === 'ns' ? 1 : -1;
  const sideLabel = scoreSide.toUpperCase();
  const direction = scoreSide === 'ns' ? '南北' : '東西';
  const traveller =
    event && selectedBoard
      ? event.assignments
          .filter(
            (a) =>
              a.boards.includes(selectedBoard.number) &&
              (event.kind !== 'teams' ||
                isInterleaved(event.assignments) ||
                a.round === resultRound),
          )
          .sort((a, b) => {
            if (event.kind === 'teams')
              return String(a.table).localeCompare(String(b.table), 'en', { numeric: true });
            if (resultSort.startsWith('table'))
              return (
                (String(a.table).localeCompare(String(b.table), 'en', { numeric: true }) ||
                  a.round - b.round) * (resultSort.endsWith('desc') ? -1 : 1)
              );
            const value = (assignment: Assignment) => {
              const key = resultKey(assignment.id, selectedBoard.number),
                r = boardResults[key];
              if (!r || r.status === 'cancelled') return null;
              if (resultSort.startsWith('points')) {
                const points = boardPairScores[key];
                const score = points?.[scoreSide];
                return score == null
                  ? null
                  : pairMethod === 'mp'
                    ? points.top > 0
                      ? score / points.top
                      : null
                    : score;
              }
              return isPlayed(r) ? awardedResult(r, scoreSide)!.nsScore * sideSign : null;
            };
            const x = value(a),
              y = value(b);
            return x === null
              ? y === null
                ? 0
                : 1
              : y === null
                ? -1
                : (x - y) * (resultSort.endsWith('desc') ? -1 : 1);
          })
      : [];
  const blackout = !!jungle && !traveller.some(a => boardResults[resultKey(a.id, selectedBoard.number)]);
  const result = boardResults[resultKey(selectedResult, selectedBoard?.number ?? 0)];
  const activeResult = result?.lead ? { ...result, lead: normalizeLead(result.lead) ?? result.lead } : result;
  const activeNames = event ? tableNames(event.kind, event.participants, activeAssignment) : {};
  function selectTableLabel(a: Assignment, label = '') {
    const title = `選取第 ${a.table} 桌${label}`;
    if (!jungle) return title + '，查看首攻';
    const result = boardResults[resultKey(a.id, board)];
    if (!result) return title + '，未公開';
    if (result.status === 'cancelled') return title + '，已取消';
    return hasDeal(selectedBoard) && result.lead ? title + '，查看首引' : title;
  }
  function browseBoard(number: number) {
    setSelectedResult('');
    setBoard(number);
  }
  const boardNavigation =
    event && selectedBoard ? (
      <div className={`board-nav board-jump ${event.kind === 'pairs' ? 'pairs-board-jump' : ''}`}>
        <button
          className="icon-button"
          aria-label="上一副"
          disabled={neighbor(selectedBoard.number, -1) === undefined}
          onClick={() => {
            const previous = neighbor(selectedBoard.number, -1);
            if (previous !== undefined) browseBoard(previous);
          }}
        >
          <ArrowLeft size={18} />
        </button>
        <label className="board-number-picker">
          <strong className="board-number" aria-hidden="true">
            {displayBoardNumber(selectedBoard.number)}
          </strong>
          <select
            aria-label="選擇牌號"
            value={selectedBoard.number}
            onChange={(e) => browseBoard(Number(e.target.value))}
          >
            {event.kind === 'teams'
              ? boardRounds.map((round) => (
                  <optgroup
                    key={round.label + '-' + round.boards[0]}
                    label={round.label}
                  >
                    {round.boards.map((number, index) => (
                      <option key={index} value={number}>
                        牌號 {displayBoardNumber(number)}{!event.knockout && `（圈內第 ${index + 1} 牌）`}
                      </option>
                    ))}
                  </optgroup>
                ))
              : event.boards.map((board) => (
                  <option key={board.number} value={board.number}>
                    牌號 {displayBoardNumber(board.number)}{board.number !== displayBoardNumber(board.number) && `（流水 ${board.number}）`}
                  </option>
                ))}
          </select>
        </label>
        <button
          className="icon-button"
          aria-label="下一副"
          disabled={neighbor(selectedBoard.number, 1) === undefined}
          onClick={() => {
            const next = neighbor(selectedBoard.number, 1);
            if (next !== undefined) browseBoard(next);
          }}
        >
          <ArrowRight size={18} />
        </button>
      </div>
    ) : null;
  if (!selectedBoard) return null;
  return (
    <DiscussionProvider key={`${event.id}:${selectedBoard?.number}:${selectedBoard?.published}`} eventId={event.id} board={selectedBoard?.number ?? board} defaultEnabled={event.danmakuDefaultEnabled}>
      <div className="board-view">
      {event.knockout && <h3 className="board-stage">{boardRound?.label} · 牌號 {displayBoardNumber(selectedBoard.number)}</h3>}
      <div className={`board-layout board-detail-layout${activeResult?.split ? ' has-split-result' : ''}`}>
        {activeResult?.split && (
          <section className="panel board-split-result">
            <div className="panel-heading">
              <h3>不平衡合約</h3>
              <p className="footnote">下方牌局保留原始紀錄；判罰後各方分別依下列合約計分。</p>
              {(['ns', 'ew'] as const).map((side) => (
                <p key={side}>
                  {side === 'ns' ? '南北' : '東西'}獲判：
                  <Contract result={awardedResult(activeResult, side)} /> ·{' '}
                  <span className="mono">
                    {signed(awardedResult(activeResult, side)!.nsScore * (side === 'ns' ? 1 : -1))}
                  </span>
                </p>
              ))}
            </div>
          </section>
        )}
        <section className="panel deal-panel">
          {activeResult?.hcp && (
            <div className="panel-heading">
              <HcpSummary hcp={activeResult.hcp} />
            </div>
          )}
          {displayBoard !== selectedBoard && (
            <div className="panel-heading">
              <p>裁判私下檢視 · 牌型與未發布成績僅在此裝置顯示</p>
              <button type="button" className="button subtle" onClick={() => setPrivateDeal(null)}>
                關閉私下檢視
              </button>
              <button
                type="button"
                className="button subtle"
                disabled={previewing}
                onClick={previewDeal}
              >
                更新私下成績
              </button>
            </div>
          )}

          <div className="danmaku-stage">
          {displayBoard && hasDeal(displayBoard) && displayBoard.deal.N.length === 13 ? (
            <DealExplorer
              key={`${event.id}:${analysisKey(displayBoard)}`}
              board={{ ...displayBoard, number: displayBoardNumber(displayBoard.number) }}
              miniBridge={event.gameMode === 'minibridge'}
              result={activeResult?.status === 'adjusted' ? undefined : activeResult}
              playerNames={activeNames}
              resultSelection={resultSelection}
              tableSelected={!!activeAssignment && activeResult?.status !== 'adjusted'}
              onManualTrial={() => setSelectedResult('')}
              navigation={boardNavigation}
              averageScore={boardDatums[scoreSide].datum}
              scoreSide={sideLabel}
              datumDetails={datumDetails}
              validResults={completedBoardScores.length}
            />
          ) : (
            <div className="unpublished-board">
              <BoardInformation
                number={displayBoardNumber(selectedBoard.number)}
                averageScore={boardDatums[scoreSide].datum}
                scoreSide={sideLabel}
                datumDetails={datumDetails}
                validResults={completedBoardScores.length}
                navigation={boardNavigation}
              />
              <DealDiagram
                board={selectedBoard}
                onPreview={director && !hasDeal(selectedBoard) ? previewDeal : undefined}
                previewing={previewing}
              />
            </div>
          )}
          <BoardDanmaku />
          </div>
          {hasDeal(selectedBoard) && selectedBoard.deal.N.length > 0 && (
            <BoardShareActions key={selectedBoard.number} board={selectedBoard} event={event} selectedAssignmentId={selectedResult} />
          )}
        </section>
        <section className="panel board-results">
          <div className="panel-heading">
            <div>
              <h3>
                {event.kind === 'teams'
                  ? event.teamMovement
                    ? '跨圈兩桌逐副比較'
                    : '開閉兩室逐副比較'
                  : '單副成績表'}
              </h3>
            </div>
            {event.kind === 'teams' && (
              <button
                type="button"
                className="button subtle"
                aria-pressed={awayPerspective}
                onClick={() => setAwayPerspective((value) => !value)}
              >
                {awayPerspective ? '改看主隊' : '改看客隊'}
              </button>
            )}
          </div>
          <div className="table-scroll">
            {event.kind === 'teams' ? (
              <table>
                <thead>
                  <tr>
                    <th>對戰</th>
                    <th>南北合約</th>
                    <th>東西合約</th>
                    <th>{jungle ? 'BAM' : event.teamMethod === 'bam' ? 'VP' : 'IMP'}</th>
                  </tr>
                </thead>
                <tbody>
                  {traveller
                    .filter((a) => a.room === 'open' && a.boards.includes(selectedBoard.number))
                    .map((a) => {
                      const closed = event.assignments.find(
                        (c) => c.matchId === a.matchId && c.room === 'closed' && c.boards.includes(selectedBoard.number),
                      );
                      if (!closed) return null;
                      const x = boardResults[resultKey(a.id, selectedBoard.number)],
                        y = boardResults[resultKey(closed.id, selectedBoard.number)];
                      const points = event.teamMethod === 'bam' && !privatePreview
                        ? event.projection.matches.find((m) => m.id === a.matchId)?.bamBoards?.[selectedBoard.number]
                        : x && y ? teamBoardPoints(x, y, event) : undefined;
                      const score = points?.[awayPerspective ? 1 : 0];
                      const nsTable = awayPerspective ? closed : a;
                      const contracts = [
                        { table: nsTable, label: '南北', result: awayPerspective ? y : x, side: 'ns' },
                        { table: awayPerspective ? a : closed, label: '東西', result: awayPerspective ? x : y, side: 'ew' },
                      ] as const;
                      return (
                        <tr
                          key={a.id}
                          className={
                            selectedResult === a.id || selectedResult === closed.id
                              ? 'selected-result selectable-result'
                              : 'selectable-result'
                          }
                          tabIndex={0}
                          role="button"
                          aria-pressed={selectedResult === nsTable.id}
                          onClick={() => chooseResult(nsTable.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              chooseResult(nsTable.id);
                            }
                          }}
                          aria-label={selectTableLabel(nsTable)}
                        >
                          <td>
                            <strong
                              className="board-team-name"
                              title={name(awayPerspective ? a.ew : a.ns)}
                            >
                              {name(awayPerspective ? a.ew : a.ns)}
                            </strong>
                            <small
                              className="block muted board-team-name"
                              title={name(awayPerspective ? a.ns : a.ew)}
                            >
                              vs {name(awayPerspective ? a.ns : a.ew)}
                            </small>
                          </td>
                          {contracts.map(({ table, label, result, side }) => {
                            const awarded = awardedResult(result, side);
                            return (
                              <td
                                key={table.id}
                                tabIndex={0}
                                role="button"
                                aria-label={selectTableLabel(table, label + '合約')}
                                aria-pressed={selectedResult === table.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  chooseResult(table.id);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    chooseResult(table.id);
                                  }
                                }}
                              >
                                <Contract result={awarded} hasResult={blackout || hasResult?.[resultKey(table.id, selectedBoard.number)]} />
                                <small className="block mono team-raw-score">
                                  {isPlayed(awarded)
                                      ? signed(side === 'ns' ? awarded.nsScore : -awarded.nsScore)
                                      : '—'}
                                  {butlerHint(result, side)}
                                </small>
                              </td>
                            );
                          })}
                          <td className="accent mono">
                            {!jungle && (x?.status === 'cancelled' || y?.status === 'cancelled')
                              ? '取消'
                              : score != null
                                ? <DecimalScore text={event.teamMethod === 'bam' ? score : signed(score)} />
                                : '—'}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            ) : (
              <table>
                <thead>
                  <tr>
                    {sortHeading('table', '桌/圈')}
                    <th>
                      <button
                        type="button"
                        className="traveller-sort side-switch"
                        aria-label={`目前${direction}，切換為${travellerSide === 'ns' ? '東西' : '南北'}`}
                        onClick={() => setTravellerSide(travellerSide === 'ns' ? 'ew' : 'ns')}
                      >
                        <span className={travellerSide === 'ns' ? 'side-active' : 'side-muted'}>
                          南北
                        </span>
                        ／
                        <span className={travellerSide === 'ew' ? 'side-active' : 'side-muted'}>
                          東西
                        </span>
                      </button>
                    </th>
                    <th>合約</th>
                    {sortHeading('score', `${direction}分`)}
                    {sortHeading('points', `${direction} ${pairMethod === 'mp' ? 'MP%' : 'IMP'}`)}
                  </tr>
                </thead>
                <tbody>
                  {traveller
                    .filter(
                      (a) =>
                        a.boards.includes(selectedBoard.number) &&
                        (event.kind !== 'teams' ||
                          isInterleaved(event.assignments) ||
                          a.round === resultRound),
                    )
                    .map((a) => {
                      const key = resultKey(a.id, selectedBoard.number),
                        r = boardResults[key],
                        mp = boardPairScores[key];
                      const scoreTone = pairTone(mp?.[travellerSide], mp?.top ?? 0, pairMethod);
                      return (
                        <tr
                          key={a.id}
                          className={
                            selectedResult === a.id
                              ? 'selected-result selectable-result'
                              : 'selectable-result'
                          }
                          tabIndex={0}
                          role="button"
                          aria-label={`選取第 ${a.table} 桌，查看首攻`}
                          aria-pressed={selectedResult === a.id}
                          onClick={() => chooseResult(a.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              chooseResult(a.id);
                            }
                          }}
                        >
                          <td className="table-round">
                            <span>{a.table}</span>{' '}
                            <small className="muted">/ R{roundLabel(event, a.round)}</small>
                          </td>
                          <td>
                            <span
                              className={`block ${travellerSide === 'ns' ? 'side-active' : 'side-muted'}`}
                            >
                              {name(a.ns)}
                            </span>
                            <span
                              className={`block ${travellerSide === 'ew' ? 'side-active' : 'side-muted'}`}
                            >
                              {name(a.ew)}
                            </span>
                          </td>
                          <td>
                            <Contract result={r} hasResult={hasResult?.[key]} />
                          </td>
                          <td className={`mono${pairMethod !== 'mp' ? ` ${scoreTone}` : ''}`}>
                            {isPlayed(r)
                              ? signed(awardedResult(r, scoreSide)!.nsScore * sideSign)
                              : '—'}
                          </td>
                          <td className={`mono ${scoreTone}`} data-method={pairMethod}>
                            <PairScoreValue value={mp?.[travellerSide]} top={mp?.top ?? 0} method={pairMethod} />
                            {mp?.provisional && <small className="block muted">暫定</small>}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            )}
          </div>
          {event.kind === 'teams' && !jungle && (
            <p className="footnote">
              {event.teamMethod === 'bam'
                ? 'BAM：以左欄第一支隊伍兩桌實得分數合計比較，依每牌勝／和／負給予 VP。'
                : `目前為${awayPerspective ? '客隊' : '主隊'}視角：南北合約為左欄第一支隊伍坐南北的那一桌，東西合約為該隊坐東西的那一桌。兩桌分數均為該隊實得分數，合計後換算 IMP，正數表示該隊得分。`}
            </p>
          )}
        </section>
      {selectedBoard && <BoardDiscussion key={`${event.id}:${selectedBoard.number}:${selectedBoard.published}`} eventId={event.id} board={selectedBoard.number} />}
      </div>
      </div>
    </DiscussionProvider>
  );
}
