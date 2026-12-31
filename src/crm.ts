// CRM: every WeChat sign-up is recorded (name, verified phone, email, WeChat
// openid/unionid) per company, with explicit per-channel marketing consent.
// Broadcasts queue one delivery per consented contact and send through the
// channel's provider when one is configured; with no provider the queue waits
// (status stays 'queued' with a note) instead of pretending anything was sent.
//
// Channel realities, enforced here:
//  - WeChat: mini programs cannot message freely. A subscribe message needs a
//    template approved in the WeChat backend AND the user's consent grant for
//    that template; one grant = one send (credits below).
//  - SMS: Aliyun needs an approved sign + marketing template code.
//  - Email: sent through EMAIL_WEBHOOK_URL (any mail service webhook); only
//    verified addresses are mailed.
import { createHash, randomInt } from 'node:crypto';
import type { Db } from './db.ts';
import { audit, DomainError } from './db.ts';
import type { Actor } from './auth.ts';
import { require_, whoOf } from './auth.ts';
import type { MiniProgramLogin } from './guest/identity.ts';
import type { SmsSender } from './guest/sms.ts';
import { fetchWithTimeout } from './payments/http.ts';

export type CrmChannel = 'wechat' | 'sms' | 'email';
export const CRM_CHANNELS: CrmChannel[] = ['wechat', 'sms', 'email'];

export interface CrmConsent { wechat?: boolean; sms?: boolean; email?: boolean }
export interface CrmProfileInput {
  name?: unknown; email?: unknown; avatarUrl?: unknown;
  dob?: unknown; gender?: unknown; region?: unknown; language?: unknown;
  consent?: CrmConsent;
  /** Subscribe-template grants from wx.requestSubscribeMessage: templateId -> accept/reject/ban. */
  subscribe?: Record<string, string>;
}

export interface CrmSenders {
  miniProgram?: MiniProgramLogin;
  sms?: SmsSender;
  /** Approved Aliyun marketing template code (ALIYUN_SMS_BROADCAST_TEMPLATE_CODE). */
  smsTemplateCode?: string;
  /** Approved WeChat subscribe template id (WECHAT_MP_SUBSCRIBE_TEMPLATE_ID). */
  wechatTemplateId?: string;
  /** Mail service webhook (EMAIL_WEBHOOK_URL); POST {to, subject, text, from}. */
  emailWebhookUrl?: string;
  emailFrom?: string;
  /** Mock mode: providers simulate sends so the whole flow is testable. */
  isMock?: boolean;
}

const MAX_NAME = 40;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_CODE_TTL_MS = 10 * 60_000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const LIST_LIMIT = 500;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function cleanEmail(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(s) || s.length > 120) throw new DomainError('enter a valid email address', 422);
  return s;
}

async function tenantIdByCode(db: Db, company: unknown): Promise<number | null> {
  if (typeof company !== 'string' || !company.trim()) return null;
  const t = await db.one('SELECT id FROM tenants WHERE lower(code) = lower(?)', [company.trim()]);
  return t ? Number(t.id) : null;
}

/** Auto-names shown until a real nickname is captured; still counts as missing. */
export const isPlaceholderName = (name: unknown): boolean =>
  typeof name !== 'string' || !name.trim() || /^会员\d{4}$/.test(name.trim()) || /^微信会员/.test(name.trim());

export function cleanDob(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  const now = new Date(); const age = now.getUTCFullYear() - +m[1];
  return d.getTime() <= now.getTime() && age <= 120 ? s : null;
}
export const cleanGender = (v: unknown): string =>
  ['male','female','other'].includes(String(v)) ? String(v) : '';
const cleanText = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const CN_MOBILE = /^1[3-9]\d{9}$/;
const cleanPhone = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.replace(/[\s\-().]/g, '').replace(/^\+?86(?=1\d{10}$)/, '') : '';
  return CN_MOBILE.test(s) ? s : null;
};

/**
 * Backfills blank profile fields from everything already known about this
 * person: CRM contacts at other venues, their staff record (same WeChat),
 * member wallet name, past bookings. wx.login alone gives only an openid,
 * so a guest who entered via 进入会员服务 (never tapped one-tap sign-up)
 * used to stay "guest / Not verified" forever even though the system knew
 * them as staff or from an earlier sign-up. Never overwrites real data;
 * a placeholder auto-name is replaced by a real one, and when nothing is
 * known yet an auto-name is set so Me/CRM never show a blank guest.
 */
