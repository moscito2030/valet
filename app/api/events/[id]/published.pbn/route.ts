import { errorResponse } from '@/lib/http';
import { publicPbnResponse } from '@/lib/public-pbn';
import { readPublishedPbn } from '@/lib/storage/normalized';
import { getEvent, normalizedSql } from '@/lib/store';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const sql = normalizedSql();
    if (sql) return await readPublishedPbn(sql, id);
    const { event } = await getEvent(id);
    return publicPbnResponse(event);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function HEAD(request: Request, context: Context) {
  const { status, headers } = await GET(request, context);
  return new Response(null, { status, headers });
}
