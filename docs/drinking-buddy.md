# Drinking-buddy tables — "Buddy Table"

Guests buy **one seat**, answer a short questionnaire, and are matched **2, 4 or 6 to a
table** by compatibility (table size is an admin setting, default **4**). Built for the Level 1 KTV lounge, but it is a normal NightPOS module:
any bar company can switch it on per store.

## How a night runs

1. **Admin setup (once per store):** Buddy Tables tab → **Settings** → switch on,
   set the **default people per table (2, 4 or 6; starts at 4)**, the default seat price
   (yuan; `0` = free), first-drink included or not, and the free-cancel cutoff (minutes
   before the session starts). Settings start **off** with a free seat, so nothing sells
   until an admin opts in.
2. **Create a session** (admin): title, start/end, how many tables, **people per table**
   (prefilled from Settings; the session snapshots it, so changing Settings later does not
   resize sessions already created), seat price (also prefilled; changing it later does not
   reprice seats already sold), first-drink flag. Capacity in seats is tables × people per
   table. Editing a session's size clears its table assignments (re-run matching) and is
   refused if it would drop capacity below seats already booked.
3. **Sell seats at the counter:** Buddy Tables → **Sell a seat**. Staff take the
   questionnaire — name, phone, age range (18-24 / 25-34 / 35-44 / 45+), gender,
   language (English / Chinese / Indonesian / Malay / other), vibe
   (chill / party / singing), drink preference, mixed or all-women table, and the
   guest's 18+ confirmation — plus payment method. The guest gets a **booking code**.
   When the session is full, further seats go on the **waitlist**.
4. **Guests can also book themselves:** in the customer app (**Buddy Tables** tile, or
   `/g/<company>/buddy`) or by API — `GET /api/guest/buddy/:company/:store` lists open
   sessions, `POST .../book` takes the same questionnaire and returns the booking code.
   Priced guest seats are booked **unpaid** and paid at the door (staff tick paid at
   check-in); free seats need no payment.
4b. **Guests can create their own table** (Settings → *Guests can create their own table*,
   on by default once Buddy Tables are on): customer app → **Create my table** → date/time,
   table size **2, 4 or 6**, optional title, approve-who-joins on/off, and the host
   questionnaire (18+ confirmation included) — the host is the first seat. One table per
   creation; the **seat price is always the admin setting** (a guest host never sets a
   price). The start/end must sit inside **venue hours, Sun-Thu 5pm-2am and Fri-Sat
   5pm-3am** in the Settings timezone (default Asia/Jakarta), up to 60 days ahead. The
   host gets an **invite link** (`/g/<company>/buddy?store=…&invite=…`): friends opening
   it join straight in; anyone joining from the list without the link waits as a
   **join request** for the host to **Approve/Reject** on their My-table card (when
   approve-who-joins is on). The host can **cancel the whole table**; cancelling the
   host seat does the same. Spam guards: max upcoming tables per host phone (Settings,
   default 2), 5 creations a day per phone, 10 an hour per IP, venue-blocked phones
   cannot host. Staff see guest tables in the Buddy Tables tab marked **Guest-created**
   with the host name and pending-request count, and an admin can **Remove table**
   (cancels the table and every seat; paid seats cancelled in time go refund-pending).
5. **Match tables** (admin): guests are seated at the session's table size (see Matching).
   Run it again any time before the session; assignments are rebuilt from booked/checked-in
   guests. Tick "seat leftovers as a smaller table" to seat a remainder (4–5 of a 6-table,
   2–3 of a 4-table; a single leftover of a 2-table stays unseated).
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
  refunds, venue block/unblock, resolve reports, remove any session (moderation).
- Guests: create/join tables with the questionnaire + 18+ confirmation; the host's booking
  code approves/rejects join requests and cancels their table. Invite codes are shown only
  to the host (and staff), never in the guest session list.
- The tab and API exist only while the company has the **drinkingBuddy** module on
  (bar preset includes it; owner switches modules in Business settings).

## Data

Migration 26 adds `buddy_settings`, `buddy_sessions`, `buddy_bookings`, `buddy_reports`,
`buddy_guest_blocks`, `buddy_blocks`, `buddy_topic_draws`. Migration 27 adds the table
size: `buddy_settings.default_table_size` (default 4) and `buddy_sessions.table_size`
(existing sessions keep 6, the size they were sold as; new sessions snapshot the setting
or an explicit 2/4/6). Migration 28 adds guest-created tables, all defaulting to the old
behaviour: `buddy_settings.allow_user_create` (default on), `user_max_active` (2),
`timezone` (Asia/Jakarta); `buddy_sessions.origin` (`staff`/`guest`), `host_phone`,
`host_name`, `invite_code`, `approval_required`; `buddy_bookings.is_host` and `approval`
(`approved`/`pending`/`rejected` — pending requests sit in `waitlist` status so they never
hold a seat or auto-promote). Money is integer fen.
One active seat per phone per session is enforced by a partial unique index.

## Not in v1

Online payment for guest seats (pay at the door), SMS/WhatsApp reminders, and automatic
matching on a timer (admin runs it).
