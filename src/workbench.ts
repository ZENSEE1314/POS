// Workbench (工作台): today's numbers for the person signed in, and sales performance by department and by person
// (业绩) for managers. Sales are the sale lines of settled bills a person was the sales rep on.
import type { Db } from './db.ts';
import type { Actor } from './auth.ts';
import { require_ } from './auth.ts';
import { myComps } from './comps.ts';

const DAY_MS = 86_400_000;
/** The night does not end at midnight: a venue's "today" starts at 6 am. */
const BUSINESS_DAY_START_HOUR = 6;

export function businessDayStart(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(BUSINESS_DAY_START_HOUR, 0, 0, 0);
  return d.getTime() > now ? d.getTime() - DAY_MS : d.getTime();
}

const SALES_BY_REP = `SELECT b.rep_id AS id, COUNT(DISTINCT b.id) AS tables,
    COALESCE(SUM(l.qty * l.unit_price) FILTER (WHERE l.kind = 'sale' AND l.status = 'active'), 0) AS sales,
    COALESCE(SUM(l.qty * l.unit_price) FILTER (WHERE l.kind = 'gift' AND l.status = 'active'), 0) AS comps
  FROM bills b LEFT JOIN bill_lines l ON l.bill_id = b.id
  WHERE b.store_id = ANY(?) AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ? GROUP BY b.rep_id`;

async function storesOf(db: Db, actor: Actor, all: boolean): Promise<number[]> {
  if (!all) return [actor.storeId];
  const rows = await db.all('SELECT id FROM stores WHERE tenant_id = ?', [actor.tenantId]);
  return rows.map((r) => Number(r.id));
}

export async function myToday(db: Db, actor: Actor) {
  const from = businessDayStart();
  const to = Date.now() + 1;
  const [sales, commission, tips, open, bookings, comps] = await Promise.all([
    db.one(`SELECT * FROM (${SALES_BY_REP}) s WHERE s.id = ?`, [[actor.storeId], from, to, actor.id]),
    db.one('SELECT COALESCE(SUM(amount), 0) AS v FROM commission_entries WHERE employee_id = ? AND ts >= ?', [actor.id, from]),
    db.one('SELECT COALESCE(SUM(amount), 0) AS v FROM tips WHERE employee_id = ? AND created_at >= ?', [actor.id, from]),
    db.one("SELECT COUNT(*) AS n FROM bills WHERE rep_id = ? AND status = 'open'", [actor.id]),
    db.one("SELECT COUNT(*) AS n FROM bookings WHERE rep_id = ? AND status IN ('submitted','confirmed') AND eta >= ? AND eta < ?", [actor.id, from, from + DAY_MS]),
    myComps(db, actor),
  ]);
  return {
    from, sales: Number(sales?.sales ?? 0), tables: Number(sales?.tables ?? 0), openTables: Number(open.n),
    commission: Number(commission.v), tips: Number(tips.v), bookings: Number(bookings.n), comps,
  };
}

