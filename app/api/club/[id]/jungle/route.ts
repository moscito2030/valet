import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@/lib/domain-error';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { resultSchema } from '@/lib/model';
import type { JungleState } from '@/lib/jungle';
import { jungleCard, jungleIdentity } from '@/lib/read-models/jungle';
import { checkStage } from '@/lib/storage/projection';
import { loadStage } from '@/lib/storage/rows';
import { getEvent, mutateEvent, normalizedSql, updateJungleCard } from '@/lib/store';

const headers = { 'Cache-Control': 'private, no-store' };
type Context = { params: Promise<{ id: string }> };
const cardAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('seen') }),
  z.strictObject({ type: z.literal('destroy'), seen: z.literal(true).optional() }),
]);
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
    const identity = new URL(request.url).searchParams.has('identity');
    const sql = normalizedSql();
    if (sql) {
      // Only the held card needs the private face. Its state is independent of score polling.
      const [head] = await sql`SELECT sw.mode, sw.per_table_at, s.id,
          greatest(s.revision,
            (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
            (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) AS revision,
          s.archived OR c.archived AS archived,
          CASE WHEN ${identity} THEN s.settings->'jungle' END AS cup,
          EXISTS (SELECT FROM jsonb_each_text(s.settings->'jungle'->'hashes') WHERE value = ${hash}) AS valid
        FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
        LEFT JOIN bridge_competitions c ON c.id = s.competition_id WHERE sw.id = 1`;
      checkStage(head, false);
      if (!head.valid) throw new DomainError('個人連結已失效，請洽裁判', 403);
      if (identity)
        return Response.json(jungleIdentity(head.cup as JungleState, hash), { headers });
      if (request.headers.get('if-none-match') === `"${head.revision}"`)
        return new Response(null, { status: 304, headers });
    }
    const snapshot = sql ? await loadStage(sql, id, false) : await getEvent(id);
    const event = snapshot && ('stored' in snapshot ? snapshot.stored.event : snapshot.event);
    if (!event || event.stageArchived || event.competition?.archived)
      throw new DomainError('找不到賽段', 404);
    if (identity) return Response.json(jungleIdentity(event.jungle!, hash), { headers });
    const card = jungleCard(event, hash, snapshot.scoreVersions);
    if (request.headers.get('if-none-match') === `"${card.revision}"`)
      return new Response(null, { status: 304, headers });
    return Response.json(card, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    checkOrigin(request);
    const hash = credential(request);
    const action = cardAction.parse(await readJson(request));
    // A swipe can reach the server before the first visible frame's PATCH.
    const seen = action.type === 'destroy' && action.seen;
    await updateJungleCard((await params).id, hash, action.type, seen);
    return Response.json({}, { headers });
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
