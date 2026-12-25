import { NextResponse } from 'next/server';
import { listEventIndex, listCompetitionRecords, storageMode } from '@/lib/store';
import { competitionCatalog, stageVenue } from '@/lib/competitions';
import { stageCompetitionId } from '@/lib/competition-record';
import { errorResponse } from '@/lib/http';
import { isDirector } from '@/lib/auth';
export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const [data, records] = await Promise.all([listEventIndex(), listCompetitionRecords()]);
    const director = await isDirector();
    const roots = new Map(competitionCatalog(data, records).map(c => [c.id, c]));
    return NextResponse.json(
      {
        storage: storageMode(),
        events: [...data]
          .map(stage => ({ ...stage, root: roots.get(stageCompetitionId(stage.event)) }))
          .filter(({ event, root }) => director || (root && !event.stageArchived && !root.archived))
          .sort((a, b) => Date.parse(b.event.updatedAt) - Date.parse(a.event.updatedAt))
          .map(({ event: e, projection: p, root }) => ({
            id: e.id,
            name: e.name,
            updatedAt: e.updatedAt,
            competitionRevision: root?.revision,
            kind: e.kind,
            pairMethod: e.pairMethod ?? 'mp',
            date: e.date,
            endDate: e.endDate,
            venue: stageVenue(root?.venue ?? e.venue, e.venueOverride),
            status: e.status,
            demo: e.demo,
            participants: e.participants.length,
            rounds: e.rounds,
            boards: e.boards.length,
            received: p.received,
            expected: p.expected,
          })),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
