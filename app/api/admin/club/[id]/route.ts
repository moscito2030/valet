import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { clubPath, issueClubToken } from '@/lib/club-token';
import { mutateEvent, normalizedSql } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { requireAdmin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import {
  registrationControls,
  registrationIssues,
  reviewPublicationRequestSchema,
} from '@/lib/model';
import { directorRegistration } from '@/lib/read-models/club-registration';
import { readRegistration } from '@/lib/storage/club-registration';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };
const headers = { 'Cache-Control': 'private, no-store' };
const envelope = reviewPublicationRequestSchema.extend({
  revision: z.number().int().positive(),
  requestId: z.string().uuid().optional(),
});
const schema = z.discriminatedUnion('action', [
  ...registrationControls,
  ...registrationIssues.options,
  z.strictObject({
    action: z.literal('complete-table'),
    assignmentId: z.string().min(1),
    round: z.number().int().min(1),
  }),
  z.strictObject({
    action: z.literal('enable'),
    enabled: z.boolean(),
    mode: z.enum(['pair', 'table']).optional(),
  }),
  z.strictObject({ action: z.literal('issue-seats'), participantId: z.string().min(1).optional() }),
  z.strictObject({ action: z.literal('issue'), pair: z.string().min(1) }),
  z.strictObject({ action: z.literal('issue-table'), deviceKey: z.string().min(1).max(300) }),
  z.strictObject({
    action: z.literal('finalize'),
    round: z.number().int().min(1),
    force: z.boolean(),
    reason: z.string().trim().min(2).max(200),
  }),
]);

export async function GET(request: Request, { params }: Context) {
  try {
    if (!(await isDirector())) throw new DomainError('僅限裁判操作', 403);
    const { id } = await params;
    const sql = normalizedSql();
    const event = sql ? await readRegistration(sql, id, true) : (await getEvent(id)).event;
    const unchanged = new URL(request.url).searchParams.get('v') === String(event.revision);
    return NextResponse.json(unchanged ? { unchanged: true } : directorRegistration(event), {
      headers,
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    await requireAdmin(request);
    const director = await isDirector();
    if (!director) throw new DomainError('僅限裁判操作', 403);
    const {
      reviewPublication,
      requestId = randomUUID(),
      revision,
      ...payload
    } = envelope.parse(await readJson(request));
    const { id } = await params;
    const meta = { revision, requestId, reason: '設定收分模式', reviewPublication };
    const input = schema.parse(payload);
    if (
      input.action === 'club-registration' ||
      input.action === 'registration-limit' ||
      input.action === 'desk-add' ||
      input.action === 'desk-rename' ||
      input.action === 'desk-remove' ||
      input.action === 'remove-pair' ||
      input.action === 'revoke-pair'
    ) {
      const { event } = await mutateEvent(
        id,
        { ...meta, ...input, reason: '管理俱樂部報名' },
        director,
      );
      return NextResponse.json({ ok: true, ...directorRegistration(event) }, { headers });
    }

    if (
      input.action === 'issue-registration' ||
      input.action === 'desk-pair' ||
      input.action === 'register-pair'
    ) {
      const { token, hash } = issueClubToken();
      const { event } = await mutateEvent(
        id,
        {
          ...meta,
          action: 'club-issue',
          input,
          tokenHash: hash,
          reason: '管理俱樂部報名',
        },
        director,
      );
      const registration = event.club?.openRegistration;
      const participantId = Object.keys(event.club?.tokens ?? {}).find(
        (key) => event.club!.tokens[key] === hash,
      );
      const issued =
        registration?.publicTokenHash === hash
          ? { publicToken: token, issueVersion: registration.issueVersion }
          : participantId
            ? { pairToken: token, participantId }
            : undefined;
      return NextResponse.json(
        {
          ok: true,
          ...directorRegistration(event),
          ...(issued && { ...issued, path: clubPath(id, token) }),
        },
        { headers },
      );
    }

    const { event } = await getEvent(id);
    if (input.action === 'issue-seats') {
      if (event.revision !== revision)
        throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
      const club = event.club;
      if (!club?.seats) throw new DomainError('請先設定位子數');
      const targets = club.seats.filter((s) =>
        input.participantId
          ? s.participantId === input.participantId
          : !club.tokens[s.participantId],
      );
      if (!targets.length) throw new DomainError('沒有可簽發的位子');
      const tokens = targets.map(() => issueClubToken());
      const saved = await mutateEvent(
        id,
        {
          ...meta,
          action: 'issue-seats',
          reason: '簽發位子連結',
          cards: targets.map(({ participantId }, i) => ({
            participantId,
            tokenHash: tokens[i].hash,
          })),
        },
        director,
      );
      const cards = targets.flatMap(({ number, participantId }, i) =>
        saved.event.club?.tokens[participantId] === tokens[i].hash
          ? [
              {
                number,
                issueVersion: saved.event.club.seats![number - 1].issueVersion,
                path: clubPath(id, tokens[i].token),
              },
            ]
          : [],
      );
      return NextResponse.json({ ok: true, cards }, { headers });
    }
    let path: string | undefined;
    let issueVersion: number | undefined;
    if (input.action === 'complete-table') {
      await mutateEvent(
        id,
        {
          ...meta,
          action: 'club-complete-table',
          assignmentId: input.assignmentId,
          round: input.round,
          reason: '裁判取消本桌剩餘牌局並確認輸入',
        },
        director,
      );
    } else if (input.action === 'finalize') {
      await mutateEvent(
        id,
        {
          ...meta,
          action: 'club-finalize',
          round: input.round,
          force: input.force,
          reason: input.reason,
        },
        director,
      );
    } else {
      const issued =
        input.action === 'issue' || input.action === 'issue-table' ? issueClubToken() : undefined;
      const saved = await mutateEvent(
        id,
        {
          ...meta,
          action: 'club-config',
          enabled: input.action === 'enable' ? input.enabled : !!event.club?.enabled,
          ...(input.action === 'enable' && input.enabled && input.mode ? { mode: input.mode } : {}),
          ...(input.action === 'issue-table'
            ? { deviceKey: input.deviceKey, tokenHash: issued!.hash }
            : {}),
          ...(input.action === 'issue'
            ? { participantId: input.pair, tokenHash: issued!.hash }
            : {}),
        },
        director,
      );
      if (issued && Object.values(saved.event.club?.tokens ?? {}).includes(issued.hash))
        path = clubPath(id, issued.token);
      if (input.action === 'issue')
        issueVersion = saved.event.club?.seats?.find(
          (s) => s.participantId === input.pair,
        )?.issueVersion;
    }
    return NextResponse.json({ ok: true, ...(path && { path, issueVersion }) }, { headers });
  } catch (e) {
    return errorResponse(e);
  }
}
