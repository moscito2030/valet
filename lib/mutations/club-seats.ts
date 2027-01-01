import { boardRange } from '../board-groups';
import { canSetupSeats, seatCountProblem, seatNameProblem, seatPairName } from '../club-seats';
import { DomainError } from '../domain-error';
import type { BridgeEvent, ClubSeat, Mutation } from '../model';
import type { MutationContext } from './context';

// Empty seats have a reserved ID but no row in the standings. Compute groups
// from the full seat list, even when the last pair registers first.
function orderRoster(event: BridgeEvent, seats: ClubSeat[]) {
  const pairs = new Map(event.participants.map((p) => [p.id, p]));
  event.participants = seats.flatMap(({ participantId, number }) => {
    const pair = pairs.get(participantId);
    if (!pair) return [];
    if (event.rankingMode === 'double')
      pair.group = number <= Math.ceil(seats.length / 2) ? 'NS' : 'EW';
    return [pair];
  });
}

export function requireRemovablePair(event: BridgeEvent, participantId: string) {
  const pair = event.participants.find((p) => p.id === participantId);
  if (pair?.players || pair?.captain || event.penalties?.[participantId]?.length)
    throw new DomainError('移除的搭檔已有賽員或判罰資料，請先處理原有資料');
}

export function setupClubSeats(event: BridgeEvent, count: number) {
  if (!canSetupSeats(event)) throw new DomainError('無法變更位子數');
  const problem = seatCountProblem(count, !!event.chicago, event.rankingMode === 'double');
  if (problem) throw new DomainError(problem);
  const club = (event.club ??= {
    enabled: true,
    mode: 'pair',
    tokens: {},
    confirmations: {},
    finalized: [],
  });
  const previous = club.seats ?? [];
  const removed = previous.slice(count);
  for (const { participantId } of removed) {
    requireRemovablePair(event, participantId);
    delete club.tokens[participantId];
  }
  club.enabled = true;
  club.mode = 'pair';
  club.seats = Array.from(
    { length: count },
    (_, i) =>
      previous[i] ?? {
        number: i + 1,
        participantId: 'p' + (i + 1),
        nameVersion: event.revision,
        issueVersion: 0,
      },
  );
  orderRoster(event, club.seats);
  return `位子數 ${previous.length} → ${count}`;
}

export function issueSeat(event: BridgeEvent, participantId: string, tokenHash: string) {
  const club = event.club;
  const seat = club?.seats?.find((s) => s.participantId === participantId);
  if (!club?.enabled || club.mode !== 'pair' || event.kind !== 'pairs' || !seat)
    throw new DomainError('搭檔或連結無效');
  club.tokens[participantId] = tokenHash;
  seat.issueVersion = event.revision + 1;
  return seat.number;
}

export function applyClubSeatCommand(
  context: MutationContext,
  command: Extract<
    Mutation,
    { action: 'club-seats-setup' | 'club-seat-fill' | 'club-register' | 'issue-seats' }
  >,
) {
  const { event } = context;
  if (command.action === 'club-seats-setup') {
    if (command.rankingMode !== undefined) {
      if (event.club?.seats || event.chicago) throw new DomainError('無法變更位子數');
      event.rankingMode = command.rankingMode;
    }
    context.detail = setupClubSeats(event, command.seatCount);
    return;
  }
  if (command.action === 'issue-seats') {
    const numbers = command.cards.map((card) =>
      issueSeat(event, card.participantId, card.tokenHash),
    );
    context.detail = boardRange(numbers);
    return;
  }
  const club = event.club;
  const seat = club?.seats?.find((s) =>
    command.action === 'club-register'
      ? club.tokens[s.participantId] === command.tokenHash
      : s.participantId === command.participantId,
  );
  if (!club?.enabled || club.mode !== 'pair' || !club.seats || !seat)
    throw new DomainError('連結已失效或收分模式未開啟', 403, 'club-link-invalid');
  if (!canSetupSeats(event)) throw new DomainError('已產生第一圈配對，請由裁判更正姓名。', 409);
  if (command.action === 'club-register' && club.registrationClosed)
    throw new DomainError('已截止報名，請由裁判代填或更正姓名。', 409, 'registration-closed');
  if (command.action === 'club-register' && command.nameVersion !== seat.nameVersion)
    throw new DomainError('姓名已變更，請重新核對', 409);

  const problem = seatNameProblem(command.names);
  if (problem) throw new DomainError(problem);
  const name = seatPairName(command.names);
  const id = seat.participantId;
  if (event.participants.some((p) => p.id !== id && p.name.trim() === name))
    throw new DomainError('搭檔名稱不可重複');
  const pair = event.participants.find((p) => p.id === id);
  const change = pair ? `${pair.name} → ${name}` : name;
  const actor =
    command.action === 'club-register'
      ? `${id.toUpperCase()} ${pair ? '修改' : '登錄'}姓名`
      : `裁判代填位子 ${seat.number} 姓名`;
  context.detail = `${actor}；${change}`;
  if (pair) pair.name = name;
  else event.participants.push({ id, name, players: '' });
  seat.nameVersion = event.revision + 1;
  orderRoster(event, club.seats);
}
