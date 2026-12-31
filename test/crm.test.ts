import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed, DEMO_PINS } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret', PUBLIC_BASE_URL: 'http://venue.test' } as NodeJS.ProcessEnv;
let db: Db;
let server: Server;
let base: string;
let manager: string;

async function call(method: string, path: string, body?: unknown, token?: string) {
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
  manager = (await call('POST', '/api/login', { company: 'doloruu', username: 'flag.manager', pin: DEMO_PINS.manager })).json.token;
});
after(async () => {
  server.close();
  await db.close();
});

test('wechat sign-up records name, email, wechat id and consent into CRM', async () => {
  const r = await call('POST', '/api/guest/mp/login', {
    code: 'crm-user-1', company: 'doloruu',
    profile: { name: '小明', email: 'ming@example.com', consent: { wechat: true, sms: true, email: true }, subscribe: { 'mock-template': 'accept' } },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.crm.name, '小明');
  assert.equal(r.json.crm.email, 'ming@example.com');
  assert.ok(r.json.crm.wechatId.startsWith('mock-mp-'));
  assert.deepEqual(r.json.crm.consent, { wechat: true, sms: true, email: true });
  assert.ok(r.json.crm.missing.includes('phone'));

  const contacts = (await call('GET', '/api/crm/contacts', undefined, manager)).json;
  const mine = contacts.find((c: any) => c.email === 'ming@example.com');
  assert.ok(mine, 'contact listed for admin');
  assert.equal(mine.name, '小明');
  assert.equal(mine.consentWechat, true);
});

test('getPhoneNumber consent records the verified phone', async () => {
  const login = await call('POST', '/api/guest/mp/login', { code: 'crm-user-2', company: 'doloruu' });
  const token = login.json.token;
  const r = await call('POST', '/api/guest/mp/phone', { code: 'phone:13800138002', company: 'doloruu' }, token);
  assert.equal(r.status, 200);
  assert.equal(r.json.customer.phone, '13800138002');
  assert.equal(r.json.crm.phone, '13800138002');
  assert.ok(!r.json.crm.missing.includes('phone'));
});

test('one-tap sign-up: tick consent + phone auto-captures openid, phone and name, email optional', async () => {
  const login = await call('POST', '/api/guest/mp/login', {
    code: 'crm-onetap-1', company: 'doloruu',
    profile: { consent: { wechat: true, sms: true, email: true } },
  });
  assert.equal(login.status, 200);
  assert.ok(login.json.crm.wechatId.startsWith('mock-mp-'));
  assert.deepEqual(login.json.crm.consent, { wechat: true, sms: true, email: true });
  const r = await call('POST', '/api/guest/mp/phone', { code: 'phone:13800138099', company: 'doloruu' }, login.json.token);
  assert.equal(r.status, 200);
  assert.equal(r.json.crm.phone, '13800138099');
  assert.equal(r.json.crm.name, '会员8099', 'auto name from phone tail, no form shown');
  assert.deepEqual(r.json.crm.missing, ['name', 'avatar', 'email', 'dob'], 'placeholder name + avatar + email still to capture');
  const contacts = (await call('GET', '/api/crm/contacts', undefined, manager)).json;
  const mine = contacts.find((c: any) => c.phone === '13800138099');
  assert.ok(mine, 'one-tap contact in CRM');
  assert.equal(mine.name, '会员8099');
  assert.equal(mine.consentSms, true);
});

test('email verification code marks the email verified', async () => {
  const login = await call('POST', '/api/guest/mp/login', { code: 'crm-user-3', company: 'doloruu' });
  const token = login.json.token;
  const sent = await call('POST', '/api/guest/me/email/code', { email: 'verify@example.com' }, token);
  assert.equal(sent.status, 200);
  assert.ok(sent.json.devCode, 'mock mode returns the code');
  const bad = await call('POST', '/api/guest/me/email/verify', { code: '000000', company: 'doloruu' }, token);
  assert.equal(bad.status, 401);
  const ok = await call('POST', '/api/guest/me/email/verify', { code: sent.json.devCode, company: 'doloruu' }, token);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.emailVerified, true);
});

test('broadcasts queue only consented contacts and send per channel', async () => {
  // Consented + verified email + phone + subscribe credit.
  const a = await call('POST', '/api/guest/mp/login', {
    code: 'crm-bcast-a', company: 'doloruu',
    profile: { name: 'A', email: 'a@example.com', consent: { wechat: true, sms: true, email: true }, subscribe: { 'mock-template': 'accept' } },
  });
  await call('POST', '/api/guest/mp/phone', { code: 'phone:13800138011', company: 'doloruu' }, a.json.token);
  const code = (await call('POST', '/api/guest/me/email/code', { email: 'a@example.com' }, a.json.token)).json.devCode;
  await call('POST', '/api/guest/me/email/verify', { code, company: 'doloruu' }, a.json.token);
  // No consent at all.
  await call('POST', '/api/guest/mp/login', {
    code: 'crm-bcast-b', company: 'doloruu',
    profile: { name: 'B', email: 'b@example.com', consent: { wechat: false, sms: false, email: false } },
  });

  for (const channel of ['wechat', 'sms', 'email']) {
    const r = await call('POST', '/api/crm/broadcasts', { channel, title: '今晚活动', body: '欢迎光临' }, manager);
    assert.equal(r.status, 200, channel);
    assert.equal(r.json.status, 'sent', `${channel} sent in mock mode`);
    assert.ok(r.json.sent >= 1, `${channel} delivered to consented contact`);
    const deliveries = await db.all('SELECT address FROM crm_broadcast_deliveries WHERE broadcast_id = ?', [r.json.id]);
    assert.ok(!deliveries.some((d: any) => String(d.address).includes('b@example.com')), 'unconsented guest not queued');
  }
});

