import type { StoredCompetition } from './competition-record';
import type { EventIndex, IndexEvent } from './event-index';
import type { BridgeEvent, CompetitionInfo, StoredEvent } from './model';

type StatusStage = {
  stageArchived?: boolean;
  status: BridgeEvent['status'];
  rounds: number;
};

/**
 * Aggregate status for an event. The home page and the competition catalog both
 * use this. Archived stages do not count: a finished event stays 「已結束」 when
 * a sealed rehearsal is still in review, and a live stage stays 「進行中」 when
 * a sealed stage is in review.
 *
 * When every stage is archived, the label is 「已封存 · 僅裁判可見」, the same
 * label as archiving the whole competition. It is not 「尚未安排賽段」, and it
 * does not copy those stages' own live, review, or finished status. A
 * competition with no stages at all stays 「尚未安排賽段」. Stored stage status
 * is left unchanged.
 */
export function competitionStatusLabel(
  competition: { archived?: boolean },
  stages: readonly StatusStage[],
): string {
  if (competition.archived) return '已封存 · 僅裁判可見';
  const active = stages.filter((stage) => !stage.stageArchived);
  if (stages.length > 0 && active.length === 0) return '已封存 · 僅裁判可見';
  if (active.length === 0) return '尚未安排賽段';
  if (active.every((stage) => stage.status === 'finished')) return '已結束';
  if (active.every((stage) => stage.status === 'finished' || stage.status === 'review'))
    return '成績覆核中';
  if (active.every((stage) => !stage.rounds)) return '待設定賽程';
  return '進行中';
}

type CompetitionSource = Pick<IndexEvent, 'id' | 'name' | 'venue' | 'hasStages' | 'revision'> &
  Pick<CompetitionInfo, 'archived' | 'disableAutoRefresh'>;

export function competitionInfo(root: CompetitionSource, organizerName?: string): CompetitionInfo {
  return { id: root.id, name: root.name, ...(organizerName ? { organizerName } : {}), venue: root.venue, hasStages: !!root.hasStages, revision: root.revision, ...(root.archived !== undefined ? { archived: root.archived } : {}) };
}

export function resolveCompetitionOrganizer(ids: readonly unknown[], names: ReadonlyMap<string, string>) {
  const assigned = new Set(ids.filter((id): id is string => typeof id === 'string' && !!id.trim()));
  const id = assigned.size === 1 ? assigned.values().next().value : undefined;
  return { id, name: id ? names.get(id) : undefined };
}

export function stageSummary(event: IndexEvent) {
  return { stageArchived: event.stageArchived, id: event.id, revision: event.revision, name: event.stageName ?? event.name, date: event.date, endDate: event.endDate || event.date, kind: event.kind, gameMode: event.gameMode ?? 'bridge', teamMethod: event.teamMethod, teamFormat: event.teamFormat, bam: event.bam, pairMethod: event.pairMethod ?? 'mp', status: event.status, participants: event.participants.length, rounds: event.rounds, boards: event.boards.length };
}

function catalogDates(stages: { date: string; endDate: string }[]) {
  const dates = [...new Set(stages.map(s => s.date))].sort();
  return { date: dates[0] ?? '', endDate: stages.map(s => s.endDate).sort().at(-1) ?? '', dates };
}

export function competitionCatalog(data: EventIndex[], records: StoredCompetition[] = [], includeArchivedStages = true, organizerNames: ReadonlyMap<string, string> = new Map()) {
  const roots = new Map(data.filter(s => !s.event.parentEventId).map(s => [s.event.id, competitionInfo(s.event)]));
  for (const { competition } of records) roots.set(competition.id, competition);
  return [...roots.values()].map(root => {
    const family = data.filter(s => (s.event.parentEventId ?? s.event.id) === root.id);
    const ordered = family.some(s => typeof s.event.stageOrder === 'number')
      ? [...family].sort((a, b) => (a.event.stageOrder ?? 1e9) - (b.event.stageOrder ?? 1e9) || a.event.date.localeCompare(b.event.date) || a.event.id.localeCompare(b.event.id))
      : [...family].sort(({ event: a }, { event: b }) =>
          a.date.localeCompare(b.date) ||
          (a.teamFormat === 'knockout' && b.teamFormat === 'knockout'
            ? b.participants.length - a.participants.length : Number(a.teamFormat === 'knockout') - Number(b.teamFormat === 'knockout')));
    const allStages = ordered.map(({ event, projection }) => ({
      started: !!event.currentRound || projection.received > 0,
      ...stageSummary(event), venueOverride: event.venueOverride, venue: stageVenue(root.venue, event.venueOverride),
    }));
    const stages = includeArchivedStages ? allStages : allStages.filter(s => !s.stageArchived);
    return {
      ...competitionInfo(root, resolveCompetitionOrganizer(family.map(({ event }) => event.organizerId), organizerNames).name),
      ...(root.disableAutoRefresh !== undefined ? { disableAutoRefresh: root.disableAutoRefresh } : {}),
      ...catalogDates(stages),
      stages,
      statusLabel: competitionStatusLabel(root, allStages),
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

export type Competition = ReturnType<typeof competitionCatalog>[number];

// A session can lose access even when the accompanying catalog request fails.
export function publicCatalog(competitions: Competition[]) {
  return competitions.filter(c => !c.archived).map(({ disableAutoRefresh: _disabled, ...competition }) => {
    const stages = competition.stages.filter(stage => !stage.stageArchived);
    return { ...competition, ...catalogDates(stages), stages };
  });
}

// The director catalog reads membership/metadata and stage summaries in
// parallel. Keep membership from the newer competition, then choose each
// retained stage independently and derive the display from those same rows.
export function mergeDirectorCatalog(previous: Competition[], incoming: Competition[]) {
  const current = new Map(previous.map(c => [c.id, c]));
  return incoming.map(next => {
    const old = current.get(next.id);
    if (!old) return next;
    const root = old.revision > next.revision ? old : next;
    const other = root === next ? old : next;
    const candidates = new Map(other.stages.map(s => [s.id, s]));
    const stages = root.stages.map(stage => {
      const candidate = candidates.get(stage.id);
      if (!candidate || candidate.revision <= stage.revision) return stage;
      return { ...candidate, venue: stageVenue(root.venue, candidate.venueOverride) };
    });
    return { ...root, ...catalogDates(stages), stages, statusLabel: competitionStatusLabel(root, stages) };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

export function inheritCompetition(stored: StoredEvent, root: CompetitionSource, organizerName?: string): StoredEvent {
  const { prefix: _legacyPrefix, ...event } = stored.event as BridgeEvent & { prefix?: unknown };
  const competition = competitionInfo(root, organizerName);
  if (root.disableAutoRefresh !== undefined) competition.disableAutoRefresh = root.disableAutoRefresh;
  return { requests: stored.requests, get projection() { return stored.projection; }, event: { ...event, venue: stageVenue(root.venue, event.venueOverride), competition } };
}

export function stageVenue(building?: string, room?: string): string {
  return [building?.trim(), room?.trim()].filter(Boolean).join(' ');
}