export async function backfillCustomerProfile(db: Db, customerId: number): Promise<void> {
  const c = await db.one(
    'SELECT display_name, phone, email, email_verified_at, avatar_url, dob, gender, region, language FROM customers WHERE id = ?', [customerId]);
  if (!c) return;
  const contacts = await db.all(
    `SELECT name, phone, email, email_verified_at, avatar_url, dob, gender, region, language FROM crm_contacts
     WHERE customer_id = ? ORDER BY last_seen_at DESC`, [customerId]).catch(() => []);
  const staff = await db.one(
    `SELECT e.name, e.phone FROM employees e WHERE e.customer_id = ?
        OR (e.wechat_mp_openid IS NOT NULL AND e.wechat_mp_openid IN
            (SELECT subject FROM customer_identities WHERE customer_id = ? AND provider = 'wechat'))
     ORDER BY e.active DESC, e.id LIMIT 1`, [customerId, customerId]).catch(() => null);
  const booking = await db.one(
    `SELECT name, phone FROM bookings WHERE customer_id = ? AND (name <> '' OR phone <> '')
     ORDER BY created_at DESC LIMIT 1`, [customerId]).catch(() => null);
  const knownPhone = cleanPhone(c.phone)
    ?? contacts.map((x: any) => cleanPhone(x.phone)).find(Boolean)
    ?? cleanPhone(staff?.phone) ?? cleanPhone(booking?.phone) ?? null;
  const member = knownPhone
    ? await db.one("SELECT name FROM members WHERE phone = ? AND name <> '' ORDER BY id LIMIT 1", [knownPhone]).catch(() => null)
    : null;
  const realName = [c.display_name, ...contacts.map((x: any) => x.name), staff?.name, member?.name, booking?.name]
    .find((n) => typeof n === 'string' && n.trim() && !isPlaceholderName(n))?.trim().slice(0, MAX_NAME);
  const emailRow = contacts.find((x: any) => x.email);
  const avatar = c.avatar_url || contacts.find((x: any) => x.avatar_url)?.avatar_url || '';
  const dob = cleanDob(c.dob) ?? contacts.map((x: any) => cleanDob(x.dob)).find(Boolean) ?? null;
  const gender = cleanGender(c.gender) || contacts.map((x: any) => cleanGender(x.gender)).find(Boolean) || '';
  const region = c.region || contacts.find((x: any) => x.region)?.region || '';
  const language = c.language || contacts.find((x: any) => x.language)?.language || '';
  const openid = (await db.one(
    "SELECT subject FROM customer_identities WHERE customer_id = ? AND provider = 'wechat' ORDER BY id LIMIT 1",
    [customerId]).catch(() => null))?.subject as string | undefined;
  const name = realName
    ?? (knownPhone ? `会员${knownPhone.slice(-4)}` : openid ? `微信会员${openid.slice(-4)}` : c.display_name || '');
  // Only claim the phone as verified when no other account owns it; a clash
  // is resolved by the getPhoneNumber merge path, not by guessing here.
  let phone = c.phone as string | null;
  if (!phone && knownPhone) {
    const owner = await db.one('SELECT id FROM customers WHERE phone = ? AND id <> ?', [knownPhone, customerId]);
    if (!owner) phone = knownPhone;
  }
  await db.run(
    `UPDATE customers SET display_name = ?, phone = ?, email = COALESCE(email, ?),
       email_verified_at = COALESCE(email_verified_at, ?), avatar_url = ?,
       dob = COALESCE(dob, ?), gender = CASE WHEN gender = '' THEN ? ELSE gender END,
       region = CASE WHEN region = '' THEN ? ELSE region END,
       language = CASE WHEN language = '' THEN ? ELSE language END
     WHERE id = ?`,
    [name, phone, emailRow?.email ?? null, emailRow?.email_verified_at ?? null, avatar, dob, gender, region, language, customerId]);
  // Every venue contact of this person shows the same completed profile.
  await db.run(
    `UPDATE crm_contacts SET name = CASE WHEN ? <> '' THEN ? ELSE name END,
       phone = COALESCE(?, phone), email = COALESCE(email, ?),
       email_verified_at = COALESCE(email_verified_at, ?),
       avatar_url = CASE WHEN ? <> '' THEN ? ELSE avatar_url END,
       dob = COALESCE(dob, ?), gender = CASE WHEN gender = '' THEN ? ELSE gender END,
       region = CASE WHEN region = '' THEN ? ELSE region END,
       language = CASE WHEN language = '' THEN ? ELSE language END
     WHERE customer_id = ?`,
    [name, name, phone, emailRow?.email ?? null, emailRow?.email_verified_at ?? null, avatar, avatar, dob, gender, region, language, customerId])
    .catch(() => { /* pre-migration-40 database in a test double */ });
}

