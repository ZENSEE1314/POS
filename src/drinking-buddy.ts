// AI drinking-buddy tables ("Buddy Table"): guests answer a short questionnaire, buy one seat,
// and are matched into a table of 2, 4 or 6 by compatibility (admin setting, default 4; each
// session snapshots its size). Staff run sessions and sell seats at the counter; guests can also
// book a seat themselves and manage it with the booking code they get back.
// Money is integer fen like everywhere else. The seat price is set by an admin (default 0 = free).
// Guests can also create their own one-table session: the host takes the first seat, friends join
// with the invite link (straight in) or ask to join and the host approves. A guest host never
// sets a price — user tables use the admin seat price like every other session.
import { randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import { audit, DomainError } from './db.ts';
import type { Actor } from './auth.ts';
import { require_, whoOf } from './auth.ts';
import { cleanPhone } from './phone.ts';

export const TABLE_SIZES = [2, 4, 6] as const;
export type TableSize = (typeof TABLE_SIZES)[number];
/** New stores/sessions default to tables of four; sessions created before migration 27 keep six. */
export const DEFAULT_TABLE_SIZE: TableSize = 4;
export const AGE_RANGES = ['18-24', '25-34', '35-44', '45+'] as const;
export const GENDERS = ['woman', 'man', 'nonbinary', 'prefer_not_say'] as const;
export const LANGUAGES = ['en', 'zh', 'id', 'ms', 'other'] as const;
export const VIBES = ['chill', 'party', 'singing'] as const;
export const DRINK_PREFS = ['beer', 'spirits', 'wine', 'soju', 'cocktail', 'non_alcoholic', 'any'] as const;
export const TABLE_PREFS = ['mixed', 'all_women'] as const;
export const SESSION_STATUSES = ['draft', 'open', 'closed', 'completed', 'cancelled'] as const;
const PAY_METHODS = ['cash', 'card', 'member', 'online', 'free'] as const;
const MAX_PRICE_FEN = 100_000_000;
const MAX_TABLES = 50;
const MAX_TEXT = 80;
const MINUTE_MS = 60_000;
/** Spam guards for guest-created tables, on top of the per-IP route limiter. */
export const USER_CREATE_MAX_PER_DAY = 5;
const USER_CREATE_HORIZON_MS = 60 * 24 * 60 * MINUTE_MS;
const USER_CREATE_GRACE_MS = 30 * MINUTE_MS;

export type AgeRange = (typeof AGE_RANGES)[number];
export type Gender = (typeof GENDERS)[number];
export type Language = (typeof LANGUAGES)[number];
export type Vibe = (typeof VIBES)[number];
export type DrinkPref = (typeof DRINK_PREFS)[number];
export type TablePref = (typeof TABLE_PREFS)[number];

export interface BuddyProfile {
  id: number;
  ageRange: AgeRange;
  gender: Gender;
  language: Language;
  vibe: Vibe;
  drinkPref: DrinkPref;
  tablePref: TablePref;
  /** Booking ids this guest must never be seated with (guest blocks and staff separations). */
  blockedIds?: number[];
}

export interface MatchedTable {
  tableNo: number;
  memberIds: number[];
  /** Mean pairwise compatibility of the table, rounded. */
  score: number;
}

// ---------- matching (pure, unit-tested) ----------

const AGE_INDEX: Record<AgeRange, number> = { '18-24': 0, '25-34': 1, '35-44': 2, '45+': 3 };
const VIBE_PAIR: Record<string, number> = {
  'chill|chill': 25, 'party|party': 25, 'singing|singing': 25,
  'party|singing': 12, 'chill|singing': 6, 'chill|party': -12,
};
const vibeScore = (a: Vibe, b: Vibe): number => VIBE_PAIR[[a, b].sort().join('|')] ?? 0;

/** Hard rules that must never be broken, whatever the score says. */
export function hardIncompatible(a: BuddyProfile, b: BuddyProfile): boolean {
  if (a.blockedIds?.includes(b.id) || b.blockedIds?.includes(a.id)) return true;
  // An all-women table means every seat at it is a woman who asked for that table.
  if (a.tablePref === 'all_women' && b.gender !== 'woman') return true;
  if (b.tablePref === 'all_women' && a.gender !== 'woman') return true;
  return false;
}

/** Pairwise compatibility, roughly -40..90. Higher is a better table-mate. */
export function compatibility(a: BuddyProfile, b: BuddyProfile): number {
  if (hardIncompatible(a, b)) return -Infinity;
  let score = 0;
  score += a.language === b.language ? 30 : a.language === 'other' || b.language === 'other' ? 4 : -6;
  score += vibeScore(a.vibe, b.vibe);
  const ageGap = Math.abs(AGE_INDEX[a.ageRange] - AGE_INDEX[b.ageRange]);
  score += ageGap === 0 ? 20 : ageGap === 1 ? 10 : ageGap === 2 ? -4 : -12;
  score += a.drinkPref === b.drinkPref ? 10 : a.drinkPref === 'any' || b.drinkPref === 'any' ? 4 : 0;
  if (a.drinkPref === 'non_alcoholic' && b.drinkPref === 'non_alcoholic') score += 4;
  return score;
}

function tableScore(members: BuddyProfile[]): number {
  if (members.length < 2) return 0;
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      total += compatibility(members[i], members[j]);
      pairs++;
    }
  }
  let score = total / pairs;
  // A mixed table that actually mixes reads better than one gender who asked for mixed.
  const women = members.filter((m) => m.gender === 'woman').length;
  const men = members.filter((m) => m.gender === 'man').length;
  if (members.every((m) => m.tablePref === 'mixed') && women > 0 && men > 0) {
    score += members.length - Math.abs(women - men);
  }
  return score;
}

const fitsTable = (candidate: BuddyProfile, table: BuddyProfile[]): boolean =>
  table.every((m) => !hardIncompatible(candidate, m));

/**
 * Greedy deterministic matching into tables of `tableSize` (2, 4 or 6; default 4).
 * Seeds each table with the earliest-booked guest still unseated, then repeatedly adds the
 * candidate who lifts the table's mean compatibility most. Guests who cannot fill a table
 * (or who are hard-incompatible with everyone left) stay unassigned unless `allowPartial`,
 * which seats the remainder as one smaller table when at least `minPartial` are left.
 * `maxTables` caps how many tables are formed (the session's physical tables).
 */
export function matchTables(
  profiles: BuddyProfile[],
  opts: { tableSize?: number; maxTables?: number; allowPartial?: boolean; minPartial?: number } = {},
): { tables: MatchedTable[]; unassigned: number[] } {
  const tableSize = opts.tableSize ?? DEFAULT_TABLE_SIZE;
  const maxTables = opts.maxTables ?? Number.MAX_SAFE_INTEGER;
  // A leftover table must still feel like a table: at least 4 of 6, 2 of 4, and never 1 of 2.
  const minPartial = opts.minPartial ?? Math.max(2, tableSize - 2);
  const pool = [...profiles].sort((a, b) => a.id - b.id);
  const tables: MatchedTable[] = [];

  while (pool.length > 0 && tables.length < maxTables) {
    const seed = pool[0];
    const wantPartial = pool.length < tableSize;
    if (wantPartial && !(opts.allowPartial && pool.length >= minPartial)) break;
    const target = Math.min(tableSize, pool.length);
    const table: BuddyProfile[] = [seed];
    const rest = pool.slice(1);
    while (table.length < target) {
      let best: BuddyProfile | undefined;
      let bestScore = -Infinity;
      for (const candidate of rest) {
        if (table.includes(candidate) || !fitsTable(candidate, table)) continue;
        const score = tableScore([...table, candidate]);
        if (score > bestScore || (score === bestScore && best !== undefined && candidate.id < best.id)) {
          best = candidate;
          bestScore = score;
        }
      }
      if (!best) break;
      table.push(best);
    }
    if (table.length < target && !(opts.allowPartial && table.length >= minPartial)) break;
    tables.push({
      tableNo: tables.length + 1,
      memberIds: table.map((m) => m.id),
      score: Math.round(tableScore(table)),
    });
    for (const m of table) pool.splice(pool.indexOf(m), 1);
  }
  return { tables, unassigned: pool.map((p) => p.id) };
}

