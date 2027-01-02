import { chicagoStandings } from './chicago';
import { imps } from './imps';
export { imps } from './imps';
import { adjustedImps, adjustedMatchpoints, matchAward, neubergMatchpoints } from './adjusted-score';
import { penaltyTotal } from './penalties';
import { isImpKnockout } from './knockout-status';
import { bamBoardPoints, type TeamScoring } from './team-method';
import {
  BridgeEvent,
  Projection,
  PublicEvent,
  MatchScore,
  Result,
  ResultInput,
  Standing,
  Trim,
  Vulnerability,
  resultKey,
} from './model';
import { expectedResultCount, teamBoardReceived } from './result-status';
import { teamByes } from './team-movement';
// Assigned scores remain in NS coordinates; the side selects the awarded contract.
export function awardedResult(result: Result | undefined, side: 'ns' | 'ew'): Result | undefined {
  return result?.split && result.status !== 'cancelled'
    ? { ...result, ...result.split[side] }
    : result;
}
export function teamBoardImps(
  open: Result,
  closed: Result,
  event: Pick<BridgeEvent, 'teamFormat'>,
): [number, number] {
  const [a, b] = independentBoardImps(open, closed);
  if (!isImpKnockout(event)) return [a, b];
  // Law 12C4: average the two separately calculated scores in knockout play.
  const margin = (a - b) / 2;
  return [margin, -margin];
}
function independentBoardImps(open: Result, closed: Result): [number, number] {
  const award = matchAward(open, closed);
  if (award) return [adjustedImps(award.ns), adjustedImps(award.ew)];
  if (
    open.status === 'cancelled' ||
    closed.status === 'cancelled'
  )
    return [0, 0];
  return [
    imps(awardedResult(open, 'ns')!.nsScore - awardedResult(closed, 'ew')!.nsScore),
    imps(awardedResult(closed, 'ns')!.nsScore - awardedResult(open, 'ew')!.nsScore),
  ];
}
export function teamBoardPoints(
  open: Result,
  closed: Result,
  event: TeamScoring,
): [number, number] {
  return event.teamMethod === 'bam'
    ? bamBoardPoints(open, closed, event)
    : teamBoardImps(open, closed, event);
}
export function displayedTeamBoardPoints(
  event: TeamScoring,
  match: MatchScore | undefined,
  board: number,
  open: Result | undefined,
  closed: Result | undefined,
) {
  if (event.teamMethod === 'bam') return match?.bamBoards?.[board];
  const counted = match?.boardImps?.[board];
  if (counted) return counted;
  // Both room results can be public before this board counts toward VP.
  if (!open || !closed || open.status === 'cancelled' || closed.status === 'cancelled') return;
  return teamBoardImps(open, closed, event);
}
export function trimScores(values: number[], trim: Trim = 'none') {
  const ordered = [...values].sort((a, b) => a - b);
  const n =
    values.length < 3
      ? 0
      : trim === 'one'
        ? 1
        : trim === 'ten-percent'
          ? Math.floor(values.length / 10)
          : 0;
  return n ? ordered.slice(n, -n) : ordered;
}
// An initial zero is not a published team score. Awarded byes also count.
export function displayedTeamScore(
  event: Pick<BridgeEvent, 'kind' | 'teamMethod' | 'teamFormat' | 'knockout'> & { projection: Projection },
  id: string,
  score: number | null | undefined,
  round = Infinity,
) {
  if (event.kind !== 'teams' || isImpKnockout(event)) return score ?? null;
  const scored = event.projection.matches.some((m) =>
    m.round <= round && (m.a === id || m.b === id) && m.vpA != null && m.vpB != null,
  ) || event.projection.byes?.some((b) => b.round <= round && b.participantId === id && b.awarded);
  return scored ? score ?? null : null;
}

