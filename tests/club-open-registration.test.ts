import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { activeDeskMembers, occupiedPairs, registrationClosed } from '../lib/club-registration';
import { canSetupSeats, seatPairingProblem } from '../lib/club-seats';
import { clubTokenHash, issueClubToken } from '../lib/club-token';
import { createEvent, createStage } from '../lib/domain/event-factory';
import { DomainError } from '../lib/domain-error';
import { exportMovement } from '../lib/imports';
import { planMovementImport } from '../lib/movement-import';
import { createSchema, mutationSchema, type BridgeEvent, type Mutation } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { applyMutation } from '../lib/mutations/apply';
import { playerRegistration, stageExport } from '../lib/read-models/club-registration';
import { publicSnapshot } from '../lib/read-models/public-event';
import { roundStartProblem } from '../lib/round-workflow';
import { storedWithProjection } from '../lib/scoring';
import { stageRules } from '../lib/stage-lifecycle';
import { adminResponse } from '../lib/storage/normalized';
import { clubDevice } from '../lib/table-device';

const base = {
  name: '測試自由報名',
  kind: 'pairs' as const,
  names: [],
  date: '2027-01-02',
  venue: '',
};
const options = { ...base, clubOpenRegistrationMaxPairs: 4 };
const plan = { action: 'movement-plan', plan: 'barometer', rounds: 2, boardsPerRound: 1 };
const next = { action: 'chicago-next' };
const close = (registrationClosed: boolean) => ({
  action: 'club-registration',
  registrationClosed,
});
const add = (name: string) => ({ action: 'desk-add', name });
const remove = (memberId: string) => ({ action: 'desk-remove', memberId });
const limit = (maxPairs: number) => ({ action: 'registration-limit', maxPairs });
const conflict = (e: unknown) => e instanceof DomainError && e.status === 409;

function meta(event: BridgeEvent) {
  return { revision: event.revision, requestId: randomUUID(), reason: '測試報名' };
}

type Input = Extract<Mutation, { action: 'club-signup' }>['input'];
function stage(gameMode: BridgeEvent['gameMode'] = 'bridge', maxPairs = 4) {
  const initial = createStage({ ...options, gameMode, clubOpenRegistrationMaxPairs: maxPairs });
  let stored = storedWithProjection(initial.event, []);
  const qr = clubTokenHash(initial.publicToken!);
  function submit(command: Mutation) {
    stored = applyMutation(stored, command);
  }
  function admin(input: object) {
    submit(mutationSchema.parse({ ...meta(stored.event), ...input }));
  }
  function signup(tokenHash: string, input: Input) {
    const newTokenHash = issueClubToken().hash;
    submit({ ...meta(stored.event), action: 'club-signup', input, tokenHash, newTokenHash });
    return newTokenHash;
  }
  function pair(a: string, b: string) {
    const tokenHash = issueClubToken().hash;
    submit({
      ...meta(stored.event),
      action: 'club-issue',
      input: { action: 'desk-pair', memberIds: [a, b] },
      tokenHash,
    });
    return tokenHash;
  }
  return {
    get event() {
      return stored.event;
    },
    get registration() {
      return stored.event.club!.openRegistration!;
    },
    admin,
    pair,
    signup,
    qr,
    read: (hash: string) => playerRegistration(stored.event, hash),
    single: (name: string) => signup(qr, { action: 'register-single', name }),
    direct: (a: string, b: string) => signup(qr, { action: 'register-pair', names: [a, b] }),
    pick: (token: string, wantedMemberId: string) =>
      signup(token, { action: 'pick', wantedMemberId }),
  };
}

