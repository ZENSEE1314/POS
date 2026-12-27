import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { seed } from '../src/seed.ts';
import { compatibility, hardIncompatible, matchTables, TABLE_SIZE } from '../src/drinking-buddy.ts';
import type { BuddyProfile } from '../src/drinking-buddy.ts';

const profile = (id: number, over: Partial<BuddyProfile> = {}): BuddyProfile => ({
  id, ageRange: '25-34', gender: 'woman', language: 'en', vibe: 'chill',
  drinkPref: 'beer', tablePref: 'mixed', ...over,
});

// ---------- matching logic ----------

test('matching: twelve similar guests fill two tables of six', () => {
  const guests = Array.from({ length: 12 }, (_, i) => profile(i + 1, { gender: i % 2 ? 'man' : 'woman' }));
  const { tables, unassigned } = matchTables(guests);
  assert.equal(tables.length, 2);
  assert.ok(tables.every((x) => x.memberIds.length === TABLE_SIZE));
  assert.equal(unassigned.length, 0);
});

test('matching: language and vibe pull guests together', () => {
  const chillEn = Array.from({ length: 6 }, (_, i) => profile(i + 1));
  const partyZh = Array.from({ length: 6 }, (_, i) => profile(i + 7, { language: 'zh', vibe: 'party', gender: 'man' }));
  const { tables } = matchTables([...partyZh, ...chillEn]); // shuffled input order
  const first = tables.find((x) => x.memberIds.includes(1))!;
  assert.deepEqual([...first.memberIds].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  const second = tables.find((x) => x.memberIds.includes(7))!;
  assert.deepEqual([...second.memberIds].sort((a, b) => a - b), [7, 8, 9, 10, 11, 12]);
});

test('matching: all-women preference is a hard rule', () => {
  const women = Array.from({ length: 6 }, (_, i) => profile(i + 1, { tablePref: 'all_women' }));
  const men = Array.from({ length: 6 }, (_, i) => profile(i + 7, { gender: 'man' }));
  assert.equal(hardIncompatible(women[0], men[0]), true);
  assert.equal(compatibility(women[0], men[0]), -Infinity);
  const { tables } = matchTables([...women, ...men]);
  const womensTable = tables.find((x) => x.memberIds.includes(1))!;
  assert.ok(womensTable.memberIds.every((id) => id <= 6));
});

test('matching: blocked pairs are never seated together', () => {
  const guests = Array.from({ length: 12 }, (_, i) => profile(i + 1));
  guests[0].blockedIds = [2];
  const { tables } = matchTables(guests);
  const tableOf1 = tables.find((x) => x.memberIds.includes(1))!;
  assert.ok(!tableOf1.memberIds.includes(2));
});

test('matching: leftovers stay unseated unless partial tables are allowed', () => {
  const seven = Array.from({ length: 7 }, (_, i) => profile(i + 1));
  const strict = matchTables(seven);
  assert.equal(strict.tables.length, 1);
  assert.equal(strict.unassigned.length, 1);
  const partial = matchTables(Array.from({ length: 10 }, (_, i) => profile(i + 1)), { allowPartial: true });
  assert.deepEqual(partial.tables.map((x) => x.memberIds.length), [6, 4]);
  assert.equal(partial.unassigned.length, 0);
});

test('matching: capacity caps the number of tables', () => {
  const guests = Array.from({ length: 18 }, (_, i) => profile(i + 1));
  const { tables, unassigned } = matchTables(guests, { maxTables: 2 });
  assert.equal(tables.length, 2);
  assert.equal(unassigned.length, 6);
});

test('compatibility: same language/vibe/age beats a mismatch', () => {
  const a = profile(1);
  const same = profile(2);
  const different = profile(3, { language: 'zh', vibe: 'party', ageRange: '45+', drinkPref: 'wine' });
  assert.ok(compatibility(a, same) > compatibility(a, different));
});

// ---------- HTTP flow ----------

const ENV = { PAY_MODE: 'mock', MOCK_PAY_SECRET: 's3cret' } as NodeJS.ProcessEnv;
let server: Server;
let base: string;
let db: Db;
const tokens: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const questionnaire = (n: number, over: Record<string, unknown> = {}) => ({
  name: `Guest ${n}`, phone: `138000001${String(n).padStart(2, '0')}`, ageRange: '25-34',
  gender: n % 2 ? 'woman' : 'man', language: 'en', vibe: 'chill', drinkPref: 'beer',
  tablePref: 'mixed', confirmAdult: true, ...over,
});

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL);
  await seed(db);
  server = createApp(db, ENV);
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const users: Record<string, [string, string]> = {
    host: ['flag.host', '1111'], cashier: ['flag.cashier', '3333'], manager: ['flag.manager', '4444'],
  };
  for (const [k, [username, pin]] of Object.entries(users)) {
    tokens[k] = (await call('POST', '/api/login', { company: 'doloruu', username, pin })).json.token;
  }
});
after(async () => {
  server.close();
  await db.close();
});

