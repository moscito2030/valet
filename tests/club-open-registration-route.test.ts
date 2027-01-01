import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { clubTokenHash, issueClubToken } from '../lib/club-token';
import { createCompetition } from '../lib/competition-record';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository } from '../lib/storage/neon';
import type { EventRepository } from '../lib/storage/repository';
import { loadClubRoutes } from './helpers/club-route';
import { createTestDb } from './helpers/sql';

const origin = 'https://127.0.0.1';
const base = { name: '測試報名', kind: 'pairs', names: [], date: '2027-01-02', venue: '' };
const close = (registrationClosed: boolean) => ({
  action: 'club-registration',
  registrationClosed,
});
const adminAdd = (name: string) => ({ action: 'desk-add', name });
const next = { action: 'chicago-next' };
const single = (name: string) => ({ action: 'register-single', name });
const pair = (a: string, b: string) => ({ action: 'register-pair', names: [a, b] });
const pick = (wantedMemberId: string) => ({ action: 'pick', wantedMemberId });
const qrIssue = { action: 'issue-registration' };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function request(method: string, data?: object, token?: string, cookie?: string, v?: string) {
  const headers = new Headers({ Origin: origin, Host: '127.0.0.1' });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (cookie) headers.set('Cookie', cookie);
  return new Request(origin + '/api/club/' + (v ? '?v=' + v : ''), {
    method,
    headers,
    body: JSON.stringify(data),
  });
}

async function read(response: Response, status = 200) {
  const result = await response.json();
  assert.equal(response.status, status, result.error);
  return result;
}

