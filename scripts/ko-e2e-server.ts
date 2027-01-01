import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

const next = 'node_modules/next/dist/bin/next';
const env = { ...process.env, DATABASE_URL: '', STORAGE_MODE: 'demo', NEXT_DIST_DIR: '.next-visual' };

// Build once. Multiple next dev servers cannot hold the same dev/lock.
export default async function build() {
  if (process.env.VERCEL) throw new Error('Knockout E2E tests require a local environment.');
  await mkdir('.tmp', { recursive: true });
  execFileSync(process.execPath, ['scripts/prepare-dds.mjs'], { stdio: 'inherit' });
  execFileSync(process.execPath, [next, 'build'], { env, stdio: 'inherit', timeout: 120000 });
}

export async function withLocalServer(use: (origin: string) => Promise<void>) {
  const directory = await mkdtemp(path.resolve('.tmp', 'ko-e2e-'));
  const child = spawn(process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
    env: {
      ...env,
      STORAGE_MODE: 'local',
      VALET_LOCAL_DATA_DIR: directory,
      ADMIN_PASSWORD: 'local-e2e-admin-2026',
      DIRECTOR_PASSWORD: 'local-e2e-director-2026',
      SESSION_SECRET: randomBytes(32).toString('hex'),
    },
  });
  const exited = once(child, 'exit');
  try {
    // Only use the loopback port bound by this child, never a configured or pre-existing URL.
    for await (const line of createInterface({ input: child.stdout })) {
      const match = line.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        await use(match[1]);
        return;
      }
    }
    throw new Error('Local Next.js server exited before announcing its port.');
  } finally {
    child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}
