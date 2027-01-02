import { randomUUID } from 'node:crypto';
import { invalidClubLink } from '../club-registration';
import { DomainError } from '../domain-error';
import { jungleRegistration, jungleRoster, type JungleAdminInput, type JungleRow } from '../jungle';
import type { BridgeEvent, Mutation } from '../model';
import {
  jungleIdentityForSignup,
  jungleRegistrationLink,
} from '../read-models/jungle-registration';
import type { MutationContext } from './context';

type Signup = Extract<Mutation, { action: 'club-signup' }>;

function manualRow(name: string): JungleRow {
  return { id: randomUUID(), name, version: 1 };
}

export function issueJungleRegistration(event: BridgeEvent, publicTokenHash: string) {
  const cup = event.jungle!;
  if (cup.registration) {
    cup.registration.publicTokenHash = publicTokenHash;
    cup.registration.issueVersion++;
    return;
  }
  if (cup.players.length) throw new DomainError('已完成分隊，無法啟用報名');
  cup.registration = { publicTokenHash, issueVersion: 1, rows: (cup.roster ?? []).map(manualRow) };
  delete cup.roster;
}

function rename(row: JungleRow, name: string) {
  if (name !== row.name) {
    row.name = name;
    row.version++;
  }
}

// Shared rosters only accept explicit changes. An omitted row keeps both its place and its phone.
export function jungleRows(
  event: BridgeEvent,
  input: Extract<JungleAdminInput, { type: 'roster' | 'draw' }>,
): Pick<JungleRow, 'name' | 'tokenHash'>[] {
  const cup = event.jungle!;
  if (cup.players.length) throw new DomainError('已完成分隊，名單已鎖定。');
  const { names, edits } = input;
  if (!cup.registration) {
    if (!names || edits) throw new DomainError('請輸入名單');
    if (input.type === 'roster') cup.roster = names;
    return names.map((name) => ({ name, tokenHash: undefined }));
  }
  if (!edits || names || (input.type === 'draw' && input.settings))
    throw new DomainError('請依序編輯報名名單');
  const rows = cup.registration.rows;
  const remaining = new Map(rows.map((row) => [row.id, row]));
  for (const id of edits.remove)
    if (!remaining.delete(id)) throw new DomainError('請核對移除的選手');
  const changed = new Set<string>();
  for (const { id, name } of edits.rename) {
    const row = remaining.get(id);
    if (!row || changed.has(id)) throw new DomainError('請核對更名的選手');
    changed.add(id);
    rename(row, name);
  }
  const next = [...remaining.values(), ...edits.add.map(manualRow)];
  if (input.type === 'draw' || next.length)
    (input.type === 'draw' ? jungleRoster : jungleRegistration).parse(next.map((row) => row.name));
  cup.registration.rows = next;
  return next;
}

export function jungleSignupRestored(event: BridgeEvent, command: Signup) {
  if (command.input.action !== 'register-jungle') return false;
  jungleRegistrationLink(event, command.tokenHash);
  return !!(
    jungleIdentityForSignup(event, command.cookieHash) ||
    jungleIdentityForSignup(event, command.newTokenHash)
  );
}

export function applyJungleSignup(context: MutationContext, command: Signup) {
  const { event } = context;
  const { input, tokenHash, newTokenHash } = command;
  const registration = event.jungle?.registration;
  if (!registration) invalidClubLink();
  const { rows } = registration;
  const closed = event.club?.registrationClosed || event.jungle!.players.length;
  if (input.action === 'register-jungle') {
    jungleRegistrationLink(event, tokenHash);
    if (!newTokenHash) invalidClubLink();
    if (closed) throw new DomainError('已截止報名', 409, 'registration-closed');
    if (rows.length >= 128) throw new DomainError('已額滿', 409, 'registration-full');
    rows.push({ ...manualRow(input.name), tokenHash: newTokenHash });
  } else {
    if (input.action !== 'rename-jungle' && input.action !== 'withdraw-jungle') invalidClubLink();
    const row = jungleIdentityForSignup(event, tokenHash);
    if (!row) invalidClubLink();
    if (closed || row === 'drawn') throw new DomainError('已截止報名', 409, 'registration-closed');
    if (row.version !== input.version)
      throw new DomainError('姓名已變更，請重新核對', 409, 'member-version');
    if (input.action === 'rename-jungle') rename(row, input.name);
    else rows.splice(rows.indexOf(row), 1);
  }
  if (rows.length) jungleRegistration.parse(rows.map((row) => row.name));
  context.detail = `共 ${rows.length} 人`;
}