test('open registration is exclusive to empty pair stages, validates limits and protects admin controls', () => {
  for (const gameMode of ['bridge', 'minibridge', 'chicago'] as const) {
    for (const max of [1, 7, 80]) {
      const { event, publicToken } = createStage({
        ...options,
        gameMode,
        clubOpenRegistrationMaxPairs: max,
      });
      assert.ok(publicToken && /^[a-f0-9]{64}$/.test(publicToken));
      assert.ok(!JSON.stringify(event).includes(publicToken));
      assert.ok(event.club?.openRegistration?.publicTokenHash === clubTokenHash(publicToken));
      assert.equal(event.club?.openRegistration?.maxPairs, max);
      assert.equal(event.club?.enabled, true);
      assert.equal(event.club?.mode, 'pair');
      assert.equal(canSetupSeats(event), false);
      assert.equal(stageRules(event).canSetupParticipants, false);
      for (const input of [
        close(true),
        limit(2),
        add('甲'),
        { action: 'desk-rename', memberId: 'm1', name: '乙' },
        remove('m1'),
        { action: 'remove-pair', pair: 'p1' },
        { action: 'revoke-pair', pair: 'p1' },
      ]) {
        const command = mutationSchema.parse({ ...meta(event), ...input });
        assert.equal(canMutate('director', command), true);
        assert.equal(canMutate('admin', command), false);
        assert.equal(canMutate(null, command), false);
      }
    }
  }
  for (const clubOpenRegistrationMaxPairs of [0, 81, -1, 0.5, '4', null])
    assert.equal(createSchema.safeParse({ ...base, clubOpenRegistrationMaxPairs }).success, false);
  for (const patch of [
    { kind: 'teams' },
    { kind: 'teams', teamFormat: 'jungle' },
    { kind: 'teams', teamFormat: 'knockout' },
    { names: ['甲', '乙', '丙', '丁'] },
    { seatCount: 4 },
    { rounds: 2, boardsPerRound: 1 },
  ])
    assert.equal(createSchema.safeParse({ ...options, ...patch }).success, false);
  const s = stage();
  for (const command of [
    { action: 'participants-setup', names: ['甲', '乙', '丙', '丁'] },
    { action: 'club-seats-setup', seatCount: 4 },
    { action: 'club-config', enabled: true, mode: 'table' },
    { action: 'club-config', enabled: false },
  ])
    assert.throws(() => s.admin(command));
  const plain = createEvent(base);
  assert.equal(plain.club, undefined);
  const seat = createEvent({ ...base, seatCount: 4 });
  const table = { ...plain, club: { ...seat.club!, seats: undefined, mode: 'table' as const } };
  for (const event of [
    seat,
    table,
    createEvent({ ...base, names: ['甲', '乙', '丙', '丁'] }),
    createEvent({ ...base, kind: 'teams' }),
  ])
    assert.throws(() =>
      applyMutation(storedWithProjection(event, []), {
        ...meta(event),
        action: 'club-issue',
        input: { action: 'issue-registration', maxPairs: 5 },
        tokenHash: issueClubToken().hash,
      }),
    );
});

test('one choice, changing, cancelling, stale version, contested match and clearing a notice', () => {
  const s = stage();
  const a = s.single(' 甲 '),
    b = s.single('乙'),
    c = s.single('丙');
  assert.throws(() => s.pick(a, 'm1'));
  s.pick(a, 'm2');
  function wantsMe(hash: string) {
    const view = s.read(hash);
    assert.ok(view.status === 'desk');
    return view.members.filter((m) => m.wantsMe).map((m) => m.name);
  }
  assert.deepEqual(wantsMe(b), ['甲']);
  s.pick(a, 'm3');
  assert.deepEqual(wantsMe(b), []);
  assert.deepEqual(wantsMe(c), ['甲']);
  assert.throws(() => s.signup(a, { action: 'cancel-pick', version: 1 }), conflict);
  s.signup(a, { action: 'cancel-pick' });
  assert.deepEqual(wantsMe(c), []);
  s.pick(a, 'm2');
  s.pick(c, 'm2');
  assert.deepEqual(wantsMe(b), ['甲', '丙']);
  const link = s.pick(b, 'm1');
  assert.equal(s.event.participants[0].name, '乙 / 甲');
  assert.equal(s.event.participants.length, 1);
  for (const hash of [a, b, link]) assert.equal(clubDevice(s.event, hash), 'p1');
  assert.deepEqual(
    activeDeskMembers(s.registration).map((m) => m.id),
    ['m3'],
  );
  assert.ok(s.registration.members.every((m) => !m.wantedMemberId));
  const remaining = () => s.registration.members.find((m) => m.id === 'm3')!;
  assert.equal(remaining().lastNotice, 'partner_matched');
  s.signup(c, { action: 'cancel-pick' });
  assert.equal(remaining().lastNotice, undefined);
  s.pick(c, 'm1');
  assert.equal(remaining().lastNotice, 'partner_matched');
  s.single('丁');
  s.pick(c, 'm4');
  assert.equal(remaining().lastNotice, undefined);
  assert.throws(() => s.pick(a, 'm3'), conflict);
  assert.throws(() => s.signup(a, { action: 'withdraw-single' }), conflict);
  assert.throws(() => s.pair('m3', 'm2'), conflict);
  assert.equal(s.event.participants.length, 1);
  s.signup(a, { action: 'rename-pair', nameVersion: 0, names: [' 測試乙 ', ' 測試甲 '] });
  assert.equal(s.event.participants[0].name, '測試乙 / 測試甲');
  s.signup(b, { action: 'withdraw-pair' });
  assert.equal(s.event.participants.length, 0);
  assert.equal(s.registration.members.length, 2);
  for (const hash of [a, b, link]) assert.throws(() => s.read(hash));
});

