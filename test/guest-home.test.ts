import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret', PLATFORM_ADMIN_KEY: 'k', PUBLIC_BASE_URL: 'http://venue.test' } as NodeJS.ProcessEnv;
let db: Db;
let server: Server;
let base: string;
let manager = '';

async function call(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  manager = (await call('POST', '/api/login', { company: 'doloruu', username: 'flag.manager', pin: '4444' })).json.token;
});
after(async () => {
  server.close();
  await db.close();
});

test('home defaults to the 6 main shortcuts with the top-up popup on', async () => {
  const v = (await call('GET', '/api/guest/venue/doloruu')).json;
  assert.deepEqual(v.home.shortcuts, ['order', 'songs', 'topup', 'bottles', 'orders', 'coupons']);
  assert.equal(v.home.topupPopup, true);
  assert.deepEqual(v.home.topupOffers, []);
});

test('admin can pin different shortcuts and set top-up tiers', async () => {
  const r = await call('PATCH', '/api/guest-settings', {
    home: { shortcuts: ['order', 'buddy', 'bottles'], topupOffers: [{ amountFen: 300000, bonusFen: 30000 }] },
  }, manager);
  assert.equal(r.status, 200);
  const v = (await call('GET', '/api/guest/venue/doloruu')).json;
  assert.deepEqual(v.home.shortcuts, ['order', 'buddy', 'bottles']);
  assert.deepEqual(v.home.topupOffers, [{ amountFen: 300000, bonusFen: 30000 }]);
  assert.equal(v.home.topupPopup, true);
});

test('more than 6 shortcuts or an unknown one is refused', async () => {
  assert.equal((await call('PATCH', '/api/guest-settings',
    { home: { shortcuts: ['order', 'songs', 'topup', 'bottles', 'orders', 'coupons', 'member'] } }, manager)).status, 422);
  assert.equal((await call('PATCH', '/api/guest-settings',
    { home: { shortcuts: ['nope'] } }, manager)).status, 422);
  assert.equal((await call('PATCH', '/api/guest-settings',
    { home: { topupOffers: [{ amountFen: -1, bonusFen: 0 }] } }, manager)).status, 422);
});
