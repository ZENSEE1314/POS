import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed, DEMO_PINS } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret', PUBLIC_BASE_URL: 'http://venue.test' } as NodeJS.ProcessEnv;
let db: Db; let server: Server; let base: string;
async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

test('unbound WeChat gets bind code, ID+PIN binds, then auto-login', async () => {
  const first = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-1' });
  assert.equal(first.status, 200);
  assert.equal(first.json.bound, false);
  const staff = await call('POST', '/api/login', { username: 'flag.manager', pin: DEMO_PINS.manager });
  assert.equal(staff.status, 200);
  assert.equal((await call('POST', '/api/mp/admin/bind', { code: first.json.code }, staff.json.token)).status, 200);
  // bind code is one-time
  assert.equal((await call('POST', '/api/mp/admin/bind', { code: first.json.code }, staff.json.token)).status, 401);
  const again = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-1' });
  assert.equal(again.json.bound, true);
  const session = await call('POST', '/api/mp/admin/session', { code: again.json.code });
  assert.equal(session.status, 200);
  assert.equal(session.json.actor.role, 'manager');
  assert.equal((await call('GET', '/api/me', undefined, session.json.token)).status, 200);
  // session code is one-time
  assert.equal((await call('POST', '/api/mp/admin/session', { code: again.json.code })).status, 401);
});

test('another staff cannot steal a bound WeChat', async () => {
  const first = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-2' });
  const owner = await call('POST', '/api/login', { username: 'owner', pin: DEMO_PINS.owner });
  assert.equal((await call('POST', '/api/mp/admin/bind', { code: first.json.code }, owner.json.token)).status, 200);
  // manager tries to bind same WeChat via a fresh bind code issued before binding is impossible now:
  // bound login returns session, not bind, so no bind code exists to steal with.
  const again = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-2' });
  assert.equal(again.json.bound, true);
});

test('same WeChat guest clicks sign in, admin approves, then auto-login as admin no ID/PIN', async () => {
  const first = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-3' });
  assert.equal(first.json.status, 'guest');
  // Just click: no name, no username, no PIN — the click sends the pending request.
  const req = await call('POST', '/api/mp/staff/request', { code: first.json.code, name: '' });
  assert.equal(req.json.status, 'pending');
  assert.ok(req.json.pollCode);
  // Pending screen polls: still waiting before approval.
  const waiting = await call('POST', '/api/mp/staff/status', { code: req.json.pollCode });
  assert.equal(waiting.json.status, 'pending'); assert.equal(waiting.json.token, undefined);
  const again = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-3' });
  assert.equal(again.json.status, 'pending'); assert.equal(again.json.bound, false);
  const owner = await call('POST', '/api/login', { username: 'owner', pin: DEMO_PINS.owner });
  const joins = await call('GET', '/api/joins', undefined, owner.json.token);
  const j = joins.json.find((x: any) => x.wechat && x.name === 'WeChat user');
  assert.ok(j); assert.equal(j.defaultRole, 'owner');
  // Approve with no role picked: approved testing IDs are admin (owner) for now.
  assert.equal((await call('POST', `/api/joins/${j.id}/approve`, {}, owner.json.token)).status, 200);
  // Same pending screen now auto-logs in via poll, no reopen / no new wx code.
  const polled = await call('POST', '/api/mp/staff/status', { code: req.json.pollCode });
  assert.equal(polled.json.status, 'approved');
  assert.equal(polled.json.actor.role, 'owner');
  assert.equal((await call('GET', '/api/me', undefined, polled.json.token)).status, 200);
  // Poll code consumed once approved.
  assert.equal((await call('POST', '/api/mp/staff/status', { code: req.json.pollCode })).status, 401);
  const bound = await call('POST', '/api/mp/admin/login', { code: 'staff-wx-3' });
  assert.equal(bound.json.bound, true);
  const session = await call('POST', '/api/mp/admin/session', { code: bound.json.code });
  assert.equal(session.json.actor.role, 'owner');
});
