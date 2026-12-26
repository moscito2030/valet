import { publicTag } from '@/lib/public-version';
import { canMutate } from '@/lib/mutation-permissions';
import { publicSnapshot } from '@/lib/read-models/public-event';
import { NextResponse } from 'next/server';
import { mutationResponse, readMutationCompetition, readScoreboard } from '@/lib/storage/normalized';
import { mutateEvent, normalizedSql } from '@/lib/store';
import { getAccessibleEvent as getEvent } from '@/lib/event-access';
import { mutationSchema, reviewPublicationRequestSchema } from '@/lib/model';
import { errorResponse, readJson, requireAdmin } from '@/lib/http';
import { isDirector } from '@/lib/auth';
import { DomainError } from '@/lib/domain-error';
export const dynamic = 'force-dynamic';
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = (await params).id;
    const sql = normalizedSql();
    if (sql) return await readScoreboard(sql, id, request.headers.get('if-none-match'), await isDirector());
    const { event, projection } = await getEvent(id);
    const publication = publicTag(event.revision, event.competition?.revision, event.chicago && event.revision);
    const headers = { 'Cache-Control': 'private, no-cache', ETag: `"${publication}"` };
    if (request.headers.get('if-none-match') === headers.ETag) return new Response(null, { status: 304, headers });
    return NextResponse.json(publicSnapshot(event, projection), { headers });
  } catch (e) {
    return errorResponse(e);
  }
}
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request);
    const { reviewPublication, ...payload } = reviewPublicationRequestSchema.parse(await readJson(request));
    const command = { ...mutationSchema.parse(payload), reviewPublication };
    const director = await isDirector();
    if (!canMutate(director ? 'director' : 'admin', command))
      throw new DomainError('此操作需要裁判權限，俱樂部操作請使用專屬入口', 403);
    const id = (await params).id;
    const sql = normalizedSql();
    const competition = sql ? await readMutationCompetition(sql, id, director) : (await getEvent(id)).event.competition;
    const stored = await mutateEvent(id, command, director);
    return mutationResponse(stored, director, competition);
  } catch (e) {
    return errorResponse(e);
  }
}