test('capacity rounds up, blocks new names, permits matches and frees places on withdrawal', () => {
  const s = stage();
  for (const bad of ['', '甲 / 乙', '甲／乙', '乙'.repeat(57)]) assert.throws(() => s.single(bad));
  assert.throws(() => s.direct('甲'.repeat(30), '乙'.repeat(28)));
  assert.throws(() => s.direct('甲&乙', '丙'));
  const pair = s.direct(' 甲 ', ' 乙 ');
  assert.throws(() => s.direct('甲', '乙'));
  s.direct('丙', '丁');
  const a = s.single('戊'),
    b = s.single('己');
  assert.equal(s.read(s.qr).status, 'open');
  const c = s.single('庚');
  assert.equal(occupiedPairs(s.event, s.registration), 4);
  assert.equal(s.read(s.qr).status, 'full');
  assert.throws(() => s.single('辛'), conflict);
  assert.throws(() => s.direct('辛', '壬'), conflict);
  assert.throws(() => s.admin(add('辛')), conflict);
  assert.throws(() => s.admin(limit(3)), conflict);
  s.signup(c, { action: 'rename-single', name: ' 單人 ' });
  s.signup(pair, { action: 'rename-pair', nameVersion: 0, names: ['搭檔甲', '搭檔乙'] });
  assert.equal(s.event.participants[0].name, '搭檔甲 / 搭檔乙');
  assert.equal(s.registration.members[2].name, '單人');
  s.pick(a, 'm3');
  s.signup(c, { action: 'withdraw-single' });
  assert.equal(s.registration.members[0].lastNotice, 'partner_matched');
  assert.equal(s.read(s.qr).status, 'open');
  assert.throws(() => s.read(c));
  s.admin(limit(3));
  s.pick(a, 'm2');
  s.pick(b, 'm1');
  assert.equal(s.read(s.qr).status, 'full');
  s.signup(pair, { action: 'withdraw-pair' });
  assert.throws(() => s.read(pair));
  assert.equal(s.read(s.qr).status, 'open');
  s.single('辛');
  assert.equal(activeDeskMembers(s.registration)[0].id, 'm4');
  s.admin(limit(5));
  s.direct('壬', '癸');
  assert.equal(new Set(s.event.participants.map((p) => p.id)).size, 3);
});

test('a Chicago adjustment survives cancellation attempts and still determines the first stake', () => {
  const s = stage('chicago');
  s.direct('甲', '乙');
  const card = s.direct('丙', '丁');
  s.admin({ action: 'penalty', participantId: 'p2', round: 1, amount: 4000 });
  const before = s.event.revision;
  assert.throws(() => s.signup(card, { action: 'withdraw-pair' }), {
    message: '已有裁判調整分，請洽裁判',
    status: 409,
  });
  assert.throws(() => s.admin({ action: 'remove-pair', pair: 'p2' }), /請先處理原有資料/);
  assert.equal(s.event.revision, before);
  assert.equal(s.event.penalties?.p2[0].amount, 4000);
  assert.equal(s.read(card).status, 'pair');
  s.admin(next);
  assert.equal(s.event.assignments[0].base, 200);
});

