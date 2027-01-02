import { errorResponse } from '@/lib/http';
import { sheetSchedule } from '@/lib/read-models/sheets';
import { createNormalizedRepository } from '@/lib/storage/normalized';
import { requireNormalizedStorage } from '@/lib/storage/switch';
import { getEvent, normalizedSql } from '@/lib/store';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const sql = normalizedSql();
    // Skip history and the ranking cache, which can write on a cache miss.
    if (sql) await requireNormalizedStorage(sql);
    const { event } = sql
      ? await createNormalizedRepository(sql).getEvent(id, false, false)
      : await getEvent(id);
    return Response.json(sheetSchedule(event), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
