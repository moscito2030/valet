import {
  invalidClubLink,
  occupiedPairs,
  openRegistration,
  registrationClosed,
  registrationIdentity,
} from '../club-registration';
import { seatNameProblem, seatPairName } from '../club-seats';
import { DomainError } from '../domain-error';
import type { BridgeEvent, ClubDeskMember, ClubOpenRegistration, Mutation } from '../model';
import { stageRules } from '../stage-lifecycle';
import { requireRemovablePair } from './club-seats';
import type { MutationContext } from './context';

type Signup = Extract<Mutation, { action: 'club-signup' }>;
type Control = Extract<
  Mutation,
  {
    action:
      | 'club-registration'
      | 'registration-limit'
      | 'desk-add'
      | 'desk-rename'
      | 'desk-remove'
      | 'remove-pair'
      | 'revoke-pair'
      | 'club-issue';
  }
>;

function requirePreparing(event: BridgeEvent) {
  if (
    event.club?.firstRoundPaired ||
    event.assignments.length ||
    stageRules(event).phase !== 'preparing'
  )
    throw new DomainError('已產生第一圈配對，無法變更報名。', 409);
}

export function setupOpenRegistration(
  event: BridgeEvent,
  maxPairs: number,
  publicTokenHash: string,
) {
  if (
    event.kind !== 'pairs' ||
    event.club?.mode === 'table' ||
    event.participants.length ||
    !stageRules(event).canSetupParticipants ||
    event.club?.firstRoundPaired
  )
    throw new DomainError('請在未設定位子的空白雙人賽段啟用自由報名');
  const club = (event.club ??= {
    enabled: true,
    mode: 'pair',
    tokens: {},
    confirmations: {},
    finalized: [],
  });
  club.enabled = true;
  club.mode = 'pair';
  club.openRegistration = {
    maxPairs,
    publicTokenHash,
    issueVersion: 1,
    nextMemberSeq: 1,
    members: [],
  };
}

function requireSpace(event: BridgeEvent, registration: ClubOpenRegistration) {
  if (occupiedPairs(event, registration) >= registration.maxPairs)
    throw new DomainError('已額滿', 409, 'registration-full');
}

function singleName(value: string) {
  // Leave room for the separator and at least one character for the partner.
  const name = value.trim();
  if (seatNameProblem([name, '甲'])) throw new DomainError('請填寫一個姓名，最多 56 字元');
  return name;
}

function addMember(registration: ClubOpenRegistration, name: string, tokenHash?: string) {
  const id = 'm' + registration.nextMemberSeq++;
  registration.members.push({
    id,
    name: singleName(name),
    version: 1,
    ...(tokenHash && { tokenHash }),
  });
  return id;
}

function checkedPairName(event: BridgeEvent, names: [string, string], except?: string) {
  const problem = seatNameProblem(names);
  if (problem) throw new DomainError(problem);
  const name = seatPairName(names);
  if (event.participants.some((p) => p.id !== except && p.name.trim() === name))
    throw new DomainError('搭檔名稱不可重複');
  return name;
}

function updateGroups(event: BridgeEvent) {
  if (event.rankingMode === 'double')
    event.participants.forEach((p, index) => {
      p.group = index < event.participants.length / 2 ? 'NS' : 'EW';
    });
}

function addPair(event: BridgeEvent, names: [string, string], tokenHash: string) {
  const name = checkedPairName(event, names);
  const id = 'p' + (Math.max(0, ...event.participants.map((p) => Number(p.id.slice(1)))) + 1);
  event.participants.push({ id, name, players: '' });
  event.club!.tokens[id] = tokenHash;
  updateGroups(event);
  return id;
}

function clearPick(member: ClubDeskMember, notify = false) {
  delete member.wantedMemberId;
  if (notify) member.lastNotice = 'partner_matched';
  else delete member.lastNotice;
  member.version++;
}

function notifyOthers(registration: ClubOpenRegistration, ids: string[]) {
  for (const member of registration.members)
    if (!member.participantId && member.wantedMemberId && ids.includes(member.wantedMemberId))
      clearPick(member, true);
}

function deskMember(registration: ClubOpenRegistration, id: string) {
  return registration.members.find((m) => m.id === id && !m.participantId);
}