for (const mode of ['bridge', 'minibridge', 'chicago'] as const)
  test(`${mode}: block the first movement/CSV/start until the desk is empty and never reopen`, () => {
    const s = stage(mode, 6);
    const key = s.direct('甲', '乙');
    s.direct('丙', '丁');
    s.direct('戊', '己');
    const member = s.single('庚');
    s.admin(close(true));
    s.admin(add('辛'));
    const message = '配對區還有 2 人尚未配對，請先配對或移出';
    assert.equal(seatPairingProblem(s.event), message);
    assert.equal(roundStartProblem(s.event, 1), message);
    assert.throws(() => planMovementImport(s.event, '測試'), { message });
    for (const input of [
      plan,
      next,
      { action: 'movement', csv: '測試' },
      { action: 'round-control', round: 1, phase: 'playing' },
    ])
      assert.throws(() => s.admin(input), { message });
    assert.throws(() => s.pair('m1', 'm1'));
    s.pair('m1', 'm2');
    assert.equal(s.read(member).status, 'pair');
    s.admin(close(false));
    s.admin(mode === 'chicago' ? next : plan);
    if (mode !== 'chicago') {
      s.admin({ action: 'round-control', round: 1, phase: 'playing' });
      s.admin({ action: 'round-control', round: 0, phase: 'playing' });
    }
    assert.ok(registrationClosed(s.event));
    assert.equal(s.event.club?.firstRoundPaired, true);
    assert.throws(() => s.admin(close(false)), conflict);
    assert.throws(() => s.admin(add('壬')), conflict);
    assert.throws(() => s.admin({ action: 'remove-pair', pair: 'p1' }), conflict);
    assert.throws(() => s.admin({ action: 'desk-rename', memberId: 'm1', name: '壬' }), conflict);
    assert.throws(() => s.signup(key, { action: 'withdraw-pair' }), conflict);
    assert.throws(
      () => s.signup(member, { action: 'rename-pair', nameVersion: 0, names: ['庚', '壬'] }),
      conflict,
    );
    assert.throws(() => s.single('癸'), conflict);
    assert.equal(s.read(s.qr).status, 'closed');
    s.admin({ action: 'pair-name', participantId: 'p1', name: '測試甲 / 測試乙' });
  });

test('a successful first-round CSV import locks registration even before scores are collected', () => {
  const s = stage();
  const names = ['甲', '乙', '丙', '丁'];
  for (const name of names) s.direct(name, '搭檔' + name);
  const schedule = createEvent({ ...base, names, rounds: 1, boardsPerRound: 1 });
  const csv = exportMovement(schedule);
  const event = { ...s.event, rounds: 1, boardsPerRound: 1, boards: schedule.boards };
  const imported = applyMutation(storedWithProjection(event, []), {
    ...meta(event),
    action: 'movement',
    csv,
  });
  assert.equal(imported.event.assignments.length, 2);
  assert.equal(imported.event.club?.firstRoundPaired, true);
  assert.equal(playerRegistration(imported.event, s.qr).status, 'closed');
});

test('public, generic admin, staff, exports and audit omit desk names and every credential', async () => {
  const s = stage();
  const pair = s.direct('測試甲', '測試乙');
  const member = s.single('保密單人甲');
  s.admin(add('保密單人乙'));
  s.pick(member, 'm2');
  const event = s.event;
  const stored = storedWithProjection(event, []);
  const audience = publicSnapshot(event);
  assert.equal(audience.participants.length, 1);
  assert.ok(!('club' in audience));
  const admin = await adminResponse(stored, true, null).json();
  const staff = await adminResponse(stored, false, null).json();
  assert.ok(admin.club.tokens.p1 === 'issued');
  assert.deepEqual(staff.club.tokens, {});
  for (const value of [
    admin,
    staff,
    stageExport(event),
    stageExport(admin),
    audience,
    event.audit,
    s.read(s.qr),
    s.read(pair),
  ]) {
    const json = JSON.stringify(value);
    assert.ok(!/tokenHash|publicTokenHash|保密單人|wantedMemberId/.test(json));
    assert.ok([s.qr, pair, member].every((hash) => !json.includes(hash)));
  }
  const manual = createEvent({ ...base, names: ['甲', '乙', '丙', '丁'] });
  manual.club = {
    enabled: true,
    mode: 'pair',
    tokens: { p1: pair },
    confirmations: {},
    finalized: [],
  };
  const snapshot = await adminResponse(storedWithProjection(manual, []), true, null).json();
  assert.ok(!JSON.stringify([snapshot, stageExport(manual)]).includes(pair));
});
