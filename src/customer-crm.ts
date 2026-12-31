// Customer CRM (全部顾客): one row per customer of this company — member wallet and/or WeChat guest
// account linked by phone — with total spending, sign-up date, who introduced them, last visit.
// Clicking a customer shows sales history, what they like (top items/categories, favourite table/rep,
// visit pattern) and staff notes/tags. Admin dashboard: daily sales vs expenses to cover.
import type { Db } from './db.ts';
import { audit, DomainError } from './db.ts';
import type { Actor } from './auth.ts';
import { require_, whoOf } from './auth.ts';
import { businessDayStart } from './workbench.ts';

const DAY_MS = 86_400_000;
const LIST_LIMIT = 500;

interface Person {
  key: string; customerId: number | null; memberId: number | null;
  name: string; phone: string; email: string; balance: number;
  signupAt: number | null; lastSeenAt: number | null;
  intro: string; promoCode: string; ownerName: string;
  totalSpend: number; visits: number; firstVisitAt: number | null; lastVisitAt: number | null;
  note: string; tags: string;
}

async function people(db: Db, actor: Actor): Promise<Person[]> {
  const [members, customers, notes] = await Promise.all([
    db.all(`SELECT m.id, m.phone, m.name, m.balance, e.name AS owner_name FROM members m
      LEFT JOIN employees e ON e.id = m.owner_id WHERE m.tenant_id = ?`, [actor.tenantId]),
    db.all(`SELECT DISTINCT c.id, c.display_name, c.phone, c.created_at, c.last_seen_at, c.promo_code,
        e.name AS intro_employee, r.name AS intro_reseller,
        (SELECT c2.display_name FROM referrals rf JOIN customers c2 ON c2.id = rf.referrer_id
          WHERE rf.tenant_id = ? AND rf.referee_id = c.id LIMIT 1) AS intro_customer
      FROM customers c
      LEFT JOIN employees e ON e.id = c.referred_by_employee_id
      LEFT JOIN resellers r ON r.id = c.referred_by_reseller_id
      WHERE c.phone IN (SELECT phone FROM members WHERE tenant_id = ?)
         OR c.id IN (SELECT customer_id FROM customer_points WHERE tenant_id = ?)
         OR c.id IN (SELECT referee_id FROM referrals WHERE tenant_id = ?)
         OR c.referred_by_employee_id IN (SELECT id FROM employees WHERE tenant_id = ?)
         OR c.id IN (SELECT customer_id FROM guest_orders WHERE store_id IN (SELECT id FROM stores WHERE tenant_id = ?))
         OR c.id IN (SELECT customer_id FROM bookings WHERE customer_id IS NOT NULL AND store_id IN (SELECT id FROM stores WHERE tenant_id = ?))
         OR c.id IN (SELECT customer_id FROM crm_contacts WHERE tenant_id = ? OR tenant_id IS NULL)`,
      [actor.tenantId, actor.tenantId, actor.tenantId, actor.tenantId, actor.tenantId, actor.tenantId, actor.tenantId, actor.tenantId]),
    db.all('SELECT person_key, note, tags FROM customer_crm_notes WHERE tenant_id = ?', [actor.tenantId]).catch(() => []),
  ]);
  const byKey = new Map<string, Person>();
  const byPhone = new Map<string, Person>();
  const blank = (): Person => ({ key: '', customerId: null, memberId: null, name: '', phone: '', email: '', balance: 0,
    signupAt: null, lastSeenAt: null, intro: '', promoCode: '', ownerName: '', totalSpend: 0, visits: 0,
    firstVisitAt: null, lastVisitAt: null, note: '', tags: '' });
  for (const m of members) {
    const p = blank();
    p.memberId = Number(m.id); p.phone = m.phone ?? ''; p.name = m.name ?? ''; p.balance = Number(m.balance ?? 0);
    p.ownerName = m.owner_name ?? ''; p.key = `m${p.memberId}`;
    byKey.set(p.key, p); if (p.phone) byPhone.set(p.phone, p);
  }
  for (const c of customers) {
    const p = (c.phone && byPhone.get(c.phone)) || blank();
    p.customerId = Number(c.id); p.key = `c${p.customerId}`;
    p.name = p.name || c.display_name || ''; p.phone = p.phone || c.phone || '';
    p.signupAt = c.created_at === null ? null : Number(c.created_at);
    p.lastSeenAt = c.last_seen_at === null ? null : Number(c.last_seen_at);
    p.promoCode = c.promo_code ?? '';
    p.intro = c.intro_employee || c.intro_reseller || c.intro_customer || '';
    byKey.set(p.key, p); if (p.phone) byPhone.set(p.phone, p);
  }
  // CRM capture (PR #30): verified phone/email/WeChat recorded per company on sign-up.
  const contacts = await db.all(`SELECT customer_id, name, phone, email, wechat_openid FROM crm_contacts
    WHERE tenant_id = ? OR tenant_id IS NULL ORDER BY tenant_id NULLS LAST`, [actor.tenantId]).catch(() => []);
  for (const r of contacts) {
    const p = byKey.get(`c${Number(r.customer_id)}`); if (!p) continue;
    p.name = p.name || r.name || ''; p.phone = p.phone || r.phone || ''; p.email = p.email || r.email || '';
    if (r.wechat_openid && !p.intro) p.intro = p.intro;
  }
  const emails = await db.all(`SELECT id, email FROM customers WHERE email IS NOT NULL AND email <> ''`).catch(() => []);
  for (const r of emails) { const p = byKey.get(`c${Number(r.id)}`); if (p && !p.email) p.email = r.email; }
  for (const n of notes) { const p = byKey.get(n.person_key); if (p) { p.note = n.note ?? ''; p.tags = n.tags ?? ''; } }

  // Spending: paid amount of settled bills in this company's stores, attributed by member wallet
  // and/or the guest account that ordered/booked/paid. A bill counts once per person.
  const bills = await db.all(`SELECT b.id, b.member_id, b.closed_at,
      COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.id AND status = 'paid'), 0) AS paid,
      (SELECT string_agg(DISTINCT cid::text, ',') FROM (
         SELECT customer_id AS cid FROM payments WHERE bill_id = b.id AND customer_id IS NOT NULL
         UNION SELECT customer_id FROM guest_orders WHERE bill_id = b.id
         UNION SELECT bk.customer_id FROM bookings bk WHERE bk.id = b.booking_id AND bk.customer_id IS NOT NULL) s) AS customer_ids
    FROM bills b WHERE b.store_id IN (SELECT id FROM stores WHERE tenant_id = ?) AND b.status = 'settled'`, [actor.tenantId]);
  const byMember = new Map([...byKey.values()].filter((p) => p.memberId).map((p) => [p.memberId, p]));
  for (const b of bills) {
    const targets = new Set<Person>();
    if (b.member_id !== null && byMember.has(Number(b.member_id))) targets.add(byMember.get(Number(b.member_id))!);
    for (const cid of String(b.customer_ids ?? '').split(',').filter(Boolean)) {
      const p = byKey.get(`c${cid}`); if (p) targets.add(p);
    }
    for (const p of targets) {
      p.totalSpend += Number(b.paid ?? 0); p.visits += 1;
      const at = b.closed_at === null ? null : Number(b.closed_at);
      if (at) { p.firstVisitAt = p.firstVisitAt === null ? at : Math.min(p.firstVisitAt, at); p.lastVisitAt = Math.max(p.lastVisitAt ?? 0, at); }
    }
  }
  return [...byKey.values()];
}