let sessionId: number;
const bookingIds: number[] = [];
let guestCode = '';

test('settings default to off with a free seat, and only an admin changes them', async () => {
  const beforeSettings = await call('GET', '/api/buddy/settings', undefined, tokens.host);
  assert.equal(beforeSettings.json.enabled, false);
  assert.equal(beforeSettings.json.seatPriceFen, 0);
  const denied = await call('PATCH', '/api/buddy/settings', { enabled: true }, tokens.host);
  assert.equal(denied.status, 403);
  const saved = await call('PATCH', '/api/buddy/settings',
    { enabled: true, seatPriceFen: 5000, firstDrinkIncluded: true, cancelCutoffMinutes: 120 }, tokens.manager);
  assert.equal(saved.json.enabled, true);
  assert.equal(saved.json.seatPriceFen, 5000);
});

test('admin creates a session; counter sells seats with the questionnaire', async () => {
  const denied = await call('POST', '/api/buddy/sessions', { startsAt: Date.now() + 3_600_000 }, tokens.cashier);
  assert.equal(denied.status, 403);
  const created = await call('POST', '/api/buddy/sessions', {
    title: 'Friday Table for Six', startsAt: Date.now() + 24 * 3_600_000, capacityTables: 1,
  }, tokens.manager);
  assert.equal(created.status, 200);
  sessionId = created.json.id;
  assert.equal(created.json.seatPriceFen, 5000); // admin default price
  assert.equal(created.json.firstDrinkIncluded, true);
  assert.equal(created.json.capacitySeats, 6);

  // Under-18 confirmation and all-women misuse are refused.
  assert.equal((await call('POST', '/api/buddy/counter-sale',
    { sessionId, ...questionnaire(90, { confirmAdult: false }) }, tokens.cashier)).status, 422);
  assert.equal((await call('POST', '/api/buddy/counter-sale',
    { sessionId, ...questionnaire(91, { gender: 'man', tablePref: 'all_women' }) }, tokens.cashier)).status, 422);

  for (let n = 1; n <= 6; n++) {
    const sale = await call('POST', '/api/buddy/counter-sale',
      { sessionId, ...questionnaire(n), paidMethod: 'cash', paid: true }, tokens.cashier);
    assert.equal(sale.status, 200, JSON.stringify(sale.json));
    assert.equal(sale.json.status, 'booked');
    assert.equal(sale.json.paymentStatus, 'paid');
    assert.equal(sale.json.amountFen, 5000);
    assert.equal(sale.json.firstDrinkIncluded, true);
    assert.ok(sale.json.code);
    bookingIds.push(sale.json.id);
    if (n === 1) guestCode = sale.json.code;
  }
  // Seventh seat waitlists; the same phone cannot hold two seats.
  const seventh = await call('POST', '/api/buddy/counter-sale',
    { sessionId, ...questionnaire(7), paid: true }, tokens.cashier);
  assert.equal(seventh.json.status, 'waitlist');
  const dup = await call('POST', '/api/buddy/counter-sale',
    { sessionId, ...questionnaire(1), paid: true }, tokens.cashier);
  assert.equal(dup.status, 409);
});

test('matching assigns one table of six with seats and a score', async () => {
  const denied = await call('POST', `/api/buddy/sessions/${sessionId}/match`, {}, tokens.host);
  assert.equal(denied.status, 403);
  const matched = await call('POST', `/api/buddy/sessions/${sessionId}/match`, {}, tokens.manager);
  assert.equal(matched.json.tables.length, 1);
  assert.equal(matched.json.tables[0].memberIds.length, 6);
  const detail = await call('GET', `/api/buddy/sessions/${sessionId}`, undefined, tokens.host);
  const seated = detail.json.bookings.filter((b: any) => b.assignedTableNo === 1);
  assert.equal(seated.length, 6);
  assert.deepEqual(seated.map((b: any) => b.seatNo).sort(), [1, 2, 3, 4, 5, 6]);
  assert.ok(seated.every((b: any) => typeof b.compatibilityScore === 'number'));
});

test('check-in and first-drink redemption happen once', async () => {
  const id = bookingIds[0];
  const checked = await call('POST', `/api/buddy/bookings/${id}/check-in`, {}, tokens.host);
  assert.equal(checked.json.status, 'checked_in');
  assert.equal((await call('POST', `/api/buddy/bookings/${id}/check-in`, {}, tokens.host)).status, 409);
  assert.equal((await call('POST', `/api/buddy/bookings/${id}/first-drink`, {}, tokens.host)).status, 200);
  assert.equal((await call('POST', `/api/buddy/bookings/${id}/first-drink`, {}, tokens.host)).status, 409);
});