// ---------- topic cards ----------

export interface TopicCard { en: string; zh: string }

export const TOPIC_CARDS: TopicCard[] = [
  { en: 'What song would you sing if the mic was yours right now?', zh: '如果现在麦克风在你手里，你会唱哪首歌？' },
  { en: 'Best trip you have ever taken — and the worst travel story?', zh: '你去过最棒的旅行是哪里？最惨的旅行经历呢？' },
  { en: 'What is your go-to drink, and who introduced you to it?', zh: '你最常喝的是什么？是谁带你入坑的？' },
  { en: 'Two truths and a lie — table guesses.', zh: '两真一假，全桌来猜。' },
  { en: 'What did you want to be when you were ten?', zh: '你十岁时想成为什么样的人？' },
  { en: 'The best meal of your life: where and with whom?', zh: '你人生中最好吃的一顿饭，是在哪里、和谁吃的？' },
  { en: 'What small thing instantly makes your day better?', zh: '什么小事能立刻让你的心情变好？' },
  { en: 'Teach the table one phrase in a language you speak.', zh: '教全桌一句你会说的语言。' },
  { en: 'What is a skill you wish you had started ten years ago?', zh: '有什么技能是你希望十年前就开始学的？' },
  { en: 'Your most-used emoji says what about you?', zh: '你最常用的表情包说明了你的什么？' },
  { en: 'If tonight had a theme song, what would it be?', zh: '如果今晚有一首主题曲，会是哪首？' },
  { en: 'What is the kindest thing a stranger ever did for you?', zh: '陌生人对你做过最暖心的一件事是什么？' },
  { en: 'City you would move to tomorrow, no questions asked?', zh: '明天就能搬去的城市，你会选哪里？' },
  { en: 'What is your party trick?', zh: '你的拿手绝活是什么？' },
  { en: 'First concert or live show you ever saw?', zh: '你看过的第一场演唱会或现场演出是什么？' },
  { en: 'What would your friends say is your superpower?', zh: '你的朋友会说你的超能力是什么？' },
  { en: 'Sweet, sour, bitter or spicy — which one are you?', zh: '酸甜苦辣，你是哪一种？' },
  { en: 'A movie you can quote line by line?', zh: '哪部电影你能逐句背出台词？' },
  { en: 'What is on your bucket list for this year?', zh: '今年你的愿望清单上有什么？' },
  { en: 'Who at this table would survive longest on a desert island?', zh: '这桌谁能在荒岛上活得最久？' },
  { en: 'What is the best advice you never took?', zh: '你听过最好、却没有照做的建议是什么？' },
  { en: 'Your hometown in one sentence — go.', zh: '用一句话介绍你的家乡。' },
  { en: 'What app do you open first every morning?', zh: '你每天早上第一个打开的 App 是什么？' },
  { en: 'Cheers round: toast to the person on your left.', zh: '干杯环节：敬你左手边的人一杯。' },
];

// ---------- validation helpers ----------

const oneOf = <T extends readonly string[]>(v: unknown, list: T, name: string): T[number] => {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) {
    throw new DomainError(`${name} must be one of ${list.join(', ')}`, 422);
  }
  return v as T[number];
};
const textOf = (v: unknown, name: string, max = MAX_TEXT): string => {
  if (v == null) return '';
  if (typeof v !== 'string' || v.length > max) throw new DomainError(`${name} must be text up to ${max} characters`, 422);
  return v.trim();
};
const epochOf = (v: unknown, name: string): number => {
  const n = typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError(`${name} must be epoch milliseconds`, 422);
  return n;
};
const priceOf = (v: unknown, name = 'seatPriceFen'): number => {
  if (v == null) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_PRICE_FEN) {
    throw new DomainError(`${name} must be a whole fen amount from 0`, 422);
  }
  return v;
};
const tableSizeOf = (v: unknown, name = 'tableSize'): TableSize => {
  const n = typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v) : NaN;
  if (!(TABLE_SIZES as readonly number[]).includes(n)) {
    throw new DomainError(`${name} must be 2, 4 or 6`, 422);
  }
  return n as TableSize;
};
/** Stored sizes are checked in the DB; fall back for rows written before the column existed. */
const storedTableSize = (v: unknown, fallback: TableSize): TableSize =>
  (TABLE_SIZES as readonly number[]).includes(Number(v)) ? (Number(v) as TableSize) : fallback;

export interface Questionnaire {
  name: string;
  phone: string;
  ageRange: AgeRange;
  gender: Gender;
  language: Language;
  vibe: Vibe;
  drinkPref: DrinkPref;
  tablePref: TablePref;
}

export function parseQuestionnaire(b: Record<string, unknown>): Questionnaire {
  if (b.confirmAdult !== true) throw new DomainError('guests must confirm they are 18 or over', 422);
  const q: Questionnaire = {
    name: textOf(b.name, 'name'),
    phone: cleanPhone(b.phone),
    ageRange: oneOf(b.ageRange, AGE_RANGES, 'ageRange'),
    gender: oneOf(b.gender, GENDERS, 'gender'),
    language: oneOf(b.language, LANGUAGES, 'language'),
    vibe: oneOf(b.vibe, VIBES, 'vibe'),
    drinkPref: oneOf(b.drinkPref, DRINK_PREFS, 'drinkPref'),
    tablePref: oneOf(b.tablePref ?? 'mixed', TABLE_PREFS, 'tablePref'),
  };
  if (!q.name) throw new DomainError('name is required', 422);
  if (q.tablePref === 'all_women' && q.gender !== 'woman') {
    throw new DomainError('an all-women table can only be booked by a woman', 422);
  }
  return q;
}

// ---------- views ----------

const settingsView = (r: any, storeId: number) => ({
  storeId,
  enabled: Boolean(r?.enabled),
  defaultTableSize: storedTableSize(r?.default_table_size, DEFAULT_TABLE_SIZE),
  seatPriceFen: Number(r?.seat_price_fen ?? 0),
  firstDrinkIncluded: r ? Boolean(r.first_drink_included) : true,
  cancelCutoffMinutes: Number(r?.cancel_cutoff_minutes ?? 120),
  allowUserCreate: r ? r.allow_user_create !== false : true,
  userMaxActive: Number(r?.user_max_active ?? 2),
  timezone: r?.timezone || 'Asia/Jakarta',
});

const sessionView = (r: any, opts: { inviteCode?: boolean } = {}) => {
  // Sessions from before migration 27 were tables of six, so six is their fallback.
  const tableSize = storedTableSize(r.table_size, 6);
  return {
  id: Number(r.id), storeId: Number(r.store_id), title: r.title,
  startsAt: Number(r.starts_at), endsAt: Number(r.ends_at),
  capacityTables: Number(r.capacity_tables), tableSize,
  capacitySeats: Number(r.capacity_tables) * tableSize,
  seatPriceFen: Number(r.seat_price_fen), firstDrinkIncluded: Boolean(r.first_drink_included),
  diningTableId: r.dining_table_id === null ? null : Number(r.dining_table_id),
  status: r.status, createdAt: Number(r.created_at),
  origin: r.origin ?? 'staff', hostName: r.host_name ?? null,
  hostPhone: opts.inviteCode ? (r.host_phone ?? null) : undefined,
  approvalRequired: Boolean(r.approval_required),
  // The invite code is the host's (and staff moderation's) secret: never in the guest list,
  // or anyone could skip the host's approval with it.
  inviteCode: opts.inviteCode ? (r.invite_code ?? null) : undefined,
  bookedSeats: r.booked_seats === undefined ? undefined : Number(r.booked_seats),
  waitlistSeats: r.waitlist_seats === undefined ? undefined : Number(r.waitlist_seats),
  pendingSeats: r.pending_seats === undefined ? undefined : Number(r.pending_seats),
  };
};

