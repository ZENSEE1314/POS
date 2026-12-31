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

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('admin uploads promo package ads and button images for the home', async () => {
  let r = await call('PUT', '/api/guest-theme/images/promo1', { dataUrl: PNG_1PX }, manager);
  assert.equal(r.status, 200);
  assert.equal(r.json.promos.length, 1);
  r = await call('PUT', '/api/guest-theme/images/tile-songs', { dataUrl: PNG_1PX }, manager);
  assert.equal(r.status, 200);
  assert.ok(r.json.tileImages.songs);
  const v = (await call('GET', '/api/guest/venue/doloruu')).json;
  assert.equal(v.theme.promos.length, 1);
  assert.ok(v.theme.tileImages.songs.includes('/tile-songs'));
  const img = await fetch(base + v.theme.promos[0]);
  assert.equal(img.status, 200);
  assert.equal((await call('PUT', '/api/guest-theme/images/promo9', { dataUrl: PNG_1PX }, manager)).status, 404);
  assert.equal((await call('PUT', '/api/guest-theme/images/tile-nope', { dataUrl: PNG_1PX }, manager)).status, 404);
  r = await call('DELETE', '/api/guest-theme/images/promo1', undefined, manager);
  assert.equal(r.json.promos.length, 0);
});

test('venue lists KTV rooms and tables for scan-to-bind, without QR tokens', async () => {
  const tables = (await call('GET', '/api/tables?all=1', undefined, manager)).json;
  assert.ok(tables.length > 0);
  // Admin can turn a table into a KTV room (kind is editable, not create-only).
  const t0 = tables[0];
  assert.equal((await call('PATCH', `/api/tables/${t0.id}`, { kind: 'room' }, manager)).status, 200);
  assert.equal((await call('PATCH', `/api/tables/${t0.id}`, { kind: 'palace' }, manager)).status, 422);
  const v = (await call('GET', '/api/guest/venue/doloruu')).json;
  assert.ok(Array.isArray(v.spots) && v.spots.length > 0);
  assert.equal(v.spots[0].kind, 'room'); // rooms first
  for (const s of v.spots) {
    assert.ok(s.name && s.storeCode && typeof s.occupied === 'boolean');
    assert.equal(s.qr_token, undefined);
    assert.equal(s.qrToken, undefined);
  }
});
