import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret' } as NodeJS.ProcessEnv;
let server: Server; let base: string; let db: Db;

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

// Zen: admin must open at zhaocaimao.work/admin (also from WeChat), not only /#admin after login.
test('/admin and /admin/ serve the POS shell (login, then Admin tab)', async () => {
  for (const path of ['/admin', '/admin/']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    const body = await res.text();
    assert.match(body, /app\.js/, 'POS shell, not guest page');
  }
});

test('app shell lands on Admin for /admin entry, with role fallback', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /ADMIN_ENTRY/);
  assert.match(app, /tabs\.some\(\(x\) => x\.id === 'admin'\)/);
});

test('mini program paths allow the admin entry', () => {
  const paths = createRequire(import.meta.url)('../miniprogram/utils/paths.js');
  assert.equal(paths.adminPath(), '/admin');
  assert.equal(paths.isAppPath('/admin'), true);
  assert.equal(paths.isAppPath('/admin/'), true);
  assert.equal(paths.isAppPath('/platform/test-tenant'), false);
});

// Zen: 商家后台 + guest 点单/桌台 "cannot open" inside WeChat. The mini program web-view
// embeds /admin and /g cross-origin, so those pages must not carry frame-blocking headers.
test('web-view pages (/admin, /g) allow WeChat framing; other pages stay DENY', async () => {
  for (const path of ['/admin', '/g', '/g/test', '/g/test/menu']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('x-frame-options'), null, `${path} must not send X-Frame-Options`);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'self' https:\/\/servicewechat\.com/, path);
    assert.doesNotMatch(csp, /frame-ancestors 'none'/, path);
    await res.text();
  }
  const root = await fetch(base + '/');
  assert.equal(root.headers.get('x-frame-options'), 'DENY');
  assert.match(root.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  await root.text();
});