const bookingView = (r: any, opts: { staff?: boolean } = {}) => ({
  id: Number(r.id), sessionId: Number(r.session_id), code: opts.staff ? undefined : r.code,
  name: r.name,
  phone: opts.staff ? r.phone : `${String(r.phone).slice(0, 3)}****${String(r.phone).slice(-4)}`,
  ageRange: r.age_range, gender: r.gender, language: r.language, vibe: r.vibe,
  drinkPref: r.drink_pref, tablePref: r.table_pref, status: r.status,
  paymentStatus: r.payment_status, amountFen: Number(r.amount_fen), paidMethod: r.paid_method,
  source: r.source, isHost: Boolean(r.is_host), approval: r.approval ?? 'approved',
  firstDrinkIncluded: Boolean(r.first_drink_included),
  firstDrinkRedeemedAt: r.first_drink_redeemed_at === null ? null : Number(r.first_drink_redeemed_at),
  assignedTableNo: r.assigned_table_no === null ? null : Number(r.assigned_table_no),
  seatNo: r.seat_no === null ? null : Number(r.seat_no),
  compatibilityScore: r.compatibility_score === null ? null : Number(r.compatibility_score),
  checkedInAt: r.checked_in_at === null ? null : Number(r.checked_in_at),
  createdAt: Number(r.created_at),
});

async function settingsRow(db: Db, storeId: number) {
  return db.one('SELECT * FROM buddy_settings WHERE store_id = ?', [storeId]);
}

export async function buddySettings(db: Db, actor: Actor) {
  require_(actor, 'booking.create');
  return settingsView(await settingsRow(db, actor.storeId), actor.storeId);
}

