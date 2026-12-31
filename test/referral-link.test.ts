import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed, DEMO_PINS } from '../src/seed.ts';

let db: Db; let server: Server; let base: string; let ip = 0;
const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.8.0.${++ip}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
before(async () => {
  db = await openDb(':memory:'); await seed(db);
  server = createApp(db, { PAY_MODE: 'mock', SIGNUP_OPEN: '1', API_PER_MINUTE: '1000000' } as NodeJS.ProcessEnv);
  await new Promise<void>((r) => server.listen(0, r)); base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close?.(); });

test('referral link: resolve, guest WeChat signup claims, staff WeChat join under referrer waits approval', async () => {
  const owner = await call('POST', '/api/login', { username: 'owner', pin: DEMO_PINS.owner });
  assert.equal(owner.status, 200, owner.text);
  const roster = (await call('GET', '/api/staff', undefined, owner.json.token)).json as any[];
  const me = roster.find((s) => s.username === 'owner');
  const staffCode = me.referralCode;
  // link resolves to the staff user + their company
  const resolved = await call('GET', `/api/referral/${staffCode}`);
  assert.deepEqual([resolved.status, resolved.json?.kind, resolved.json?.company], [200, 'staff', 'doloruu'], resolved.text);
  assert.equal((await call('GET', '/api/referral/NOPE1234')).status, 404);
  const landing = await fetch(`${base}/r/${staffCode}`);
  assert.equal(landing.status, 200);
  const landingHtml = await landing.text();
  // Shell assets must be absolute: relative src would resolve to /r/app.js (404, blank page).
  assert.match(landingHtml, /src="\/app\.js"/);
  assert.doesNotMatch(landingHtml, /src="app\.js"/);
  assert.match(landingHtml, /href="\/app\.css"/);
  assert.equal((await fetch(`${base}/app.js`)).status, 200);

  // guest invite code resolves as guest; WeChat signup with it auto-claims
  const friend = (await call('POST', '/api/guest/mp/login', { code: 'ref-friend' })).json;
  const loyalty = (await call('GET', '/api/guest/loyalty/doloruu', undefined, friend.token)).json;
  const guestCode = loyalty.referral.code;
  const gResolved = await call('GET', `/api/referral/${guestCode}?company=doloruu`);
  assert.deepEqual([gResolved.json.kind, gResolved.json.company], ['guest', 'doloruu']);
  const newbie = await call('POST', '/api/guest/mp/login', { code: 'ref-newbie', referral: { company: 'doloruu', code: guestCode } });
  assert.equal(newbie.status, 200, newbie.text);
  assert.equal(newbie.json.referralApplied, true);
  const afterLoyalty = (await call('GET', '/api/guest/loyalty/doloruu', undefined, newbie.json.token)).json;
  assert.equal(afterLoyalty.referral.referredBy, true);

  // staff WeChat signup under the referral: pending, routed to referrer company, admin approves, then auto-login
  const join = await call('POST', '/api/mp/join', { code: 'ref-staff-wx', name: 'Ref Staff', username: 'ref.staff', pin: '1357', referralCode: staffCode });
  assert.deepEqual([join.status, join.json.pending], [200, true], join.text);
  const dup = await call('POST', '/api/mp/join', { code: 'ref-staff-wx', name: 'Ref Staff', username: 'ref.staff2', pin: '1357', referralCode: staffCode });
  assert.equal(dup.status, 409);
  const joins = (await call('GET', '/api/joins', undefined, owner.json.token)).json as any[];
  const pending = joins.find((j) => j.username === 'ref.staff');
  assert.ok(pending, 'join visible to referrer admin');
  assert.deepEqual([pending.referralCode, pending.wechat], [staffCode, true]);
  assert.equal((await call('POST', `/api/joins/${pending.id}/approve`, { role: 'waiter' }, owner.json.token)).status, 200);
  const bound = await call('POST', '/api/mp/admin/login', { code: 'ref-staff-wx' });
  assert.equal(bound.json.bound, true);
  const session = await call('POST', '/api/mp/admin/session', { code: bound.json.code });
  assert.equal(session.json.actor.username ?? 'ref.staff', 'ref.staff');
});
