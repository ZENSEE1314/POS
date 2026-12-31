import { randomInt } from 'node:crypto';
import type { Db } from './db.ts';
import { audit } from './db.ts';
import { hashPin } from './auth.ts';
import type { Role } from './auth.ts';
import { applyGuestPreset } from './business.ts';

/**
 * Safe training tenant for production: a separate, unlisted company (`test`) with its own
 * store, tables, products and training accounts that can all see/use admin features. Nothing here touches a real tenant's
 * bills, stock, members or reports (every query in the app is tenant/store scoped).
 * PINs are random and returned once by the platform-admin endpoint; calling it again
 * resets every test PIN and signs the test accounts out. Never use published demo PINs.
 */
export const TEST_COMPANY_CODE = 'test';

// Zen: every test user must be able to see admin features. Owner is the only role with
// every admin/payroll/HQ permission, so all training accounts are owners *inside the
// isolated `test` tenant only*. Usernames keep the job label for training; real tenants'
// roles/permissions (src/auth.ts) are unchanged.
const TEST_ROLES: Array<{ username: string; name: string; role: Role; tenantWide: boolean }> = [
  { username: 'test.owner', name: 'TEST Owner (Admin)', role: 'owner', tenantWide: true },
  { username: 'test.finance', name: 'TEST Finance (Admin)', role: 'owner', tenantWide: true },
  { username: 'test.manager', name: 'TEST Manager (Admin)', role: 'owner', tenantWide: true },
  { username: 'test.cashier', name: 'TEST Cashier (Admin)', role: 'owner', tenantWide: true },
  { username: 'test.waiter', name: 'TEST Waiter (Admin)', role: 'owner', tenantWide: true },
  { username: 'test.host', name: 'TEST Host (Admin)', role: 'owner', tenantWide: true },
];

const TEST_TABLES: Array<[string, string, string, number]> = [
  ['TEST-T1', 'Test Floor', 'bar', 4], ['TEST-T2', 'Test Floor', 'bar', 4],
  ['TEST-B1', 'Test Booth', 'booth', 6], ['TEST-VIP1', 'Test Room', 'room', 10],
];
// Prices in fen, deliberately tiny and clearly labelled; settle test bills in cash only.
const TEST_PRODUCTS: Array<[string, string, number, number]> = [
  ['TEST Beer', 'beer', 100, 999], ['TEST Spirits', 'spirits', 200, 99],
  ['TEST Food Platter', 'food', 100, 99], ['TEST Mixer', 'food', 50, 999],
];

const newPin = () => String(randomInt(100000, 1000000));

export interface TestAccount { username: string; name: string; role: Role; pin: string }
export interface TestTenant { company: string; tenantId: number; storeId: number; accounts: TestAccount[]; guestPath: string; note: string }

/** Creates the test tenant if missing, otherwise resets it to a clean training state. Idempotent. */
export async function ensureTestTenant(db: Db): Promise<TestTenant> {
  return db.tx(async (t) => {
    let tenant = await t.one('SELECT id FROM tenants WHERE lower(code) = ?', [TEST_COMPANY_CODE]);
    let tenantId: number;
    let storeId: number;
    if (!tenant) {
      tenantId = await t.insert(
        "INSERT INTO tenants (name, code, created_at, business_type, listed) VALUES (?,?,?,'bar',FALSE)",
        ['TEST — NightPOS Training (not a real venue)', TEST_COMPANY_CODE, Date.now()]);
      await applyGuestPreset(t, tenantId, 'bar');
      storeId = await t.insert(
        "INSERT INTO stores (tenant_id, name, code, created_at, city, address) VALUES (?,?,'TEST',?,'Test','Test only — no real orders')",
        [tenantId, 'TEST Store', Date.now()]);
    } else {
      tenantId = Number(tenant.id);
      // A tenant someone else already created with code `test` must never be hijacked:
      // only reset it when it is recognisably ours (unlisted + TEST store).
      const store = await t.one("SELECT id FROM stores WHERE tenant_id = ? AND code = 'TEST' ORDER BY id LIMIT 1", [tenantId]);
      const row = await t.one('SELECT listed, name FROM tenants WHERE id = ?', [tenantId]);
      if (!store || row?.listed !== false || !String(row?.name ?? '').startsWith('TEST')) {
        throw new Error('company code "test" is already used by a real company; rename it or pick another code before creating the test tenant');
      }
      storeId = Number(store.id);
      await t.run('UPDATE tenants SET active = TRUE, listed = FALSE WHERE id = ?', [tenantId]);
      await t.run('UPDATE stores SET active = TRUE WHERE id = ?', [storeId]);
    }

    // Tables/products: add any missing, never delete (old test bills may reference them).
    for (const [name, zone, kind, capacity] of TEST_TABLES) {
      if (!(await t.one('SELECT 1 AS x FROM dining_tables WHERE store_id = ? AND name = ?', [storeId, name]))) {
        await t.run('INSERT INTO dining_tables (store_id, name, zone, kind, capacity, min_spend, table_fee) VALUES (?,?,?,?,?,0,0)',
          [storeId, name, zone, kind, capacity]);
      }
    }
    for (const [name, category, price, stock] of TEST_PRODUCTS) {
      if (!(await t.one('SELECT 1 AS x FROM products WHERE store_id = ? AND name = ?', [storeId, name]))) {
        await t.run('INSERT INTO products (store_id, name, category, price, stock) VALUES (?,?,?,?,?)', [storeId, name, category, price, stock]);
      } else {
        await t.run('UPDATE products SET stock = ? WHERE store_id = ? AND name = ? AND stock < ?', [stock, storeId, name, stock]);
      }
    }

    const accounts: TestAccount[] = [];
    for (const a of TEST_ROLES) {
      const pin = newPin();
      const existing = await t.one('SELECT id FROM employees WHERE tenant_id = ? AND lower(username) = ?', [tenantId, a.username]);
      if (existing) {
        await t.run('UPDATE employees SET name = ?, role = ?, store_id = ?, pin_hash = ?, active = TRUE WHERE id = ?',
          [a.name, a.role, a.tenantWide ? null : storeId, hashPin(pin), existing.id]);
        await t.run('DELETE FROM sessions WHERE employee_id = ?', [existing.id]);
      } else {
        await t.insert('INSERT INTO employees (tenant_id, store_id, name, role, pin_hash, username) VALUES (?,?,?,?,?,?)',
          [tenantId, a.tenantWide ? null : storeId, a.name, a.role, hashPin(pin), a.username]);
      }
      accounts.push({ username: a.username, name: a.name, role: a.role, pin });
    }
    await audit(t, { tenantId, storeId }, 'test_tenant.reset', 'tenant', tenantId, { accounts: accounts.map((a) => a.username) });
    return {
      company: TEST_COMPANY_CODE, tenantId, storeId, accounts,
      guestPath: `/g/${TEST_COMPANY_CODE}`,
      note: 'All test accounts can see/use admin features inside the test tenant only. PINs shown once — calling again resets them. Settle test bills in CASH only (online pay is real money). Deactivate with POST /platform/companies/test/active {"active":false}.',
    };
  });
}