/** Admin: switch the feature on for this store and set the default seat price (0 = free). */
export async function saveBuddySettings(db: Db, actor: Actor, b: Record<string, unknown>) {
  require_(actor, 'admin.write');
  const now = settingsView(await settingsRow(db, actor.storeId), actor.storeId);
  const next = {
    enabled: b.enabled === undefined ? now.enabled : b.enabled === true,
    defaultTableSize: b.defaultTableSize === undefined && b.tableSize === undefined
      ? now.defaultTableSize : tableSizeOf(b.defaultTableSize ?? b.tableSize, 'defaultTableSize'),
    seatPriceFen: b.seatPriceFen === undefined ? now.seatPriceFen : priceOf(b.seatPriceFen),
    firstDrinkIncluded: b.firstDrinkIncluded === undefined ? now.firstDrinkIncluded : b.firstDrinkIncluded === true,
    cancelCutoffMinutes: b.cancelCutoffMinutes === undefined ? now.cancelCutoffMinutes : Number(b.cancelCutoffMinutes),
    allowUserCreate: b.allowUserCreate === undefined ? now.allowUserCreate : b.allowUserCreate === true,
    userMaxActive: b.userMaxActive === undefined ? now.userMaxActive : Number(b.userMaxActive),
    timezone: b.timezone === undefined ? now.timezone : textOf(b.timezone, 'timezone', 64),
  };
  if (!Number.isInteger(next.userMaxActive) || next.userMaxActive < 1 || next.userMaxActive > 10) {
    throw new DomainError('userMaxActive must be 1 to 10', 422);
  }
  try { new Intl.DateTimeFormat('en-GB', { timeZone: next.timezone }); } catch {
    throw new DomainError('timezone must be an IANA timezone like Asia/Jakarta', 422);
  }
  if (!Number.isInteger(next.cancelCutoffMinutes) || next.cancelCutoffMinutes < 0 || next.cancelCutoffMinutes > 7 * 24 * 60) {
    throw new DomainError('cancelCutoffMinutes must be 0 to 10080', 422);
  }
  await db.run(
    `INSERT INTO buddy_settings (store_id, enabled, default_table_size, seat_price_fen, first_drink_included, cancel_cutoff_minutes,
       allow_user_create, user_max_active, timezone, updated_at, updated_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (store_id) DO UPDATE SET enabled = EXCLUDED.enabled,
       default_table_size = EXCLUDED.default_table_size,
       seat_price_fen = EXCLUDED.seat_price_fen, first_drink_included = EXCLUDED.first_drink_included,
       cancel_cutoff_minutes = EXCLUDED.cancel_cutoff_minutes, allow_user_create = EXCLUDED.allow_user_create,
       user_max_active = EXCLUDED.user_max_active, timezone = EXCLUDED.timezone,
       updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
    [actor.storeId, next.enabled, next.defaultTableSize, next.seatPriceFen, next.firstDrinkIncluded, next.cancelCutoffMinutes,
      next.allowUserCreate, next.userMaxActive, next.timezone, Date.now(), actor.id]);
  await audit(db, whoOf(actor), 'buddy.settings', 'store', actor.storeId, next);
  return { storeId: actor.storeId, ...next };
}

// ---------- sessions ----------

export async function createBuddySession(db: Db, actor: Actor, b: Record<string, unknown>) {
  require_(actor, 'admin.write');
  const settings = settingsView(await settingsRow(db, actor.storeId), actor.storeId);
  const title = textOf(b.title, 'title') || 'Buddy Table';
  const startsAt = epochOf(b.startsAt, 'startsAt');
  const endsAt = b.endsAt === undefined ? startsAt + 3 * 60 * MINUTE_MS : epochOf(b.endsAt, 'endsAt');
  if (endsAt <= startsAt) throw new DomainError('the session must end after it starts', 422);
  const capacityTables = b.capacityTables === undefined ? 1 : Number(b.capacityTables);
  if (!Number.isInteger(capacityTables) || capacityTables < 1 || capacityTables > MAX_TABLES) {
    throw new DomainError(`capacityTables must be 1 to ${MAX_TABLES}`, 422);
  }
  const tableSize = b.tableSize === undefined ? settings.defaultTableSize : tableSizeOf(b.tableSize);
  const seatPriceFen = b.seatPriceFen === undefined ? settings.seatPriceFen : priceOf(b.seatPriceFen);
  const firstDrinkIncluded = b.firstDrinkIncluded === undefined ? settings.firstDrinkIncluded : b.firstDrinkIncluded === true;
  const status = b.status === undefined ? 'open' : oneOf(b.status, SESSION_STATUSES, 'status');
  let diningTableId: number | null = null;
  if (b.diningTableId != null && b.diningTableId !== '') {
    diningTableId = Number(b.diningTableId);
    if (!Number.isSafeInteger(diningTableId)) throw new DomainError('diningTableId must be an integer', 422);
    if (!(await db.one('SELECT id FROM dining_tables WHERE id = ? AND store_id = ?', [diningTableId, actor.storeId]))) {
      throw new DomainError('table not found in this store', 404);
    }
  }
  const id = await db.insert(
    `INSERT INTO buddy_sessions (store_id, title, starts_at, ends_at, capacity_tables, table_size, seat_price_fen,
       first_drink_included, dining_table_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [actor.storeId, title, startsAt, endsAt, capacityTables, tableSize, seatPriceFen, firstDrinkIncluded, diningTableId, status, actor.id, Date.now()]);
  await audit(db, whoOf(actor), 'buddy.session.create', 'buddy_session', id, { title, startsAt, capacityTables, tableSize, seatPriceFen });
  return sessionView(await db.one('SELECT * FROM buddy_sessions WHERE id = ?', [id]));
}

export async function updateBuddySession(db: Db, actor: Actor, sessionId: number, b: Record<string, unknown>) {
  require_(actor, 'admin.write');
  return db.tx(async (t) => {
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? AND store_id = ? FOR UPDATE', [sessionId, actor.storeId]);
    if (!s) throw new DomainError('session not found', 404);
    const title = b.title === undefined ? s.title : textOf(b.title, 'title') || s.title;
    const startsAt = b.startsAt === undefined ? Number(s.starts_at) : epochOf(b.startsAt, 'startsAt');
    const endsAt = b.endsAt === undefined ? Number(s.ends_at) : epochOf(b.endsAt, 'endsAt');
    if (endsAt <= startsAt) throw new DomainError('the session must end after it starts', 422);
    const capacityTables = b.capacityTables === undefined ? Number(s.capacity_tables) : Number(b.capacityTables);
    if (!Number.isInteger(capacityTables) || capacityTables < 1 || capacityTables > MAX_TABLES) {
      throw new DomainError(`capacityTables must be 1 to ${MAX_TABLES}`, 422);
    }
    const tableSize = b.tableSize === undefined ? storedTableSize(s.table_size, 6) : tableSizeOf(b.tableSize);
    const seatPriceFen = b.seatPriceFen === undefined ? Number(s.seat_price_fen) : priceOf(b.seatPriceFen);
    const firstDrinkIncluded = b.firstDrinkIncluded === undefined ? Boolean(s.first_drink_included) : b.firstDrinkIncluded === true;
    const status = b.status === undefined ? s.status : oneOf(b.status, SESSION_STATUSES, 'status');
    const booked = await t.one(
      `SELECT COUNT(*) AS n FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','checked_in')`, [sessionId]);
    if (capacityTables * tableSize < Number(booked.n)) {
      throw new DomainError(`${booked.n} seats are already booked; capacity cannot go below that`, 422);
    }
    await t.run(
      `UPDATE buddy_sessions SET title = ?, starts_at = ?, ends_at = ?, capacity_tables = ?, table_size = ?, seat_price_fen = ?,
         first_drink_included = ?, status = ? WHERE id = ?`,
      [title, startsAt, endsAt, capacityTables, tableSize, seatPriceFen, firstDrinkIncluded, status, sessionId]);
    if (tableSize !== storedTableSize(s.table_size, 6)) {
      // Old assignments were grouped for the previous size; staff re-run matching.
      await t.run(
        'UPDATE buddy_bookings SET assigned_table_no = NULL, seat_no = NULL, compatibility_score = NULL WHERE session_id = ?',
        [sessionId]);
    }
    await audit(t, whoOf(actor), 'buddy.session.update', 'buddy_session', sessionId, { status, capacityTables, tableSize, seatPriceFen });
    return sessionView(await t.one('SELECT * FROM buddy_sessions WHERE id = ?', [sessionId]));
  });
}

const SESSION_COUNTS = `, (SELECT COUNT(*) FROM buddy_bookings x WHERE x.session_id = s.id AND x.status IN ('booked','checked_in')) AS booked_seats,
  (SELECT COUNT(*) FROM buddy_bookings x WHERE x.session_id = s.id AND x.status = 'waitlist' AND x.approval = 'approved') AS waitlist_seats,
  (SELECT COUNT(*) FROM buddy_bookings x WHERE x.session_id = s.id AND x.approval = 'pending') AS pending_seats`;

export async function listBuddySessions(db: Db, actor: Actor) {
  require_(actor, 'booking.create');
  const rows = await db.all(
    `SELECT s.* ${SESSION_COUNTS} FROM buddy_sessions s WHERE s.store_id = ? AND s.ends_at >= ?
     ORDER BY s.starts_at LIMIT 100`, [actor.storeId, Date.now() - 24 * 60 * MINUTE_MS]);
  return rows.map((r) => sessionView(r, { inviteCode: true }));
}

export async function buddySessionDetail(db: Db, actor: Actor, sessionId: number) {
  require_(actor, 'booking.create');
  const s = await db.one(`SELECT s.* ${SESSION_COUNTS} FROM buddy_sessions s WHERE s.id = ? AND s.store_id = ?`, [sessionId, actor.storeId]);
  if (!s) throw new DomainError('session not found', 404);
  const bookings = await db.all(
    `SELECT * FROM buddy_bookings WHERE session_id = ? ORDER BY assigned_table_no NULLS LAST, seat_no NULLS LAST, id`, [sessionId]);
  const reports = await db.all(
    `SELECT r.*, a.name AS reporter_name, b.name AS reported_name FROM buddy_reports r
     JOIN buddy_bookings a ON a.id = r.reporter_booking_id JOIN buddy_bookings b ON b.id = r.reported_booking_id
     WHERE r.session_id = ? ORDER BY r.id DESC LIMIT 100`, [sessionId]);
  const draws = await db.all('SELECT table_no, card_index FROM buddy_topic_draws WHERE session_id = ? ORDER BY table_no, id', [sessionId]);
  return {
    session: sessionView(s, { inviteCode: true }),
    bookings: bookings.map((r) => bookingView(r, { staff: true })),
    reports: reports.map((r) => ({
      id: Number(r.id), reporterBookingId: Number(r.reporter_booking_id), reporterName: r.reporter_name,
      reportedBookingId: Number(r.reported_booking_id), reportedName: r.reported_name,
      reason: r.reason, status: r.status, createdAt: Number(r.created_at),
    })),
    topicDraws: draws.map((d) => ({ tableNo: Number(d.table_no), card: TOPIC_CARDS[Number(d.card_index) % TOPIC_CARDS.length] })),
  };
}

// ---------- venue hours (guest-created tables) ----------

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const OPEN_HOUR = 17;
/** Fri/Sat nights run to 3am, every other night to 2am. */
const closeHourFor = (eveningWeekday: string): number => (eveningWeekday === 'Fri' || eveningWeekday === 'Sat' ? 3 : 2);

function localParts(ms: number, timeZone: string): { weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return {
    weekday: get('weekday'),
    minutes: Number(get('hour')) * 60 + Number(get('minute')) + Number(get('second')) / 60,
  };
}

/**
 * A guest-created table must sit inside venue hours: Sun-Thu 5pm-2am, Fri-Sat 5pm-3am, in the
 * store timezone from Settings. A start after midnight belongs to the previous evening.
 */
export function validateVenueHours(startsAt: number, endsAt: number, timeZone: string): void {
  if (endsAt <= startsAt) throw new DomainError('the table must end after it starts', 422);
  const { weekday, minutes } = localParts(startsAt, timeZone);
  let minutesToClose: number;
  if (minutes >= OPEN_HOUR * 60) {
    minutesToClose = (24 + closeHourFor(weekday)) * 60 - minutes;
  } else {
    const prev = WEEKDAYS[(WEEKDAYS.indexOf(weekday) + 6) % 7];
    const close = closeHourFor(prev) * 60;
    if (minutes >= close) {
      throw new DomainError('Buddy Tables run 5pm-2am (Fri-Sat to 3am) — pick a start inside venue hours', 422);
    }
    minutesToClose = close - minutes;
  }
  if (endsAt - startsAt > minutesToClose * MINUTE_MS) {
    throw new DomainError('the table must end by closing time (2am, Fri-Sat 3am)', 422);
  }
}

/**
 * A guest creates their own Buddy Table: one table of 2/4/6 at a date/time inside venue hours,
 * host questionnaire = first seat. Price and first drink come from the admin settings — anything
 * price-shaped in the request is ignored. Returns the invite code for the share link.
 */
export async function guestCreateBuddySession(db: Db, storeId: number, b: Record<string, unknown>) {
  const q = parseQuestionnaire(b); // includes the 18+ confirmation
  const title = textOf(b.title, 'title') || `${q.name.split(' ')[0]}'s Buddy Table`;
  const startsAt = epochOf(b.startsAt, 'startsAt');
  const endsAt = b.endsAt === undefined ? startsAt + 3 * 60 * MINUTE_MS : epochOf(b.endsAt, 'endsAt');
  const tableSize = b.tableSize === undefined ? undefined : tableSizeOf(b.tableSize);
  const approvalRequired = b.approvalRequired !== false;
  return db.tx(async (t) => {
    const settings = settingsView(await settingsRow(t, storeId), storeId);
    if (!settings.enabled) throw new DomainError('drinking-buddy tables are not switched on for this store', 404);
    if (!settings.allowUserCreate) throw new DomainError('guest-created tables are switched off at this venue', 403);
    await assertNotBlocked(t, storeId, q.phone);
    const now = Date.now();
    if (startsAt < now - USER_CREATE_GRACE_MS) throw new DomainError('pick a start time in the future', 422);
    if (startsAt > now + USER_CREATE_HORIZON_MS) throw new DomainError('tables can be created up to 60 days ahead', 422);
    validateVenueHours(startsAt, endsAt, settings.timezone);
    const active = await t.one(
      `SELECT COUNT(*) AS n FROM buddy_sessions WHERE store_id = ? AND origin = 'guest' AND host_phone = ?
         AND status = 'open' AND ends_at > ?`, [storeId, q.phone, now]);
    if (Number(active.n) >= settings.userMaxActive) {
      throw new DomainError(`you already host ${settings.userMaxActive} upcoming table(s) — cancel one first`, 429);
    }
    const recent = await t.one(
      `SELECT COUNT(*) AS n FROM buddy_sessions WHERE store_id = ? AND origin = 'guest' AND host_phone = ?
         AND created_at > ?`, [storeId, q.phone, now - 24 * 60 * MINUTE_MS]);
    if (Number(recent.n) >= USER_CREATE_MAX_PER_DAY) {
      throw new DomainError('too many tables created today — try again tomorrow', 429);
    }
    const inviteCode = randomBytes(6).toString('base64url');
    const sessionId = await t.insert(
      `INSERT INTO buddy_sessions (store_id, title, starts_at, ends_at, capacity_tables, table_size, seat_price_fen,
         first_drink_included, status, origin, host_phone, host_name, invite_code, approval_required, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [storeId, title, startsAt, endsAt, 1, tableSize ?? settings.defaultTableSize, settings.seatPriceFen,
        settings.firstDrinkIncluded, 'open', 'guest', q.phone, q.name, inviteCode, approvalRequired, now]);
    const amountFen = settings.seatPriceFen;
    const bookingId = await t.insert(
      `INSERT INTO buddy_bookings (session_id, store_id, code, name, phone, age_range, gender, language, vibe,
         drink_pref, table_pref, status, payment_status, amount_fen, paid_method, source, is_host, approval,
         first_drink_included, assigned_table_no, seat_no, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [sessionId, storeId, randomBytes(9).toString('base64url'), q.name, q.phone, q.ageRange, q.gender,
        q.language, q.vibe, q.drinkPref, q.tablePref, 'booked', amountFen === 0 ? 'free' : 'unpaid',
        amountFen, amountFen === 0 ? 'free' : 'cash', 'guest', true, 'approved',
        settings.firstDrinkIncluded, 1, 1, now]);
    await audit(t, { storeId }, 'buddy.session.guest_create', 'buddy_session', sessionId,
      { title, startsAt, tableSize: tableSize ?? settings.defaultTableSize, hostPhone: q.phone });
    return {
      session: sessionView(await t.one('SELECT * FROM buddy_sessions WHERE id = ?', [sessionId]), { inviteCode: true }),
      booking: bookingView(await t.one('SELECT * FROM buddy_bookings WHERE id = ?', [bookingId])),
      inviteCode,
    };
  });
}

/** What an invite link shows before joining: the table, never other guests' details. */
export async function guestBuddyInvite(db: Db, storeId: number, inviteCode: string) {
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(inviteCode)) throw new DomainError('invite not found', 404);
  const settings = settingsView(await settingsRow(db, storeId), storeId);
  if (!settings.enabled) throw new DomainError('drinking-buddy tables are not switched on for this store', 404);
  const s = await db.one(
    `SELECT s.* ${SESSION_COUNTS} FROM buddy_sessions s WHERE s.store_id = ? AND s.invite_code = ? AND s.status = 'open'`,
    [storeId, inviteCode]);
  if (!s) throw new DomainError('invite not found', 404);
  return { session: sessionView(s) };
}

// ---------- seat bookings ----------

async function assertNotBlocked(t: Db, storeId: number, phone: string): Promise<void> {
  const blocked = await t.one('SELECT id FROM buddy_blocks WHERE store_id = ? AND phone = ? AND active', [storeId, phone]);
  if (blocked) throw new DomainError('this guest is blocked from drinking-buddy tables at this venue', 403);
}

interface SeatSale {
  source: 'counter' | 'guest' | 'staff'; paidMethod?: string; paid?: boolean;
  createdBy?: number | null; inviteCode?: string;
}

/** Shared seat creation for the counter, staff and guest routes. Caller checks the module is on. */
async function bookSeat(db: Db, storeId: number, sessionId: number, q: Questionnaire, sale: SeatSale) {
  return db.tx(async (t) => {
    const settings = settingsView(await settingsRow(t, storeId), storeId);
    if (!settings.enabled) throw new DomainError('drinking-buddy tables are not switched on for this store', 404);
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? AND store_id = ? FOR UPDATE', [sessionId, storeId]);
    if (!s) throw new DomainError('session not found', 404);
    if (s.status !== 'open') throw new DomainError(`session is ${s.status}, seats are not on sale`, 409);
    // Joining a guest's table: the invite link lets you straight in; without it (and with host
    // approval on) the request waits for the host. Staff counter sales are always approved.
    const invited = Boolean(s.invite_code) && sale.inviteCode === s.invite_code;
    if (sale.inviteCode && s.origin === 'guest' && !invited) {
      throw new DomainError('that invite code does not match this table', 403);
    }
    const pending = sale.source === 'guest' && s.origin === 'guest' && Boolean(s.approval_required) && !invited;
    await assertNotBlocked(t, storeId, q.phone);
    const dup = await t.one(
      `SELECT id FROM buddy_bookings WHERE session_id = ? AND phone = ? AND status IN ('booked','waitlist','checked_in')`,
      [sessionId, q.phone]);
    if (dup) throw new DomainError('this phone already holds a seat in this session', 409);
    const taken = await t.one(
      `SELECT COUNT(*) AS n FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','checked_in')`, [sessionId]);
    const status = pending ? 'waitlist'
      : Number(taken.n) < Number(s.capacity_tables) * storedTableSize(s.table_size, 6) ? 'booked' : 'waitlist';
    // A guest table is one table: approved joiners sit at it straight away, no matching run needed.
    const seated = s.origin === 'guest' && status === 'booked';
    const amountFen = Number(s.seat_price_fen);
    const paidMethod = amountFen === 0 ? 'free' : oneOf(sale.paidMethod ?? 'cash', PAY_METHODS, 'paidMethod');
    const paymentStatus = amountFen === 0 ? 'free' : sale.paid ? 'paid' : 'unpaid';
    const code = randomBytes(9).toString('base64url');
    const id = await t.insert(
      `INSERT INTO buddy_bookings (session_id, store_id, code, name, phone, age_range, gender, language, vibe,
         drink_pref, table_pref, status, payment_status, amount_fen, paid_method, source, approval,
         first_drink_included, assigned_table_no, seat_no, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [sessionId, storeId, code, q.name, q.phone, q.ageRange, q.gender, q.language, q.vibe, q.drinkPref, q.tablePref,
        status, paymentStatus, amountFen, paidMethod, sale.source, pending ? 'pending' : 'approved',
        Boolean(s.first_drink_included), seated ? 1 : null, seated ? Number(taken.n) + 1 : null,
        sale.createdBy ?? null, Date.now()]);
    return bookingView(await t.one('SELECT * FROM buddy_bookings WHERE id = ?', [id]));
  });
}

/** POS counter seat sale: staff take the questionnaire and payment at the till. */
export async function counterSeatSale(db: Db, actor: Actor, b: Record<string, unknown>) {
  require_(actor, 'booking.create');
  const sessionId = Number(b.sessionId);
  if (!Number.isSafeInteger(sessionId)) throw new DomainError('sessionId must be an integer', 422);
  const q = parseQuestionnaire(b);
  const booking = await bookSeat(db, actor.storeId, sessionId, q, {
    source: 'counter', paidMethod: b.paidMethod === undefined ? 'cash' : String(b.paidMethod),
    paid: b.paid !== false, createdBy: actor.id,
  });
  await audit(db, whoOf(actor), 'buddy.seat.counter_sale', 'buddy_booking', booking.id,
    { sessionId, amountFen: booking.amountFen, paymentStatus: booking.paymentStatus, status: booking.status });
  return booking;
}

/** Guest self-booking for one store (resolved from company + store code by the route). */
export async function guestBookSeat(db: Db, storeId: number, b: Record<string, unknown>) {
  const sessionId = Number(b.sessionId);
  if (!Number.isSafeInteger(sessionId)) throw new DomainError('sessionId must be an integer', 422);
  const q = parseQuestionnaire(b);
  // Guests pay at the venue in v1: a priced seat is booked unpaid, staff mark it paid at check-in.
  return bookSeat(db, storeId, sessionId, q, {
    source: 'guest', paid: false,
    inviteCode: typeof b.inviteCode === 'string' ? b.inviteCode : undefined,
  });
}

export async function guestBuddySessions(db: Db, storeId: number) {
  const settings = settingsView(await settingsRow(db, storeId), storeId);
  if (!settings.enabled) return { enabled: false, allowUserCreate: false, sessions: [] };
  const rows = await db.all(
    `SELECT s.* ${SESSION_COUNTS} FROM buddy_sessions s
     WHERE s.store_id = ? AND s.status = 'open' AND s.ends_at >= ? ORDER BY s.starts_at LIMIT 50`,
    [storeId, Date.now()]);
  return {
    enabled: true, allowUserCreate: settings.allowUserCreate, defaultTableSize: settings.defaultTableSize,
    seatPriceFen: settings.seatPriceFen, firstDrinkIncluded: settings.firstDrinkIncluded,
    timezone: settings.timezone, sessions: rows.map((r) => sessionView(r)),
  };
}

async function bookingByCode(db: Db, code: string) {
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(code)) throw new DomainError('booking not found', 404);
  const r = await db.one('SELECT * FROM buddy_bookings WHERE code = ?', [code]);
  if (!r) throw new DomainError('booking not found', 404);
  return r;
}

/** What a guest sees with their code: their seat, their table-mates' first names, and topic cards. */
export async function guestBuddyBooking(db: Db, code: string) {
  const r = await bookingByCode(db, code);
  const s = await db.one('SELECT * FROM buddy_sessions WHERE id = ?', [r.session_id]);
  let tableMates: Array<{ id: number; name: string; language: string; vibe: string }> = [];
  let topicCards: TopicCard[] = [];
  if (r.assigned_table_no !== null) {
    const mates = await db.all(
      `SELECT id, name, language, vibe FROM buddy_bookings
       WHERE session_id = ? AND assigned_table_no = ? AND status IN ('booked','checked_in') ORDER BY seat_no`,
      [r.session_id, r.assigned_table_no]);
    tableMates = mates.map((m) => ({ id: Number(m.id), name: String(m.name).split(' ')[0], language: m.language, vibe: m.vibe }));
    const draws = await db.all(
      'SELECT card_index FROM buddy_topic_draws WHERE session_id = ? AND table_no = ? ORDER BY id',
      [r.session_id, r.assigned_table_no]);
    topicCards = draws.map((d) => TOPIC_CARDS[Number(d.card_index) % TOPIC_CARDS.length]);
  }
  const isHost = Boolean(r.is_host);
  let pendingRequests: Array<Record<string, unknown>> = [];
  let members: Array<{ id: number; name: string; status: string; isHost: boolean }> = [];
  if (s.origin === 'guest') {
    const rows = await db.all(
      `SELECT id, name, status, is_host FROM buddy_bookings WHERE session_id = ?
         AND status IN ('booked','checked_in') ORDER BY seat_no NULLS LAST, id`, [r.session_id]);
    members = rows.map((m) => ({
      id: Number(m.id), name: String(m.name).split(' ')[0], status: m.status, isHost: Boolean(m.is_host),
    }));
  }
  if (isHost) {
    const rows = await db.all(
      `SELECT id, name, age_range, gender, language, vibe, drink_pref, table_pref, created_at
       FROM buddy_bookings WHERE session_id = ? AND approval = 'pending' ORDER BY id`, [r.session_id]);
    pendingRequests = rows.map((x) => ({
      id: Number(x.id), name: x.name, ageRange: x.age_range, gender: x.gender, language: x.language,
      vibe: x.vibe, drinkPref: x.drink_pref, tablePref: x.table_pref, createdAt: Number(x.created_at),
    }));
  }
  return {
    booking: bookingView(r),
    session: sessionView(s, { inviteCode: isHost }),
    tableMates, topicCards, members, pendingRequests,
  };
}

/** The host approves or rejects a join request on their own table (host booking code is the key). */
export async function hostDecideBuddyRequest(db: Db, code: string, b: Record<string, unknown>, approve: boolean) {
  const bookingId = Number(b.bookingId);
  if (!Number.isSafeInteger(bookingId)) throw new DomainError('bookingId must be an integer', 422);
  return db.tx(async (t) => {
    const host = await t.one('SELECT * FROM buddy_bookings WHERE code = ? FOR UPDATE', [code]);
    if (!host || !host.is_host) throw new DomainError('only the table host can decide join requests', 403);
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? FOR UPDATE', [host.session_id]);
    if (s.status !== 'open') throw new DomainError(`session is ${s.status}`, 409);
    const r = await t.one(
      `SELECT * FROM buddy_bookings WHERE id = ? AND session_id = ? AND approval = 'pending' FOR UPDATE`,
      [bookingId, host.session_id]);
    if (!r) throw new DomainError('join request not found', 404);
    if (!approve) {
      await t.run(
        `UPDATE buddy_bookings SET status = 'cancelled', approval = 'rejected', cancelled_at = ? WHERE id = ?`,
        [Date.now(), bookingId]);
      return { bookingId, approval: 'rejected', status: 'cancelled' };
    }
    const taken = await t.one(
      `SELECT COUNT(*) AS n FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','checked_in')`,
      [host.session_id]);
    const seated = Number(taken.n) < storedTableSize(s.table_size, 6);
    await t.run(
      `UPDATE buddy_bookings SET approval = 'approved', status = ?, assigned_table_no = ?, seat_no = ? WHERE id = ?`,
      [seated ? 'booked' : 'waitlist', seated ? 1 : null, seated ? Number(taken.n) + 1 : null, bookingId]);
    return { bookingId, approval: 'approved', status: seated ? 'booked' : 'waitlist' };
  });
}

/** Cancel a whole session and every live seat on it (host cancelling their table, admin removal). */
async function cancelWholeSession(t: Db, s: any): Promise<{ cancelledSeats: number }> {
  const now = Date.now();
  const settings = settingsView(await settingsRow(t, Number(s.store_id)), Number(s.store_id));
  const inTime = now <= Number(s.starts_at) - settings.cancelCutoffMinutes * MINUTE_MS;
  await t.run(`UPDATE buddy_sessions SET status = 'cancelled' WHERE id = ?`, [s.id]);
  const rows = await t.all(
    `SELECT * FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','waitlist','checked_in') FOR UPDATE`,
    [s.id]);
  for (const r of rows) {
    const paymentStatus = r.payment_status === 'paid' && inTime ? 'refund_pending' : r.payment_status;
    await t.run(
      `UPDATE buddy_bookings SET status = 'cancelled', payment_status = ?, cancelled_at = ?,
         approval = CASE WHEN approval = 'pending' THEN 'rejected' ELSE approval END,
         assigned_table_no = NULL, seat_no = NULL WHERE id = ?`,
      [paymentStatus, now, r.id]);
  }
  return { cancelledSeats: rows.length };
}

/** Host cancels their own guest-created table; every seat on it is cancelled with it. */
export async function hostCancelBuddySession(db: Db, code: string) {
  return db.tx(async (t) => {
    const host = await t.one('SELECT * FROM buddy_bookings WHERE code = ? FOR UPDATE', [code]);
    if (!host || !host.is_host) throw new DomainError('only the table host can cancel this table', 403);
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? FOR UPDATE', [host.session_id]);
    if (s.status === 'cancelled') throw new DomainError('this table is already cancelled', 409);
    const out = await cancelWholeSession(t, s);
    await audit(t, { storeId: Number(s.store_id) }, 'buddy.session.host_cancel', 'buddy_session', Number(s.id), out);
    return { status: 'cancelled', sessionCancelled: true, ...out };
  });
}

/** Admin moderation: remove a session (guest-created or staff) and cancel every seat on it. */
export async function adminRemoveBuddySession(db: Db, actor: Actor, sessionId: number) {
  require_(actor, 'admin.write');
  return db.tx(async (t) => {
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? AND store_id = ? FOR UPDATE', [sessionId, actor.storeId]);
    if (!s) throw new DomainError('session not found', 404);
    if (s.status === 'cancelled') throw new DomainError('session is already cancelled', 409);
    const out = await cancelWholeSession(t, s);
    await audit(t, whoOf(actor), 'buddy.session.remove', 'buddy_session', sessionId,
      { origin: s.origin, hostName: s.host_name, ...out });
    return { status: 'cancelled', ...out };
  });
}

// ---------- matching run ----------

export async function runBuddyMatching(db: Db, actor: Actor, sessionId: number, b: Record<string, unknown> = {}) {
  require_(actor, 'admin.write');
  return db.tx(async (t) => {
    const s = await t.one('SELECT * FROM buddy_sessions WHERE id = ? AND store_id = ? FOR UPDATE', [sessionId, actor.storeId]);
    if (!s) throw new DomainError('session not found', 404);
    if (s.status === 'cancelled' || s.status === 'completed') throw new DomainError(`session is ${s.status}`, 409);
    const rows = await t.all(
      `SELECT * FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','checked_in') ORDER BY id FOR UPDATE`,
      [sessionId]);
    const guestBlocks = await t.all(
      `SELECT reporter_booking_id, reported_booking_id FROM buddy_guest_blocks WHERE session_id = ?`, [sessionId]);
    const blockedBy = new Map<number, number[]>();
    for (const g of guestBlocks) {
      const a = Number(g.reporter_booking_id);
      const c = Number(g.reported_booking_id);
      blockedBy.set(a, [...(blockedBy.get(a) ?? []), c]);
      blockedBy.set(c, [...(blockedBy.get(c) ?? []), a]);
    }
    const profiles: BuddyProfile[] = rows.map((r) => ({
      id: Number(r.id), ageRange: r.age_range, gender: r.gender, language: r.language, vibe: r.vibe,
      drinkPref: r.drink_pref, tablePref: r.table_pref, blockedIds: blockedBy.get(Number(r.id)) ?? [],
    }));
    const tableSize = storedTableSize(s.table_size, 6);
    const { tables, unassigned } = matchTables(profiles, {
      tableSize,
      maxTables: Number(s.capacity_tables),
      allowPartial: b.allowPartial === true,
    });
    await t.run('UPDATE buddy_bookings SET assigned_table_no = NULL, seat_no = NULL, compatibility_score = NULL WHERE session_id = ?', [sessionId]);
    for (const table of tables) {
      for (let i = 0; i < table.memberIds.length; i++) {
        await t.run(
          'UPDATE buddy_bookings SET assigned_table_no = ?, seat_no = ?, compatibility_score = ? WHERE id = ?',
          [table.tableNo, i + 1, table.score, table.memberIds[i]]);
      }
    }
    await audit(t, whoOf(actor), 'buddy.match', 'buddy_session', sessionId,
      { tableSize, tables: tables.length, seated: tables.reduce((n, x) => n + x.memberIds.length, 0), unassigned: unassigned.length });
    return { tables, unassigned };
  });
}

// ---------- booking actions ----------

async function staffBooking(t: Db, actor: Actor, bookingId: number) {
  const r = await t.one('SELECT * FROM buddy_bookings WHERE id = ? AND store_id = ? FOR UPDATE', [bookingId, actor.storeId]);
  if (!r) throw new DomainError('booking not found', 404);
  return r;
}

/** Promote the earliest waitlisted guest into a freed seat. */
async function promoteWaitlist(t: Db, sessionId: number): Promise<void> {
  const s = await t.one('SELECT capacity_tables, table_size FROM buddy_sessions WHERE id = ?', [sessionId]);
  const taken = await t.one(
    `SELECT COUNT(*) AS n FROM buddy_bookings WHERE session_id = ? AND status IN ('booked','checked_in')`, [sessionId]);
  if (Number(taken.n) >= Number(s.capacity_tables) * storedTableSize(s.table_size, 6)) return;
  const next = await t.one(
    `SELECT id FROM buddy_bookings WHERE session_id = ? AND status = 'waitlist' AND approval = 'approved' ORDER BY id LIMIT 1 FOR UPDATE`, [sessionId]);
  if (next) {
    const guestTable = (await t.one('SELECT origin FROM buddy_sessions WHERE id = ?', [sessionId]))?.origin === 'guest';
    await t.run(
      `UPDATE buddy_bookings SET status = 'booked', assigned_table_no = ?, seat_no = ? WHERE id = ?`,
      [guestTable ? 1 : null, guestTable ? Number(taken.n) + 1 : null, next.id]);
  }
}

async function cancelSeat(t: Db, r: any, now = Date.now()): Promise<{ status: string; paymentStatus: string }> {
  if (!['booked', 'waitlist'].includes(r.status)) throw new DomainError(`booking is ${r.status}, it cannot be cancelled`, 409);
  const s = await t.one('SELECT starts_at FROM buddy_sessions WHERE id = ?', [r.session_id]);
  const settings = settingsView(await settingsRow(t, Number(r.store_id)), Number(r.store_id));
  const inTime = now <= Number(s.starts_at) - settings.cancelCutoffMinutes * MINUTE_MS;
  // Paid and cancelled in time -> refund pending for staff to pay back. Late cancels keep the payment.
  const paymentStatus = r.payment_status === 'paid' && inTime ? 'refund_pending' : r.payment_status;
  await t.run(
    `UPDATE buddy_bookings SET status = 'cancelled', payment_status = ?, cancelled_at = ?,
       assigned_table_no = NULL, seat_no = NULL WHERE id = ?`,
    [paymentStatus, now, r.id]);
  if (r.status === 'booked') await promoteWaitlist(t, Number(r.session_id));
  return { status: 'cancelled', paymentStatus };
}

export async function cancelBuddyBooking(db: Db, actor: Actor, bookingId: number) {
  require_(actor, 'booking.create');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    const out = await cancelSeat(t, r);
    await audit(t, whoOf(actor), 'buddy.booking.cancel', 'buddy_booking', bookingId, out);
    return out;
  });
}

