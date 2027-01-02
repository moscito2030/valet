import blossom from 'edmonds-blossom';
import { chicagoBase, chicagoStandings } from '../chicago';
import { emptyBoard } from '../domain/board-slots';
import { DomainError } from '../domain-error';
import type { Assignment, BridgeEvent, Mutation } from '../model';
import { changesScoring } from '../stage-lifecycle';
import type { MutationContext } from './context';
import { setRoundCount } from './schedule';

export function checkChicagoCommand(event: BridgeEvent, command: Mutation) {
  if (!event.chicago) return;
  switch (command.action) {
    case 'chicago-config':
    case 'chicago-next':
    case 'stage-archive':
    case 'participants-setup':
    case 'pair-name':
    case 'club-seats-setup':
    case 'club-seat-fill':
    case 'club-register':
    case 'club-signup':
    case 'club-issue':
    case 'club-registration':
    case 'registration-limit':
    case 'desk-add':
    case 'desk-rename':
    case 'desk-remove':
    case 'remove-pair':
    case 'revoke-pair':
    case 'issue-seats':
    case 'club-seat':
    case 'club-play':
    case 'club-complete-table':
    case 'club-finalize':
    case 'results':
    case 'clear-result':
    case 'penalty':
    case 'revoke-penalty':
      return;
    case 'settings':
      if (!changesScoring(command) && command.maxBoardNumber === undefined) return;
      break;
    case 'club-config':
      if (command.enabled && command.mode !== 'table' && !command.deviceKey) return;
      break;
  }
  throw new DomainError('芝加哥使用搭檔收分與獨立桌次，無法套用這項設定。');
}

const edgeKey = (a: string, b: string) => [a, b].sort().join(':');

export function chicagoPairing(
  standings: { id: string; score: number }[],
  history: Pick<Assignment, 'ns' | 'ew'>[],
) {
  // Stable ties follow registration order. For a tie at the bottom the last pair rests.
  const rows = [...standings].sort((a, b) => b.score - a.score);
  const met = new Set(history.map((a) => edgeKey(a.ns, a.ew)));
  let bye: string | undefined;
  if (rows.length % 2) {
    // Every previous round was complete. Most games played = fewest byes.
    const games = new Map(rows.map((p) => [p.id, 0]));
    for (const a of history) for (const id of [a.ns, a.ew]) games.set(id, games.get(id)! + 1);
    const most = Math.max(...games.values());
    const index = rows.findLastIndex((p) => games.get(p.id) === most);
    bye = rows.splice(index, 1)[0].id;
  }
  const pairs: [string, string][] = [];
  const n = rows.length;
  if (!history.length) {
    for (let i = 0; i < n; i += 2) pairs.push([rows[i].id, rows[i + 1].id]);
    return { pairs, bye };
  }
  // A repeat among nonnegative pairs costs more than every possible rank gap
  // combined. Squared gaps favor adjacent ranks even when everyone is tied.
  const repeatCost = n ** 3;
  const edges: [number, number, number][] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const repeat = rows[j].score >= 0 && met.has(edgeKey(rows[i].id, rows[j].id));
      edges.push([i, j, (repeat ? 0 : repeatCost) + n ** 2 - (j - i) ** 2]);
    }
  const mate = blossom(edges, true);
  for (let i = 0; i < n; i++) {
    if (mate[mate[i]] !== i) throw new DomainError('無法完成配對，請檢查參賽名單。');
    if (mate[i] > i) pairs.push([rows[i].id, rows[mate[i]].id]);
  }
  return { pairs, bye };
}

export function applyChicagoCommand(
  context: MutationContext,
  command: Extract<Mutation, { action: 'chicago-config' | 'chicago-next' }>,
) {
  const { event } = context;
  if (!event.chicago || !event.club?.enabled) throw new DomainError('僅適用芝加哥俱樂部收分');
  const current = event.currentRound ?? 0;
  if (command.action === 'chicago-config') {
    const { totalRounds, boardsPerRound, ...rules } = command.chicago;
    const before = event.chicago;
    if (
      current &&
      (totalRounds !== event.rounds ||
        boardsPerRound !== event.boardsPerRound ||
        rules.initialBankroll !== before.initialBankroll ||
        rules.minBet !== before.minBet ||
        rules.baseDivisor !== before.baseDivisor ||
        rules.maxUnitsPerBoard !== before.maxUnitsPerBoard)
    )
      throw new DomainError('已產生對戰，只能切換即時更新排行榜。');
    setRoundCount(event, totalRounds);
    event.boardsPerRound = boardsPerRound;
    event.chicago = rules;
    context.detail = rules.liveStandings ? '逐副更新裁判排行榜' : '每桌收齊後更新裁判排行榜';
    return;
  }
  if (event.status !== 'live' || current >= event.rounds) throw new DomainError('已到最後一圈。');
  if (event.participants.length < 2) throw new DomainError('請先設定至少兩對搭檔。');
  if (current && !event.club.finalized.includes(current))
    throw new DomainError('本圈尚未結算。請先收齊並確認，或由裁判核對未完成的桌次。');
  const { initialBankroll, maxUnitsPerBoard: maxUnits } = event.chicago;
  const round = current + 1;
  const { rows } = chicagoStandings(event, event.chicago);
  const scores = new Map(rows.map((row) => [row.id, row.score]));
  // First-round pairings and the bye follow registration order. Stakes always use adjusted scores.
  const pairingRows = current ? rows : event.participants.map(({ id }) => ({ id, score: initialBankroll }));
  const { pairs, bye } = chicagoPairing(pairingRows, event.assignments);
  for (const [index, [ns, ew]] of pairs.entries()) {
    const table = index + 1;
    const id = `r${round}t${table}`;
    const a = scores.get(ns)!,
      b = scores.get(ew)!;
    const base = chicagoBase(a, b, event.chicago);
    // Leave enough precision for fractional adjustments as well as whole chips.
    const scale = Number.isInteger(a) && Number.isInteger(b) ? 1 : 100;
    if (
      !Number.isSafeInteger(
        Math.round(Math.max(Math.abs(a), Math.abs(b)) * scale) + base * (1 + maxUnits * event.boardsPerRound) * scale,
      )
    )
      throw new DomainError('本桌底注過大，資產超出可精確計分的範圍。');
    const boards = Array.from({ length: event.boardsPerRound }, (_, i) => {
      const number = event.boards.length + 1;
      const displayNumber = i + 1;
      event.boards.push({ ...emptyBoard(displayNumber, event), number, displayNumber });
      return number;
    });
    event.assignments.push({ id, matchId: id, room: 'pairs', round, table, ns, ew, boards, base });
  }
  event.currentRound = round;
  event.roundPhase = 'playing';
  context.detail = `第 ${round} 圈 · ${pairs.length} 桌` + (bye ? ` · ${bye} 輪空` : '');
}