function renameMember(member: ClubDeskMember, name: string) {
  member.name = singleName(name);
  member.version++;
  return '配對區改名 ' + member.id;
}

function removeMember(registration: ClubOpenRegistration, id: string) {
  registration.members = registration.members.filter((m) => m.id !== id);
  notifyOthers(registration, [id]);
}

function removePair(event: BridgeEvent, registration: ClubOpenRegistration, id: string) {
  requireRemovablePair(event, id);
  event.participants = event.participants.filter((p) => p.id !== id);
  delete event.club!.tokens[id];
  delete registration.nameVersions?.[id];
  registration.members = registration.members.filter((m) => m.participantId !== id);
  updateGroups(event);
}

function match(
  event: BridgeEvent,
  registration: ClubOpenRegistration,
  a: ClubDeskMember,
  b: ClubDeskMember,
  hash: string,
) {
  if (a.id === b.id) throw new DomainError('請選擇兩位不同的選手');
  // The two desk members already occupy a place, even when registration is full.
  const id = addPair(event, [a.name, b.name], hash);
  for (const member of [a, b]) {
    member.participantId = id;
    clearPick(member);
  }
  // Keep linked records in the same order as the formal pair for later renames.
  registration.members = [...registration.members.filter((m) => m.participantId !== id), a, b];
  notifyOthers(registration, [a.id, b.id]);
  return `${a.id} / ${b.id} 配成 ${id.toUpperCase()}`;
}

export function revokePair(event: BridgeEvent, id: string) {
  const club = event.club!;
  delete club.tokens[id];
  for (const member of club.openRegistration?.members ?? []) {
    if (member.participantId === id && member.tokenHash) {
      delete member.tokenHash;
      member.version++;
    }
  }
}

export function registrationRestored(event: BridgeEvent, command: Signup) {
  if (command.input.action !== 'register-single' && command.input.action !== 'register-pair')
    return false;
  if (openRegistration(event).publicTokenHash !== command.tokenHash) invalidClubLink();
  return !!(
    registrationIdentity(event, command.cookieHash) ||
    registrationIdentity(event, command.newTokenHash)
  );
}

function signup(event: BridgeEvent, command: Signup) {
  const { input, tokenHash, newTokenHash } = command;
  if (input.action === 'register-jungle' || input.action === 'rename-jungle' || input.action === 'withdraw-jungle') invalidClubLink();
  const registration = openRegistration(event);
  const joining = input.action === 'register-single' || input.action === 'register-pair';
  const identity = joining ? undefined : registrationIdentity(event, tokenHash);
  if (!joining && !identity) invalidClubLink();
  if (registrationClosed(event)) throw new DomainError('已截止報名', 409, 'registration-closed');
  requirePreparing(event);

  if (joining) {
    requireSpace(event, registration);
    if (input.action === 'register-single')
      return '加入配對區 ' + addMember(registration, input.name, newTokenHash!);
    return '搭檔報名 ' + addPair(event, input.names, newTokenHash!);
  }

  if (input.action === 'rename-pair' || input.action === 'withdraw-pair') {
    if (identity?.kind !== 'pair') throw new DomainError('尚未配成搭檔', 409);
    const { pair } = identity;
    if (input.action === 'rename-pair') {
      if (input.nameVersion !== (registration.nameVersions?.[pair.id] ?? 0))
        throw new DomainError('姓名已變更，請重新核對', 409);
      pair.name = checkedPairName(event, input.names, pair.id);
      (registration.nameVersions ??= {})[pair.id] = event.revision + 1;
      const linked = registration.members.filter((m) => m.participantId === pair.id);
      linked.forEach((member, i) => {
        member.name = input.names[i];
        member.version++;
      });
      return '搭檔改名 ' + pair.id;
    }
    if (event.penalties?.[pair.id]?.length) throw new DomainError('已有裁判調整分，請洽裁判', 409);
    removePair(event, registration, pair.id);
    return '取消搭檔報名 ' + pair.id;
  }

  if (identity?.kind !== 'desk') throw new DomainError('已配成搭檔，請重新載入收分卡。', 409);
  const { member } = identity;
  if (input.version !== undefined && input.version !== member.version)
    throw new DomainError('配對狀態已變更，請重新核對', 409, 'member-version');
  switch (input.action) {
    case 'rename-single':
      return renameMember(member, input.name);
    case 'withdraw-single':
      removeMember(registration, member.id);
      return '退出配對區 ' + member.id;
    case 'cancel-pick':
      clearPick(member);
      return '取消選擇 ' + member.id;
    case 'pick': {
      if (input.wantedMemberId === member.id) throw new DomainError('不能選擇自己');
      const partner = deskMember(registration, input.wantedMemberId);
      if (!partner) {
        clearPick(member, true);
        return '對方已配對或移出配對區';
      }
      if (partner.wantedMemberId === member.id)
        return match(event, registration, member, partner, newTokenHash!);
      clearPick(member);
      member.wantedMemberId = partner.id;
      return '選擇搭檔 ' + member.id;
    }
  }
}