export async function guestCancelBuddyBooking(db: Db, code: string) {
  const found = await bookingByCode(db, code);
  // The host cancelling their seat cancels their whole guest-created table.
  if (found.is_host) return hostCancelBuddySession(db, code);
  return db.tx(async (t) => {
    const r = await t.one('SELECT * FROM buddy_bookings WHERE id = ? FOR UPDATE', [found.id]);
    return cancelSeat(t, r);
  });
}

/** Staff pay a pending refund back (cash/card at the venue) and close the booking as refunded. */
export async function refundBuddyBooking(db: Db, actor: Actor, bookingId: number) {
  require_(actor, 'admin.write');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    if (r.payment_status !== 'refund_pending') throw new DomainError('this booking has no refund pending', 409);
    await t.run(
      `UPDATE buddy_bookings SET status = 'refunded', payment_status = 'refunded', refunded_at = ?, refunded_by = ? WHERE id = ?`,
      [Date.now(), actor.id, bookingId]);
    await audit(t, whoOf(actor), 'buddy.booking.refund', 'buddy_booking', bookingId, { amountFen: Number(r.amount_fen) });
    return { status: 'refunded', paymentStatus: 'refunded', amountFen: Number(r.amount_fen) };
  });
}

export async function checkInBuddyBooking(db: Db, actor: Actor, bookingId: number, b: Record<string, unknown> = {}) {
  require_(actor, 'booking.create');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    if (r.status !== 'booked') throw new DomainError(`booking is ${r.status}, it cannot check in`, 409);
    // A priced seat booked unpaid (guest route) is paid at the door when staff say so.
    const payNow = r.payment_status === 'unpaid' && b.paid === true;
    const paidMethod = payNow ? oneOf(b.paidMethod ?? 'cash', PAY_METHODS, 'paidMethod') : r.paid_method;
    await t.run(
      `UPDATE buddy_bookings SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?,
         payment_status = ?, paid_method = ? WHERE id = ?`,
      [Date.now(), actor.id, payNow ? 'paid' : r.payment_status, paidMethod, bookingId]);
    await audit(t, whoOf(actor), 'buddy.booking.check_in', 'buddy_booking', bookingId, { paidNow: payNow });
    return bookingView(await t.one('SELECT * FROM buddy_bookings WHERE id = ?', [bookingId]), { staff: true });
  });
}

