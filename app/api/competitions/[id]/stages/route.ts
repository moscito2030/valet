import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createSchema } from '@/lib/model';
import { createEvent, DomainError } from '@/lib/events';
import { insertStage } from '@/lib/store';
import { competitionRedirect } from '@/lib/store';
import { errorResponse, requireAdmin, readJson } from '@/lib/http';
import { isDirector } from '@/lib/auth';
export const dynamic = 'force-dynamic';
const schema = z.object({ stage: createSchema, revision: z.number().int().positive() }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request);
    if (!(await isDirector())) throw new DomainError('新增賽段僅限裁判', 403);
    const body = schema.parse(await readJson(request));
    const stage = createEvent(body.stage);
    const id = (await competitionRedirect((await params).id)) ?? (await params).id;
    const stored = await insertStage(id, stage, body.revision);
    return NextResponse.json({ id: stored.event.id }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return errorResponse(e); }
}
