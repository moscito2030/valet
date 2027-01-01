import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { mutateEvent } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { requireAdmin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import { reviewPublicationRequestSchema } from '@/lib/model';
export const dynamic = 'force-dynamic';
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('complete-table'), assignmentId: z.string().min(1), round: z.number().int().min(1), revision: z.number().int() }).strict(),
  z.object({ action: z.literal('enable'), enabled: z.boolean(), mode: z.enum(['pair','table']).optional(), revision: z.number().int() }).strict(),
  z.strictObject({
    action: z.literal('issue-seats'), revision: z.number().int().positive(), participantId: z.string().min(1).optional(),
  }),
  z.object({ action: z.literal('issue'), pair: z.string().min(1), revision: z.number().int() }).strict(),
  z.object({ action: z.literal('issue-table'), deviceKey: z.string().min(1).max(300), revision: z.number().int() }).strict(),
  z.object({ action: z.literal('finalize'), round: z.number().int().min(1), force: z.boolean(), reason: z.string().trim().min(2).max(200), revision: z.number().int() }).strict(),
]);
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request);
    const director = await isDirector();
    if (!director) throw new DomainError('僅限裁判操作', 403);
    const { reviewPublication, ...payload } = reviewPublicationRequestSchema.parse(await readJson(request));
    const input = schema.parse(payload);
    const id = (await params).id;
    const { event } = await getEvent(id);
    const meta = { revision: input.revision, requestId: randomUUID(), reason: '設定收分模式', reviewPublication };
    const headers = { 'Cache-Control': 'private, no-store' };
    const path = (value: string) => `/club?event=${encodeURIComponent(id)}#${value}`;
    if (input.action === 'issue-seats') {
      if (event.revision !== input.revision)
        throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
      const club = event.club;
      if (!club?.seats) throw new DomainError('請先設定位子數');
      const targets = club.seats.filter(s => input.participantId
        ? s.participantId === input.participantId : !club.tokens[s.participantId]);
      if (!targets.length) throw new DomainError('沒有可簽發的位子');
      const tokens = targets.map(() => randomBytes(32).toString('hex'));
      const saved = await mutateEvent(id, {
        ...meta, action: 'issue-seats', reason: '簽發位子連結',
        cards: targets.map(({ participantId }, i) => ({
          participantId, tokenHash: createHash('sha256').update(tokens[i]).digest('hex'),
        })),
      }, director);
      const cards = targets.map(({ number }, i) => ({
        number, issueVersion: saved.event.club!.seats![number - 1].issueVersion, path: path(tokens[i]),
      }));
      return NextResponse.json({ ok: true, cards }, { headers });
    }
    let token: string | undefined;
    let issueVersion: number | undefined;
    if (input.action === 'complete-table') {
      await mutateEvent(id, { ...meta, action: 'club-complete-table', assignmentId: input.assignmentId, round: input.round, reason: '裁判取消本桌剩餘牌局並確認輸入' }, director);
    } else if (input.action === 'finalize') {
      await mutateEvent(id, { ...meta, action: 'club-finalize', round: input.round, force: input.force, reason: input.reason }, director);
    } else {
      token = input.action === 'issue' || input.action === 'issue-table' ? randomBytes(32).toString('hex') : undefined;
      const saved = await mutateEvent(id, { ...meta, action: 'club-config', enabled: input.action === 'enable' ? input.enabled : !!event.club?.enabled,
        ...(input.action === 'enable' && input.enabled && input.mode ? { mode: input.mode } : {}),
        ...(input.action === 'issue-table' ? { deviceKey: input.deviceKey, tokenHash: createHash('sha256').update(token!).digest('hex') } : {}),
        ...(input.action === 'issue' ? { participantId: input.pair, tokenHash: createHash('sha256').update(token!).digest('hex') } : {}),
      }, director);
      if (input.action === 'issue')
        issueVersion = saved.event.club?.seats?.find(s => s.participantId === input.pair)?.issueVersion;
    }
    return NextResponse.json({ ok: true, ...(token && { path: path(token), issueVersion }) }, { headers });
  } catch (e) { return errorResponse(e); }
}