/**
 * Records/refreshes the CRM contact for a customer. Called on WeChat sign-in
 * (company known from the entry link, else platform row tenant_id NULL) and
 * whenever the guest saves profile/consent. Never downgrades known data:
 * empty inputs keep what is already recorded; consent only changes when the
 * caller passes it explicitly.
 */
export async function recordCrmContact(
  db: Db, customerId: number,
  opts: { company?: unknown; tenantId?: number | null; source?: string; consent?: CrmConsent } = {},
): Promise<void> {
  const tenantId = opts.tenantId !== undefined ? opts.tenantId : await tenantIdByCode(db, opts.company);
  await backfillCustomerProfile(db, customerId);
  const c = await db.one(
    `SELECT cu.display_name, cu.phone, cu.email, cu.email_verified_at, cu.avatar_url, cu.dob, cu.gender, cu.region, cu.language,
            (SELECT subject FROM customer_identities WHERE customer_id = cu.id AND provider = 'wechat' ORDER BY id LIMIT 1) AS openid,
            (SELECT union_id FROM customer_identities WHERE customer_id = cu.id AND provider = 'wechat' ORDER BY id LIMIT 1) AS union_id
     FROM customers cu WHERE cu.id = ?`, [customerId]);
  if (!c) return;
  const now = Date.now();
  const consent = opts.consent;
  await db.tx(async (t) => {
    const existing = await t.one(
      tenantId === null
        ? 'SELECT * FROM crm_contacts WHERE customer_id = ? AND tenant_id IS NULL FOR UPDATE'
        : 'SELECT * FROM crm_contacts WHERE customer_id = ? AND tenant_id = ? FOR UPDATE',
      tenantId === null ? [customerId] : [customerId, tenantId]);
    // A venue contact inherits consent already given at platform sign-up.
    const platform = !existing && tenantId !== null
      ? await t.one('SELECT * FROM crm_contacts WHERE customer_id = ? AND tenant_id IS NULL', [customerId])
      : null;
    const pick = (channel: CrmChannel): boolean => {
      if (consent && typeof consent[channel] === 'boolean') return consent[channel]!;
      if (existing) return Boolean(existing[`consent_${channel}`]);
      if (platform) return Boolean(platform[`consent_${channel}`]);
      return false;
    };
    const values = {
      name: c.display_name || existing?.name || platform?.name || '',
      avatarUrl: c.avatar_url || existing?.avatar_url || platform?.avatar_url || '',
      phone: c.phone ?? existing?.phone ?? platform?.phone ?? null,
      email: c.email ?? existing?.email ?? platform?.email ?? null,
      emailVerifiedAt: c.email_verified_at ?? existing?.email_verified_at ?? platform?.email_verified_at ?? null,
      openid: c.openid ?? existing?.wechat_openid ?? platform?.wechat_openid ?? null,
      unionId: c.union_id ?? existing?.wechat_unionid ?? platform?.wechat_unionid ?? null,
      dob: cleanDob(c.dob) ?? cleanDob(existing?.dob) ?? cleanDob(platform?.dob) ?? null,
      gender: cleanGender(c.gender) || cleanGender(existing?.gender) || cleanGender(platform?.gender),
      region: c.region || existing?.region || platform?.region || '',
      language: c.language || existing?.language || platform?.language || '',
      wechat: pick('wechat'), sms: pick('sms'), emailConsent: pick('email'),
    };
    const consentAt = consent ? now : (existing?.consent_at ?? platform?.consent_at ?? null);
    if (existing) {
      await t.run(
        `UPDATE crm_contacts SET name = ?, avatar_url = ?, phone = ?, email = ?, email_verified_at = ?, wechat_openid = ?,
           wechat_unionid = ?, dob = ?, gender = ?, region = ?, language = ?, consent_wechat = ?, consent_sms = ?, consent_email = ?, consent_at = ?,
           source = CASE WHEN ? <> '' THEN ? ELSE source END, updated_at = ?, last_seen_at = ?
         WHERE id = ?`,
        [values.name, values.avatarUrl, values.phone, values.email, values.emailVerifiedAt, values.openid, values.unionId,
          values.dob, values.gender, values.region, values.language, values.wechat, values.sms, values.emailConsent, consentAt,
          opts.source ?? '', opts.source ?? '', now, now, existing.id]);
    } else {
      await t.run(
        `INSERT INTO crm_contacts (tenant_id, customer_id, name, avatar_url, phone, email, email_verified_at,
           wechat_openid, wechat_unionid, dob, gender, region, language, source, consent_wechat, consent_sms, consent_email, consent_at,
           created_at, updated_at, last_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [tenantId, customerId, values.name, values.avatarUrl, values.phone, values.email, values.emailVerifiedAt,
          values.openid, values.unionId, values.dob, values.gender, values.region, values.language, opts.source ?? '', values.wechat, values.sms, values.emailConsent,
          consentAt, now, now, now]);
    }
  });
}

/** What the guest sees about their own CRM profile + what is still missing. */
export async function crmProfile(db: Db, customerId: number, company?: unknown) {
  await backfillCustomerProfile(db, customerId);
  const tenantId = await tenantIdByCode(db, company);
  const contact = await db.one(
    tenantId === null
      ? 'SELECT * FROM crm_contacts WHERE customer_id = ? ORDER BY (tenant_id IS NULL) DESC, last_seen_at DESC LIMIT 1'
      : 'SELECT * FROM crm_contacts WHERE customer_id = ? AND (tenant_id = ? OR tenant_id IS NULL) ORDER BY (tenant_id IS NULL) ASC LIMIT 1',
    tenantId === null ? [customerId] : [customerId, tenantId]);
  const c = await db.one('SELECT display_name, phone, email, email_verified_at, avatar_url, dob, gender, region, language FROM customers WHERE id = ?', [customerId]);
  return {
    name: c?.display_name ?? '', phone: c?.phone ?? null,
    email: c?.email ?? null, emailVerified: Boolean(c?.email_verified_at),
    avatarUrl: c?.avatar_url ?? '', dob: c?.dob ?? null, gender: c?.gender ?? '',
    region: c?.region ?? '', language: c?.language ?? '',
    wechatId: contact?.wechat_openid ?? null,
    consent: {
      wechat: Boolean(contact?.consent_wechat), sms: Boolean(contact?.consent_sms), email: Boolean(contact?.consent_email),
    },
    missing: [
      ...(isPlaceholderName(c?.display_name) ? ['name'] : []),
      ...(!c?.avatar_url ? ['avatar'] : []),
      ...(!c?.phone ? ['phone'] : []),
      ...(!c?.email ? ['email'] : !c?.email_verified_at ? ['emailVerify'] : []),
      ...(!c?.dob ? ['dob'] : []),
    ],
  };
}

/** Guest saves name/email/avatar + marketing consent (the sign-up form in the mini program). */
export async function saveCrmProfile(db: Db, customerId: number, company: unknown, input: CrmProfileInput) {
  if (typeof input.name === 'string' && input.name.trim()) {
    await db.run('UPDATE customers SET display_name = ? WHERE id = ?', [input.name.trim().slice(0, MAX_NAME), customerId]);
  }
  if (typeof input.avatarUrl === 'string' && input.avatarUrl.trim()) {
    await db.run('UPDATE customers SET avatar_url = ? WHERE id = ?', [input.avatarUrl.trim().slice(0, 500), customerId]);
  }
  if (input.email !== undefined && input.email !== null && String(input.email).trim() !== '') {
    const email = cleanEmail(input.email);
    const cur = await db.one('SELECT email FROM customers WHERE id = ?', [customerId]);
    if (cur?.email !== email) {
      await db.run('UPDATE customers SET email = ?, email_verified_at = NULL WHERE id = ?', [email, customerId]);
    }
  }
  const dob = cleanDob(input.dob);
  if (input.dob !== undefined && String(input.dob).trim() !== '' && !dob) throw new DomainError('enter a valid date of birth', 422);
  if (dob) await db.run('UPDATE customers SET dob = ? WHERE id = ?', [dob, customerId]);
  const gender = cleanGender(input.gender);
  if (gender) await db.run('UPDATE customers SET gender = ? WHERE id = ?', [gender, customerId]);
  const region = cleanText(input.region, 80);
  if (region) await db.run('UPDATE customers SET region = ? WHERE id = ?', [region, customerId]);
  const language = cleanText(input.language, 20);
  if (language) await db.run('UPDATE customers SET language = ? WHERE id = ?', [language, customerId]);
  if (input.subscribe && typeof input.subscribe === 'object') {
    for (const [templateId, result] of Object.entries(input.subscribe)) {
      if (result !== 'accept' || !/^[A-Za-z0-9_-]{8,80}$/.test(templateId)) continue;
      await db.run(
        `INSERT INTO crm_wechat_subscriptions (customer_id, template_id, credits, updated_at) VALUES (?,?,1,?)
         ON CONFLICT (customer_id, template_id) DO UPDATE SET credits = crm_wechat_subscriptions.credits + 1, updated_at = EXCLUDED.updated_at`,
        [customerId, templateId, Date.now()]);
    }
  }
  const consent: CrmConsent = {};
  for (const ch of CRM_CHANNELS) {
    if (typeof input.consent?.[ch] === 'boolean') consent[ch] = input.consent[ch];
  }
  // A subscribe-template grant is also WeChat marketing consent for that template.
  if (input.subscribe && Object.values(input.subscribe).includes('accept') && consent.wechat === undefined) consent.wechat = true;
  await recordCrmContact(db, customerId, { company, source: 'wechat-signup', consent: Object.keys(consent).length ? consent : undefined });
  return crmProfile(db, customerId, company);
}

// WeChat chooseAvatar photos are often 400KB-1MB; the old 300KB cap
// rejected them with a 422 the mini program swallowed, so Me kept the
// initial letter. Accept up to 1.2MB (the MP also compresses first).
const AVATAR_MAX_BYTES = 1200 * 1024;

/**
 * Stores a WeChat chooseAvatar image (sent as a data URL by the mini
 * program) and points customers.avatar_url at the serving route, so Me,
 * the member card and Admin CRM all show the same picture.
 */
export async function saveCustomerAvatar(db: Db, customerId: number, company: unknown, dataUrl: unknown) {
  const m = typeof dataUrl === 'string' ? /^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim()) : null;
  if (!m) throw new DomainError('avatar must be a png, jpeg or webp image', 422);
  const b64 = m[2].replace(/\s+/g, '');
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length || bytes.length > AVATAR_MAX_BYTES) throw new DomainError('avatar image is too large', 422);
  const now = Date.now();
  await db.run(
    `INSERT INTO customer_avatars (customer_id, mime, data, updated_at) VALUES (?,?,?,?)
     ON CONFLICT (customer_id) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [customerId, m[1] === 'image/jpg' ? 'image/jpeg' : m[1], b64, now]);
  await db.run('UPDATE customers SET avatar_url = ? WHERE id = ?', [`/api/guest/avatar/${customerId}?v=${now}`, customerId]);
  await recordCrmContact(db, customerId, { company, source: 'wechat-signup' });
  return crmProfile(db, customerId, company);
}

export async function customerAvatar(db: Db, customerId: number): Promise<{ mime: string; bytes: Buffer }> {
  const row = await db.one('SELECT mime, data FROM customer_avatars WHERE customer_id = ?', [customerId]);
  if (!row) throw new DomainError('avatar not found', 404);
  return { mime: row.mime, bytes: Buffer.from(row.data, 'base64') };
}

/** Sends (or queues) the 6-digit email verification code. Returns devCode only in mock mode. */
export async function requestEmailCode(db: Db, customerId: number, rawEmail: unknown, senders: CrmSenders) {
  const email = cleanEmail(rawEmail);
  const cur = await db.one('SELECT email, email_verified_at FROM customers WHERE id = ?', [customerId]);
  if (cur?.email !== email) await db.run('UPDATE customers SET email = ?, email_verified_at = NULL WHERE id = ?', [email, customerId]);
  const prev = await db.one('SELECT sent_at FROM crm_email_codes WHERE customer_id = ?', [customerId]);
  if (prev && Date.now() - prev.sent_at < 60_000) throw new DomainError('please wait a minute before asking for another code', 429);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const now = Date.now();
  await db.run(
    `INSERT INTO crm_email_codes (customer_id, email, code_hash, attempts, sent_at, expires_at) VALUES (?,?,?,0,?,?)
     ON CONFLICT (customer_id) DO UPDATE SET email = EXCLUDED.email, code_hash = EXCLUDED.code_hash,
       attempts = 0, sent_at = EXCLUDED.sent_at, expires_at = EXCLUDED.expires_at`,
    [customerId, email, sha256(`${customerId}:${email}:${code}`), now, now + EMAIL_CODE_TTL_MS]);
  let delivered = false;
  if (senders.emailWebhookUrl) {
    await sendEmail(senders, email, 'Your verification code 邮箱验证码', `Your code is ${code}. It works for 10 minutes.`);
    delivered = true;
  }
  await recordCrmContact(db, customerId, { source: 'wechat-signup' });
  return { sent: delivered, queued: !delivered, ...(senders.isMock ? { devCode: code } : {}) };
}

export async function verifyEmailCode(db: Db, customerId: number, rawCode: unknown, company?: unknown) {
  const outcome = await db.tx(async (t) => {
    const row = await t.one('SELECT * FROM crm_email_codes WHERE customer_id = ? FOR UPDATE', [customerId]);
    if (!row || row.expires_at < Date.now() || row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) return 'expired';
    if (sha256(`${customerId}:${row.email}:${String(rawCode ?? '').trim()}`) !== row.code_hash) {
      await t.run('UPDATE crm_email_codes SET attempts = attempts + 1 WHERE customer_id = ?', [customerId]);
      return 'wrong';
    }
    await t.run('DELETE FROM crm_email_codes WHERE customer_id = ?', [customerId]);
    await t.run('UPDATE customers SET email = ?, email_verified_at = ? WHERE id = ?', [row.email, Date.now(), customerId]);
    return 'ok';
  });
  if (outcome === 'expired') throw new DomainError('code expired, ask for a new one', 401);
  if (outcome === 'wrong') throw new DomainError('wrong code', 401);
  await recordCrmContact(db, customerId, { company, source: 'wechat-signup' });
  // Keep every venue contact of this customer in step with the verified email.
  await db.run('UPDATE crm_contacts SET email = (SELECT email FROM customers WHERE id = ?), email_verified_at = ? WHERE customer_id = ?',
    [customerId, Date.now(), customerId]);
  return crmProfile(db, customerId, company);
}

async function sendEmail(senders: CrmSenders, to: string, subject: string, text: string): Promise<void> {
  if (!senders.emailWebhookUrl) throw new Error('email provider not configured (EMAIL_WEBHOOK_URL)');
  const res = await fetchWithTimeout(senders.emailWebhookUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to, subject, text, from: senders.emailFrom ?? '' }),
  });
  if (!res.ok) throw new Error(`email webhook ${res.status}`);
}

