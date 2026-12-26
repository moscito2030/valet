import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@/lib/domain-error';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { resultSchema } from '@/lib/model';
import { jungleCard } from '@/lib/read-models/jungle';
import { checkStage } from '@/lib/storage/projection';
import { loadStage } from '@/lib/storage/rows';
import { getEvent, mutateEvent, normalizedSql } from '@/lib/store';

const headers = { 'Cache-Control': 'private, no-store' };
type Context = { params: Promise<{ id: string }> };
const body = z.strictObject({
  revision: z.number().int().positive(),
  input: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('score'), result: resultSchema }),
    z.strictObject({
      type: z.literal('vote'),
      target: z.string().max(8),
      previous: z.string().max(8).nullable(),
    }),
  ]),
});

function credential(request: Request) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw new DomainError('請使用裁判提供的個人連結', 401);
  return createHash('sha256').update(token).digest('hex');
}

export async function GET(request: Request, { params }: Context) {
  try {
    const hash = credential(request);
    const { id } = await params;
    const sql = normalizedSql();
    if (sql) {
      // Every Jungle Cup write advances the stage revision. Most phone polls need
      // just this one row, even in a full field with hundreds of results.
      const [head] = await sql`SELECT sw.mode, sw.per_table_at, s.id, s.revision,
          s.archived OR c.archived AS archived,
          EXISTS (SELECT FROM jsonb_each_text(s.settings->'jungle'->'hashes') WHERE value = ${hash}) AS valid
        FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
        LEFT JOIN bridge_competitions c ON c.id = s.competition_id WHERE sw.id = 1`;
      checkStage(head, false);
      if (!head.valid) throw new DomainError('個人連結已失效，請洽裁判', 403);
      if (request.headers.get('if-none-match') === `"${head.revision}"`)
        return new Response(null, { status: 304, headers });
    }
    const stored = sql ? (await loadStage(sql, id, false))?.stored : await getEvent(id);
    if (!stored || stored.event.stageArchived || stored.event.competition?.archived)
      throw new DomainError('找不到賽段', 404);
    const card = jungleCard(stored.event, hash);
    if (request.headers.get('if-none-match') === `"${card.revision}"`)
      return new Response(null, { status: 304, headers });
    return Response.json(card, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    checkOrigin(request);
    const tokenHash = credential(request);
    const { id } = await params;
    const { input, revision } = body.parse(await readJson(request));
    const { event } = await mutateEvent(id, {
      action: 'jungle-player',
      tokenHash,
      input,
      requestId: randomUUID(),
      revision,
      reason: input.type === 'score' ? '南北登分' : '選手指認',
    });
    return Response.json(jungleCard(event, tokenHash), { headers });
  } catch (error) {
    return errorResponse(error);
  }
}
