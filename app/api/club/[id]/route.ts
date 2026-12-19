import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { pollTablet, submitTablet } from '@/lib/storage/tablet';
import { appendClubConfirmationFailure, mutateEvent, normalizedSql } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import { resultSchema } from '@/lib/model';
import { clubView } from '@/lib/club-view';
import { isStageRevisionConflict, recordClubConfirmationFailure, resultUpdatedAt, staleClubResult } from '@/lib/club-submit';
export const dynamic = 'force-dynamic';
const bodySchema = z.object({
  requestId: z.string().uuid(),
  round: z.number().int().min(1),
  confirm: z.boolean(),
  localRevision: z.number().int().positive().optional(),
  reviewVersion: z.string().max(32000).optional(),
  baseUpdatedAt: z.string().max(40).optional(),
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
    const { event } = await getEvent(id);
    const pair = Object.entries(event.club?.tokens ?? {}).find(([, h]) => h === tokenHash)?.[0];
    if (!event.club?.enabled || !pair) throw new DomainError('連結已失效或收分模式未開啟', 403);
    return NextResponse.json({ ...clubView(event, pair), localRevision: event.revision }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return errorResponse(e); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const tokenHash = hash(request);
  let readingBody: Promise<unknown> | undefined;
  try {
    checkOrigin(request);
    if (!tokenHash) throw new DomainError('請使用裁判提供的專屬連結', 401);
    readingBody = readJson(request);
    const { localRevision, baseUpdatedAt, ...play } = bodySchema.parse(await readingBody);
    const id = (await params).id;
    const sql = normalizedSql();
    const command = { ...play, action: 'club-play' as const, tokenHash,
      reason: play.confirm ? '搭檔確認本圈' : '搭檔輸入/更正' };
    if (sql) {
      await submitTablet(sql, id, { ...command, revision: 0 }, await isDirector(), baseUpdatedAt);
      return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    // The local lock checks only this table's dependencies against the version
    // captured on the card. Only older clients without it use the legacy retry.
    let seen: string | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { event } = await getEvent(id);
      const current = resultUpdatedAt(event, play.result);
      const base = baseUpdatedAt ?? seen;
      if (staleClubResult(current, base))
        throw new DomainError('本桌成績已更新，請重新檢查後再提交', 409, localRevision === undefined ? undefined : 'stage-revision');
      if (play.result) seen ??= current;
      try {
        await mutateEvent(id, { ...command, revision: localRevision ?? event.revision });
        return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
      } catch (e) {
        if (localRevision !== undefined || !isStageRevisionConflict(e) || attempt === 4) throw e;
        await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 35)));
      }
    }
    throw new DomainError('請重試', 409);
  } catch (e) {
    if (tokenHash && readingBody) {
      const body = await readingBody.catch(() => null);
      await recordClubConfirmationFailure(body, tokenHash, e, async (failure) =>
        appendClubConfirmationFailure((await params).id, failure));
    }
    return errorResponse(e);
  }
}
