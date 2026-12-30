import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { buildProviders, normalizePem, wechatPayConfigStatus } from '../src/payments/index.ts';

// Throwaway keys generated per run: no real credential is ever in the repo.
const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privatePem = merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const platformPem = platform.publicKey.export({ type: 'spki', format: 'pem' }) as string;

const fullEnv = {
  WECHAT_PAY_APPID: 'wx-test-appid',
  WECHAT_PAY_MCHID: '1900000001',
  WECHAT_PAY_SERIAL_NO: 'ABC123',
  WECHAT_PAY_API_V3_KEY: '0123456789abcdef0123456789abcdef',
  WECHAT_PAY_PRIVATE_KEY: privatePem,
  WECHAT_PAY_PLATFORM_PUBLIC_KEY: platformPem,
} as NodeJS.ProcessEnv;

test('WECHAT_PAY_* env enables the WeChat provider', () => {
  assert.deepEqual(wechatPayConfigStatus(fullEnv), { configured: true, missing: [], invalid: [] });
  assert.ok(buildProviders(fullEnv).wechat);
});

test('private key pasted with literal \\n escapes still parses', () => {
  const env = { ...fullEnv, WECHAT_PAY_PRIVATE_KEY: privatePem.replace(/\n/g, '\\n') };
  assert.equal(wechatPayConfigStatus(env).configured, true);
  assert.ok(buildProviders(env).wechat);
});

test('bare base64 key body with no PEM header still parses', () => {
  const body = privatePem.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const env = { ...fullEnv, WECHAT_PAY_PRIVATE_KEY: body };
  assert.equal(wechatPayConfigStatus(env).configured, true);
});

test('older WECHAT_* names keep working', () => {
  const env = {
    WECHAT_APPID: 'wx-test-appid',
    WECHAT_MCHID: '1900000001',
    WECHAT_SERIAL_NO: 'ABC123',
    WECHAT_API_V3_KEY: '0123456789abcdef0123456789abcdef',
    WECHAT_PRIVATE_KEY: privatePem,
    WECHAT_PLATFORM_PUBKEY: platformPem,
  } as NodeJS.ProcessEnv;
  assert.equal(wechatPayConfigStatus(env).configured, true);
  assert.ok(buildProviders(env).wechat);
});

test('only the private key set: status names what is missing, provider stays off', () => {
  const env = { WECHAT_PAY_PRIVATE_KEY: privatePem } as NodeJS.ProcessEnv;
  const status = wechatPayConfigStatus(env);
  assert.equal(status.configured, false);
  assert.ok(status.missing.includes('WECHAT_PAY_MCHID'));
  assert.ok(status.missing.includes('WECHAT_PAY_API_V3_KEY'));
  assert.ok(!status.missing.includes('WECHAT_PAY_PRIVATE_KEY'));
  assert.equal(buildProviders(env).wechat, undefined);
});

test('a broken private key is reported invalid, not crashed on', () => {
  const env = { ...fullEnv, WECHAT_PAY_PRIVATE_KEY: 'not-a-key' };
  const status = wechatPayConfigStatus(env);
  assert.equal(status.configured, false);
  assert.deepEqual(status.invalid, ['WECHAT_PAY_PRIVATE_KEY']);
  assert.equal(buildProviders(env).wechat, undefined);
});

test('normalizePem rewraps a one-line PEM', () => {
  const oneLine = privatePem.replace(/\n/g, ' ');
  const out = normalizePem(oneLine, 'PRIVATE KEY');
  assert.ok(out.startsWith('-----BEGIN PRIVATE KEY-----\n'));
  assert.ok(out.endsWith('-----END PRIVATE KEY-----\n'));
});
