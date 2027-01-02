import { z } from 'zod';
import { isDirector } from '@/lib/auth';
import { DomainError } from '@/lib/domain-error';
import { requireAdmin, errorResponse, readJson } from '@/lib/http';
import { getEvent, tabletStore } from '@/lib/store';
import { fixedTables, tableDevices } from '@/lib/table-device';
import { interleavedSize } from '@/lib/team-movement';
import { requireTablets, type Tablets } from '@/lib/storage/tablets';

const schema = z.object({
  action: z.enum(['assign', 'release']),
  key: z.string().min(1).max(300),
  code: z.string().trim().toUpperCase().regex(/^[2-9A-HJKMNP-Z]{6}$/, '請輸入六碼裝置短碼'),
}).strict().or(z.object({ action: z.literal('release-all') }).strict());
type Context = { params: Promise<{ id: string }> };

async function authorized() {
  if (!await isDirector()) throw new DomainError('僅限裁判操作', 403);
  return requireTablets(await tabletStore());
}

async function status(tablets: Tablets, id: string) {
  return Response.json({ tablets: await tablets.list(id) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(_request: Request, { params }: Context) {
  try {
    return await status(await authorized(), (await params).id);
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request, { params }: Context) {
  try {
    await requireAdmin(request);
    const tablets = await authorized();
    const { id } = await params;
    const command = schema.parse(await readJson(request));
    if (command.action === 'release-all') await tablets.releaseAll(id);
    else if (command.action === 'release') await tablets.release(id, command.key, command.code);
    else {
      const { event } = await getEvent(id);
      const table = tableDevices(event).find(d => d.key === command.key);
      if (!fixedTables(event) || !table) throw new DomainError('請先確認大賽收分模式及桌次', 409);
      await tablets.assign({ id, ...table, size: interleavedSize(event) }, command.code);
    }
    return await status(tablets, id);
  } catch (error) { return errorResponse(error); }
}