// ---- admin ----

export function listCrmContacts(db: Db, actor: Actor, search = '') {
  require_(actor, 'admin.write');
  const q = `%${search.trim()}%`;
  return db.all(
    `SELECT id, customer_id AS "customerId", name, avatar_url AS "avatarUrl", phone, email, email_verified_at AS "emailVerifiedAt",
            wechat_openid AS "wechatId", wechat_unionid AS "wechatUnionId", dob, gender, region, language, source,
            consent_wechat AS "consentWechat", consent_sms AS "consentSms", consent_email AS "consentEmail",
            created_at AS "createdAt", last_seen_at AS "lastSeenAt"
     FROM crm_contacts WHERE tenant_id = ?
       AND (? = '%%' OR name ILIKE ? OR phone ILIKE ? OR email ILIKE ? OR wechat_openid ILIKE ?)
     ORDER BY last_seen_at DESC LIMIT ${LIST_LIMIT}`,
    [actor.tenantId, q, q, q, q, q]);
}

export function listCrmBroadcasts(db: Db, actor: Actor) {
  require_(actor, 'admin.write');
  return db.all(
    `SELECT b.id, b.channel, b.title, b.body, b.status, b.note, b.created_at AS "createdAt", b.sent_at AS "sentAt",
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id) AS total,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'sent') AS sent,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'failed') AS failed,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'queued') AS queued,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'skipped') AS skipped
     FROM crm_broadcasts b WHERE b.tenant_id = ? ORDER BY b.id DESC LIMIT 100`,
    [actor.tenantId]);
}

