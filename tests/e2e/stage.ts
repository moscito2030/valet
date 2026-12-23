import type { APIRequestContext } from '@playwright/test';
import { createSmokeStage } from '../../scripts/smoke-stage.mjs';

export async function addStage(request: APIRequestContext, origin: string, stage: object): Promise<string> {
  const { id } = await createSmokeStage(async (url: string, method = 'GET', data?: object) => {
    const response = await request.fetch(url, { method, headers: { origin }, data });
    return { status: response.status(), headers: new Headers(response.headers()), body: await response.json() };
  }, stage);
  return id;
}