async function setup(t: TestContext, backend: string) {
  const db = backend === 'PGlite' ? await createTestDb() : null;
  let repo: EventRepository;
  if (db) {
    t.after(db.close);
    repo = createNeonRepository(db.sql);
  } else {
    const directory = await mkdtemp(path.join(tmpdir(), 'valet-open-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    repo = createLocalRepository(directory);
  }
  const api = loadClubRoutes(t, repo, db?.sql ?? null);
  const { competition } = await repo.insertCompetition(createCompetition({ name: '測試賽事' }));
  async function create(options: object) {
    api.as('director');
    const { revision } = (await repo.getCompetition(competition.id)).competition;
    const data = { revision, stage: { ...base, ...options } };
    const created = await read(
      await api.stages.POST(request('POST', data), ctx(competition.id)),
      201,
    );
    const id: string = created.id;
    const route = ctx(id);
    const state = async () => (await repo.getEvent(id)).event;
    const admin = async (input: object, status = 200) => {
      const body = { requestId: randomUUID(), revision: (await state()).revision, ...input };
      return read(await api.admin.POST(request('POST', body), route), status);
    };
    const list = async (status = 200, v?: string) =>
      read(await api.admin.GET(request('GET', undefined, undefined, undefined, v), route), status);
    const patch = async (input: object, status = 200) => {
      const data = {
        reason: '測試操作',
        revision: (await state()).revision,
        requestId: randomUUID(),
        ...input,
      };
      return read(await api.events.PATCH(request('PATCH', data), route), status);
    };
    const poll = async (token: string, cookie?: string, v?: string, status = 200) =>
      read(await api.registration.GET(request('GET', undefined, token, cookie, v), route), status);
    const legacy = async (token: string, cookie?: string, v?: string) => {
      const scan = request('GET', undefined, token, cookie, v);
      scan.headers.set('X-Valet-Club-Entry', 'legacy');
      return read(await api.registration.GET(scan, route));
    };
    const post = (token: string, input: object, cookie?: string) =>
      api.registration.POST(
        request('POST', { requestId: randomUUID(), ...input }, token, cookie),
        route,
      );
    const act = async (token: string, input: object, status = 200, cookie?: string) =>
      read(await post(token, input, cookie), status);
    const resume = async (qr: string, cookie: string, status = 200) =>
      read(
        await api.registration.POST(request('POST', { action: 'resume' }, qr, cookie), route),
        status,
      );
    const scanLink = (token: string, cookie?: string, pending?: object) => {
      const scan = request('POST', { action: 'resume', pending }, token, cookie);
      scan.headers.set('X-Valet-Club-Entry', '1');
      return api.registration.POST(scan, route);
    };
    const enter = async (token: string, cookie?: string, status = 200) => {
      const response = await scanLink(token, cookie);
      assert.equal(response.headers.has('set-cookie'), false);
      return read(response, status);
    };
    const join = async (qr: string, input: object) => {
      const response = await post(qr, input);
      const view = await read(response);
      const token: string = view.memberToken ?? view.pairToken;
      assert.ok(/^[a-f0-9]{64}$/.test(token));
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const header = response.headers.get('set-cookie')!;
      const cookie = header.split(';')[0];
      assert.ok(cookie === 'valet_club_reg_' + Buffer.from(id).toString('base64url') + '=' + token);
      assert.ok(header.includes('Path=/api/club/' + id + '/registration'));
      assert.ok(/HttpOnly/i.test(header) && /SameSite=lax/i.test(header) && /Secure/i.test(header));
      return { view, token, cookie };
    };
    const card = async (token: string, status = 200, v?: string) =>
      read(await api.club.GET(request('GET', undefined, token, undefined, v), route), status);
    const submit = async (token: string, input: object, status = 200) =>
      read(
        await api.club.POST(request('POST', { requestId: randomUUID(), ...input }, token), route),
        status,
      );
    return {
      id,
      route,
      created,
      state,
      admin,
      list,
      patch,
      poll,
      legacy,
      post,
      act,
      resume,
      scanLink,
      enter,
      join,
      card,
      submit,
    };
  }
  return { api, create };
}

for (const backend of ['local', 'PGlite']) {
  test(`${backend}: public QR, capacity races, private polls, cookie recovery, withdrawals and rotation`, async (t) => {
    const { api, create } = await setup(t, backend);
    const s = await create({ clubOpenRegistrationMaxPairs: 3, gameMode: 'minibridge' });
    const qr: string = s.created.publicToken;
    assert.ok(s.created.path === '/club?event=' + s.id + '#' + qr);
    assert.equal(s.created.issueVersion, 1);
    const other = await create({ clubOpenRegistrationMaxPairs: 3 });
    api.as(null);
    await s.admin(qrIssue, 401);
    await s.list(403);
    await s.poll('', undefined, undefined, 401);
    await s.poll(other.created.publicToken, undefined, undefined, 403);
    const badOrigin = request('POST', { ...single('甲'), requestId: randomUUID() }, qr);
    badOrigin.headers.delete('origin');
    await read(await api.registration.POST(badOrigin, s.route), 403);
    for (const input of [
      single(' '),
      single('甲／乙'),
      single('甲'.repeat(57)),
      pair('甲', ''),
      pair('甲', '乙、丙'),
      { ...single('甲'), participantId: 'p1' },
      { ...single('甲'), tokenHash: clubTokenHash(qr) },
      adminAdd('甲'),
    ])
      await s.act(qr, input, 400);
    await s.act(qr, pick('m1'), 403);
    await s.card(qr, 403);
    assert.equal((await s.poll(qr)).status, 'open');
    const requestId = randomUUID();
    const a = await s.join(qr, { ...single(' 甲 '), requestId });
    const b = await s.join(qr, single('乙'));
    const first = await s.poll(a.token);
    assert.equal(first.member.name, '甲');
    assert.deepEqual(await s.enter(a.token, b.cookie), first);
    assert.deepEqual(await s.legacy(a.token), { status: 'desk', v: first.v });
    assert.deepEqual(await s.legacy(a.token, undefined, first.v), { unchanged: true });
    assert.ok((await s.enter(qr, b.cookie)).memberToken === b.token);
    await s.resume(a.token, b.cookie, 403);
    assert.deepEqual(
      first.members.map((m: { name: string }) => m.name),
      ['甲', '乙'],
    );
    assert.deepEqual(await s.poll(a.token, undefined, first.v), { unchanged: true });
    assert.equal((await s.poll(qr)).members, undefined);
    await s.card(a.token, 403);
    const before = (await s.state()).revision;
    await s.act(qr, { ...single('甲'), requestId }, 409);
    assert.equal((await s.act(qr, single('丙'), 200, a.cookie)).member.id, 'm1');
    assert.equal((await s.state()).revision, before);
    const p = await s.join(qr, pair(' 丙 ', ' 丁 '));
    assert.equal(p.view.status, 'pair');
    assert.equal((await s.card(p.token)).pair, p.view.participantId);
    assert.equal((await s.poll(p.token)).pairName, '丙 / 丁');
    assert.deepEqual(await s.enter(p.token, a.cookie), await s.poll(p.token));
    // An old tablet only follows the link itself, even if the phone has a pair cookie.
    assert.deepEqual(await s.legacy(p.token), { status: 'pair', v: p.view.v });
    assert.deepEqual(await s.legacy(qr, p.cookie), { status: 'open', v: (await s.poll(qr)).v });
    const race = await Promise.all([s.post(qr, single('戊')), s.post(qr, single('己'))]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    const last = await read(race.find((r) => r.status === 200)!);
    assert.equal((await s.poll(qr)).status, 'full');
    assert.equal((await s.act(qr, pair('庚', '辛'), 409)).code, 'registration-full');
    assert.equal((await s.poll(qr, a.cookie)).member.id, 'm1');
    assert.ok((await s.resume(qr, a.cookie)).memberToken === a.token);
    assert.ok((await s.resume(qr, p.cookie)).pairToken === p.token);
    assert.equal((await other.resume(other.created.publicToken, p.cookie)).status, 'open');
    const mismatch = p.cookie.split('=')[0] + '=' + issueClubToken().token;
    assert.equal((await s.resume(qr, mismatch)).status, 'full');
    const scans = JSON.stringify([
      await s.poll(qr, p.cookie),
      await s.poll(a.token),
      await s.poll(qr),
    ]);
    assert.ok(
      [qr, a.token, b.token, p.token].every(
        (token) => !scans.includes(token) && !scans.includes(clubTokenHash(token)),
      ),
    );

    await s.act(a.token, pick(last.member.id));
    const rename = { action: 'rename-single', name: '測試甲' };
    assert.equal((await s.act(a.token, rename)).member.name, '測試甲');
    const left = await s.post(last.memberToken, { action: 'withdraw-single' });
    assert.equal((await read(left)).status, 'withdrawn');
    assert.ok(left.headers.get('set-cookie')?.includes('Max-Age=0'));
    await s.poll(last.memberToken, undefined, undefined, 403);
    assert.equal((await s.poll(a.token)).member.lastNotice, 'partner_matched');
    assert.equal((await s.poll(qr)).status, 'open');
    await s.act(p.token, {
      action: 'rename-pair',
      nameVersion: p.view.nameVersion,
      names: ['小丙', '小丁'],
    });
    assert.equal((await s.card(p.token)).pairName, '小丙 / 小丁');
    const out = await s.post(p.token, { action: 'withdraw-pair' }, p.cookie);
    assert.equal((await read(out)).status, 'withdrawn');
    assert.ok(out.headers.get('set-cookie')?.includes('Max-Age=0'));
    assert.equal((await s.resume(qr, p.cookie)).status, 'open');
    await s.card(p.token, 403);
    assert.equal((await s.state()).participants.length, 0);

    api.as('staff');
    await s.list(403);
    await s.patch(close(true), 403);
    await s.admin(qrIssue, 403);
    await s.admin(adminAdd('甲'), 403);
    api.as('director');
    await s.patch(
      { action: 'club-signup', tokenHash: clubTokenHash(qr), input: single('甲') },
      400,
    );
    const current = await s.list();
    assert.equal(current.openRegistration.members.length, 2);
    assert.deepEqual(await s.list(200, String(current.revision)), { unchanged: true });
    const issue = { ...qrIssue, requestId: randomUUID() };
    const fresh = await s.admin(issue);
    assert.equal(fresh.issueVersion, 2);
    assert.ok(fresh.publicToken !== qr);
    assert.equal((await s.admin(issue)).publicToken, undefined);
    await s.poll(qr, a.cookie, first.v, 403);
    await s.resume(qr, a.cookie, 403);
    await s.enter(qr, a.cookie, 403);
    await s.act(qr, single('新'), 403);
    assert.ok((await s.resume(fresh.publicToken, b.cookie)).memberToken === b.token);
    const stored = await s.state();
    assert.equal(stored.club?.openRegistration?.issueVersion, 2);
    const json = JSON.stringify(stored);
    assert.ok(
      [a.token, b.token, p.token, qr, fresh.publicToken].every((token) => !json.includes(token)),
    );
    const generic = await s.patch(close(true));
    assert.ok(!JSON.stringify([generic, current, stored.audit]).includes(clubTokenHash(a.token)));
    assert.equal(generic.club.openRegistration, undefined);
    assert.equal(generic.club.hasOpenRegistration, true);
    assert.equal(generic.club.registrationClosed, true);
    assert.equal((await s.poll(fresh.publicToken)).status, 'closed');
    assert.equal((await s.poll(fresh.publicToken, b.cookie)).member.id, 'm2');
    for (const input of [
      pick('m2'),
      { action: 'cancel-pick' },
      rename,
      { action: 'withdraw-single' },
    ])
      await s.act(a.token, input, 409);
    await s.act(fresh.publicToken, single('新'), 409);
    await s.admin(close(false));
    assert.equal((await s.act(a.token, pick('m2'))).member.wantedMemberId, 'm2');
  });

  test(`${backend}: a lost signup response is recoverable only with the original phone's secret`, async (t) => {
    const { create } = await setup(t, backend);
    const s = await create({ clubOpenRegistrationMaxPairs: 2 });
    const qr = s.created.publicToken;
    for (const input of [single('甲'), pair('乙', '丙')]) {
      const pending = { requestId: randomUUID(), recoveryKey: randomUUID() };
      const body = { ...input, ...pending };
      const first = await s.act(qr, body);
      const token = first.memberToken ?? first.pairToken;
      const revision = (await s.state()).revision;
      const guess = { ...pending, recoveryKey: randomUUID() };
      await s.act(qr, { ...input, ...guess }, 409);
      const stranger = await s.scanLink(qr, undefined, guess);
      assert.ok(['open', 'full'].includes((await read(stranger)).status));
      assert.equal(stranger.headers.has('set-cookie'), false);
      const retry = await s.post(qr, body);
      const replayed = await read(retry);
      assert.ok((replayed.memberToken ?? replayed.pairToken) === token);
      assert.ok(retry.headers.get('set-cookie')?.includes('=' + token + ';'));
      const restored = await s.scanLink(qr, undefined, pending);
      assert.equal((await read(restored)).status, first.status);
      const cookie = restored.headers.get('set-cookie')!.split(';')[0];
      assert.ok(cookie.endsWith('=' + token));
      assert.equal((await s.poll(qr, cookie)).status, first.status);
      const stored = await s.state();
      assert.equal(stored.revision, revision);
      assert.ok(!JSON.stringify(stored).includes(pending.recoveryKey));
      assert.ok(!JSON.stringify(stored).includes(token));
      if (first.status === 'pair') {
        await s.admin(close(true));
        const fresh = (await s.admin(qrIssue)).publicToken;
        await s.act(qr, body, 403);
        await read(await s.scanLink(qr, undefined, pending), 403);
        assert.equal((await read(await s.scanLink(fresh, undefined, pending))).status, 'pair');
        await s.admin({ action: 'issue', pair: first.participantId });
        await s.act(fresh, body, 409);
        assert.equal((await read(await s.scanLink(fresh, cookie, pending))).status, 'closed');
        await s.card(token, 403);
      }
    }
    assert.equal((await s.list()).openRegistration.members.length, 1);
    assert.equal((await s.state()).participants.length, 1);
  });

  test(`${backend}: after closure a director can correct a picker's name and remove a pair only after clearing adjustments`, async (t) => {
    const { api, create } = await setup(t, backend);
    const s = await create({ clubOpenRegistrationMaxPairs: 4, gameMode: 'chicago' });
    const qr = s.created.publicToken;
    const a = await s.join(qr, single('甲'));
    const b = await s.join(qr, single('乙'));
    const c = await s.join(qr, single('丙'));
    const d = await s.join(qr, single('丁'));
    await s.act(a.token, pick('m2'));
    const paired = await s.act(b.token, pick('m1'));
    const picked = await s.act(c.token, pick('m4'));
    const adjustment = { action: 'penalty', participantId: 'p1', round: 1, amount: -50 };
    await s.patch(adjustment);
    const denial = await s.act(a.token, { action: 'withdraw-pair' }, 409);
    assert.equal(denial.error, '已有裁判調整分，請洽裁判');
    await s.admin(close(true));
    const rename = { action: 'desk-rename', memberId: 'm3', name: ' 小丙 ' };
    const remove = { action: 'remove-pair', pair: 'p1' };
    api.as('staff');
    for (const command of [rename, remove]) {
      await s.patch(command, 403);
      await s.admin(command, 403);
    }
    api.as('director');
    await s.admin({ ...rename, name: '甲／乙' }, 400);
    await s.admin({ ...rename, memberId: 'm1' }, 409);
    await s.patch(rename);
    const current = await s.resume(qr, c.cookie);
    assert.ok(current.memberToken === c.token);
    assert.deepEqual(current.member, {
      ...picked.member,
      name: '小丙',
      version: picked.member.version + 1,
    });
    assert.ok(
      (await s.poll(d.token)).members.some(
        (m: { name: string; wantsMe: boolean }) => m.name === '小丙' && m.wantsMe,
      ),
    );
    assert.match((await s.patch(remove, 400)).error, /請先處理原有資料/);
    const [penalty] = (await s.state()).penalties!.p1;
    assert.equal(penalty.amount, -50);
    await s.patch({ action: 'revoke-penalty', participantId: 'p1', penaltyId: penalty.id });
    await s.admin(remove);
    for (const token of [a.token, b.token, paired.pairToken]) await s.card(token, 403);
    assert.equal((await s.resume(qr, a.cookie)).status, 'closed');
    assert.equal((await s.list()).openRegistration.occupiedPairs, 1);
    assert.equal((await s.state()).participants.length, 0);
    await s.admin({ action: 'desk-pair', memberIds: ['m3', 'm4'] });
    assert.equal((await s.card(c.token)).pairName, '小丙 / 丁');
    await s.admin(pair('戊', '己'));
    await s.patch(next);
    await s.patch(remove, 409);
    assert.equal((await s.state()).participants.length, 2);
  });

  test(`${backend}: concurrent picks, two scoring phones, director pairing, closure and revocation`, async (t) => {
    const { api, create } = await setup(t, backend);
    const s = await create({ gameMode: 'chicago', chicago: { boardsPerRound: 1, totalRounds: 2 } });
    assert.equal(s.created.publicToken, undefined);
    await s.admin(qrIssue, 400);
    const issued = await s.admin({ ...qrIssue, maxPairs: 4 });
    const qr = issued.publicToken;
    const a = await s.join(qr, single('甲'));
    const b = await s.join(qr, single('乙'));
    const c = await s.join(qr, single('丙'));
    const d = await s.join(qr, single('丁'));
    const choice = { ...pick('m2'), requestId: randomUUID(), version: 1 };
    await s.act(c.token, choice);
    const revision = (await s.state()).revision;
    await s.act(c.token, choice);
    assert.equal((await s.state()).revision, revision);
    const picks = await Promise.all([
      s.act(a.token, { ...pick('m2'), version: 1 }),
      s.act(b.token, { ...pick('m1'), version: 1 }),
    ]);
    assert.deepEqual(picks.map((r) => r.status).sort(), ['desk', 'pair']);
    const shared: string = picks.find((r) => r.status === 'pair').pairToken;
    assert.equal((await s.state()).participants.length, 1);
    const loser = await s.poll(c.token);
    assert.equal(loser.member.lastNotice, 'partner_matched');
    assert.equal(loser.member.wantedMemberId, undefined);
    assert.deepEqual(
      loser.members.map((m: { id: string }) => m.id),
      ['m3', 'm4'],
    );
    assert.equal((await s.act(c.token, pick('m2'))).member.lastNotice, 'partner_matched');
    await s.act(c.token, { action: 'cancel-pick' });
    await s.act(d.token, pick('m3'));
    assert.equal(
      (await s.poll(c.token)).members.find((m: { id: string }) => m.id === 'm4').wantsMe,
      true,
    );
    await s.patch({ action: 'registration-limit', maxPairs: 1 }, 409);
    await s.patch({ action: 'registration-limit', maxPairs: 2 });
    await s.patch(adminAdd('戊'), 409);
    await s.admin(close(true));
    assert.equal((await s.resume(qr, a.cookie)).participantId, 'p1');
    assert.equal((await s.resume(qr, b.cookie)).status, 'pair');
    assert.equal((await s.poll(qr)).status, 'closed');
    for (const token of [a.token, b.token, shared]) {
      assert.equal((await s.card(token)).pair, 'p1');
      await s.act(token, { action: 'withdraw-pair' }, 409);
      await s.act(token, { action: 'rename-pair', nameVersion: 0, names: ['甲', '乙'] }, 409);
    }
    await s.admin({ action: 'desk-remove', memberId: 'm3' });
    await s.poll(c.token, undefined, undefined, 403);
    assert.equal((await s.poll(d.token)).member.lastNotice, 'partner_matched');
    assert.equal((await s.patch(next, 400)).error, '配對區還有 1 人尚未配對，請先配對或移出');
    await s.admin({ action: 'registration-limit', maxPairs: 3 });
    await s.admin(adminAdd('戊'));
    const noPhone = (await s.list()).openRegistration.members.find(
      (m: { id: string }) => m.id === 'm5',
    );
    assert.equal(noPhone.hasPhone, false);
    assert.ok(
      !(
        'tokenHash' in (await s.state()).club!.openRegistration!.members.find((m) => m.id === 'm5')!
      ),
    );
    const paired = await s.admin({ action: 'desk-pair', memberIds: ['m4', 'm5'] });
    assert.equal(paired.participantId, 'p2');
    assert.equal((await s.poll(d.token, undefined, d.view.v)).participantId, 'p2');
    assert.equal((await s.card(d.token)).pairName, '丁 / 戊');
    assert.equal((await s.card(paired.pairToken)).pair, 'p2');
    await s.patch(next);
    await s.patch(close(false), 409);
    assert.equal((await s.resume(qr, a.cookie)).status, 'pair');
    assert.equal((await s.list()).firstRoundPaired, true);

    const input = await s.card(a.token);
    assert.equal(input.role, 'input');
    const round = input.round,
      assignmentId = input.assignment.id;
    await s.submit(b.token, {
      round,
      assignmentId,
      revision: input.seating.revision,
      seating: { swap: true },
    });
    const seated = await s.card(a.token);
    assert.equal(seated.seating.completed, true);
    const [board] = seated.boards;
    const play = {
      requestId: randomUUID(),
      round,
      confirm: false,
      baseVersion: board.scoreVersion,
      result: {
        assignmentId,
        board: board.number,
        level: 0,
        tricks: 0,
        strain: 'H',
        doubled: 1,
        declarer: 'N',
        lead: '',
        hcp: { N: 10, E: 10, S: 10, W: 10 },
      },
    };
    await s.submit(a.token, play);
    assert.ok((await s.card(b.token)).boards[0].result);
    const review = await s.card(d.token);
    assert.equal(review.role, 'confirm');
    await s.submit(d.token, {
      round,
      confirm: true,
      reviewVersion: review.reviewVersion,
      localRevision: review.localRevision,
    });
    assert.equal((await s.card(a.token)).finalized, true);

    const replacement = await s.admin({ action: 'issue', pair: 'p1' });
    for (const token of [a.token, b.token, shared]) {
      await s.card(token, 403, input.v);
      await s.submit(token, play, 403);
      await s.submit(token, { ...play, requestId: randomUUID() }, 403);
      await s.poll(token, undefined, undefined, 403);
    }
    assert.equal((await s.resume(qr, a.cookie)).status, 'closed');
    const fresh = replacement.path.split('#')[1];
    assert.equal((await s.card(fresh)).pair, 'p1');
    const entered = await s.scanLink(fresh, a.cookie);
    assert.equal((await read(entered)).participantId, 'p1');
    const newCookie = entered.headers.get('set-cookie')!.split(';')[0];
    assert.ok(newCookie.endsWith('=' + fresh));
    assert.ok((await s.resume(qr, newCookie)).pairToken === fresh);
    await s.enter(a.token, newCookie, 403);
    assert.equal((await s.resume(qr, b.cookie)).status, 'closed');
    await s.admin({ action: 'revoke-pair', pair: 'p2' });
    await s.card(d.token, 403);
    await s.card(paired.pairToken, 403);
    const event = await s.state();
    assert.ok(event.club!.openRegistration!.members.every((m) => !m.tokenHash));
    assert.equal(event.club!.tokens.p2, undefined);
    assert.ok(event.audit.some((row) => row.detail === '截止報名'));
    const audit = JSON.stringify(event.audit);
    assert.ok(
      [a.token, b.token, c.token, d.token, shared, fresh, qr].every(
        (token) => !audit.includes(token) && !audit.includes(clubTokenHash(token)),
      ),
    );
  });

  test(`${backend}: cancelling a matched pair revokes both phones and releases a place for a director entry`, async (t) => {
    const { api, create } = await setup(t, backend);
    const s = await create({ clubOpenRegistrationMaxPairs: 2 });
    const qr = s.created.publicToken;
    const a = await s.join(qr, single('甲'));
    const b = await s.join(qr, single('乙'));
    await s.act(a.token, pick('m2'));
    const { pairToken } = await s.act(b.token, pick('m1'));
    const rename = { action: 'rename-pair', nameVersion: (await s.poll(a.token)).nameVersion };
    await s.act(a.token, { ...rename, names: ['測試乙', '測試甲'] });
    const conflict = await s.act(b.token, { ...rename, names: ['乙', '小甲'] }, 409);
    assert.equal(conflict.error, '姓名已變更，請重新核對');
    assert.equal((await s.card(b.token)).pairName, '測試乙 / 測試甲');
    const edited = await s.poll(b.token);
    assert.ok(edited.nameVersion > rename.nameVersion);
    await s.act(b.token, { action: 'rename-pair', names: ['乙', '甲'] }, 400);
    await s.patch({ action: 'pair-name', participantId: 'p1', name: '小乙 / 小甲' });
    await s.act(b.token, { ...rename, nameVersion: edited.nameVersion, names: ['乙', '甲'] }, 409);
    assert.equal((await s.poll(pairToken)).pairName, '小乙 / 小甲');
    await s.join(qr, pair('丙', '丁'));
    const publicView = await read(await api.events.GET(request('GET'), s.route));
    assert.equal(publicView.participants.length, 2);
    assert.ok(!('club' in publicView));
    assert.ok(!/tokenHash|publicTokenHash/.test(JSON.stringify(publicView)));
    await s.admin(pair('戊', '己'), 409);
    const response = await s.post(b.token, { action: 'withdraw-pair' }, b.cookie);
    assert.equal((await read(response)).status, 'withdrawn');
    assert.ok(response.headers.get('set-cookie')?.includes('Max-Age=0'));
    for (const token of [a.token, b.token, pairToken]) {
      await s.card(token, 403);
      await s.poll(token, undefined, undefined, 403);
    }
    const event = await s.state();
    assert.equal(event.club?.openRegistration?.members.length, 0);
    assert.equal(event.club?.tokens.p1, undefined);
    assert.equal(event.participants.length, 1);
    assert.equal((await s.resume(qr, a.cookie)).status, 'open');
    const manual = await s.admin(pair('戊', '己'));
    assert.equal((await s.card(manual.pairToken)).pairName, '戊 / 己');
    assert.equal((await s.poll(qr)).status, 'full');
    const reissued = await s.admin({ action: 'issue', pair: manual.participantId });
    await s.card(manual.pairToken, 403);
    assert.equal((await s.card(reissued.path.split('#')[1])).pairName, '戊 / 己');
  });

  test(`${backend}: seat QR honors manual closure while directors can still fill seats`, async (t) => {
    const { create } = await setup(t, backend);
    const s = await create({ seatCount: 4 });
    const tokens: string[] = (await s.admin({ action: 'issue-seats' })).cards.map(
      (c: { path: string }) => c.path.split('#')[1],
    );
    assert.deepEqual(await s.enter(tokens[0]), { status: 'card' });
    await s.enter('0'.repeat(64), undefined, 403);
    const register = async (i: number, names: string[], status = 200) => {
      const { nameVersion } = (await s.card(tokens[i])).registration;
      return s.submit(tokens[i], { nameVersion, names }, status);
    };
    await register(0, ['甲', '乙']);
    await s.patch(close(true));
    assert.ok((await s.card(tokens[0])).registration.registrationClosed);
    await register(0, ['甲', '丙'], 409);
    await register(1, ['丙', '丁'], 409);
    await s.patch({ action: 'club-seat-fill', participantId: 'p2', names: ['丙', '丁'] });
    await s.admin(close(false));
    await register(0, ['測試甲', '乙']);
    await register(2, ['戊', '己']);
    await register(3, ['庚', '辛']);
    await s.patch({ action: 'movement-plan', plan: 'barometer', rounds: 2, boardsPerRound: 1 });
    await s.admin(close(false), 409);
    assert.equal((await s.card(tokens[0])).registration, undefined);
  });
}
