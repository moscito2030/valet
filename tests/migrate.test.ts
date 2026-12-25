import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { discussionTableSql } from '../lib/storage/discussions';
import { normalizedSchemaStatements } from '../lib/storage/schema';

// Run the CLI in an empty directory so @next/env cannot load project credentials.
// Replace the driver before importing the entry point, including on non-Preview runs.
function migrate(env: Record<string, string | undefined>) {
  const cwd = mkdtempSync(join(tmpdir(), 'valet-migrate-'));
  try {
    const runner = `
      function neon() {
        console.log('client created');
        const query = text => console.log(String(text));
        return Object.assign(query, { query });
      }
      require.cache[process.argv[1]] = { loaded: true, exports: { neon } };
      require(process.argv[2]);
    `;
    return spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(require.resolve('tsx')).href,
        '-e',
        runner,
        require.resolve('@neondatabase/serverless'),
        require.resolve('../scripts/migrate'),
      ],
      {
        cwd,
        env: {
          NODE_ENV: 'test',
          STORAGE_MODE: 'local',
          VALET_LOCAL_DATA_DIR: cwd,
          TMPDIR: cwd,
          ...env,
        },
        encoding: 'utf8',
      },
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('Preview skips migrations before checking DATABASE_URL or creating a client', () => {
  for (const url of [undefined, 'invalid']) {
    const result = migrate({ VERCEL_ENV: 'preview', DATABASE_URL: url });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'Skipping database migrations on Vercel Preview.');
    assert.equal(result.stderr, '');
  }
});

for (const environment of ['production', undefined]) {
  test(`migrations run with VERCEL_ENV ${environment ?? 'unset'}`, () => {
    const result = migrate({ DATABASE_URL: 'invalid', VERCEL_ENV: environment });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^client created\nCREATE TABLE IF NOT EXISTS bridge_login_limits /);
    assert.ok(result.stdout.includes([discussionTableSql, ...normalizedSchemaStatements].join('\n')));
    assert.match(result.stdout, /Migration complete/);
  });
}