export function teamStandingsThroughRound(
  event: Pick<PublicEvent, 'participants' | 'penalties'> & { projection: Projection },
  round: number,
) {
  const rows = event.participants.map((p) => ({ ...p, score: 0, rank: 0 }));
  for (const bye of event.projection.byes ?? [])
    if (bye.awarded && bye.vp != null && bye.round <= round)
      rows.find((p) => p.id === bye.participantId)!.score += bye.vp;
  for (const match of event.projection.matches.filter((m) => m.round <= round)) {
    if (match.vpA === null || match.vpB === null) continue;
    rows.find((p) => p.id === match.a)!.score += match.vpA;
    rows.find((p) => p.id === match.b)!.score += match.vpB;
  }
  // A hidden total must not outrank a visible negative score.
  const hidden = new Set(event.projection.standings.filter(row => row.score === null).map(row => row.id));
  return rankStandings(rows.map(row => {
    const entries = event.penalties?.[row.id]?.filter(entry => entry.round <= round);
    return { ...row, score: hidden.has(row.id) ? null : row.score - penaltyTotal(entries) };
  }));
}
export function impPairScore(
  score: number,
  all: number[],
  index: number,
  method: 'crossimp' | 'butler',
  trim: Trim,
) {
  if (all.length < 2) return { value: null, datum: undefined };
  const sample = trimScores(method === 'butler' ? all : all.filter((_, i) => i !== index), trim);
  if (method === 'crossimp')
    return {
      value: sample.reduce((n, x) => n + imps(score - x), 0) / sample.length,
      datum: undefined,
    };
  const mean = sample.reduce((n, x) => n + x, 0) / sample.length;
  const datum = roundedDatum(mean);
  return { value: imps(score - datum), datum };
}
export function roundedDatum(mean: number) {
  return Math.sign(mean) * Math.round(Math.abs(mean) / 10) * 10;
}
export function miniGameLevel(strain: ResultInput['strain']) {
  return strain === 'NT' ? 3 : strain === 'H' || strain === 'S' ? 4 : 5;
}
export function contractScore(
  r: ResultInput,
  vulnerability: Vulnerability,
  miniBridge = r.miniBridge ?? false,
): number {
  if (miniBridge && (r.doubled !== 1 || (r.level !== 1 && r.level !== miniGameLevel(r.strain)))) {
    throw new Error('迷你橋牌 僅接受一線或成局合約，不可 Pass、加倍或再加倍');
  }
  if (r.level === 0) return 0;
  const ns = r.declarer === 'N' || r.declarer === 'S';
  const vul = !miniBridge && (vulnerability === 'All' || vulnerability === (ns ? 'NS' : 'EW'));
  const over = r.tricks - r.level - 6;
  let score: number;
  if (over < 0) {
    const down = -over;
    let penalty = down * (vul ? 100 : 50);
    if (r.doubled > 1)
      penalty =
        (vul
          ? 200 + Math.max(0, down - 1) * 300
          : 100 + Math.min(2, down - 1) * 200 + Math.max(0, down - 3) * 300) *
        (r.doubled / 2);
    score = -penalty;
  } else {
    const minor = r.strain === 'C' || r.strain === 'D';
    const trickPoints = (r.level * (minor ? 20 : 30) + (r.strain === 'NT' ? 10 : 0)) * r.doubled;
    score = trickPoints + (trickPoints >= 100 ? (vul ? 500 : 300) : 50);
    score +=
      r.doubled === 1 ? over * (minor ? 20 : 30) : over * (vul ? 200 : 100) * (r.doubled / 2);
    if (r.doubled > 1) score += 50 * (r.doubled / 2);
    if (r.level === 6) score += vul ? 750 : 500;
    if (r.level === 7) score += vul ? 1500 : 1000;
  }
  return score * (ns ? 1 : -1);
}
export function canEstimateVp(match: MatchScore) {
  return match.hasComparedScore === true && match.completed > 0 && match.completed < match.total &&
    (match.vpA === null || match.vpB === null);
}

