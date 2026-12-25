import { NextResponse } from 'next/server';
import { isDirector } from '@/lib/auth';
import { checkOrigin, errorResponse, readJson } from '@/lib/http';
import { DomainError } from '@/lib/domain-error';
import { deletionSchema } from '@/lib/competition-deletion';
import { deleteCompetition } from '@/lib/store';

export async function DELETE(request: Request) {
  try {
    checkOrigin(request);
    if (!(await isDirector())) throw new DomainError('此操作僅限裁判', 403);
    const input = deletionSchema.parse(await readJson(request));
    await deleteCompetition(input);
    return NextResponse.json({ deleted: 1 }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