export async function noShowBuddyBooking(db: Db, actor: Actor, bookingId: number) {
  require_(actor, 'booking.create');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    if (r.status !== 'booked') throw new DomainError(`booking is ${r.status}`, 409);
    await t.run(`UPDATE buddy_bookings SET status = 'no_show', assigned_table_no = NULL, seat_no = NULL WHERE id = ?`, [bookingId]);
    await promoteWaitlist(t, Number(r.session_id));
    await audit(t, whoOf(actor), 'buddy.booking.no_show', 'buddy_booking', bookingId, {});
    return { status: 'no_show' };
  });
}

/** First drink included with the seat: staff redeem it once, at the bar. */
export async function redeemFirstDrink(db: Db, actor: Actor, bookingId: number) {
  require_(actor, 'booking.create');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    if (!r.first_drink_included) throw new DomainError('this seat does not include a first drink', 409);
    if (r.first_drink_redeemed_at !== null) throw new DomainError('the first drink was already redeemed', 409);
    if (!['booked', 'checked_in'].includes(r.status)) throw new DomainError(`booking is ${r.status}`, 409);
    await t.run('UPDATE buddy_bookings SET first_drink_redeemed_at = ? WHERE id = ?', [Date.now(), bookingId]);
    await audit(t, whoOf(actor), 'buddy.booking.first_drink', 'buddy_booking', bookingId, {});
    return { firstDrinkRedeemed: true };
  });
}