// An imported VP award can count in the standings before any boards can be compared.
export function provisionalWithoutScores(match: MatchScore) {
  return !!match.provisional && (!match.completed || !match.hasComparedScore);
}

const vpTables = new Map<number, number[]>();
// WBF continuous 20–0 scale, including the official 0.01 concavity correction.
// https://www.worldbridge.org/wp-content/uploads/2019/06/VP-Scale-Functiondetails.pdf
export function vp(margin: number, boards: number): number {
  if (boards < 1) throw new Error('牌數必須大於零');
  if (!vpTables.has(boards)) {
    const tau = (Math.sqrt(5) - 1) / 2,
      blitz = 15 * Math.sqrt(boards);
    const table = Array.from({ length: Math.ceil(blitz) + 2 }, (_, i) =>
      Math.round(Math.min(20, 10 + (10 * (1 - tau ** ((3 * i) / blitz))) / (1 - tau ** 3)) * 100),
    );
    for (let pass = 0; pass < 100; pass++) {
      let changed = false;
      for (let i = 1; i < table.length - 1; i++)
        if (table[i + 1] - table[i] > table[i] - table[i - 1]) {
          table[i]++;
          changed = true;
        }
      if (!changed) break;
    }
    vpTables.set(boards, table);
  }
  const table = vpTables.get(boards)!;
  const win = table[Math.min(Math.abs(margin), table.length - 1)] / 100;
  return margin >= 0 ? win : Math.round((20 - win) * 100) / 100;
}
type ProjectionInput = Pick<
  BridgeEvent,
  | 'chicago'
  | 'club'
  | 'kind'
  | 'participants'
  | 'assignments'
  | 'results'
  | 'teamMethod'
  | 'teamFormat'
  | 'bam'
  | 'pairMethod'
  | 'neuberg'
  | 'adjustedSession'
  | 'trim'
  | 'provisionalVp'
  | 'publicTiming'
  | 'byeVp'
  | 'currentRound'
  | 'swiss'
  | 'knockout'
> & Pick<PublicEvent, 'penalties'> & { boards: { number: number }[]; includeBoardImps?: boolean };

export function pairStandingsBeforeRound(event: ProjectionInput, round: number): Standing[] {
  const assignments = event.assignments.filter((a) => a.round < round);
  const ids = new Set(assignments.map((a) => a.id));
  const results = Object.fromEntries(
    Object.entries(event.results).filter(([, r]) => ids.has(r.assignmentId)),
  );
  return project({ ...event, assignments, results, penalties: {} }).standings;
}

