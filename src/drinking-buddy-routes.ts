// Drinking-buddy table routes: staff POS (sessions, counter seat sale, matching, check-in)
// plus the guest self-booking routes, keyed by company/store code like the guest queue.
import type { Db } from './db.ts';
import { DomainError } from './db.ts';
import type { Actor } from './auth.ts';
import { requireModule } from './business.ts';
import { RateLimiter } from './ops.ts';
import { storeByCode } from './guest/venue.ts';
import {
  adminRemoveBuddySession, blockBuddyGuest, buddySessionDetail, buddySettings, cancelBuddyBooking,
  checkInBuddyBooking, counterSeatSale, createBuddySession, drawTopicCard, guestBookSeat,
  guestBuddyBooking, guestBuddyInvite, guestBuddySessions, guestCancelBuddyBooking,
  guestCreateBuddySession, hostCancelBuddySession, hostDecideBuddyRequest, listBuddySessions,
  noShowBuddyBooking, redeemFirstDrink, refundBuddyBooking, reportBuddyGuest, resolveBuddyReport,
  runBuddyMatching, saveBuddySettings, TOPIC_CARDS, unblockBuddyPhone, updateBuddySession,
} from './drinking-buddy.ts';

interface Ctx { db: Db; actor: Actor; params: string[]; body: any; query: URLSearchParams; ip: string }
type RouteFn = (method: string, path: string, auth: boolean, handler: (ctx: Ctx) => unknown) => void;

const GUEST_BOOKINGS_PER_IP_PER_HOUR = 20;
const GUEST_TABLES_PER_IP_PER_HOUR = 10;
const HOUR_MS = 3_600_000;

