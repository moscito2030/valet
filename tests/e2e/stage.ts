import { expect, type Page, type APIRequestContext } from '@playwright/test';
import { createSmokeStage, removeSmokeCompetition } from '../../scripts/smoke-stage.mjs';

// Projects share the isolated local server and its 50-competition limit.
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
  const origin = 'http://127.0.0.1:3117';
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
}