test('guest sees their table by code, draws topic cards via staff, and can report/block', async () => {
  const mine = await call('GET', `/api/guest/buddy-booking/${guestCode}`);
  assert.equal(mine.json.booking.assignedTableNo, 1);
  assert.equal(mine.json.tableMates.length, 6);
  assert.ok(!JSON.stringify(mine.json).includes('138000001')); // no full phone numbers leak

  const card1 = await call('POST', `/api/buddy/sessions/${sessionId}/tables/1/topic-card`, {}, tokens.host);
  const card2 = await call('POST', `/api/buddy/sessions/${sessionId}/tables/1/topic-card`, {}, tokens.host);
  assert.notEqual(card1.json.cardIndex, card2.json.cardIndex);
  assert.ok(card1.json.card.en && card1.json.card.zh);
  const after = await call('GET', `/api/guest/buddy-booking/${guestCode}`);
  assert.equal(after.json.topicCards.length, 2);

  const reported = bookingIds[1];
  const report = await call('POST', `/api/guest/buddy-booking/${guestCode}/report`,
    { reportedBookingId: reported, reason: 'too loud', block: true });
  assert.equal(report.status, 200);
  assert.equal(report.json.blocked, true);
  const detail = await call('GET', `/api/buddy/sessions/${sessionId}`, undefined, tokens.manager);
  assert.equal(detail.json.reports.filter((r: any) => r.status === 'open').length, 1);
  const resolved = await call('POST', `/api/buddy/reports/${report.json.reportId}/resolve`,
    { status: 'resolved' }, tokens.manager);
  assert.equal(resolved.json.status, 'resolved');
});

test('cancel in time makes a refund pending, promotes the waitlist, then staff refund', async () => {
  const id = bookingIds[2];
  const cancelled = await call('POST', `/api/buddy/bookings/${id}/cancel`, {}, tokens.cashier);
  assert.equal(cancelled.json.status, 'cancelled');
  assert.equal(cancelled.json.paymentStatus, 'refund_pending');
  const detail = await call('GET', `/api/buddy/sessions/${sessionId}`, undefined, tokens.host);
  const promoted = detail.json.bookings.find((b: any) => b.name === 'Guest 7');
  assert.equal(promoted.status, 'booked');
  assert.equal((await call('POST', `/api/buddy/bookings/${id}/refund`, {}, tokens.cashier)).status, 403);
  const refunded = await call('POST', `/api/buddy/bookings/${id}/refund`, {}, tokens.manager);
  assert.deepEqual(
    { status: refunded.json.status, paymentStatus: refunded.json.paymentStatus, amountFen: refunded.json.amountFen },
    { status: 'refunded', paymentStatus: 'refunded', amountFen: 5000 });
});

test('guest self-booking lists open sessions and books unpaid; staff block stops rebooking', async () => {
  const listing = await call('GET', '/api/guest/buddy/doloruu/FLAG');
  assert.equal(listing.json.enabled, true);
  assert.ok(listing.json.sessions.some((s: any) => s.id === sessionId));

  const created = await call('POST', '/api/buddy/sessions', {
    title: 'Saturday Table for Six', startsAt: Date.now() + 48 * 3_600_000, capacityTables: 2, seatPriceFen: 0,
  }, tokens.manager);
  const freeSession = created.json.id;
  assert.equal(created.json.seatPriceFen, 0);
  const booked = await call('POST', '/api/guest/buddy/doloruu/FLAG/book',
    { sessionId: freeSession, ...questionnaire(20) });
  assert.equal(booked.status, 200, JSON.stringify(booked.json));
  assert.equal(booked.json.paymentStatus, 'free');
  assert.equal(booked.json.source, 'guest');

  // Venue block: cancels the seat and the phone cannot book again until unblocked.
  const blocked = await call('POST', `/api/buddy/bookings/${booked.json.id}/block`,
    { reason: 'repeated no-show' }, tokens.manager);
  assert.equal(blocked.json.blocked, true);
  const rebook = await call('POST', '/api/guest/buddy/doloruu/FLAG/book',
    { sessionId: freeSession, ...questionnaire(20) });
  assert.equal(rebook.status, 403);
  const unblocked = await call('POST', '/api/buddy/unblock', { phone: questionnaire(20).phone }, tokens.manager);
  assert.equal(unblocked.json.blocked, false);
  const again = await call('POST', '/api/guest/buddy/doloruu/FLAG/book',
    { sessionId: freeSession, ...questionnaire(20) });
  assert.equal(again.status, 200);

  // Guest cancel by code.
  const cancelled = await call('POST', `/api/guest/buddy-booking/${again.json.code}/cancel`, {});
  assert.equal(cancelled.json.status, 'cancelled');
});