export async function listCustomers(db: Db, actor: Actor, q: string) {
  require_(actor, 'audit.read');
  const all = await people(db, actor);
  const today = businessDayStart();
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.phone.includes(needle)
      || p.email.toLowerCase().includes(needle) || p.intro.toLowerCase().includes(needle) || p.tags.toLowerCase().includes(needle))
    .sort((a, b) => b.totalSpend - a.totalSpend || (b.lastVisitAt ?? 0) - (a.lastVisitAt ?? 0))
    .slice(0, LIST_LIMIT);
  return {
    summary: {
      total: all.length,
      newToday: all.filter((p) => (p.signupAt ?? 0) >= today).length,
      newYesterday: all.filter((p) => (p.signupAt ?? 0) >= today - DAY_MS && (p.signupAt ?? 0) < today).length,
      totalSpend: all.reduce((a, p) => a + p.totalSpend, 0),
    },
    customers: rows,
  };
}

async function personOr404(db: Db, actor: Actor, key: string): Promise<Person> {
  const p = (await people(db, actor)).find((x) => x.key === key);
  if (!p) throw new DomainError('customer not found', 404);
  return p;
}

export async function customerDetail(db: Db, actor: Actor, key: string) {
  require_(actor, 'audit.read');
  const p = await personOr404(db, actor, key);
  const billWhere = `b.store_id IN (SELECT id FROM stores WHERE tenant_id = ?) AND b.status = 'settled'
    AND (b.member_id = ? OR b.id IN (SELECT bill_id FROM payments WHERE customer_id = ?)
      OR b.id IN (SELECT bill_id FROM guest_orders WHERE customer_id = ? AND bill_id IS NOT NULL)
      OR b.booking_id IN (SELECT id FROM bookings WHERE customer_id = ?))`;
  const args = [actor.tenantId, p.memberId ?? -1, p.customerId ?? -1, p.customerId ?? -1, p.customerId ?? -1];
  const [history, likes, categories, favourites, extras] = await Promise.all([
    db.all(`SELECT b.id, b.closed_at, d.name AS table_name, e.name AS rep_name,
        COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.id AND status = 'paid'),0) AS paid,
        (SELECT string_agg(DISTINCT method, ',') FROM payments WHERE bill_id = b.id AND status = 'paid') AS methods,
        (SELECT string_agg(name || ' x' || qty, ', ') FROM bill_lines WHERE bill_id = b.id AND status = 'active' AND kind = 'sale') AS items
      FROM bills b JOIN dining_tables d ON d.id = b.table_id JOIN employees e ON e.id = b.rep_id
      WHERE ${billWhere} ORDER BY b.closed_at DESC LIMIT 100`, args),
    db.all(`SELECT l.name, SUM(l.qty) AS qty, SUM(l.qty * l.unit_price) AS amount FROM bill_lines l JOIN bills b ON b.id = l.bill_id
      WHERE ${billWhere} AND l.status = 'active' AND l.kind = 'sale' GROUP BY l.name ORDER BY qty DESC, amount DESC LIMIT 10`, args),
    db.all(`SELECT COALESCE(NULLIF(pr.category,''),'—') AS category, SUM(l.qty) AS qty, SUM(l.qty * l.unit_price) AS amount
      FROM bill_lines l JOIN bills b ON b.id = l.bill_id JOIN products pr ON pr.id = l.product_id
      WHERE ${billWhere} AND l.status = 'active' AND l.kind = 'sale' GROUP BY 1 ORDER BY amount DESC LIMIT 10`, args),
    db.all(`SELECT d.name AS table_name, e.name AS rep_name, COUNT(*) AS n FROM bills b
      JOIN dining_tables d ON d.id = b.table_id JOIN employees e ON e.id = b.rep_id
      WHERE ${billWhere} GROUP BY d.name, e.name ORDER BY n DESC LIMIT 5`, args),
    db.one(`SELECT
      (SELECT COUNT(*) FROM bookings WHERE customer_id = ? AND store_id IN (SELECT id FROM stores WHERE tenant_id = ?)) AS bookings,
      (SELECT COALESCE(SUM(delta),0) FROM wallet_ledger WHERE member_id = ? AND delta > 0 AND reason LIKE 'top-up%') AS topups,
      (SELECT COALESCE(balance,0) FROM customer_points WHERE tenant_id = ? AND customer_id = ?) AS points,
      (SELECT COUNT(*) FROM stash WHERE phone = ? AND status = 'stored' AND left_milli > 0
         AND store_id IN (SELECT id FROM stores WHERE tenant_id = ?)) AS kept_wine`,
      [p.customerId ?? -1, actor.tenantId, p.memberId ?? -1, actor.tenantId, p.customerId ?? -1, p.phone, actor.tenantId]),
  ]);
  const num = (rows: any[], keys: string[]) => rows.map((r) => { const o: any = { ...r }; for (const k of keys) o[k] = Number(r[k] ?? 0); return o; });
  return {
    customer: { ...p, avgSpend: p.visits ? Math.round(p.totalSpend / p.visits) : 0 },
    history: history.map((h) => ({ billId: Number(h.id), closedAt: h.closed_at === null ? null : Number(h.closed_at),
      tableName: h.table_name, repName: h.rep_name, paid: Number(h.paid ?? 0), methods: h.methods ?? '', items: h.items ?? '' })),
    likes: num(likes, ['qty', 'amount']),
    categories: num(categories, ['qty', 'amount']),
    favourites: num(favourites, ['n']).map((f) => ({ tableName: f.table_name, repName: f.rep_name, n: f.n })),
    bookings: Number(extras?.bookings ?? 0), topups: Number(extras?.topups ?? 0),
    points: Number(extras?.points ?? 0), keptWine: Number(extras?.kept_wine ?? 0),
  };
}

