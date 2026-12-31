import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// Zen: all user and admin sides must auto-refresh — new orders, songs, bills,
// staff joins and guest data appear without a manual reload, but a refresh
// must never interrupt typing or an open dialog/bill.
test('admin shell auto-refreshes non-polling views, guard blocks typing/dialogs', () => {
  const app = read('public/app.js');
  assert.match(app, /startViewAutoRefresh\(\)/);
  assert.match(app, /SELF_POLLING_TABS.*'floor'.*'counter'.*'orders'.*'display'/s);
  const helper = read('public/auto-refresh.js');
  assert.match(helper, /dialog\[open\]/, 'open dialog/bill blocks refresh');
  assert.match(helper, /el\.value !== el\.defaultValue/, 'unsaved typed values block refresh');
  assert.match(helper, /visibilityState !== 'visible'/, 'hidden tab does not poll');
});

test('guest shell auto-refreshes, table/queue keep their own polling', () => {
  const main = read('public/guest/main.js');
  assert.match(main, /startAutoRefresh/);
  assert.match(main, /venueCache\.clear\(\)/, 'venue/promo/spots refetched');
  assert.match(read('public/guest/table.js'), /setInterval/, 'table orders/bill/songs poll');
  assert.match(read('public/guest/queue.js'), /setInterval/, 'queue polls');
  for (const f of ['floor', 'counter', 'queue', 'display', 'host-desk', 'guest-orders']) {
    assert.match(read(`public/${f}.js`), /setInterval/, `${f} polls its own data`);
  }
});
