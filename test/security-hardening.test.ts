import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { productionViolations } from '../src/prod-guard.ts';
import { clientIp } from '../src/app.ts';
import { WechatProvider } from '../src/payments/wechat.ts';

const PROD_OK = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:pass@db.internal:5432/nightpos',
  PUBLIC_BASE_URL: 'https://zhaocaimao.work',
} as NodeJS.ProcessEnv;

test('production with Postgres + https base URL passes the guard', () => {
  assert.deepEqual(productionViolations(PROD_OK), []);
});

test('production without a Postgres DATABASE_URL fails closed (no silent PGlite)', () => {
  const v = productionViolations({ ...PROD_OK, DATABASE_URL: undefined });
  assert.ok(v.some((s) => s.includes('DATABASE_URL')));
  const v2 = productionViolations({ ...PROD_OK, DATABASE_URL: 'pglite:./data' });
  assert.ok(v2.some((s) => s.includes('DATABASE_URL')));
});

test('production with an http PUBLIC_BASE_URL is flagged; dev is untouched', () => {
  const v = productionViolations({ ...PROD_OK, PUBLIC_BASE_URL: 'http://zhaocaimao.work' });
  assert.ok(v.some((s) => s.includes('PUBLIC_BASE_URL')));
  assert.deepEqual(productionViolations({ NODE_ENV: 'development' } as NodeJS.ProcessEnv), []);
});

test('clientIp: last X-Forwarded-For entry only when the proxy is trusted', () => {
  assert.equal(clientIp('1.2.3.4, 5.6.7.8', '10.0.0.1', true), '5.6.7.8');
  // Directly exposed port: a forged header must not rotate rate-limit buckets.
  assert.equal(clientIp('1.2.3.4', '10.0.0.1', false), '10.0.0.1');
  assert.equal(clientIp(undefined, '10.0.0.1', true), '10.0.0.1');
  assert.equal(clientIp('', '10.0.0.1', true), '10.0.0.1');
});

// --- WeChat Pay notify: signed + AES-256-GCM envelope, built like the real callback ---

const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const API_V3_KEY = '0123456789abcdef0123456789abcdef'; // 32 bytes, test only
const provider = new WechatProvider({
  appId: 'wx-test-appid',
  mchId: '1900000001',
  serialNo: 'TESTSERIAL',
  apiV3Key: API_V3_KEY,
  privateKeyPem: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  platformPublicKeyPem: platform.publicKey.export({ type: 'spki', format: 'pem' }) as string,
});

function notify(plain: Record<string, unknown>, tsSec = Math.floor(Date.now() / 1000)) {
  const nonce = randomBytes(6).toString('hex');
  const aad = 'transaction';
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(API_V3_KEY), Buffer.from(nonce));
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const raw = JSON.stringify({
    id: 'evt-test-1',
    resource: { ciphertext: ct.toString('base64'), nonce, associated_data: aad },
  });
  const signNonce = randomBytes(8).toString('hex');
  const signature = createSign('RSA-SHA256')
    .update(`${tsSec}\n${signNonce}\n${raw}\n`)
    .sign(platform.privateKey, 'base64');
  return {
    raw,
    headers: {
      'wechatpay-timestamp': String(tsSec),
      'wechatpay-nonce': signNonce,
      'wechatpay-signature': signature,
    },
  };
}

const PAID = {
  mchid: '1900000001',
  appid: 'wx-mini-program-appid', // MP JSAPI appid may differ from the pay appid: allowed
  out_trade_no: 'NP1T1',
  transaction_id: '4200000001',
  trade_state: 'SUCCESS',
  amount: { total: 12800, currency: 'CNY' },
};

test('wechat notify: fresh, correctly signed callback for our merchant parses', () => {
  const { raw, headers } = notify(PAID);
  const n = provider.parseNotify(headers, raw);
  assert.equal(n.paid, true);
  assert.equal(n.amountFen, 12800);
  assert.equal(n.outTradeNo, 'NP1T1');
});

test('wechat notify: stale timestamp is rejected as a replay', () => {
  const { raw, headers } = notify(PAID, Math.floor(Date.now() / 1000) - 3600);
  assert.throws(() => provider.parseNotify(headers, raw), /stale/);
});

test('wechat notify: another merchant or currency is rejected', () => {
  const a = notify({ ...PAID, mchid: '1900009999' });
  assert.throws(() => provider.parseNotify(a.headers, a.raw), /mchid/);
  const b = notify({ ...PAID, amount: { total: 12800, currency: 'USD' } });
  assert.throws(() => provider.parseNotify(b.headers, b.raw), /currency/);
});