const addressOf = (channel: CrmChannel, c: any): string | null =>
  channel === 'wechat' ? (c.wechat_openid || null)
    : channel === 'sms' ? (c.phone || null)
      : (c.email && c.email_verified_at ? c.email : null);

/**
 * Creates a broadcast and queues one delivery per contact who consented to
 * that channel and has a usable address. Then tries to send right away;
 * whatever cannot go out stays queued for the retry button.
 */
export async function createCrmBroadcast(
  db: Db, actor: Actor, input: { channel?: unknown; title?: unknown; body?: unknown }, senders: CrmSenders,
) {
  require_(actor, 'admin.write');
  const channel = String(input.channel ?? '') as CrmChannel;
  if (!CRM_CHANNELS.includes(channel)) throw new DomainError('channel must be wechat, sms or email', 422);
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!title || title.length > 80) throw new DomainError('title: 1 to 80 characters', 422);
  if (body.length > 1000) throw new DomainError('body is too long (max 1000)', 422);
  const templateId = channel === 'wechat' ? (senders.wechatTemplateId ?? null)
    : channel === 'sms' ? (senders.smsTemplateCode ?? null) : null;
  const now = Date.now();
  const id = await db.tx(async (t) => {
    const broadcastId = await t.insert(
      'INSERT INTO crm_broadcasts (tenant_id, channel, title, body, template_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
      [actor.tenantId, channel, title, body, templateId, actor.id, now]);
    const contacts = await t.all(
      `SELECT * FROM crm_contacts WHERE tenant_id = ? AND consent_${channel} = TRUE ORDER BY id`, [actor.tenantId]);
    let queued = 0;
    for (const c of contacts) {
      const address = addressOf(channel, c);
      if (!address) continue;
      await t.run(
        `INSERT INTO crm_broadcast_deliveries (broadcast_id, contact_id, customer_id, channel, address, created_at)
         VALUES (?,?,?,?,?,?) ON CONFLICT (broadcast_id, contact_id) DO NOTHING`,
        [broadcastId, c.id, c.customer_id, channel, address, now]);
      queued++;
    }
    await audit(t, whoOf(actor), 'crm.broadcast.create', 'crm_broadcast', broadcastId, { channel, title, queued });
    return broadcastId;
  });
  return processCrmBroadcast(db, actor, id, senders);
}

