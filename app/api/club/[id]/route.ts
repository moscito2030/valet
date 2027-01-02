import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { pollTablet, submitTablet } from '@/lib/storage/tablet';
import { appendClubConfirmationFailure, mutateEvent, normalizedSql, tabletStore } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import { clubDevice, fixedTables, tableDevices } from '@/lib/table-device';
import { interleavedSize } from '@/lib/team-movement';
import { deviceHash, revoked, type Destination } from '@/lib/storage/tablets';
import { registrationSubmission, resultSchema, scoreRecorder, seatingSubmission, type BridgeEvent } from '@/lib/model';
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
  recorder: scoreRecorder.optional(),
  result: resultSchema.optional(),
}).strict();
function hash(request: Request) {
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (token === 'tablet' && request.headers.has('x-valet-lease')) return token;
  return /^[a-f0-9]{64}$/.test(token) ? createHash('sha256').update(token).digest('hex') : null;
}
// Link claims are GET-only. A POST must carry the lease from a successful
// read, even when the table has since become vacant or returned to this device.
async function linkTable(id: string, tokenHash: string, event?: BridgeEvent): Promise<Destination | undefined> {
  const sql = normalizedSql();
  if (sql) {
    const [row] = await sql`SELECT t.device_key, t.device_label, t.movement_size
      FROM bridge_club_tokens t JOIN bridge_stages s ON s.id = t.event_id
      LEFT JOIN bridge_competitions c ON c.id = s.competition_id
      WHERE t.event_id = ${id} AND t.token_hash = ${tokenHash} AND s.club_enabled AND s.table_mode
        AND NOT (s.settings ? 'chicago' OR s.settings ? 'jungle')
        AND s.settings->>'status' <> 'finished' AND (s.archived OR c.archived) IS NOT TRUE`;
    // queueStage clears a table token's label when the physical table disappears.
    if (row && !row.device_label) throw new DomainError('無效的桌次連結', 403, 'club-link-invalid');
    if (row) return { id, key: String(row.device_key), label: String(row.device_label), size: Number(row.movement_size) };
  } else {
    const stage = event ?? (await getEvent(id)).event;
    if (!fixedTables(stage)) return;
    const key = clubDevice(stage, tokenHash);
    const table = tableDevices(stage).find(d => d.key === key);
    if (key && !table) throw new DomainError('無效的桌次連結', 403, 'club-link-invalid');
    if (table) return { id, ...table, size: interleavedSize(stage) };
  }
}

async function authorize(request: Request, id: string, tokenHash: string, event?: BridgeEvent) {
  const tablets = await tabletStore();
  const lease = request.headers.get('x-valet-lease');
  if (lease !== null || tokenHash === 'tablet') {
    if (!tablets || !lease || !z.string().uuid().safeParse(lease).success) throw revoked();
    return tablets.verify(id, deviceHash(request), lease, request.method === 'GET');
  }
  if (!tablets) return;
  const target = await linkTable(id, tokenHash, event);
  if (!target) return;
  if (request.method !== 'GET') throw revoked();
  return tablets.claim(target, deviceHash(request));
}

// A stage can close between authorization and the card read or write. A
// reissued link can also be invalid while the tablet still owns the table.
async function checkRetirement(request: Request, params: Promise<{ id: string }>, error: unknown) {
  const lease = request.headers.get('x-valet-lease');
  if (lease && error instanceof DomainError &&
      (error.status === 404 || error.code === 'club-link-invalid' || error.code === 'event-archived')) {
    try {
      await (await tabletStore())?.verify((await params).id, deviceHash(request), lease);
    } catch (denied) { return denied; }
  }
  return error;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tokenHash = hash(request);
    if (!tokenHash) throw new DomainError('請使用裁判提供的專屬連結', 401);
    const id = (await params).id;
    const sql = normalizedSql();
    const director = await isDirector();
    const stored = sql ? undefined : await getEvent(id);
    const tablet = await authorize(request, id, tokenHash, stored?.event);
    let view;
    if (sql) {
      // A card opened before migration may already have a matching version.
      // Its first claim must load the new assignment and isolate any older queue.
      const version = tablet && !request.headers.has('x-valet-lease') ? null : new URL(request.url).searchParams.get('v');
      view = await pollTablet(sql, id, tokenHash, version, director, tablet);
    } else {
      const { event, scoreVersions, tableIdentities } = stored!;
      const pair = clubDevice(event, tokenHash, tablet);
      if (!event.club?.enabled || !pair) throw new DomainError('連結已失效或收分模式未開啟', 403, 'club-link-invalid');
      view = { ...clubView(event, pair, undefined, scoreVersions, tableIdentities), localRevision: event.revision };
    }
    if (tablet && !('unchanged' in view))
      await (await tabletStore())!.verify(id, tablet.hash, tablet.lease, true);
    return NextResponse.json({ ...view, lease: tablet?.lease }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return errorResponse(await checkRetirement(request, params, e)); }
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
    const registering = body && typeof body === 'object' && ('names' in body || 'nameVersion' in body);
    // A registration failure is never a failed score confirmation.
    if (registering) readingBody = undefined;
    const director = await isDirector();
    const tablet = await authorize(request, id, tokenHash);
    if (registering) {
      const registration = registrationSubmission.parse(body);
      await mutateEvent(id, {
        ...registration, action: 'club-register', tokenHash, revision: registration.nameVersion, reason: '位子登錄姓名',
      });
      return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (body && typeof body === 'object' && 'seating' in body) {
      await mutateEvent(id, { ...seatingSubmission.parse(body), action: 'club-seat', tokenHash, tablet, reason: '收分卡入座' }, director);
      return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const { localRevision, baseVersion, ...play } = bodySchema.parse(body);
    const sql = normalizedSql();
    const revision = play.confirm ? (sql ? 0 : localRevision) : baseVersion;
    if (revision === undefined)
      throw new DomainError('請重新載入收分卡後再提交', 409, 'stage-revision');
    const command = { ...play, action: 'club-play' as const, tokenHash, tablet, revision,
      reason: play.confirm ? '搭檔確認本圈' : '搭檔輸入/更正' };
    if (sql) await submitTablet(sql, id, command, director);
    else await mutateEvent(id, command, director);
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const e = await checkRetirement(request, params, error);
    if (tokenHash && readingBody && !(e instanceof DomainError && e.code === 'tablet-revoked')) {
      const body = await readingBody.catch(() => null);
      await recordClubConfirmationFailure(body, tokenHash, e, async (failure) =>
        appendClubConfirmationFailure((await params).id, failure));
    }
    return errorResponse(e);
  }
}