export function teamMatchScores(e: ProjectionInput) {
  const matches: MatchScore[] = [];
  const byes = teamByes(e).map((bye) => {
    const tables = e.assignments.filter((a) => a.round === bye.round);
    const awarded = e.teamFormat === 'jungle'
      ? !!e.club?.finalized.includes(bye.round)
      : tables.length > 0 && tables.every((a) => a.boards.every((b) => !!e.results[resultKey(a.id, b)]));
    return { ...bye, awarded };
  });
  for (const open of e.assignments.filter((a) => a.room === 'open')) {
    const closed = e.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed');
    if (!closed) continue;
    const match: MatchScore = {
      id: open.matchId,
      round: Math.max(open.round, closed.round),
      a: open.ns,
      b: open.ew,
      ...(e.teamMethod === 'bam' ? { bamA: 0, bamB: 0 } : {}),
      impsA: 0,
      impsB: 0,
      marginA: 0,
      marginB: 0,
      split: false,
      completed: 0,
      total: open.boards.length,
      vpA: null as number | null,
      vpB: null as number | null,
    };
    const pending = e.provisionalVp?.[match.id];
    const boardImps: MatchScore['boardImps'] = e.includeBoardImps ? {} : undefined;
    let cancelled = 0;
    const ruling: NonNullable<MatchScore['ruling']> = { imps: [0, 0], awards: [0, 0] };
    for (const board of open.boards) {
      const x = e.results[resultKey(open.id, board)],
        y = e.results[resultKey(closed.id, board)];
      if (!teamBoardReceived(x, y, !!pending || isImpKnockout(e))) continue;
      if (x?.status === 'cancelled' || y?.status === 'cancelled') {
        cancelled++;
        match.completed++;
        continue;
      }
      // The public projection uses VP-visible results, independently of visible contracts.
      match.hasComparedScore = true;
      const points = teamBoardImps(x, y, e);
      const [imp, otherImp] = points;
      if (boardImps) boardImps[board] = points;
      if (e.teamMethod === 'bam') {
        const [a, b] = bamBoardPoints(x, y, e);
        (match.bamBoards ??= {})[board] = [a, b];
        match.bamA! += a;
        match.bamB! += b;
      }
      match.marginA += imp;
      match.marginB += otherImp;
      const uneven = !isImpKnockout(e) && (!!(x.split || y.split) || imp !== -otherImp);
      match.split ||= uneven;
      const side = uneven ? ruling.awards : ruling.imps;
      side[0] += uneven ? imp : Math.max(0, imp);
      side[1] += uneven ? otherImp : Math.max(0, otherImp);
      match.impsA += Math.max(0, imp);
      match.impsB += Math.max(0, otherImp);
      match.completed++;
    }
    if (match.split) match.ruling = ruling;
    const provisionalVp = pending?.vp;
    const partial = match.completed < match.total;
    const perBoard = e.publicTiming?.vp === 'board' && match.hasComparedScore;
    if (!isImpKnockout(e) && (partial ? perBoard : cancelled < match.total)) {
      if (partial) match.provisional = true;
      match.vpA =
        e.teamMethod === 'bam'
          ? Math.round(match.bamA! * 100) / 100
          : vp(match.marginA, match.total);
      match.vpB =
        e.teamMethod === 'bam'
          ? Math.round(match.bamB! * 100) / 100
          : vp(match.marginB, match.total);
    } else if (partial && provisionalVp) {
      [match.vpA, match.vpB] = provisionalVp;
      match.provisional = true;
    }
    if (boardImps && !provisionalWithoutScores(match) && (match.vpA !== null || canEstimateVp(match))) {
      match.boardImps = boardImps;
      match.runningImps = match.ruling?.imps ?? [match.impsA, match.impsB];
    }
    matches.push(match);
  }
  return { matches, byes };
}

export function storedWithProjection(event: BridgeEvent, requests: string[]) {
  let projection: Projection;
  return { event, requests, get projection() { return projection ??= project(event); } };
}

