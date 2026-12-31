import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';
import { DomainError } from './db.ts';

export type Role = 'host' | 'waiter' | 'cashier' | 'security' | 'manager' | 'finance' | 'owner';
export type Action =
  | 'booking.create' | 'table.open' | 'order.add' | 'order.gift' | 'order.void'
  | 'bill.discount' | 'bill.settle' | 'stash.write' | 'payroll.read' | 'payroll.write' | 'admin.write' | 'audit.read'
  | 'hq.read' | 'hq.write';

const MANAGERS: Role[] = ['manager', 'owner'];
/** Roles that see every store in the tenant and may switch between them. */
const TENANT_WIDE: Role[] = ['owner', 'finance'];

const PERMISSIONS: Record<Action, Role[]> = {
  'booking.create': ['host', 'cashier', 'manager', 'owner'],
  'table.open': ['host', 'waiter', 'cashier', 'manager', 'owner'],
  'order.add': ['waiter', 'cashier', 'manager', 'owner'],
  'order.gift': MANAGERS,
  'order.void': MANAGERS,
  'bill.discount': MANAGERS,
  'bill.settle': ['cashier', 'manager', 'owner'],
  'stash.write': ['waiter', 'cashier', 'manager', 'owner'],
  'payroll.read': ['finance', 'owner'],
  'payroll.write': ['finance', 'owner'],
  'admin.write': MANAGERS,
  'audit.read': ['manager', 'finance', 'owner'],
  'hq.read': ['finance', 'owner'],
  'hq.write': ['owner'],
};

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Only the SHA-256 of a session token is stored (column sessions.token), so a database leak does not hand out live logins. */
export const hashSessionToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const DUMMY_PIN_HASH = hashPin('timing-equaliser');

export interface Actor { id: number; name: string; role: Role; tenantId: number; storeId: number }

export function whoOf(a: Actor) {
  return { tenantId: a.tenantId, storeId: a.storeId, actorId: a.id };
}

export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pin, salt, 32).toString('hex')}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), 32);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function isTenantWide(role: Role): boolean {
  return TENANT_WIDE.includes(role);
}

export async function login(db: Db, company: string, username: string, pin: string, storeId?: number): Promise<{ token: string; actor: Actor }> {
  // Company code is optional (Zen: just ID + PIN): a blank company resolves the
  // company from the username. Usernames are only unique per tenant, so when
  // several companies share an ID, only a single PIN match may log in; an
  // ambiguous match fails with the same generic error (supplying the company
  // code, still accepted for backward compatibility, disambiguates).
  const companyCode = company.trim();
  const candidates = companyCode
    ? await db.all(
      `SELECT e.* FROM employees e JOIN tenants t ON t.id = e.tenant_id
       WHERE lower(t.code) = lower(?) AND lower(e.username) = lower(?) AND e.active AND t.active`, [companyCode, username.trim()])
    : await db.all(
      `SELECT e.* FROM employees e JOIN tenants t ON t.id = e.tenant_id
       WHERE lower(e.username) = lower(?) AND e.active AND t.active ORDER BY e.id LIMIT 20`, [username.trim()]);
  // Always run scrypt, even for an unknown user, so response time does not reveal which usernames exist.
  if (!candidates.length) verifyPin(pin, DUMMY_PIN_HASH);
  const matches = candidates.filter((c: any) => verifyPin(pin, c.pin_hash));
  const e = matches.length === 1 ? matches[0] : undefined;
  if (!e) throw new DomainError("invalid credentials", 401);

  let chosen: number | undefined = e.store_id ?? undefined;
  if (chosen === undefined) {
    // tenant-wide staff: requested store, else the tenant's first active store
    const s = storeId
      ? await db.one("SELECT id FROM stores WHERE id = ? AND tenant_id = ? AND active", [storeId, e.tenant_id])
      : await db.one("SELECT id FROM stores WHERE tenant_id = ? AND active ORDER BY id LIMIT 1", [e.tenant_id]);
    if (!s) throw new DomainError("no accessible store", 403);
    chosen = s.id;
  }
  return startStaffSession(db, e, chosen!);
}

async function startStaffSession(db: Db, e: any, storeId: number): Promise<{ token: string; actor: Actor }> {
  const token = randomBytes(24).toString("hex");
  await db.run("INSERT INTO sessions (token, employee_id, store_id, expires_at) VALUES (?,?,?,?)", [hashSessionToken(token), e.id, storeId, Date.now() + SESSION_TTL_MS]);
  return { token, actor: { id: e.id, name: e.name, role: e.role, tenantId: e.tenant_id, storeId } };
}

async function sessionForEmployee(db: Db, e: any): Promise<{ token: string; actor: Actor }> {
  let chosen: number | undefined = e.store_id ?? undefined;
  if (chosen === undefined) {
    const s = await db.one("SELECT id FROM stores WHERE tenant_id = ? AND active ORDER BY id LIMIT 1", [e.tenant_id]);
    if (!s) throw new DomainError("no accessible store", 403);
    chosen = s.id;
  }
  return startStaffSession(db, e, chosen);
}