// ---------- report / block ----------

export async function reportBuddyGuest(db: Db, code: string, b: Record<string, unknown>) {
  const reporter = await bookingByCode(db, code);
  const reportedId = Number(b.reportedBookingId);
  if (!Number.isSafeInteger(reportedId) || reportedId === Number(reporter.id)) {
    throw new DomainError('reportedBookingId must be another guest at your table', 422);
  }
  const reported = await db.one(
    'SELECT id FROM buddy_bookings WHERE id = ? AND session_id = ?', [reportedId, reporter.session_id]);
  if (!reported) throw new DomainError('that guest is not in your session', 404);
  const reason = textOf(b.reason, 'reason', 500);
  if (!reason) throw new DomainError('please say what happened', 422);
  const id = await db.insert(
    `INSERT INTO buddy_reports (session_id, reporter_booking_id, reported_booking_id, reason, status, created_at)
     VALUES (?,?,?,?,?,?)`,
    [reporter.session_id, reporter.id, reportedId, reason, 'open', Date.now()]);
  // Blocking is personal and immediate: the pair is never seated together again in this session.
  if (b.block === true) {
    await db.run(
      `INSERT INTO buddy_guest_blocks (session_id, reporter_booking_id, reported_booking_id, created_at)
       VALUES (?,?,?,?) ON CONFLICT (session_id, reporter_booking_id, reported_booking_id) DO NOTHING`,
      [reporter.session_id, reporter.id, reportedId, Date.now()]);
  }
  return { reportId: id, blocked: b.block === true };
}

