import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { openDb } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';

// WeChat mini-program business-domain verification: WeChat fetches
// https://zhaocaimao.work/tmV8KuDpli.txt and compares the body exactly.
const SHIPPED = readFileSync(join(import.meta.dirname, '..', 'public', 'tmV8KuDpli.txt'), 'utf8');

let db: Db;
const servers: Server[] = [];

async function serve(env: NodeJS.ProcessEnv): Promise<string> {
  const server = createApp(db, { PAY_MODE: 'mock', ...env });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, r));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  db = await openDb();
});
after(async () => {
  for (const s of servers) s.close();
  await db.close();
});

test('shipped verification file is served at the domain root, byte for byte', async () => {
  const base = await serve({});
  const res = await fetch(`${base}/tmV8KuDpli.txt`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/plain/);
  assert.equal(await res.text(), SHIPPED);
  assert.equal(SHIPPED.length, 32);
  assert.ok(!SHIPPED.endsWith('\n'), 'no trailing newline: WeChat compares exact content');
});

test('env pair overrides the shipped file for a future re-issue', async () => {
  const base = await serve({ WECHAT_MP_VERIFY_FILE: 'abc123.txt', WECHAT_MP_VERIFY_CONTENT: 'new-token-xyz' });
  const res = await fetch(`${base}/abc123.txt`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'new-token-xyz');
  // The shipped file is still there underneath.
  assert.equal(await (await fetch(`${base}/tmV8KuDpli.txt`)).text(), SHIPPED);
});

test('unknown .txt at root is still 404', async () => {
  const base = await serve({});
  assert.equal((await fetch(`${base}/nope.txt`)).status, 404);
});
