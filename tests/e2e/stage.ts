import { test as base, expect, type Page, type BrowserContext, type APIRequestContext } from '@playwright/test';
import { withLocalServer } from '../../scripts/ko-e2e-server';
import { createSmokeStage, removeSmokeCompetition } from '../../scripts/smoke-stage.mjs';

// A Playwright worker is a separate process. Its pages, API headers and extra
// browser contexts all use the same loopback origin for the worker's lifetime.
export let origin: string;
export const test = base.extend<{}, { localServer: string }>({
  localServer: [async ({}, use) => {
    await withLocalServer(async (url: string) => {
      origin = url;
      await use(url);
    });
  }, { scope: 'worker' }],
  baseURL: async ({ localServer }, use) => use(localServer),
});

// Let Next initialize the page, then ignore dev-server reloads while another tab compiles.
export function disableHotReload(target: Page | BrowserContext) {
  return target.routeWebSocket(/\/_next\/hmr/, socket => {
    let ready = false;
    socket.connectToServer().onMessage(message => {
      if (!ready || typeof message !== 'string') socket.send(message);
      if (typeof message === 'string' && JSON.parse(message).type === 'sync') ready = true;
    });
  });
}

const teardown = new WeakMap<APIRequestContext, () => Promise<void>>();

export async function addStage(request: APIRequestContext, origin: string, stage: { name: string; [key: string]: unknown }): Promise<string> {
  const call = async (url: string, method = 'GET', data?: object) => {
    const response = await request.fetch(url, { method, headers: { origin }, data });
    return { status: response.status(), headers: new Headers(response.headers()), body: await response.json() };
  };
  const { id, competitionId } = await createSmokeStage(call, stage);
  teardown.set(request, () => removeSmokeCompetition(call, competitionId, stage.name, id));
  return id;
}

export async function removeLocalStage({ page }: { page: Page }) {
  const remove = teardown.get(page.request);
  if (!remove) return;
  const session = await (await page.request.get('/api/session')).json();
  expect(session.storage).toBe('local');
  // A permissions test can finish with a staff session.
  if (!session.director) await loginLocalDirector({ page });
  await remove();
  teardown.delete(page.request);
}

export async function loginLocalDirector({ page }: { page: Page }) {
  await page.route('https://**/*', (route) =>
    route.request().resourceType() === 'stylesheet'
      ? route.fulfill({ contentType: 'text/css', body: '' })
      : route.abort(),
  );
  const response = await page.request.get('/api/session');
  expect((await response.json()).storage).toBe('local');
  const login = await page.request.post('/api/session', {
    headers: { origin },
    data: { password: 'local-e2e-director-2026' },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
  // WebKit won't send next start's Secure cookie over the worker's HTTP loopback URL.
  if (test.info().project.use.browserName === 'webkit') {
    const context = page.context();
    const session = (await context.cookies()).find(cookie => cookie.name === 'bridge_admin')!;
    await context.addCookies([{ ...session, secure: false }]);
  }
}