// ---- Staff WeChat mini-program login (商家后台, no web ID+PIN after binding) ----
const MP_CODE_TTL_MS = 5 * 60 * 1000;
const mpCodeHash = (code: string) => createHash('sha256').update(code).digest('hex');

async function issueMpCode(db: Db, kind: 'session' | 'bind' | 'poll', appId: string, openid: string, employeeId?: number, ttlMs = MP_CODE_TTL_MS): Promise<string> {
  const code = randomBytes(24).toString('hex');
  await db.run('DELETE FROM staff_mp_codes WHERE expires_at <= ?', [Date.now()]);
  await db.run('INSERT INTO staff_mp_codes (code_hash, kind, employee_id, appid, openid, expires_at) VALUES (?,?,?,?,?,?)',
    [mpCodeHash(code), kind, employeeId ?? null, appId, openid, Date.now() + ttlMs]);
  return code;
}

/** wx.login profile -> bound staff: one-time session code for the web-view; unbound: one-time bind code. */
export async function staffMpLogin(db: Db, appId: string, openid: string): Promise<{ bound: boolean; code: string; status: string }> {
  const e = await db.one(
    `SELECT e.* FROM employees e JOIN tenants t ON t.id = e.tenant_id
     WHERE e.wechat_mp_appid = ? AND e.wechat_mp_openid = ? AND e.active AND t.active`, [appId, openid]);
  const customerId = await ensureCustomer(db, appId, openid);
  if (e) { if (!e.customer_id) await db.run('UPDATE employees SET customer_id=? WHERE id=?',[customerId,e.id]);
    return { bound: true, status:'approved', code: await issueMpCode(db, 'session', appId, openid, e.id) }; }
  const pending = await db.one("SELECT id FROM staff_joins WHERE wechat_mp_appid=? AND wechat_mp_openid=? AND status='pending'",[appId,openid]);
  return { bound: false, status: pending?'pending':'guest', code: await issueMpCode(db, 'bind', appId, openid) };
}

export async function exchangeStaffMpSession(db: Db, code: string): Promise<{ token: string; actor: Actor }> {
  if (typeof code !== 'string' || !/^[0-9a-f]{48}$/.test(code)) throw new DomainError('invalid code', 401);
  const row = await db.one("DELETE FROM staff_mp_codes WHERE code_hash = ? AND kind = 'session' AND expires_at > ? RETURNING employee_id", [mpCodeHash(code), Date.now()]);
  if (!row) throw new DomainError('code expired, reopen 商家后台', 401);
  const e = await db.one(
    `SELECT e.* FROM employees e JOIN tenants t ON t.id = e.tenant_id WHERE e.id = ? AND e.active AND t.active`, [row.employee_id]);
  if (!e) throw new DomainError('unauthenticated', 401);
  return sessionForEmployee(db, e);
}

