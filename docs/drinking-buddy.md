# Drinking-buddy tables — "Table for Six"

Guests buy **one seat**, answer a short questionnaire, and are matched **six to a table**
by compatibility. Built for the Level 1 KTV lounge, but it is a normal NightPOS module:
any bar company can switch it on per store.

## How a night runs

1. **Admin setup (once per store):** Buddy Tables tab → **Settings** → switch on,
   set the default seat price (yuan; `0` = free), first-drink included or not, and the
   free-cancel cutoff (minutes before the session starts). Settings start **off** with a
   free seat, so nothing sells until an admin opts in.
2. **Create a session** (admin): title, start/end, how many tables of six, seat price
   (prefilled from Settings; changing it later does not reprice seats already sold),
   first-drink flag.
3. **Sell seats at the counter:** Buddy Tables → **Sell a seat**. Staff take the
   questionnaire — name, phone, age range (18-24 / 25-34 / 35-44 / 45+), gender,
   language (English / Chinese / Indonesian / Malay / other), vibe
   (chill / party / singing), drink preference, mixed or all-women table, and the
   guest's 18+ confirmation — plus payment method. The guest gets a **booking code**.
   When the session is full, further seats go on the **waitlist**.
4. **Guests can also book themselves:** `GET /api/guest/buddy/:company/:store` lists open
   sessions, `POST .../book` takes the same questionnaire and returns the booking code.
   Priced guest seats are booked **unpaid** and paid at the door (staff tick paid at
   check-in); free seats need no payment.
5. **Match tables** (admin): guests are seated six to a table (see Matching). Run it
   again any time before the session; assignments are rebuilt from booked/checked-in
   guests. Tick "seat leftovers as a smaller table" to seat a remainder of 4–5.
6. **Check-in** at the door, **first drink** redeemed once at the bar.
7. **Topic cards:** per table, draw a card (24 bilingual cards, no repeats until the
   deck runs out). Guests see their table's cards with their booking code.
8. **Cancel / refund:** cancelling before the cutoff with a paid seat sets
   *refund pending*; an admin pays it back and marks **Refund**. Late cancels keep the
   payment. A freed seat promotes the earliest waitlisted guest automatically.
9. **Report / block:** a guest can report a table-mate with their code and block them
   (the pair is never seated together again that session). Staff resolve reports, and an
   admin can venue-block a phone so it cannot buy buddy seats at that store again
   (unblock by phone via the API).

Guests manage their seat with the booking code only:
`GET /api/guest/buddy-booking/:code` (seat, table, table-mates' first names, topic cards),
`POST .../cancel`, `POST .../report`. Full phone numbers are never shown to guests.

## Matching

Deterministic greedy matching (`matchTables` in `src/drinking-buddy.ts`, unit-tested):

- **Hard rules, never broken:** an all-women table seats only women who asked for it;
  guest-blocked pairs are never seated together.
- **Score** per pair: same language, same/compatible vibe (chill+party is penalised),
  close age range, same drink preference; a mixed table that actually mixes gets a bonus.
- Each table is seeded by the earliest-booked unseated guest, then filled with whoever
  lifts the table's mean compatibility most. Tables cap at the session's table count;
  leftovers stay unseated (or one smaller table, if the admin allows partial).

## Permissions

- `booking.create` (host/cashier/manager/owner): view sessions/guests, counter seat sale,
  check-in, cancel, no-show, first-drink, topic-card draw.
- `admin.write` (manager/owner): settings and price, create/edit sessions, run matching,
  refunds, venue block/unblock, resolve reports.
- The tab and API exist only while the company has the **drinkingBuddy** module on
  (bar preset includes it; owner switches modules in Business settings).

## Data

Migration 26 adds `buddy_settings`, `buddy_sessions`, `buddy_bookings`, `buddy_reports`,
`buddy_guest_blocks`, `buddy_blocks`, `buddy_topic_draws`. Money is integer fen.
One active seat per phone per session is enforced by a partial unique index.

## Not in v1

Online payment for guest seats (pay at the door), guest-app screen (API only — the staff
tab is the UI), SMS/WhatsApp reminders, and automatic matching on a timer (admin runs it).
