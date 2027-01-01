// Node 24. Only this script's explicit --write mode may update PostgreSQL.
// --file and --out operate on the private valet-rows-1 format, without a driver.
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

function check(ok) {
  if (!ok) throw new Error('invalid');
}
const has = (obj, key) => Object.hasOwn(obj, key);
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
const averageField = 'bridge_results.document.status.average';
class LegacyAverageError extends Error {}

function rejectAverage(count) {
  check(Number.isSafeInteger(count) && count >= 0);
  if (count) throw new LegacyAverageError(averageField + '\t' + count);
}

// Preserve numeric lexemes, including bigint versions, even in unrelated rows.
function parse(text) {
  return JSON.parse(text, (_, v, ctx) => (typeof v === 'number' ? JSON.rawJSON(ctx.source) : v));
}

// Convert approved tables only. Keep the reviewed scores and their timestamps
// so a correction can never be mistaken for the approved result.
function upgradeReviews(assignments) {
  const changes = [];
  for (const row of assignments) {
    if (!row.accepted || !row.confirmation?.reviewVersion) continue;
    const version = parse(row.confirmation.reviewVersion);
    if (version.length !== 3) continue;
    const [id, roles, scores] = version;
    const { ns, ew } = row.document;
    check(id === row.assignment_id && Array.isArray(scores) && ns && ew &&
      ((roles.inputPair === ns && roles.confirmPair === ew) || (roles.inputPair === ew && roles.confirmPair === ns)));
    row.confirmation.reviewVersion = JSON.stringify([id, ns, ew, scores]);
    changes.push(row);
  }
  return changes;
}

function upgrade(rows, people, id, legacyPublic) {
  check(validId(id) && rows.length);
  const counts = {
    [averageField]: 0,
    bridge_stages: 0,
    'bridge_stages.settings.prefix': 0,
    'bridge_stages.settings.revision': 0,
    'bridge_stages.settings.updatedAt': 0,
    'bridge_stages.updated_at': 0,
    'bridge_stages.settings.club.tokens': 0,
    'bridge_stages.settings.club.confirmations': 0,
    'bridge_stages.settings.club.inputOverrides': 0,
    'bridge_stages.settings.club.inputRule': 0,
    'bridge_assignments.confirmation.reviewVersion': 0,
    'bridge_stages.settings.rankingMode': 0,
  };
  const changes = [];
  for (const row of rows) {
    const s = row.settings;
    check(row.competition_id === id && s.parentEventId === id && s.stageName && !has(s, 'publishBoards'));
    const before = JSON.stringify(s);
    if (has(s, 'updatedAt')) {
      // dbc2e41 rebuilt unversioned public snapshots using settings.updatedAt.
      // A new publication advances updated_at and replaces that snapshot with
      // a versioned one atomically, even when settings remain untouched.
      const stored = Date.parse(row.updated_at);
      const embedded = Date.parse(s.updatedAt);
      check(typeof s.updatedAt === 'string' && Number.isFinite(embedded) && Number.isFinite(stored));
      if (embedded > stored || (embedded < stored && legacyPublic.has(row.id))) {
        row.updated_at = s.updatedAt;
        counts['bridge_stages.updated_at']++;
      }
    }
    for (const key of ['prefix', 'revision', 'updatedAt']) {
      if (!has(s, key)) continue;
      delete s[key];
      counts['bridge_stages.settings.' + key]++;
    }
    // Tokens and confirmations live in child tables. Input rules are obsolete.
    for (const key of ['tokens', 'confirmations', 'inputOverrides', 'inputRule']) {
      if (!s.club || !has(s.club, key)) continue;
      delete s.club[key];
      counts['bridge_stages.settings.club.' + key]++;
    }
    if (s.kind === 'pairs' && s.rankingMode == null) {
      const entries = people.filter((p) => p.event_id === row.id);
      const grouped = entries.filter((p) => p.group === 'NS' || p.group === 'EW');
      check(entries.every((p) => p.group == null || ['NS', 'EW'].includes(p.group)));
      check(!grouped.length || grouped.length === entries.length);
      s.rankingMode = grouped.length ? 'double' : 'single';
      counts['bridge_stages.settings.rankingMode']++;
    }
    if (before !== JSON.stringify(s)) changes.push(row);
  }
  counts.bridge_stages = changes.length;
  return { counts, changes };
}