export async function saveCustomerNote(db: Db, actor: Actor, key: string, body: Record<string, unknown>) {
  require_(actor, 'admin.write');
  const p = await personOr404(db, actor, key);
  const note = String(body.note ?? '').trim().slice(0, 2000);
  const tags = String(body.tags ?? '').trim().slice(0, 200);
  await db.tx(async (t) => {
    await t.run(`INSERT INTO customer_crm_notes (tenant_id, person_key, note, tags, updated_by, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (tenant_id, person_key) DO UPDATE SET note = EXCLUDED.note, tags = EXCLUDED.tags,
        updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [actor.tenantId, p.key, note, tags, actor.id, Date.now()]);
    await audit(t, whoOf(actor), 'customer.note', 'customer', p.customerId ?? p.memberId, { tags });
  });
  return { ok: true, note, tags };
}

/** Admin dashboard: sales vs the expenses the day has to cover (approved expense/purchase requests,
 *  received purchase orders, staff commission, comps and discounts shown for honesty). */
export async function adminDashboard(db: Db, actor: Actor, fromTs: number, toTs: number) {
  require_(actor, 'audit.read');
  const store = actor.storeId;
  const [sales, byMethod, requests, purchases, commission, comps, discounts, newCustomers, topCustomers] = await Promise.all([
    db.all(`SELECT b.closed_at AS ts, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.id AND status = 'paid'),0) AS amount
      FROM bills b WHERE b.store_id = ? AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ?`, [store, fromTs, toTs]),
    db.all(`SELECT p.method, SUM(p.amount) AS amount, COUNT(*) AS n FROM payments p JOIN bills b ON b.id = p.bill_id
      WHERE b.store_id = ? AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ? AND p.status = 'paid'
      GROUP BY p.method ORDER BY amount DESC`, [store, fromTs, toTs]),
    db.all(`SELECT kind, amount, COALESCE(decided_at, created_at) AS ts FROM staff_requests
      WHERE tenant_id = ? AND store_id = ? AND status = 'approved' AND kind IN ('expense','purchase')
        AND COALESCE(decided_at, created_at) >= ? AND COALESCE(decided_at, created_at) < ?`, [actor.tenantId, store, fromTs, toTs]),
    db.all(`SELECT o.received_at AS ts, COALESCE(SUM(COALESCE(l.received_qty, l.qty) * l.unit_cost),0) AS amount
      FROM purchase_orders o JOIN po_lines l ON l.po_id = o.id
      WHERE o.store_id = ? AND o.status = 'received' AND o.received_at >= ? AND o.received_at < ? GROUP BY o.id, o.received_at`, [store, fromTs, toTs])
      .catch(() => []),
    db.one('SELECT COALESCE(SUM(amount),0) AS v FROM commission_entries WHERE store_id = ? AND ts >= ? AND ts < ?', [store, fromTs, toTs]),
    db.one(`SELECT COALESCE(SUM(l.qty * l.unit_price),0) AS v FROM bill_lines l JOIN bills b ON b.id = l.bill_id
      WHERE b.store_id = ? AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ? AND l.kind = 'gift' AND l.status = 'active'`, [store, fromTs, toTs]),
    db.one("SELECT COALESCE(SUM(discount),0) AS v FROM bills WHERE store_id = ? AND status = 'settled' AND closed_at >= ? AND closed_at < ?", [store, fromTs, toTs]),
    db.one(`SELECT COUNT(*) AS n FROM customers WHERE created_at >= ? AND created_at < ?
      AND (phone IN (SELECT phone FROM members WHERE tenant_id = ?)
        OR referred_by_employee_id IN (SELECT id FROM employees WHERE tenant_id = ?))`, [fromTs, toTs, actor.tenantId, actor.tenantId]),
    listCustomers(db, actor, '').then((r) => r.customers.slice(0, 5)).catch(() => []),
  ]);
  const revenue = sales.reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const expenseRequests = requests.filter((r) => r.kind === 'expense').reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const purchaseRequests = requests.filter((r) => r.kind === 'purchase').reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const purchaseOrders = purchases.reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const commissionTotal = Number(commission?.v ?? 0);
  const expenses = expenseRequests + purchaseRequests + purchaseOrders + commissionTotal;
  const days = new Map<number, { day: number; sales: number; bills: number; expenses: number }>();
  const bucket = (ts: number) => { const day = businessDayStart(ts); const d = days.get(day) ?? { day, sales: 0, bills: 0, expenses: 0 }; days.set(day, d); return d; };
  for (const r of sales) { const d = bucket(Number(r.ts)); d.sales += Number(r.amount ?? 0); d.bills += 1; }
  for (const r of [...requests, ...purchases]) bucket(Number(r.ts)).expenses += Number(r.amount ?? 0);
  return {
    from: fromTs, to: toTs, bills: sales.length, revenue,
    avgBill: sales.length ? Math.round(revenue / sales.length) : 0,
    byMethod: byMethod.map((r) => ({ method: r.method, amount: Number(r.amount ?? 0), n: Number(r.n ?? 0) })),
    expenses: { expenseRequests, purchaseRequests, purchaseOrders, commission: commissionTotal, total: expenses },
    comps: Number(comps?.v ?? 0), discounts: Number(discounts?.v ?? 0),
    net: revenue - expenses, covered: revenue >= expenses,
    newCustomers: Number(newCustomers?.n ?? 0),
    daily: [...days.values()].sort((a, b) => a.day - b.day),
    topCustomers: topCustomers.map((c) => ({ key: c.key, name: c.name, phone: c.phone, totalSpend: c.totalSpend, visits: c.visits })),
  };
}