export function project(e: ProjectionInput, chicagoDirector = false): Projection {
  const counts = { received: Object.keys(e.results).length, expected: expectedResultCount(e) };
  if (e.chicago) return {
    ...counts,
    standings: rankStandings(chicagoStandings(e, e.chicago, chicagoDirector).rows),
    matches: [],
    pairScores: {},
  };
  const standing: Standing[] = e.participants.map((p) => ({
    ...p,
    rank: 0,
    score: e.kind === 'teams' ? 0 : null,
    secondary: 0,
    played: 0,
    total: 0,
  }));
  const byId = Object.fromEntries(standing.map((s) => [s.id, s]));
  const projection: Projection = {
    standings: standing,
    matches: [],
    pairScores: {},
    ...counts,
  };
  for (const a of e.assignments) for (const id of [a.ns, a.ew]) byId[id].total += a.boards.length;
  if (e.kind === 'teams') {
    const { matches, byes } = teamMatchScores(e);
    projection.matches = matches;
    projection.byes = byes;
    for (const bye of byes) if (bye.awarded) byId[bye.participantId].score! += bye.vp;
    for (const match of matches) {
      for (const id of [match.a, match.b]) byId[id].played += match.completed;
      if (match.vpA === null || match.vpB === null) continue;
      byId[match.a].score! += match.vpA;
      byId[match.b].score! += match.vpB;
      if (match.provisional) {
        byId[match.a].provisional = true;
        byId[match.b].provisional = true;
      } else {
        byId[match.a].secondary! += e.teamMethod === 'bam' ? match.vpA - match.vpB : match.marginA;
        byId[match.b].secondary! += e.teamMethod === 'bam' ? match.vpB - match.vpA : match.marginB;
      }
    }
    for (const row of standing) row.total /= 2;
  } else {
    const totals: Record<string, { mp: number; top: number }> = Object.fromEntries(
      standing.map((s) => [s.id, { mp: 0, top: 0 }]),
    );
    const scheduledCounts = new Map<number, number>();
    for (const a of e.assignments)
      for (const board of a.boards)
        scheduledCounts.set(board, (scheduledCounts.get(board) ?? 0) + 1);
    const neubergTarget =
      e.neuberg && (e.pairMethod ?? 'mp') === 'mp' ? Math.max(0, ...scheduledCounts.values()) : 0;
    const adjustedTables: { a: BridgeEvent['assignments'][number]; r: Result; top: number; provisional: boolean }[] = [];
    const method = e.pairMethod ?? 'mp';
    for (const board of e.boards) {
      const assignments = e.assignments.filter((a) => a.boards.includes(board.number));
      const received = assignments
        .map((a) => ({ a, r: e.results[resultKey(a.id, board.number)] }))
        .filter(({ r }) => r && r.status !== 'cancelled');
      const entries = received.filter(({ r }) => r.status !== 'adjusted');
      const adjusted = received.filter(({ r }) => r.status === 'adjusted' && r.adjusted);
      const provisional = assignments.some((a) => !e.results[resultKey(a.id, board.number)]);
      const target = method === 'mp'
        ? adjusted.length ? Math.max(2, neubergTarget || received.length) : neubergTarget
        : 0;
      for (const a of assignments)
        if (e.results[resultKey(a.id, board.number)]?.status === 'cancelled') {
          byId[a.ns].played++;
          byId[a.ew].played++;
          projection.pairScores[resultKey(a.id, board.number)] = {
            ns: null,
            ew: null,
            top: 0,
            provisional: false,
            cancelled: true,
          };
        }
      const rawTop = 2 * (entries.length - 1);
      const top = target ? 2 * (target - 1) : rawTop;
      for (const entry of adjusted) adjustedTables.push({ ...entry, top, provisional });
      for (const [index, { a, r }] of entries.entries()) {
        byId[a.ns].played++;
        byId[a.ew].played++;
        let ns =
          rawTop <= 0 && !adjusted.length
            ? null
            : entries.reduce(
                (mp, x) =>
                  mp +
                  (awardedResult(r, 'ns')!.nsScore > awardedResult(x.r, 'ns')!.nsScore
                    ? 2
                    : awardedResult(r, 'ns')!.nsScore === awardedResult(x.r, 'ns')!.nsScore
                      ? 1
                      : 0),
                -1,
              );
        const imp =
          method === 'mp'
            ? undefined
            : impPairScore(
                awardedResult(r, 'ns')!.nsScore,
                entries.map((x) => awardedResult(x.r, 'ns')!.nsScore),
                index,
                method,
                e.trim ?? 'none',
              );
        if (imp) ns = imp.value;
        let ew =
          ns === null
            ? null
            : method === 'mp'
              ? entries.reduce(
                  (mp, x) =>
                    mp +
                    (awardedResult(r, 'ew')!.nsScore < awardedResult(x.r, 'ew')!.nsScore
                      ? 2
                      : awardedResult(r, 'ew')!.nsScore === awardedResult(x.r, 'ew')!.nsScore
                        ? 1
                        : 0),
                  -1,
                )
              : impPairScore(
                  -awardedResult(r, 'ew')!.nsScore,
                  entries.map((x) => -awardedResult(x.r, 'ew')!.nsScore),
                  index,
                  method,
                  e.trim ?? 'none',
                ).value;
        if (target && ns !== null && ew !== null) {
          ns = neubergMatchpoints(ns, entries.length, target);
          ew = neubergMatchpoints(ew, entries.length, target);
        }
        projection.pairScores[resultKey(a.id, board.number)] = {
          ns,
          ew,
          top: Math.max(0, top),
          provisional,
          datum: imp?.datum,
        };
        if (ns !== null && ew !== null) {
          totals[a.ns].mp += ns;
          totals[a.ns].top += method === 'mp' ? top : 1;
          totals[a.ew].mp += ew;
          totals[a.ew].top += method === 'mp' ? top : 1;
        }
      }
    }
    // Snapshot only comparison scores so one artificial award cannot feed another.
    const session = Object.fromEntries(Object.entries(totals).map(([id, t]) => [
      id, e.adjustedSession !== false && t.top ? t.mp / t.top : undefined,
    ]));
    for (const { a, r, top, provisional } of adjustedTables) {
      const award = r.adjusted!;
      const points = (side: 'ns' | 'ew') => method === 'mp'
        ? adjustedMatchpoints(award[side], top, session[a[side]])
        : adjustedImps(award[side], session[a[side]]);
      const ns = points('ns'), ew = points('ew');
      projection.pairScores[resultKey(a.id, r.board)] = { ns, ew, top: Math.max(0, top), provisional };
      for (const side of ['ns', 'ew'] as const) {
        byId[a[side]].played++;
        totals[a[side]].mp += side === 'ns' ? ns : ew;
        totals[a[side]].top += method === 'mp' ? top : 1;
      }
    }
    for (const row of standing) {
      const t = totals[row.id];
      row.score = t.top
        ? e.pairMethod && e.pairMethod !== 'mp'
          ? t.mp
          : (100 * t.mp) / t.top
        : e.pairMethod && e.pairMethod !== 'mp'
          ? 0
          : 50;
      row.secondary = t.mp;
    }
  }
  if (isImpKnockout(e)) {
    const places = new Map<string,number>();
    for (const m of e.knockout?.rounds.at(-1)?.matches ?? []) {
      if (!m.place || !m.decision) continue;
      if (m.decision.winner) places.set(m.decision.winner,m.place);
      if (m.decision.loser) places.set(m.decision.loser,m.place+1);
    }
    projection.standings = standing.map(row => ({...row,score:null,secondary:0,rank:places.get(row.id) ?? 0}));
    return projection;
  }
  for (const row of standing) {
    row.penalty = penaltyTotal(e.penalties?.[row.id]);
    if (row.score !== null) {
      row.score -= row.penalty;
      if (e.teamFormat === 'jungle') row.score = Number(row.score.toFixed(2));
    }
  }
  // Only fixed-direction events rank each group independently.
  const grouped = e.kind === 'pairs' && standing.length > 0 && standing.every((s) => s.group);
  const groups = grouped ? (['NS', 'EW'] as const) : [undefined];
  projection.standings = groups.flatMap((group) => {
    return rankStandings(standing.filter((s) => !grouped || s.group === group));
  });
  return projection;
}

export function rankStandings<T extends Pick<Standing, 'id' | 'score' | 'rank'>>(rows: T[]) {
  rows.sort(
    (a, b) =>
      (a.score === null
        ? b.score === null
          ? 0
          : 1
        : b.score === null
          ? -1
          : b.score - a.score) || a.id.localeCompare(b.id, 'en', { numeric: true }),
  );
  rows.forEach((row, i) => {
    const previous = rows[i - 1];
    row.rank =
      previous &&
      (row.score === null) === (previous.score === null) &&
      Math.abs((row.score ?? 0) - (previous.score ?? 0)) <= 1e-8
        ? previous.rank
        : i + 1;
  });
  return rows;
}
