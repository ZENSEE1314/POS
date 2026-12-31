import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret', PLATFORM_ADMIN_KEY: 'test-platform-key-123456' } as NodeJS.ProcessEnv;
let server: Server; let base: string; let db: Db;
async function call(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}
before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

// Zen: no company code, just ID + PIN.
test('login with only username + PIN resolves the company', async () => {
  const made = await call('/platform/test-tenant', {}, { 'x-admin-key': 'test-platform-key-123456' });
  const owner = made.json.accounts.find((a: any) => a.username === 'test.owner');
  const noCompany = await call('/api/login', { username: 'test.owner', pin: owner.pin });
  assert.equal(noCompany.status, 200);
  assert.equal(noCompany.json.actor.role, 'owner');
  // case-insensitive ID, blank company string also fine
  assert.equal((await call('/api/login', { company: '', username: 'TEST.OWNER', pin: owner.pin })).status, 200);
  // backward compat: company code still accepted
  assert.equal((await call('/api/login', { company: 'test', username: 'test.owner', pin: owner.pin })).status, 200);
  // wrong PIN / unknown ID still generic 401
  assert.equal((await call('/api/login', { username: 'test.owner', pin: '000000' })).status, 401);
  assert.equal((await call('/api/login', { username: 'nobody.here', pin: owner.pin })).status, 401);
});

test('login form has no company code field', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const loginForm = app.slice(app.indexOf('function renderLogin'), app.indexOf('const openSignup'));
  assert.doesNotMatch(loginForm, /name="company"/);
  assert.match(loginForm, /name="username"/);
});