export function registerDrinkingBuddyRoutes(route: RouteFn, { num }: { num: (v: unknown) => number }): void {
  const on = (db: Db, actor: Actor) => requireModule(db, actor.tenantId, 'drinkingBuddy');
  const staff = (fn: (ctx: Ctx) => unknown) => async (ctx: Ctx) => {
    await on(ctx.db, ctx.actor);
    return fn(ctx);
  };

  route('GET', '/api/buddy/settings', true, staff(({ db, actor }) => buddySettings(db, actor)));
  route('PATCH', '/api/buddy/settings', true, staff(({ db, actor, body }) => saveBuddySettings(db, actor, body)));

  route('GET', '/api/buddy/sessions', true, staff(({ db, actor }) => listBuddySessions(db, actor)));
  route('POST', '/api/buddy/sessions', true, staff(({ db, actor, body }) => createBuddySession(db, actor, body)));
  route('GET', '/api/buddy/sessions/:id', true, staff(({ db, actor, params }) => buddySessionDetail(db, actor, num(params[0]))));
  route('PATCH', '/api/buddy/sessions/:id', true, staff(({ db, actor, params, body }) => updateBuddySession(db, actor, num(params[0]), body)));
  // Admin moderation: remove a session (incl. guest-created) and cancel every seat on it.
  route('POST', '/api/buddy/sessions/:id/remove', true, staff(({ db, actor, params }) => adminRemoveBuddySession(db, actor, num(params[0]))));
  route('POST', '/api/buddy/sessions/:id/match', true, staff(({ db, actor, params, body }) => runBuddyMatching(db, actor, num(params[0]), body)));
  route('POST', '/api/buddy/sessions/:id/tables/:tableNo/topic-card', true,
    staff(({ db, actor, params }) => drawTopicCard(db, actor, num(params[0]), num(params[1]))));
  route('GET', '/api/buddy/topic-cards', true, staff(() => ({ cards: TOPIC_CARDS })));

  // POS counter seat sale: questionnaire + payment taken at the till.
  route('POST', '/api/buddy/counter-sale', true, staff(({ db, actor, body }) => counterSeatSale(db, actor, body)));

  route('POST', '/api/buddy/bookings/:id/check-in', true, staff(({ db, actor, params, body }) => checkInBuddyBooking(db, actor, num(params[0]), body)));
  route('POST', '/api/buddy/bookings/:id/cancel', true, staff(({ db, actor, params }) => cancelBuddyBooking(db, actor, num(params[0]))));
  route('POST', '/api/buddy/bookings/:id/refund', true, staff(({ db, actor, params }) => refundBuddyBooking(db, actor, num(params[0]))));
  route('POST', '/api/buddy/bookings/:id/no-show', true, staff(({ db, actor, params }) => noShowBuddyBooking(db, actor, num(params[0]))));
  route('POST', '/api/buddy/bookings/:id/first-drink', true, staff(({ db, actor, params }) => redeemFirstDrink(db, actor, num(params[0]))));
  route('POST', '/api/buddy/bookings/:id/block', true, staff(({ db, actor, params, body }) => blockBuddyGuest(db, actor, num(params[0]), body)));
  route('POST', '/api/buddy/unblock', true, staff(({ db, actor, body }) => unblockBuddyPhone(db, actor, body)));
  route('POST', '/api/buddy/reports/:id/resolve', true, staff(({ db, actor, params, body }) => resolveBuddyReport(db, actor, num(params[0]), body)));

  // ---- guest self-booking (no staff login; the booking code is the guest's key) ----
  const guestLimiter = new RateLimiter(GUEST_BOOKINGS_PER_IP_PER_HOUR, HOUR_MS);
  const guestStore = async (db: Db, company: string, storeCode: string) => {
    const store = await storeByCode(db, company, storeCode);
    await requireModule(db, store.tenantId, 'drinkingBuddy');
    return store;
  };
  route('GET', '/api/guest/buddy/:company/:store', false, async ({ db, params }) => {
    const store = await guestStore(db, params[0], params[1]);
    return { store: { name: store.storeName, code: store.storeCode }, ...(await guestBuddySessions(db, store.storeId)) };
  });
  route('POST', '/api/guest/buddy/:company/:store/book', false, async ({ db, params, body, ip }) => {
    if (!guestLimiter.allow(ip)) throw new DomainError('too many seat bookings from this address', 429);
    const store = await guestStore(db, params[0], params[1]);
    return guestBookSeat(db, store.storeId, body);
  });
  // Guests create their own table: host questionnaire = first seat, invite code comes back.
  const createLimiter = new RateLimiter(GUEST_TABLES_PER_IP_PER_HOUR, HOUR_MS);
  route('POST', '/api/guest/buddy/:company/:store/create', false, async ({ db, params, body, ip }) => {
    if (!createLimiter.allow(ip)) throw new DomainError('too many tables created from this address', 429);
    const store = await guestStore(db, params[0], params[1]);
    return guestCreateBuddySession(db, store.storeId, body);
  });
  route('GET', '/api/guest/buddy/:company/:store/invite/:code', false, async ({ db, params }) => {
    const store = await guestStore(db, params[0], params[1]);
    return guestBuddyInvite(db, store.storeId, params[2]);
  });
  route('GET', '/api/guest/buddy-booking/:code', false, ({ db, params }) => guestBuddyBooking(db, params[0]));
  route('POST', '/api/guest/buddy-booking/:code/cancel', false, ({ db, params }) => guestCancelBuddyBooking(db, params[0]));
  route('POST', '/api/guest/buddy-booking/:code/report', false, ({ db, params, body }) => reportBuddyGuest(db, params[0], body));
  // Host controls, keyed by the host's booking code.
  route('POST', '/api/guest/buddy-booking/:code/approve', false, ({ db, params, body }) => hostDecideBuddyRequest(db, params[0], body, true));
  route('POST', '/api/guest/buddy-booking/:code/reject', false, ({ db, params, body }) => hostDecideBuddyRequest(db, params[0], body, false));
  route('POST', '/api/guest/buddy-booking/:code/cancel-session', false, ({ db, params }) => hostCancelBuddySession(db, params[0]));
}
