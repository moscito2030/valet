import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { pollTablet, submitTablet } from '@/lib/storage/tablet';
import { appendClubConfirmationFailure, mutateEvent, normalizedSql } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import { resultSchema, seatingSubmission } from '@/lib/model';
import { clubView } from '@/lib/club-view';
import { recordClubConfirmationFailure } from '@/lib/club-submit';
export const dynamic = 'force-dynamic';
const bodySchema = z.object({
  requestId: z.string().uuid(),
  round: z.number().int().min(1),
  confirm: z.boolean(),
  localRevision: z.number().int().positive().optional(),
  reviewVersion: z.string().max(32000).optional(),
  baseVersion: z.number().int().nonnegative().optional(),
  result: resultSchema.optional(),
}).strict();
function hash(request: Request) {
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  return /^[a-f0-9]{64}$/.test(token) ? createHash('sha256').update(token).digest('hex') : null;
}
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tokenHash = hash(request);
    if (!tokenHash) throw new DomainError('請使用裁判提供的專屬連結', 401);
    const id = (await params).id;
    const sql = normalizedSql();
    if (sql) return NextResponse.json(await pollTablet(sql, id, tokenHash, new URL(request.url).searchParams.get('v'), await isDirector()),
      { headers: { 'Cache-Control': 'no-store' } });
    const { event, scoreVersions, tableIdentities } = await getEvent(id);
    const pair = Object.entries(event.club?.tokens ?? {}).find(([, h]) => h === tokenHash)?.[0];
    if (!event.club?.enabled || !pair) throw new DomainError('連結已失效或收分模式未開啟', 403);
    const view = clubView(event, pair, undefined, scoreVersions, tableIdentities);
    return NextResponse.json({ ...view, localRevision: event.revision }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return errorResponse(e); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tokenHash = hash(request);
  let readingBody: Promise<unknown> | undefined;
  try {
    checkOrigin(request);
    if (!tokenHash) throw new DomainError('請使用裁判提供的專屬連結', 401);
    readingBody = readJson(request);
    const body = await readingBody;
    const id = (await params).id;
    if (body && typeof body === 'object' && 'seating' in body) {
      await mutateEvent(id, { ...seatingSubmission.parse(body), action: 'club-seat', tokenHash, reason: '收分卡入座' }, await isDirector());
      return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const { localRevision, baseVersion, ...play } = bodySchema.parse(body);
    const sql = normalizedSql();
    const revision = play.confirm ? (sql ? 0 : localRevision) : baseVersion;
    if (revision === undefined)
      throw new DomainError('請重新載入收分卡後再提交', 409, 'stage-revision');
    const command = { ...play, action: 'club-play' as const, tokenHash, revision,
      reason: play.confirm ? '搭檔確認本圈' : '搭檔輸入/更正' };
    const director = await isDirector();
    if (sql) await submitTablet(sql, id, command, director);
    else await mutateEvent(id, command, director);
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (tokenHash && readingBody) {
      const body = await readingBody.catch(() => null);
      await recordClubConfirmationFailure(body, tokenHash, e, async (failure) =>
        appendClubConfirmationFailure((await params).id, failure));
    }
    return errorResponse(e);
  }
}
