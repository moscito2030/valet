import { test, expect } from '@playwright/test';

for (const director of [false, true]) {
  test(`competition list and permissions appear together; director=${director}`, async ({
    page,
  }) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/session', async (route) => {
      await pending;
      await route.fulfill({ json: { admin: director, director } });
    });
    const fixture = {
      id: 'public',
      name: '公開測試賽',
      venue: '',
      date: '2026-10-25',
      archived: false,
      stages: [],
    };
    const competitions = [
      fixture,
      { ...fixture, id: 'archived', name: '封存測試賽', archived: true },
    ];
    await page.route('**/api/competitions', (route) => route.fulfill({ json: { competitions } }));
    const catalog = page.waitForResponse('**/api/competitions');
    const loading = page.getByText('載入賽事中…', { exact: true });
    const create = page.getByRole('button', { name: '建立賽事', exact: true });
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await (await catalog).finished();
      await expect(loading).toBeVisible();
      await expect(page.getByRole('heading', { name: /測試賽$/ })).toHaveCount(0);
      await expect(create).toHaveCount(0);
    } finally {
      release();
    }
    await expect(loading).toHaveCount(0);
    await expect(page.getByRole('heading', { name: fixture.name, exact: true })).toBeVisible();
    const archived = page.getByRole('heading', { name: '封存測試賽', exact: true });
    if (director) {
      await expect(archived).toBeVisible();
      await expect(create).toBeVisible();
    } else {
      await expect(archived).toHaveCount(0);
      await expect(create).toHaveCount(0);
    }
  });
}
