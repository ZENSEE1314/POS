import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// Zen: all user and admin sides must auto-refresh — new orders, songs, bills,
// staff joins and guest data appear without a manual reload, but a refresh
// must never interrupt typing or an open dialog/bill. And it must be
// invisible: no flash — the fresh view renders in a detached shadow, then
// diff-morphs into the live DOM; nothing changed means zero DOM writes.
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

test('silent refresh: shadow render + diff morph, never a remount/flash', () => {
  const helper = read('public/auto-refresh.js');
  assert.match(helper, /export function morphChildren/, 'diff morph exists');
  assert.match(helper, /live\.innerHTML === fresh\.innerHTML/, 'identical = zero DOM writes');
  assert.match(helper, /export function waitSettled/, 'waits for skeleton to finish in shadow');
  assert.match(helper, /g-popup/, 'open popup blocks refresh');
  const app = read('public/app.js');
  assert.match(app, /silentRefreshView/, 'admin refreshes silently');
  assert.match(app, /document\.createElement\('main'\)/, 'admin renders into shadow');
  assert.doesNotMatch(app, /keepScroll\(mountCurrentView\)/, 'admin no longer remounts on timer');
  const main = read('public/guest/main.js');
  assert.match(main, /silentRefreshGuest/, 'guest refreshes silently');
  assert.match(main, /routeTarget = shadow/, 'guest renders into shadow');
  assert.doesNotMatch(main, /keepScroll/, 'guest no longer re-routes visibly on timer');
});
