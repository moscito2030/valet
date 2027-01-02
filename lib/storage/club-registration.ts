import type { RegistrationStage } from '../read-models/club-registration';
import type { Sql } from './neon';
import { checkStage } from './projection';
import { missingStorage } from './switch';

// One consistent snapshot for a desk poll. Avoid loading scores, boards and audit history.
export async function readRegistration(
  sql: Sql,
  id: string,
  director = false,
): Promise<RegistrationStage> {
  const [row] = await sql`SELECT sw.mode, sw.per_table_at, s.id,
      greatest(s.revision, (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
        (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) AS revision,
      s.archived OR c.archived AS archived, s.settings->>'kind' AS kind,
      s.settings->>'stageName' AS name, s.settings->'club' AS club,
      CASE WHEN s.settings #> '{jungle,registration}' IS NOT NULL THEN
        jsonb_build_object('registration', s.settings #> '{jungle,registration}',
                           'hashes', s.settings #> '{jungle,hashes}') END AS jungle,
      (SELECT jsonb_agg(document - 'identityVersion' ORDER BY ordinal)
        FROM bridge_participants WHERE event_id = s.id) AS participants,
      (SELECT jsonb_object_agg(device_key, token_hash)
        FROM bridge_club_tokens WHERE event_id = s.id) AS tokens
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id WHERE sw.id = 1`.catch(
    missingStorage,
  );
  checkStage(row, director);
  const club = row.club as RegistrationStage['club'];
  if (club) {
    club.confirmations = {};
    club.tokens = (row.tokens ?? {}) as Record<string, string>;
  }
  return {
    kind: row.kind as RegistrationStage['kind'],
    stageName: String(row.name),
    revision: Number(row.revision),
    participants: (row.participants ?? []) as RegistrationStage['participants'],
    ...(!!row.jungle && { jungle: row.jungle as RegistrationStage['jungle'] }),
    club,
  };
}
