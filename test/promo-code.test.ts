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
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.11.0.${++ip}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
before(async () => {
  db = await openDb(':memory:'); await seed(db);
  server = createApp(db, { PAY_MODE: 'mock', SIGNUP_OPEN: '1', API_PER_MINUTE: '1000000' } as NodeJS.ProcessEnv);
  await new Promise<void>((r) => server.listen(0, r)); base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close?.(); });

test('promo code at user sign-up credits influencer/admin, admin can edit it', async () => {
  const owner = await call('POST', '/api/login', { username: 'owner', pin: DEMO_PINS.owner });
  assert.equal(owner.status, 200, owner.text);
  const roster = (await call('GET', '/api/staff', undefined, owner.json.token)).json as any[];
  const me = roster.find((s) => s.username === 'owner');
  // Admin edits the promo code in the users panel (influencer-style code).
  assert.equal((await call('PATCH', `/api/staff/${me.id}`, { referralCode: 'KOL888' }, owner.json.token)).status, 200);

  // WeChat sign-up without a referral link, promo typed in: under that user.
  const wx = await call('POST', '/api/guest/mp/login', { code: 'promo-wx-1', promoCode: 'kol888' });
  assert.equal(wx.status, 200, wx.text);
  assert.equal(wx.json.referralApplied, true);
  const loyalty = (await call('GET', '/api/guest/loyalty/doloruu', undefined, wx.json.token)).json;
  assert.equal(loyalty.referral.referredBy, true);

  // Phone+password register with the promo code also credits them.
  const reg = await call('POST', '/api/guest/register', { phone: '13900001111', password: 'secret123', name: 'Promo Guest', promoCode: 'KOL888', company: 'doloruu' });
  assert.equal(reg.status, 200, reg.text);
  assert.equal(reg.json.referralApplied, true);

  // Blank = direct, unknown code is refused so the typo is noticed.
  const direct = await call('POST', '/api/guest/mp/login', { code: 'promo-wx-2', promoCode: '' });
  assert.deepEqual([direct.status, direct.json.referralApplied], [200, false]);
  assert.equal((await call('POST', '/api/guest/mp/login', { code: 'promo-wx-3', promoCode: 'NOPE999' })).status, 422);
  assert.equal((await call('POST', '/api/guest/register', { phone: '13900002222', password: 'secret123', promoCode: 'NOPE999', company: 'doloruu' })).status, 422);

  // Admin sees how many users signed up under the code.
  const after2 = (await call('GET', '/api/staff', undefined, owner.json.token)).json as any[];
  const mine = after2.find((s) => s.id === me.id);
  assert.equal(mine.referralCode, 'KOL888');
  assert.equal(mine.referredUsers, 2);
});