export async function resolveBuddyReport(db: Db, actor: Actor, reportId: number, b: Record<string, unknown>) {
  require_(actor, 'admin.write');
  const status = oneOf(b.status ?? 'resolved', ['resolved', 'dismissed'] as const, 'status');
  const n = await db.run(
    `UPDATE buddy_reports r SET status = ?, resolved_by = ?, resolved_at = ?
     FROM buddy_sessions s WHERE r.id = ? AND r.session_id = s.id AND s.store_id = ? AND r.status = 'open'`,
    [status, actor.id, Date.now(), reportId, actor.storeId]);
  if (!n) throw new DomainError('open report not found', 404);
  await audit(db, whoOf(actor), 'buddy.report.resolve', 'buddy_report', reportId, { status });
  return { status };
}

/** Venue block: this phone can no longer buy a drinking-buddy seat at this store. */
export async function blockBuddyGuest(db: Db, actor: Actor, bookingId: number, b: Record<string, unknown> = {}) {
  require_(actor, 'admin.write');
  return db.tx(async (t) => {
    const r = await staffBooking(t, actor, bookingId);
    const reason = textOf(b.reason, 'reason', 500);
    await t.run(
      `INSERT INTO buddy_blocks (store_id, phone, reason, created_by, created_at, active) VALUES (?,?,?,?,?,TRUE)
       ON CONFLICT (store_id, phone) WHERE active DO UPDATE SET reason = EXCLUDED.reason`,
      [actor.storeId, r.phone, reason, actor.id, Date.now()]);
    if (['booked', 'waitlist'].includes(r.status)) await cancelSeat(t, r);
    await audit(t, whoOf(actor), 'buddy.guest.block', 'buddy_booking', bookingId, { reason });
    return { blocked: true };
  });
}

export async function unblockBuddyPhone(db: Db, actor: Actor, b: Record<string, unknown>) {
  require_(actor, 'admin.write');
  const phone = cleanPhone(b.phone);
  const n = await db.run('UPDATE buddy_blocks SET active = FALSE WHERE store_id = ? AND phone = ? AND active', [actor.storeId, phone]);
  if (!n) throw new DomainError('no active block for that phone', 404);
  await audit(db, whoOf(actor), 'buddy.guest.unblock', 'store', actor.storeId, {});
  return { blocked: false };
}

// ---------- topic card draws ----------

/** Draw the next topic card for a table; cards do not repeat until the deck is exhausted. */
export async function drawTopicCard(db: Db, actor: Actor, sessionId: number, tableNo: number) {
  require_(actor, 'booking.create');
  if (!Number.isInteger(tableNo) || tableNo < 1 || tableNo > MAX_TABLES) throw new DomainError('tableNo out of range', 422);
  return db.tx(async (t) => {
    const s = await t.one('SELECT id FROM buddy_sessions WHERE id = ? AND store_id = ? FOR UPDATE', [sessionId, actor.storeId]);
    if (!s) throw new DomainError('session not found', 404);
    const drawn = await t.all('SELECT card_index FROM buddy_topic_draws WHERE session_id = ? AND table_no = ?', [sessionId, tableNo]);
    const used = new Set(drawn.map((d) => Number(d.card_index)));
    let next = TOPIC_CARDS.findIndex((_, i) => !used.has(i));
    if (next === -1) {
      await t.run('DELETE FROM buddy_topic_draws WHERE session_id = ? AND table_no = ?', [sessionId, tableNo]);
      next = 0;
    }
    await t.run('INSERT INTO buddy_topic_draws (session_id, table_no, card_index, drawn_at, drawn_by) VALUES (?,?,?,?,?)',
      [sessionId, tableNo, next, Date.now(), actor.id]);
    return { tableNo, cardIndex: next, card: TOPIC_CARDS[next], drawnCount: used.size + 1, deckSize: TOPIC_CARDS.length };
  });
}
