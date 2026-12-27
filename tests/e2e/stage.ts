import { expect, type Page, type APIRequestContext } from '@playwright/test';
import { createSmokeStage } from '../../scripts/smoke-stage.mjs';

export async function addStage(request: APIRequestContext, origin: string, stage: object): Promise<string> {
  const { id } = await createSmokeStage(async (url: string, method = 'GET', data?: object) => {
    const response = await request.fetch(url, { method, headers: { origin }, data });
    return { status: response.status(), headers: new Headers(response.headers()), body: await response.json() };
  }, stage);
  return id;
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
