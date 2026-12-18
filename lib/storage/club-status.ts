import { compactLeadMismatches } from '../lead-mismatches';
import { clubAccepted, clubConfirmationKey } from '../club-confirmation';
import { resultKey, type BridgeEvent } from '../model';
import { normalizeResults } from '../result-status';
import type { Sql } from './neon';
import { checkStage } from './projection';
import { missingStorage } from './switch';

export type ClubStatus = {
  revision: number;
  stageRevision: number;
  status: BridgeEvent['status'];
  currentRound: number;
  finalized: number[];
  correction?: { assignmentId: string; results: BridgeEvent['results'] };
  leadMismatches: ReturnType<typeof compactLeadMismatches>;
  assignments: Record<string, {
    version: number;
    boards: number[];
    confirmed: boolean;
    accepted: boolean;
  }>;
};

export function localClubStatus(
  event: BridgeEvent, correctionId: string | null = null, reviewId: string | null = null,
  stageRevision = event.revision,
): ClubStatus {
  const currentRound = event.currentRound ?? 0, finalized = event.club?.finalized ?? [];
  // Local score writes record the changed cells, including deletions.
  const versions = new Map<string, number>();
  for (const entry of event.audit) {
    for (const change of entry.changes ?? []) {
      const id = (change.after ?? change.before)?.assignmentId;
      if (id) versions.set(id, Math.max(entry.revision, versions.get(id) ?? 0));
    }
  }
  return {
    revision: event.revision, stageRevision, status: event.status, currentRound, finalized,
    leadMismatches: compactLeadMismatches(event),
    ...(correctionId && { correction: { assignmentId: correctionId,
      results: normalizeResults(Object.fromEntries(Object.entries(event.results).filter(([, r]) => r.assignmentId === correctionId))) } }),
    assignments: Object.fromEntries(event.assignments
      .filter(a => a.id === reviewId || a.round === currentRound || (a.round < currentRound && !finalized.includes(a.round)))
      .map(a => [a.id, { version: versions.get(a.id) ?? 0, boards: a.boards.filter(b => event.results[resultKey(a.id, b)]),
        confirmed: !!event.club?.confirmations[clubConfirmationKey(event, a)], accepted: clubAccepted(event, a) }])),
  };
}

export async function readClubStatus(sql: Sql, id: string, validator: string | null, correctionId: string | null = null, reviewId: string | null = null) {
  // CASE leaves the receipt and lead comparison subqueries unexecuted when the validator matches.
  const [row] = await sql`WITH head AS MATERIALIZED (
    SELECT sw.mode, sw.per_table_at, s.id, greatest(s.revision,
      (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
      (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) AS version
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id} WHERE sw.id = 1)
    SELECT head.*, CASE WHEN ('"' || head.version || '"') IS DISTINCT FROM ${validator} THEN (
      WITH leads AS MATERIALIZED (
        -- Only discard exact canonical cards held by the leader. All other spellings
        -- and incomplete deals still go through the shared TypeScript comparison.
        SELECT r.assignment_id, r.board, r.document FROM bridge_results r
        JOIN bridge_boards b ON b.event_id = r.event_id AND b.board_number = r.board
        WHERE r.event_id = head.id AND r.document->>'lead' <> ''
          AND NOT (r.document->>'lead' ~ '^[SHDC][AKQJT2-9]$'
            AND coalesce((b.document_json::jsonb->'deal'->(CASE r.document->>'declarer'
              WHEN 'N' THEN 'E' WHEN 'E' THEN 'S' WHEN 'S' THEN 'W' WHEN 'W' THEN 'N' END))
              ? (r.document->>'lead'), false)))
      SELECT CASE WHEN ${correctionId}::text IS NULL THEN '{}'::jsonb ELSE
        jsonb_build_object('correction', jsonb_build_object('assignmentId', ${correctionId}::text,
          'results', coalesce((SELECT jsonb_object_agg(r.assignment_id || ':' || r.board, r.document)
            FROM bridge_results r WHERE r.event_id = head.id AND r.assignment_id = ${correctionId}), '{}'::jsonb)))
        END || jsonb_build_object('comparison', jsonb_build_object(
        'assignments', coalesce((SELECT jsonb_agg(a.document ORDER BY a.ordinal)
          FROM bridge_assignments a WHERE a.event_id = head.id
            AND a.assignment_id IN (SELECT assignment_id FROM leads)), '[]'::jsonb),
        'boards', coalesce((SELECT jsonb_agg(jsonb_build_object('number', b.board_number,
          'deal', b.document_json::jsonb->'deal')) FROM bridge_boards b WHERE b.event_id = head.id
            AND b.board_number IN (SELECT board FROM leads)), '[]'::jsonb),
        'results', coalesce((SELECT jsonb_object_agg(assignment_id || ':' || board, document)
          FROM leads), '{}'::jsonb)), 'revision', head.version, 'stageRevision', s.revision,
        'status', s.settings->>'status', 'currentRound', s.current_round,
        'finalized', s.finalized_rounds, 'assignments', coalesce((
          SELECT jsonb_object_agg(a.assignment_id, jsonb_build_object('version', a.version,
            'confirmed', a.confirmation IS NOT NULL, 'accepted', a.accepted, 'boards', coalesce((
              SELECT jsonb_agg(r.board ORDER BY r.board) FROM bridge_results r
              WHERE r.event_id = s.id AND r.assignment_id = a.assignment_id), '[]'::jsonb)))
          FROM bridge_assignments a WHERE a.event_id = s.id AND (a.assignment_id = ${reviewId} OR (a.round <= s.current_round
            AND (a.round = s.current_round OR NOT s.finalized_rounds @> to_jsonb(a.round))))), '{}'::jsonb))
      FROM bridge_stages s WHERE s.id = head.id) END AS status FROM head`.catch(missingStorage);
  checkStage(row, true);
  const headers = { ETag: `"${row.version}"`, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
  if (headers.ETag === validator) return new Response(null, { status: 304, headers });
  const { comparison, ...status } = row.status as Omit<ClubStatus, 'leadMismatches'> & {
    comparison: Parameters<typeof compactLeadMismatches>[0];
  };
  if (status.correction) status.correction.results = normalizeResults(status.correction.results);
  return Response.json({ ...status, leadMismatches: compactLeadMismatches(comparison) }, { headers });
}