export async function upgradeDatabase(client, id, write = false, { checkAllResults = false } = {}) {
  check(validId(id) && typeof write === 'boolean' && typeof checkAllResults === 'boolean');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ ' + (write ? 'READ WRITE' : 'READ ONLY'));
  try {
    const query = async (text) => (await client.query(text, [id])).rows;
    const root = await query(
      `SELECT c.id FROM public.bridge_competitions c
      JOIN public.bridge_storage_switch sw ON sw.id=1 AND sw.mode='normalized' AND sw.per_table_at IS NOT NULL
      WHERE c.id=$1` + (write ? ' FOR UPDATE OF c' : ''),
    );
    check(root.length === 1);
    const stages = await query(
      `SELECT s.id,s.competition_id,s.settings::text AS settings,s.updated_at::text AS updated_at,
        EXISTS (SELECT 1 FROM public.bridge_projection_cache p
          WHERE p.event_id=s.id AND p.audience='public' AND p.data_version=s.public_version
            AND p.projection->>'publicVersion' IS NULL) AS legacy_public
      FROM public.bridge_stages s WHERE s.competition_id=$1 ORDER BY s.id` + (write ? ' FOR UPDATE OF s' : ''),
    );
    // The old XLSX importer creates a separate competition. Only this
    // count can be expanded beyond the target, never the conversion.
    const { rows: [results] } = await client.query(
      `SELECT count(*)::int AS n FROM public.bridge_results
       WHERE document->>'status' = 'average'
         AND ($2::boolean OR event_id IN (SELECT id FROM public.bridge_stages WHERE competition_id=$1))`,
      [id, checkAllResults],
    );
    rejectAverage(results.n);
    const people =
      await query(`SELECT p.event_id,p.document->>'group' AS "group" FROM public.bridge_participants p
      JOIN public.bridge_stages s ON s.id=p.event_id WHERE s.competition_id=$1`);
    const boards = async () =>
      JSON.stringify(
        await query(`SELECT b.event_id,b.board_number,b.ordinal,b.document_json
      FROM public.bridge_boards b JOIN public.bridge_stages s ON s.id=b.event_id
      WHERE s.competition_id=$1 ORDER BY b.event_id,b.ordinal,b.board_number`),
      );
    const original = await boards();
    const { counts, changes } = upgrade(
      stages.map((r) => ({ ...r, settings: parse(r.settings) })),
      people,
      id,
      new Set(stages.filter((s) => s.legacy_public).map((s) => s.id)),
    );
    const reviews = upgradeReviews(await query(
      `SELECT a.event_id,a.assignment_id,a.document,a.accepted,a.confirmation
       FROM public.bridge_assignments a JOIN public.bridge_stages s ON s.id=a.event_id
       WHERE s.competition_id=$1 AND a.accepted AND a.confirmation IS NOT NULL` + (write ? ' FOR UPDATE OF a' : ''),
    ));
    counts['bridge_assignments.confirmation.reviewVersion'] = reviews.length;
    if (write) {
      for (const row of reviews) {
        const updated = await client.query(
          `UPDATE public.bridge_assignments SET confirmation=jsonb_set(confirmation,'{reviewVersion}',to_jsonb($3::text))
           WHERE event_id=$1 AND assignment_id=$2 RETURNING assignment_id`,
          [row.event_id, row.assignment_id, row.confirmation.reviewVersion],
        );
        check(updated.rows.length === 1);
      }
      for (const row of changes) {
        const updated = await client.query(
          `UPDATE public.bridge_stages
          SET settings=$3::jsonb, updated_at=$4::timestamptz
          WHERE competition_id=$1 AND id=$2 RETURNING id`,
          [id, row.id, JSON.stringify(row.settings), row.updated_at],
        );
        check(updated.rows.length === 1);
      }
      check((await boards()) === original);
    }
    await client.query(write ? 'COMMIT' : 'ROLLBACK');
    return counts;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export function upgradeExport(source, id) {
  const doc = parse(source);
  check(doc.format === 'valet-rows-1' && doc.competitionId === id);
  const t = doc.tables;
  check(t.bridge_storage_switch.some((s) => s.mode === 'normalized' && s.per_table_at));
  check(t.bridge_competitions.some((c) => c.id === id));
  const stages = t.bridge_stages.filter((s) => s.competition_id === id);
  const stageIds = new Set(stages.map((s) => s.id));
  check(Array.isArray(t.bridge_results));
  rejectAverage(t.bridge_results.filter((r) => stageIds.has(r.event_id) && r.document.status === 'average').length);
  const boards = JSON.stringify(t.bridge_boards);
  check(Array.isArray(t.bridge_boards));
  // Compare the original bigint tokens without rounding them through Number.
  const legacyVersions = new Map(
    (t.bridge_projection_cache ?? [])
      .filter((p) => p.audience === 'public' && p.projection.publicVersion == null)
      .map((p) => [p.event_id, JSON.stringify(p.data_version)]),
  );
  const legacyPublic = stages.filter(
    (s) => s.public_version != null && JSON.stringify(s.public_version) === legacyVersions.get(s.id),
  );
  const { counts } = upgrade(
    stages,
    t.bridge_participants.map((p) => ({ event_id: p.event_id, group: p.document.group })),
    id,
    new Set(legacyPublic.map((s) => s.id)),
  );
  const reviews = upgradeReviews((t.bridge_assignments ?? []).filter((a) => stageIds.has(a.event_id)));
  counts['bridge_assignments.confirmation.reviewVersion'] = reviews.length;
  const output = counts.bridge_stages || reviews.length ? JSON.stringify(doc) + '\n' : source;
  check(JSON.stringify(parse(output).tables.bridge_boards) === boards);
  return { counts, output };
}

async function privateFile(path, data) {
  const base = join(homedir(), 'valet-backups');
  check(resolve(path) === path && path.startsWith(base + '/'));
  let dir = dirname(path);
  check((await fs.realpath(dir)) === dir);
  for (;;) {
    const stat = await fs.lstat(dir);
    check(stat.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o700);
    if (dir === base) break;
    dir = dirname(dir);
  }
  const { O_CREAT, O_EXCL, O_WRONLY, O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
  const handle = await fs.open(
    path,
    O_NOFOLLOW | O_NONBLOCK | (data === undefined ? O_RDONLY : O_CREAT | O_EXCL | O_WRONLY),
    0o600,
  );
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && (stat.mode & 0o7777) === 0o600);
    if (data === undefined) return await handle.readFile('utf8');
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function run(argv) {
  const opt = new Map();
  while (argv.length) {
    const k = argv.shift();
    const flag = ['--dry-run', '--write', '--check-all-results'].includes(k);
    check((flag || ['--id', '--file', '--out'].includes(k)) && !opt.has(k));
    const v = flag ? true : argv.shift();
    check(v && (v === true || !v.startsWith('--')));
    opt.set(k, v);
  }
  const id = opt.get('--id'),
    checkAllResults = opt.has('--check-all-results'),
    write = opt.has('--write');
  check(validId(id) && !(opt.has('--dry-run') && (write || opt.has('--out'))));
  if (opt.has('--file')) {
    check(!write && !checkAllResults);
    const { counts, output } = upgradeExport(await privateFile(opt.get('--file')), id);
    if (opt.has('--out')) await privateFile(opt.get('--out'), output);
    return counts;
  }
  check(!opt.has('--out'));
  const uri = process.env.VALET_DATABASE_URL;
  check(uri && /^postgres(?:ql)?:\/\//.test(uri));
  const require = createRequire(import.meta.url);
  const { Client, neonConfig } = require('@neondatabase/serverless');
  neonConfig.webSocketConstructor = require('ws');
  const client = new Client({ connectionString: uri, connectionTimeoutMillis: 20000 });
  client.on('error', () => {
    process.exitCode = 2;
  });
  try {
    await client.connect();
    return await upgradeDatabase(client, id, write, { checkAllResults });
  } finally {
    await client.end();
  }
}

async function main() {
  process.umask(0o077);
  const emit = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write = () => true;
  process.on('uncaughtException', () => process.exit(2));
  process.on('unhandledRejection', () => process.exit(2));
  try {
    const counts = await run(process.argv.slice(2));
    if (!process.exitCode)
      emit(
        Object.entries(counts)
          .map(([k, n]) => k + '\t' + n)
          .join('\n') + '\n',
      );
  } catch (error) {
    if (error instanceof LegacyAverageError) emit(error.message + '\n');
    process.exitCode = 2;
  }
}

if (import.meta.main ?? (process.argv[1] === fileURLToPath(import.meta.url))) void main();
