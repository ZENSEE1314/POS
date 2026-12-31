import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed } from '../src/seed.ts';

let db: Db; let server: Server; let base: string; let ip = 0;
const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.9.0.${++ip}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text };
};
before(async () => {
  db = await openDb(':memory:'); await seed(db);
  server = createApp(db, { PAY_MODE: 'mock', PLATFORM_ADMIN_KEY: 'adm', SIGNUP_OPEN: '1', API_PER_MINUTE: '1000000' } as NodeJS.ProcessEnv);
  await new Promise<void>((r) => server.listen(0, r)); base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close?.(); });

test('every user has own referral code, admin can re-edit, signup credits that user', async () => {
  const login = await call('POST', '/api/login', { username: 'owner', pin: '6666' });
  assert.equal(login.status, 200, login.text);
  const tok = login.json.token;
  const roster = (await call('GET', '/api/staff', undefined, tok)).json as any[];
  assert.ok(roster.length > 1);
  for (const s of roster) assert.match(s.referralCode, /^[A-Z0-9]{4,12}$/, `${s.username} has a code`);
  assert.equal(new Set(roster.map((s) => s.referralCode)).size, roster.length, 'codes unique');
  const me = roster.find((s) => s.username === 'owner');
  // admin re-edits the code in the users panel
  assert.equal((await call('PATCH', `/api/staff/${me.id}`, { referralCode: 'zen2027' }, tok)).status, 200);
  const other = roster.find((s) => s.id !== me.id);
  assert.equal((await call('PATCH', `/api/staff/${other.id}`, { referralCode: 'ZEN2027' }, tok)).status, 409, 'duplicate refused');
  assert.equal((await call('PATCH', `/api/staff/${me.id}`, { referralCode: 'x!' }, tok)).status, 422, 'bad format refused');
  // new company signing up with that user's code is credited to them
  const made = await call('POST', '/api/signup', { name: 'Ref Co', code: 'ref-co', storeName: 'Main', ownerName: 'Boss', ownerUsername: 'boss', ownerPin: '12345678', city: 'Batam', address: 'Jl 1', postalCode: '29444', partnerCode: 'zen2027' });
  assert.equal(made.status, 200, made.text);
  const after2 = (await call('GET', '/api/staff', undefined, tok)).json as any[];
  assert.equal(after2.find((s) => s.id === me.id).referralCode, 'ZEN2027');
  assert.equal(after2.find((s) => s.id === me.id).referredCompanies, 1);
  // the new company's owner also gets their own code
  const login2 = await call('POST', '/api/login', { username: 'boss', pin: '12345678' });
  const roster2 = (await call('GET', '/api/staff', undefined, login2.json.token)).json as any[];
  assert.match(roster2[0].referralCode, /^[A-Z0-9]{4,12}$/);
});
