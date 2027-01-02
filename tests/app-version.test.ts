import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppVersion } from '../components/app-version';

function version(env: Record<string, string>) {
  const original = process.env;
  const config = require.resolve('../next.config');
  try {
    process.env = { NODE_ENV: 'test', ...env };
    delete require.cache[config];
    Object.assign(process.env, require(config).default.env);
    return renderToStaticMarkup(createElement(AppVersion));
  } finally {
    process.env = original;
    delete require.cache[config];
  }
}

test('the build links the seven-character label to the full commit', () => {
  const sha = 'abcdef0123456789abcdef0123456789abcdef01';
  const env = { VERCEL: '1', VERCEL_GIT_COMMIT_SHA: sha };
  const html = version({ ...env, VERCEL_GIT_COMMIT_MESSAGE: '更新頁尾' });
  assert.ok(html.includes(`href="https://github.com/moscito2030/valet/commit/${sha}"`));
  assert.ok(html.includes(`title="${sha} · 更新頁尾"`));
  assert.match(html, />Valet · abcdef0<\/a>/);
  assert.ok(version(env).includes(`title="${sha}"`));
});

test('Vercel without a valid commit shows an unlinked deployment fallback', () => {
  for (const sha of ['', 'abcdef0', 'z'.repeat(40)]) {
    assert.equal(version({ VERCEL: '1', VERCEL_GIT_COMMIT_SHA: sha }), '<span class="app-version">Valet · 版本資訊未提供</span>');
  }
});

test('local development without build information shows an unlinked local label', () => {
  assert.equal(version({}), '<span class="app-version">Valet · 本機開發版</span>');
});