function providerReady(channel: CrmChannel, senders: CrmSenders): string | null {
  if (channel === 'wechat') {
    if (!senders.miniProgram?.sendSubscribeMessage) return 'WeChat mini program not configured';
    if (!senders.wechatTemplateId) return 'no subscribe template configured (WECHAT_MP_SUBSCRIBE_TEMPLATE_ID)';
  }
  if (channel === 'sms') {
    if (!senders.sms?.sendTemplate) return 'SMS provider not configured';
    if (!senders.smsTemplateCode) return 'no SMS marketing template configured (ALIYUN_SMS_BROADCAST_TEMPLATE_CODE)';
  }
  if (channel === 'email' && !senders.emailWebhookUrl && !senders.isMock) return 'email provider not configured (EMAIL_WEBHOOK_URL)';
  return null;
}

/** Sends every queued/failed delivery of one broadcast; consent is re-checked at send time. */
export async function processCrmBroadcast(db: Db, actor: Actor, id: number, senders: CrmSenders) {
  require_(actor, 'admin.write');
  const b = await db.one('SELECT * FROM crm_broadcasts WHERE id = ? AND tenant_id = ?', [id, actor.tenantId]);
  if (!b) throw new DomainError('broadcast not found', 404);
  const channel = b.channel as CrmChannel;
  const notReady = providerReady(channel, senders);
  if (notReady) {
    await db.run("UPDATE crm_broadcasts SET status = 'queued', note = ? WHERE id = ?", [notReady, id]);
    return broadcastSummary(db, id);
  }
  await db.run("UPDATE crm_broadcasts SET status = 'sending', note = '' WHERE id = ?", [id]);
  const deliveries = await db.all(
    `SELECT d.*, c.consent_${channel} AS consent FROM crm_broadcast_deliveries d
     JOIN crm_contacts c ON c.id = d.contact_id
     WHERE d.broadcast_id = ? AND d.status IN ('queued','failed') ORDER BY d.id`, [id]);
  for (const d of deliveries) {
    try {
      if (!d.consent) throw Object.assign(new Error('consent withdrawn'), { skip: true });
      if (channel === 'wechat') {
        const templateId = b.template_id || senders.wechatTemplateId!;
        const used = await db.run(
          'UPDATE crm_wechat_subscriptions SET credits = credits - 1, updated_at = ? WHERE customer_id = ? AND template_id = ? AND credits > 0',
          [Date.now(), d.customer_id, templateId]);
        if (!used) throw Object.assign(new Error('no subscribe consent credit for this template'), { skip: true });
        try {
          await senders.miniProgram!.sendSubscribeMessage!(d.address, templateId, b.title, b.body);
        } catch (e) {
          await db.run('UPDATE crm_wechat_subscriptions SET credits = credits + 1 WHERE customer_id = ? AND template_id = ?',
            [d.customer_id, templateId]);
          throw e;
        }
      } else if (channel === 'sms') {
        await senders.sms!.sendTemplate!(d.address, b.template_id || senders.smsTemplateCode!,
          { title: b.title, body: b.body || b.title, content: b.body || b.title });
      } else if (senders.isMock && !senders.emailWebhookUrl) {
        // Development stand-in: nothing leaves the server.
      } else {
        await sendEmail(senders, d.address, b.title, b.body || b.title);
      }
      await db.run("UPDATE crm_broadcast_deliveries SET status = 'sent', error = '', sent_at = ? WHERE id = ?", [Date.now(), d.id]);
    } catch (e: any) {
      await db.run('UPDATE crm_broadcast_deliveries SET status = ?, error = ? WHERE id = ?',
        [e?.skip ? 'skipped' : 'failed', String(e?.message ?? e).slice(0, 300), d.id]);
    }
  }
  const counts = await db.one(
    `SELECT count(*) FILTER (WHERE status = 'sent') AS sent, count(*) FILTER (WHERE status = 'failed') AS failed,
            count(*) FILTER (WHERE status = 'queued') AS queued, count(*) AS total
     FROM crm_broadcast_deliveries WHERE broadcast_id = ?`, [id]);
  const status = Number(counts.failed) > 0 && Number(counts.sent) > 0 ? 'partial'
    : Number(counts.failed) > 0 ? 'failed'
      : Number(counts.queued) > 0 ? 'queued' : 'sent';
  await db.run('UPDATE crm_broadcasts SET status = ?, sent_at = ? WHERE id = ?', [status, Date.now(), id]);
  return broadcastSummary(db, id);
}