export async function performance(db: Db, actor: Actor, fromTs: number, toTs: number, all: boolean) {
  require_(actor, 'audit.read');
  const stores = await storesOf(db, actor, all && ['owner', 'finance'].includes(actor.role));
  const [people, sales, commission, tips] = await Promise.all([
    db.all(`SELECT e.id, e.name, e.role, d.id AS dept_id, d.name AS dept_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE e.tenant_id = ?`, [actor.tenantId]),
    db.all(SALES_BY_REP, [stores, fromTs, toTs]),
    db.all('SELECT employee_id AS id, SUM(amount) AS v FROM commission_entries WHERE store_id = ANY(?) AND ts >= ? AND ts < ? GROUP BY employee_id', [stores, fromTs, toTs]),
    db.all('SELECT employee_id AS id, SUM(amount) AS v FROM tips WHERE store_id = ANY(?) AND created_at >= ? AND created_at < ? GROUP BY employee_id', [stores, fromTs, toTs]),
  ]);
  const by = (rows: any[]) => new Map(rows.map((r) => [Number(r.id), r]));
  const salesBy = by(sales);
  const commBy = by(commission);
  const tipsBy = by(tips);
  const staff = people.map((p) => {
    const s = salesBy.get(Number(p.id));
    return {
      employeeId: Number(p.id), name: p.name, role: p.role, departmentId: p.dept_id === null ? null : Number(p.dept_id), departmentName: p.dept_name ?? null,
      sales: Number(s?.sales ?? 0), tables: Number(s?.tables ?? 0), comps: Number(s?.comps ?? 0),
      commission: Number(commBy.get(Number(p.id))?.v ?? 0), tips: Number(tipsBy.get(Number(p.id))?.v ?? 0),
    };
  }).filter((p) => p.sales || p.tables || p.commission || p.tips).sort((a, b) => b.sales - a.sales);

  const depts = new Map<string, { departmentId: number | null; name: string | null; sales: number; tables: number; commission: number; tips: number; people: number }>();
  for (const p of staff) {
    const key = String(p.departmentId);
    const d = depts.get(key) ?? { departmentId: p.departmentId, name: p.departmentName, sales: 0, tables: 0, commission: 0, tips: 0, people: 0 };
    d.sales += p.sales; d.tables += p.tables; d.commission += p.commission; d.tips += p.tips; d.people += 1;
    depts.set(key, d);
  }
  const total = staff.reduce((a, p) => ({ sales: a.sales + p.sales, tables: a.tables + p.tables, commission: a.commission + p.commission, tips: a.tips + p.tips }),
    { sales: 0, tables: 0, commission: 0, tips: 0 });
  return { total, departments: [...depts.values()].sort((a, b) => b.sales - a.sales), staff };
}