/** Signed-in staff binds this WeChat to their account (first 商家后台 open, ID+PIN once). */
async function ensureCustomer(db: Db, appId: string, openid: string): Promise<number> {
  const found = await db.one("SELECT customer_id FROM customer_identities WHERE provider='wechat' AND app_id=? AND subject=?",[appId,openid]);
  if (found) return Number(found.customer_id);
  return db.tx(async(t)=>{
    const id=await t.insert("INSERT INTO customers (display_name, created_at, last_seen_at) VALUES ('',?,?)",[Date.now(),Date.now()]);
    await t.run("INSERT INTO customer_identities (customer_id,provider,app_id,subject,created_at) VALUES (?,'wechat',?,?,?) ON CONFLICT DO NOTHING",[id,appId,openid,Date.now()]);
    const r=await t.one("SELECT customer_id FROM customer_identities WHERE provider='wechat' AND app_id=? AND subject=?",[appId,openid]);
    return Number(r.customer_id);
  });
}
/** Same WeChat user asks for staff role: pending request, admin approval only. No second ID/PIN. */
export async function requestStaffMp(db: Db, code: string, name: string): Promise<{status:string; pollCode:string}> {
  if (typeof code!=='string'||!/^[0-9a-f]{48}$/.test(code)) throw new DomainError('invalid code',401);
  const row=await db.one("DELETE FROM staff_mp_codes WHERE code_hash=? AND kind='bind' AND expires_at>? RETURNING appid,openid",[mpCodeHash(code),Date.now()]);
  if(!row) throw new DomainError('code expired, reopen 商家后台',401);
  const pollCode=await issueMpCode(db,'poll',row.appid,row.openid,undefined,24*60*60*1000);
  if(await db.one('SELECT id FROM employees WHERE wechat_mp_appid=? AND wechat_mp_openid=? AND active',[row.appid,row.openid])) return {status:'approved',pollCode};
  const pending=await db.one("SELECT id FROM staff_joins WHERE wechat_mp_appid=? AND wechat_mp_openid=? AND status='pending'",[row.appid,row.openid]);
  if(pending) return {status:'pending',pollCode};
  const customerId=await ensureCustomer(db,row.appid,row.openid);
  const clean=(name||'').trim().slice(0,60)||'WeChat user';
  const username='wx'+createHash('sha256').update(row.appid+row.openid).digest('hex').slice(0,12);
  await db.run(`INSERT INTO staff_joins (name,username,phone,pin_hash,status,created_at,customer_id,wechat_mp_appid,wechat_mp_openid)
    VALUES (?,?,?,?,'pending',?,?,?,?)`,[clean,username,'',hashPin(randomBytes(18).toString('hex')),Date.now(),customerId,row.appid,row.openid]);
  return {status:'pending',pollCode};
}
/** Pending screen polls this: still waiting, rejected, or approved -> session (poll code consumed). */
export async function staffMpStatus(db: Db, code: string): Promise<{status:string; token?:string; actor?:Actor}> {
  if (typeof code!=='string'||!/^[0-9a-f]{48}$/.test(code)) throw new DomainError('invalid code',401);
  const row=await db.one("SELECT appid,openid FROM staff_mp_codes WHERE code_hash=? AND kind='poll' AND expires_at>?",[mpCodeHash(code),Date.now()]);
  if(!row) throw new DomainError('code expired, reopen 商家后台',401);
  const e=await db.one(`SELECT e.* FROM employees e JOIN tenants t ON t.id=e.tenant_id
    WHERE e.wechat_mp_appid=? AND e.wechat_mp_openid=? AND e.active AND t.active`,[row.appid,row.openid]);
  if(e){ await db.run("DELETE FROM staff_mp_codes WHERE code_hash=? AND kind='poll'",[mpCodeHash(code)]);
    const sess=await sessionForEmployee(db,e); return {status:'approved',...sess}; }
  const j=await db.one("SELECT status FROM staff_joins WHERE wechat_mp_appid=? AND wechat_mp_openid=? ORDER BY id DESC LIMIT 1",[row.appid,row.openid]);
  return {status: j?.status==='rejected' ? 'rejected' : 'pending'};
}
export async function bindStaffMp(db: Db, actor: Actor, code: string): Promise<{ ok: true }> {
  if (typeof code !== 'string' || !/^[0-9a-f]{48}$/.test(code)) throw new DomainError('invalid code', 401);
  const row = await db.one("DELETE FROM staff_mp_codes WHERE code_hash = ? AND kind = 'bind' AND expires_at > ? RETURNING appid, openid", [mpCodeHash(code), Date.now()]);
  if (!row) throw new DomainError('bind code expired, reopen 商家后台', 401);
  const other = await db.one('SELECT id FROM employees WHERE wechat_mp_appid = ? AND wechat_mp_openid = ? AND id <> ?', [row.appid, row.openid, actor.id]);
  if (other) throw new DomainError('this WeChat is already bound to another staff account', 409);
  const customerId=await ensureCustomer(db,row.appid,row.openid);
  await db.run('UPDATE employees SET wechat_mp_appid=?,wechat_mp_openid=?,wechat_mp_bound_at=?,customer_id=? WHERE id=?',[row.appid,row.openid,Date.now(),customerId,actor.id]);
  return { ok: true };
}

export async function actorFromToken(db: Db, token: string | undefined): Promise<Actor> {
  if (!token) throw new DomainError('unauthenticated', 401);
  const r = await db.one(
    `SELECT e.id, e.name, e.role, e.tenant_id, s.store_id FROM sessions s JOIN employees e ON e.id = s.employee_id
     JOIN tenants t ON t.id = e.tenant_id WHERE s.token = ? AND s.expires_at > ? AND e.active AND t.active`, [hashSessionToken(token), Date.now()]);
  if (!r) throw new DomainError('unauthenticated', 401);
  return { id: r.id, name: r.name, role: r.role, tenantId: r.tenant_id, storeId: r.store_id };
}

/** True when the bearer token is a live staff or guest session. Used to decide how to rate-limit a caller, never to authorise. */
export async function isLiveSession(db: Db, token: string): Promise<boolean> {
  const now = Date.now();
  const staff = await db.one('SELECT 1 AS x FROM sessions WHERE token = ? AND expires_at > ?', [hashSessionToken(token), now]);
  if (staff) return true;
  const guest = await db.one('SELECT 1 AS x FROM guest_sessions WHERE token_hash = ? AND expires_at > ?', [hashSessionToken(token), now]);
  return Boolean(guest);
}

/** Tenant-wide roles move their session between stores; store staff cannot. */
export async function switchStore(db: Db, token: string, actor: Actor, storeId: number): Promise<Actor> {
  if (!isTenantWide(actor.role)) throw new DomainError('this role is pinned to one store', 403);
  const s = await db.one('SELECT id FROM stores WHERE id = ? AND tenant_id = ? AND active', [storeId, actor.tenantId]);
  if (!s) throw new DomainError('store not found', 404);
  await db.run('UPDATE sessions SET store_id = ? WHERE token = ?', [storeId, hashSessionToken(token)]);
  return { ...actor, storeId };
}

export function can(actor: Actor, action: Action): boolean {
  return PERMISSIONS[action].includes(actor.role);
}

export function require_(actor: Actor, action: Action): void {
  if (!can(actor, action)) throw new DomainError(`role ${actor.role} may not ${action}`, 403);
}
