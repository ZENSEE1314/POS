import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The mini program's two home buttons must not land on the same page:
// 进入会员服务 opens /g, 预订座位/包厢 opens /g?book=1 (booking mode).
const main = readFileSync(new URL('../public/guest/main.js', import.meta.url), 'utf8');

test('booking mode landing links venues straight to booking', () => {
  assert.match(main, /get\('book'\) === '1'/);
  assert.match(main, /book \? '\/book' : ''/);
});

test('venue booking shortcut mounts the booking form', () => {
  assert.match(main, /second === 'book'\) await mountBooking/);
});