/** Workbench tiles (工作台): today's commission/sales/tips/comps/credit/inventory/accounting in one call for managers. */
export async function workbenchSummary(db: Db, actor: Actor) {
  require_(actor, 'audit.read');
  const from = businessDayStart();
  const to = Date.now() + 1;
  const store = actor.storeId;
  const num = (rows: any[], keys: string[]) => rows.map((r) => {
    const o: any = { ...r };
    for (const k of keys) o[k] = Number(r[k] ?? 0);
    return o;
  });
  const [sales, commission, tips, comps, credit, inventory, revenue, topup] = await Promise.all([
    db.all(`SELECT e.id AS "employeeId", e.name, s.tables, s.sales, s.comps FROM (${SALES_BY_REP}) s JOIN employees e ON e.id = s.id ORDER BY s.sales DESC`, [[store], from, to]),
    db.all(`SELECT e.id AS "employeeId", e.name, c.role, SUM(c.amount) AS amount, COUNT(DISTINCT c.bill_id) AS bills
      FROM commission_entries c JOIN employees e ON e.id = c.employee_id
      WHERE c.store_id = ? AND c.ts >= ? AND c.ts < ? GROUP BY e.id, e.name, c.role ORDER BY amount DESC`, [store, from, to]),
    db.all(`SELECT e.id AS "employeeId", e.name, p.kind, SUM(p.amount) AS amount, COUNT(*) AS n
      FROM tips p JOIN employees e ON e.id = p.employee_id
      WHERE p.store_id = ? AND p.created_at >= ? AND p.created_at < ? GROUP BY e.id, e.name, p.kind ORDER BY amount DESC`, [store, from, to]),
    db.all(`SELECT e.id AS "employeeId", e.name, COALESCE(SUM(l.qty * l.unit_price),0) AS amount, COUNT(*) AS n
      FROM bills b JOIN employees e ON e.id = b.rep_id JOIN bill_lines l ON l.bill_id = b.id AND l.kind = 'gift' AND l.status = 'active'
      WHERE b.store_id = ? AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ? GROUP BY e.id, e.name ORDER BY amount DESC`, [store, from, to]),
    db.one(`SELECT
      COALESCE(SUM(p.amount - COALESCE(c.collected,0)) FILTER (WHERE p.amount > COALESCE(c.collected,0)),0) AS unpaid,
      COUNT(*) FILTER (WHERE p.amount > COALESCE(c.collected,0)) AS "unpaidCount",
      COALESCE(SUM(p.amount) FILTER (WHERE p.created_at >= ?),0) AS "dailyAmount",
      COUNT(*) FILTER (WHERE p.created_at >= ?) AS "dailyCount"
      FROM payments p JOIN bills b ON b.id = p.bill_id
      LEFT JOIN (SELECT payment_id, SUM(amount) AS collected FROM receivable_collections GROUP BY payment_id) c ON c.payment_id = p.id
      WHERE p.method = 'credit' AND p.status = 'paid' AND b.store_id = ?`, [from, from, store]),
    db.one(`SELECT COUNT(*) FILTER (WHERE track_stock) AS tracked,
      COUNT(*) FILTER (WHERE track_stock AND reorder_level > 0 AND stock <= reorder_level) AS low,
      COUNT(*) FILTER (WHERE track_stock AND stock <= 0) AS out,
      COALESCE(SUM(stock * cost) FILTER (WHERE track_stock AND unit <> 'kg'),0) AS value
      FROM products WHERE store_id = ? AND active`, [store]),
    db.all(`SELECT p.method, SUM(p.amount) AS amount, COUNT(*) AS n FROM payments p JOIN bills b ON b.id = p.bill_id
      WHERE b.store_id = ? AND b.status = 'settled' AND b.closed_at >= ? AND b.closed_at < ? AND p.status = 'paid'
      GROUP BY p.method ORDER BY amount DESC`, [store, from, to]),
    db.all(`SELECT e.id AS "employeeId", e.name, SUM(w.delta) AS amount, COUNT(*) AS n
      FROM wallet_ledger w JOIN members m ON m.id = w.member_id
      JOIN customers cu ON cu.phone = m.phone AND cu.referred_by_employee_id IS NOT NULL
      JOIN employees e ON e.id = cu.referred_by_employee_id
      WHERE w.store_id = ? AND w.delta > 0 AND w.reason LIKE 'top-up%' AND w.ts >= ? AND w.ts < ?
      GROUP BY e.id, e.name ORDER BY amount DESC`, [store, from, to]),
  ]);
  const [paidToday, bills, openPos, stash] = await Promise.all([
    db.one(`SELECT COALESCE(SUM(c.amount),0) AS amount, COUNT(*) AS n FROM receivable_collections c
      JOIN payments p ON p.id = c.payment_id JOIN bills b ON b.id = p.bill_id
      WHERE b.store_id = ? AND c.ts >= ? AND c.ts < ?`, [store, from, to]),
    db.one("SELECT COUNT(*) AS n FROM bills WHERE store_id = ? AND status = 'settled' AND closed_at >= ? AND closed_at < ?", [store, from, to]),
    db.one("SELECT COUNT(*) AS n FROM purchase_orders WHERE store_id = ? AND status IN ('draft','ordered')", [store]).catch(() => ({ n: 0 })),
    db.one("SELECT COUNT(*) AS n FROM stash WHERE store_id = ? AND status = 'stored' AND left_milli > 0", [store]),
  ]);
  const salesRows = num(sales, ['employeeId', 'tables', 'sales', 'comps']);
  const commissionRows = num(commission, ['employeeId', 'amount', 'bills']);
  const tipRows = num(tips, ['employeeId', 'amount', 'n']);
  return {
    from,
    sales: salesRows,
    commission: commissionRows,
    commissionTotal: commissionRows.reduce((a, r) => a + r.amount, 0),
    tips: tipRows,
    comps: num(comps, ['employeeId', 'amount', 'n']),
    credit: {
      unpaid: Number(credit?.unpaid ?? 0), unpaidCount: Number(credit?.unpaidCount ?? 0),
      dailyAmount: Number(credit?.dailyAmount ?? 0), dailyCount: Number(credit?.dailyCount ?? 0),
      paidToday: Number(paidToday?.amount ?? 0), paidCount: Number(paidToday?.n ?? 0),
    },
    inventory: {
      tracked: Number(inventory?.tracked ?? 0), low: Number(inventory?.low ?? 0), out: Number(inventory?.out ?? 0),
      value: Number(inventory?.value ?? 0), openPurchaseOrders: Number(openPos?.n ?? 0),
    },
    accounting: {
      bills: Number(bills?.n ?? 0), revenue: revenue.reduce((a: number, r: any) => a + Number(r.amount), 0),
      byMethod: num(revenue, ['amount', 'n']),
    },
    topupReferral: num(topup, ['employeeId', 'amount', 'n']),
    stashStored: Number(stash?.n ?? 0),
  };
}