test('withdrawing consent stops later broadcasts', async () => {
  const login = await call('POST', '/api/guest/mp/login', {
    code: 'crm-bcast-a', company: 'doloruu',
  });
  await call('POST', '/api/guest/me/crm', { company: 'doloruu', consent: { sms: false } }, login.json.token);
  const r = await call('POST', '/api/crm/broadcasts', { channel: 'sms', title: 'x', body: 'y' }, manager);
  const deliveries = await db.all('SELECT address FROM crm_broadcast_deliveries WHERE broadcast_id = ?', [r.json.id]);
  assert.ok(!deliveries.some((d: any) => d.address === '13800138011'));
});

test('crm admin endpoints need staff auth', async () => {
  assert.equal((await call('GET', '/api/crm/contacts')).status, 401);
  assert.equal((await call('POST', '/api/crm/broadcasts', { channel: 'sms', title: 'x' })).status, 401);
});

test('backfill: staff record with same WeChat fills guest name/phone, Me shows them', async () => {
  // Guest enters via 进入会员服务 only (wx.login): blank guest, like Zen's screenshot.
  const login = await call('POST', '/api/guest/mp/login', { code: 'crm-backfill-1', company: 'doloruu' });
  assert.equal(login.status, 200);
  assert.ok(login.json.customer.name.startsWith('微信会员'), 'auto-name, never blank guest');
  assert.equal(login.json.customer.phone, null);
  // Same WeChat is an approved staff member with a real name + phone.
  const openid = login.json.crm.wechatId;
  await db.run(`INSERT INTO employees (tenant_id, name, role, pin_hash, phone, wechat_mp_openid, customer_id)
    SELECT id, 'Zen See', 'owner', 'x', '13922391316', ?, ? FROM tenants WHERE code = 'doloruu'`,
    [openid, login.json.customer.id]);
  const me = await call('GET', '/api/guest/me', undefined, login.json.token);
  assert.equal(me.json.name, 'Zen See', 'real name backfilled from staff record');
  assert.equal(me.json.phone, '13922391316', 'phone backfilled, no longer Not verified');
  const contacts = (await call('GET', '/api/crm/contacts', undefined, manager)).json;
  const mine = contacts.find((c: any) => c.wechatId === openid);
  assert.equal(mine.name, 'Zen See');
  assert.equal(mine.phone, '13922391316');
});

test('avatar upload shows in crm profile and serves the image', async () => {
  const login = await call('POST', '/api/guest/mp/login', { code: 'crm-avatar-1', company: 'doloruu' });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const r = await call('POST', '/api/guest/me/avatar', { dataUrl: png, company: 'doloruu' }, login.json.token);
  assert.equal(r.status, 200);
  assert.ok(r.json.customer.avatarUrl.startsWith('/api/guest/avatar/'));
  assert.ok(!r.json.crm.missing.includes('avatar'));
  const img = await fetch(base + r.json.customer.avatarUrl);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  const contacts = (await call('GET', '/api/crm/contacts', undefined, manager)).json;
  assert.ok(contacts.find((c: any) => c.wechatId === login.json.crm.wechatId)?.avatarUrl, 'avatar in Admin CRM');
});

test('large WeChat avatar (>300KB) is accepted, not silently dropped', async () => {
  const login = await call('POST', '/api/guest/mp/login', { code: 'crm-avatar-big', company: 'doloruu' });
  // chooseAvatar photos commonly exceed the old 300KB cap.
  const big = 'data:image/jpeg;base64,' + Buffer.alloc(500 * 1024, 7).toString('base64');
  const r = await call('POST', '/api/guest/me/avatar', { dataUrl: big, company: 'doloruu' }, login.json.token);
  assert.equal(r.status, 200);
  assert.ok(r.json.customer.avatarUrl.startsWith('/api/guest/avatar/'));
  const me = await call('GET', '/api/guest/me', undefined, login.json.token);
  assert.ok(me.json.avatarUrl.startsWith('/api/guest/avatar/'), 'Me page gets the photo');
});

test('dob gender region language captured into CRM, bad dob rejected', async () => {
  const r = await call('POST', '/api/guest/mp/login', {
    code: 'crm-dob-1', company: 'doloruu',
    profile: { name: '阿强', dob: '1990-05-20', gender: 'male', region: '广东省 深圳市 南山区', language: 'zh_CN',
      consent: { wechat: true, sms: true, email: true } },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.crm.dob, '1990-05-20');
  assert.equal(r.json.crm.gender, 'male');
  assert.equal(r.json.crm.region, '广东省 深圳市 南山区');
  assert.equal(r.json.crm.language, 'zh_CN');
  assert.ok(!r.json.crm.missing.includes('dob'));
  const mine = (await call('GET', '/api/crm/contacts', undefined, manager)).json
    .find((c: any) => c.wechatId === r.json.crm.wechatId);
  assert.equal(mine.dob, '1990-05-20'); assert.equal(mine.gender, 'male');
  const bad = await call('POST', '/api/guest/me/crm', { company: 'doloruu', dob: '2999-01-01' }, r.json.token);
  assert.equal(bad.status, 422);
});
