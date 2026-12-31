# NightPOS test tenant — admin, staff & guest training

Safe way for **everyone** to practise on the live system without touching real data.
The demo seed (`doloruu`, published PINs) is dev-only and is blocked in production —
never enable `SEED_DEMO` / `PAY_MODE=mock` on the live server.

## What it is
- Separate company code **`test`** ("TEST — NightPOS Training"), **unlisted** in the guest directory.
- Own store, TEST tables, TEST products, own bills/stock/members/reports. Real tenants are untouched.
- Six training accounts, random 6-digit PINs shown **once** when created/reset.
- **Every test account can see/use all admin features** (owner-level inside `test` only;
  usernames keep the job label). Real companies' roles are unchanged.

## Admin (platform owner) — create / reset
Needs the server's `PLATFORM_ADMIN_KEY` (never share it with staff):

```bash
curl -X POST https://zhaocaimao.work/platform/test-tenant -H "x-admin-key: <PLATFORM_ADMIN_KEY>"
```

Returns company `test` + accounts `test.owner / test.finance / test.manager / test.cashier /
test.waiter / test.host` with PINs. Calling again **resets all PINs** and signs test users out.
Hand each person only their own PIN. Turn training off afterwards:

```bash
curl -X POST https://zhaocaimao.work/platform/companies/test/active \
  -H "x-admin-key: <PLATFORM_ADMIN_KEY>" -H 'Content-Type: application/json' -d '{"active":false}'
```

## Staff login
Open the POS, company code **`test`**, your `test.<job>` username + PIN.
All six (`test.owner/finance/manager/cashier/waiter/host`) open Admin, Stock, Reports,
Payroll, HQ and Audit — practise any job from any test login.

## Guest / user test
Open `/g/test` (e.g. https://zhaocaimao.work/g/test), register a test guest with a
phone + password, then order/book/queue against TEST tables. Staff accept it in the
test company login above. (WeChat mini-program points at the real venue — use the web guest page for training.)

## Checklist (tick per role)
- [ ] Host: booking → open TEST-T1 with a sales rep
- [ ] Waiter: add TEST Beer/Food, stash a bottle, retrieve it
- [ ] Manager: gift + void a line, discount, check audit log
- [ ] Cashier: open shift, settle in **CASH**, close shift, daily report
- [ ] Finance: payroll/commission + HQ summary show only TEST numbers
- [ ] Owner: switch store, staff list, guest settings (keep listed = off)
- [ ] Guest: register at /g/test, order, booking, queue number
- [ ] Every test login: Admin tab visible; wrong PIN refused

## Rules
- **Cash only** for test bills — WeChat/Alipay online pay is real money even in `test`.
- No real customer phone numbers, no real member top-ups in `test`.
- Reset PINs (re-run create) when a trainee leaves; deactivate `test` between trainings.