function control(event: BridgeEvent, command: Control) {
  if (command.action === 'club-registration') {
    const club = event.club;
    if (event.kind !== 'pairs' || !club?.enabled || club.mode !== 'pair')
      throw new DomainError('僅適用雙人賽搭檔收分');
    if (!command.registrationClosed) requirePreparing(event);
    club.registrationClosed = command.registrationClosed;
    return club.registrationClosed ? '截止報名' : '重新開放報名';
  }
  if (command.action === 'club-issue' && command.input.action === 'issue-registration') {
    const registration = event.club?.openRegistration;
    if (!registration) {
      if (command.input.maxPairs === undefined) throw new DomainError('請設定最大搭檔數');
      setupOpenRegistration(event, command.input.maxPairs, command.tokenHash);
      return `啟用自由報名，上限 ${command.input.maxPairs} 對`;
    }
    if (command.input.maxPairs !== undefined) throw new DomainError('請另行調整最大搭檔數');
    registration.publicTokenHash = command.tokenHash;
    registration.issueVersion++;
    return '重發公開報名 QR';
  }
  const registration = openRegistration(event);
  if (command.action === 'revoke-pair') {
    if (!event.participants.some((p) => p.id === command.pair)) throw new DomainError('找不到搭檔');
    revokePair(event, command.pair);
    return '撤銷收分卡 ' + command.pair;
  }
  requirePreparing(event);
  switch (command.action) {
    case 'registration-limit': {
      const occupied = occupiedPairs(event, registration);
      if (command.maxPairs < occupied) throw new DomainError(`已有 ${occupied} 對佔用名額`, 409);
      const previous = registration.maxPairs;
      registration.maxPairs = command.maxPairs;
      return `最大搭檔數 ${previous} → ${command.maxPairs}`;
    }
    case 'desk-add':
      requireSpace(event, registration);
      return '代加單人 ' + addMember(registration, command.name);
    case 'desk-rename': {
      const member = deskMember(registration, command.memberId);
      if (!member) throw new DomainError('對方已配對或移出配對區', 409);
      return renameMember(member, command.name);
    }
    case 'desk-remove':
      if (!deskMember(registration, command.memberId))
        throw new DomainError('對方已配對或移出配對區', 409);
      removeMember(registration, command.memberId);
      return '移出配對區 ' + command.memberId;
    case 'remove-pair':
      if (!event.participants.some((p) => p.id === command.pair))
        throw new DomainError('找不到搭檔');
      removePair(event, registration, command.pair);
      return '移除搭檔 ' + command.pair;
    case 'club-issue': {
      const { input } = command;
      if (input.action === 'register-pair') {
        requireSpace(event, registration);
        return '代填搭檔 ' + addPair(event, input.names, command.tokenHash);
      }
      if (input.action === 'desk-pair') {
        const [a, b] = input.memberIds.map((id) => deskMember(registration, id));
        if (!a || !b) throw new DomainError('對方已配對或移出配對區', 409);
        return match(event, registration, a, b, command.tokenHash);
      }
    }
  }
}

export function applyRegistrationCommand(context: MutationContext, command: Signup | Control) {
  context.detail =
    command.action === 'club-signup'
      ? signup(context.event, command)
      : control(context.event, command);
}
