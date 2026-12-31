import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret', PLATFORM_ADMIN_KEY: 'test-platform-key-123456' } as NodeJS.ProcessEnv;
let server: Server; let base: string; let db: Db;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}
const admin = { 'x-admin-key': 'test-platform-key-123456' };

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db); // a real-looking tenant already exists: test tenant must not disturb it
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

test('test tenant needs the platform key', async () => {
  assert.equal((await call('POST', '/platform/test-tenant', {})).status, 403);
});

test('creates unlisted test tenant with every role, reset rotates PINs', async () => {
  const first = await call('POST', '/platform/test-tenant', {}, admin);
  assert.equal(first.status, 200);
  assert.equal(first.json.company, 'test');
  assert.deepEqual(first.json.accounts.map((a: any) => a.role), ['owner', 'finance', 'manager', 'cashier', 'waiter', 'host']);
  for (const a of first.json.accounts) assert.match(a.pin, /^\d{6}$/);
  const tenant = await db.one("SELECT listed, active FROM tenants WHERE code = 'test'");
  assert.equal(tenant.listed, false); assert.equal(tenant.active, true);

  const mgr = first.json.accounts.find((a: any) => a.role === 'manager');
  const login = await call('POST', '/api/login', { company: 'test', username: mgr.username, pin: mgr.pin });
  assert.equal(login.status, 200);
  const tables = await call('GET', '/api/tables', undefined, { Authorization: `Bearer ${login.json.token}` });
  assert.ok(tables.json.every((t: any) => String(t.name).startsWith('TEST-')));

  const second = await call('POST', '/platform/test-tenant', {}, admin);
  const mgr2 = second.json.accounts.find((a: any) => a.role === 'manager');
  assert.notEqual(mgr2.pin, mgr.pin);
  assert.equal((await call('POST', '/api/login', { company: 'test', username: mgr.username, pin: mgr.pin })).status, 401);
  // seeded tenant untouched
  assert.equal((await call('POST', '/api/login', { company: 'doloruu', username: 'flag.manager', pin: '4444' })).status, 200);
});