async function broadcastSummary(db: Db, id: number) {
  const rows = await db.all(
    `SELECT b.id, b.channel, b.title, b.body, b.status, b.note, b.created_at AS "createdAt", b.sent_at AS "sentAt",
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id) AS total,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'sent') AS sent,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'failed') AS failed,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'queued') AS queued,
            (SELECT count(*) FROM crm_broadcast_deliveries d WHERE d.broadcast_id = b.id AND d.status = 'skipped') AS skipped
     FROM crm_broadcasts b WHERE b.id = ?`, [id]);
  const r = rows[0];
  return { ...r, total: Number(r.total), sent: Number(r.sent), failed: Number(r.failed), queued: Number(r.queued), skipped: Number(r.skipped) };
}

export function buildCrmSenders(env: NodeJS.ProcessEnv, miniProgram?: MiniProgramLogin, sms?: SmsSender): CrmSenders {
  const isMock = env.PAY_MODE === 'mock';
  return {
    miniProgram, sms, isMock,
    smsTemplateCode: env.ALIYUN_SMS_BROADCAST_TEMPLATE_CODE || (isMock ? 'MOCK_BROADCAST' : undefined),
    wechatTemplateId: env.WECHAT_MP_SUBSCRIBE_TEMPLATE_ID
      || (env.WECHAT_MP_SUBSCRIBE_TEMPLATES || '').split(',').map((s) => s.trim()).filter(Boolean)[0]
      || (isMock ? 'mock-template' : undefined),
    emailWebhookUrl: env.EMAIL_WEBHOOK_URL || undefined,
    emailFrom: env.EMAIL_FROM || undefined,
  };
}

/** Template ids the mini program may ask subscribe consent for. */
export function subscribeTemplates(env: NodeJS.ProcessEnv): string[] {
  const list = (env.WECHAT_MP_SUBSCRIBE_TEMPLATES || env.WECHAT_MP_SUBSCRIBE_TEMPLATE_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : (env.PAY_MODE === 'mock' ? ['mock-template'] : []);
}
