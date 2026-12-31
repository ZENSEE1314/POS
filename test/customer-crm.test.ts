import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed, DEMO_PINS } from '../src/seed.ts';

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret' } as NodeJS.ProcessEnv;
let db: Db; let server: Server; let base: string; let manager: string; let waiter: string;
let customerKey = '';

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (u: string, pin: string) => (await call('POST', '/api/login', { company: 'doloruu', username: u, pin })).json.token;

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  manager = await login('flag.manager', DEMO_PINS.manager);
  waiter = await login('flag.waiter', DEMO_PINS.waiter);
  const now = Date.now();
  const emp = await db.one("SELECT id, tenant_id, store_id FROM employees WHERE username = 'flag.rep'");
  const cust = await db.one(`INSERT INTO customers (display_name, phone, created_at, last_seen_at, referred_by_employee_id, promo_code)
    VALUES ('CRM Guest','13900001111',?,?,?,'KOL888') RETURNING id`, [now, now, emp.id]);
  customerKey = `c${cust.id}`;
  const member = await db.one(`INSERT INTO members (tenant_id, phone, name, balance, owner_id) VALUES (?,?,?,5000,?) RETURNING id`,
    [emp.tenant_id, '13900001111', 'CRM Guest', emp.id]);
  const table = await db.one('SELECT id FROM dining_tables WHERE store_id = ? LIMIT 1', [emp.store_id]);
  const product = await db.one('SELECT id, name, price FROM products WHERE store_id = ? AND price > 0 LIMIT 1', [emp.store_id]);
  const bill = await db.one(`INSERT INTO bills (store_id, table_id, rep_id, member_id, status, opened_at, closed_at)
    VALUES (?,?,?,?,'settled',?,?) RETURNING id`, [emp.store_id, table.id, emp.id, member.id, now - 3600_000, now]);
  await db.run(`INSERT INTO bill_lines (bill_id, product_id, name, qty, unit_price, kind, status, created_at)
    VALUES (?,?,?,2,?,'sale','active',?)`, [bill.id, product.id, product.name, product.price, now]);
  await db.run(`INSERT INTO payments (bill_id, method, amount, status, customer_id, created_at, paid_at)
    VALUES (?,'wechat',?,'paid',?,?,?)`, [bill.id, Number(product.price) * 2, cust.id, now, now]);
  await db.run(`INSERT INTO staff_requests (tenant_id, store_id, employee_id, kind, detail, amount, status, decided_by, decided_at, created_at)
    VALUES (?,?,?,'expense','ice',3000,'approved',?,?,?)`, [emp.tenant_id, emp.store_id, emp.id, emp.id, now, now]);
});
after(async () => { server.close(); await db.close(); });

test('CRM list shows total spending, sign-up and who introduced the customer', async () => {
  const r = await call('GET', '/api/crm/customers?q=CRM', undefined, manager);
  assert.equal(r.status, 200);
  const c = r.json.customers.find((x: any) => x.key === customerKey);
  assert.ok(c, 'customer listed once (member + WeChat merged by phone)');
  assert.ok(c.totalSpend > 0 && c.visits === 1 && c.signupAt > 0);
  assert.ok(c.intro, 'introducer named');
  assert.equal(c.promoCode, 'KOL888');
  assert.ok(r.json.summary.total >= 1 && r.json.summary.newToday >= 1);
});

test('customer detail shows history and likes; note saves', async () => {
  const d = await call('GET', `/api/crm/customers/${customerKey}`, undefined, manager);
  assert.equal(d.status, 200);
  assert.equal(d.json.history.length, 1);
  assert.ok(d.json.likes.length >= 1 && d.json.likes[0].qty === 2);
  const saved = await call('PUT', `/api/crm/customers/${customerKey}/note`, { note: 'Likes window seat', tags: 'VIP' }, manager);
  assert.equal(saved.status, 200);
  const again = await call('GET', `/api/crm/customers/${customerKey}`, undefined, manager);
  assert.equal(again.json.customer.note, 'Likes window seat');
  assert.equal(again.json.customer.tags, 'VIP');
});

test('waiter cannot read CRM spending or dashboard', async () => {
  assert.equal((await call('GET', '/api/crm/customers', undefined, waiter)).status, 403);
  assert.equal((await call('GET', '/api/reports/dashboard', undefined, waiter)).status, 403);
});

test('admin dashboard: daily sales vs expenses to cover', async () => {
  const from = Date.now() - 86_400_000;
  const r = await call('GET', `/api/reports/dashboard?from=${from}&to=${Date.now() + 1000}`, undefined, manager);
  assert.equal(r.status, 200);
  assert.ok(r.json.revenue > 0 && r.json.bills >= 1);
  assert.equal(r.json.expenses.expenseRequests, 3000);
  assert.equal(r.json.net, r.json.revenue - r.json.expenses.total);
  assert.ok(r.json.daily.length >= 1);
  assert.ok(r.json.topCustomers.some((c: any) => c.key === customerKey));
});
