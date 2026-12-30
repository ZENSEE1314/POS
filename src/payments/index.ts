import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AlipayProvider } from './alipay.ts';
import { MockProvider } from './mock.ts';
import type { OnlineMethod, PayProvider } from './types.ts';
import { WechatProvider } from './wechat.ts';

export type Providers = Partial<Record<OnlineMethod, PayProvider>>;

function firstEnv(env: NodeJS.ProcessEnv, names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * Normalise a PEM pasted into a hosting dashboard (Railway variables etc.).
 * Accepts real newlines, literal \n escapes, surrounding quotes, or a bare
 * base64 body with no header/footer. Never logs the value.
 */
export function normalizePem(raw: string, kind: 'PRIVATE KEY' | 'PUBLIC KEY'): string {
  let text = raw.trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/\\r\\n|\\n|\\r/g, '\n').replace(/\r\n?/g, '\n').trim();
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(text);
  const label = match?.[1]?.trim() || kind;
  const body = (match ? match[2] : text).replace(/[^A-Za-z0-9+/=]/g, '');
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** A PEM can be given inline (Railway variable, with \n escapes) or as a file path. */
function pem(env: NodeJS.ProcessEnv, inlineKeys: string[], pathKeys: string[], kind: 'PRIVATE KEY' | 'PUBLIC KEY'): string | undefined {
  const inline = firstEnv(env, inlineKeys);
  if (inline) return normalizePem(inline, kind);
  const path = firstEnv(env, pathKeys);
  return path ? normalizePem(readFileSync(path, 'utf8'), kind) : undefined;
}

export interface WechatPayConfigStatus {
  configured: boolean;
  /** Canonical WECHAT_PAY_* names still missing (names only, never values). */
  missing: string[];
  /** Canonical names present but unusable, e.g. a key that does not parse. */
  invalid: string[];
}

interface WechatPayConfig {
  appId?: string;
  mchId?: string;
  serialNo?: string;
  apiV3Key?: string;
  privateKeyPem?: string;
  platformPublicKeyPem?: string;
}

function readWechatPayConfig(env: NodeJS.ProcessEnv): WechatPayConfig {
  return {
    // WECHAT_PAY_* is canonical; the older WECHAT_* names keep working.
    appId: firstEnv(env, ['WECHAT_PAY_APPID', 'WECHAT_APPID', 'WECHAT_MP_APPID']),
    mchId: firstEnv(env, ['WECHAT_PAY_MCHID', 'WECHAT_MCHID', 'WECHAT_PAY_MERCHANT_ID']),
    serialNo: firstEnv(env, ['WECHAT_PAY_SERIAL_NO', 'WECHAT_SERIAL_NO', 'WECHAT_PAY_CERT_SERIAL_NO']),
    apiV3Key: firstEnv(env, ['WECHAT_PAY_API_V3_KEY', 'WECHAT_API_V3_KEY', 'WECHAT_PAY_APIV3_KEY']),
    // The merchant private key (the private.<appid>.key file from WeChat Pay)
    // is read from the server environment only. It must never be committed.
    privateKeyPem: pem(env, ['WECHAT_PAY_PRIVATE_KEY', 'WECHAT_PRIVATE_KEY'], ['WECHAT_PAY_PRIVATE_KEY_PATH', 'WECHAT_PRIVATE_KEY_PATH'], 'PRIVATE KEY'),
    platformPublicKeyPem: pem(
      env,
      ['WECHAT_PAY_PLATFORM_PUBLIC_KEY', 'WECHAT_PLATFORM_PUBKEY', 'WECHAT_PAY_PLATFORM_PUBKEY'],
      ['WECHAT_PAY_PLATFORM_PUBLIC_KEY_PATH', 'WECHAT_PLATFORM_PUBKEY_PATH', 'WECHAT_PAY_PLATFORM_PUBKEY_PATH'],
      'PUBLIC KEY',
    ),
  };
}

const WECHAT_FIELDS: Array<[keyof WechatPayConfig, string]> = [
  ['appId', 'WECHAT_PAY_APPID'],
  ['mchId', 'WECHAT_PAY_MCHID'],
  ['serialNo', 'WECHAT_PAY_SERIAL_NO'],
  ['apiV3Key', 'WECHAT_PAY_API_V3_KEY'],
  ['privateKeyPem', 'WECHAT_PAY_PRIVATE_KEY'],
  ['platformPublicKeyPem', 'WECHAT_PAY_PLATFORM_PUBLIC_KEY'],
];

/** Which WeChat Pay variables are set/missing/invalid. Safe to log: names only. */
export function wechatPayConfigStatus(env: NodeJS.ProcessEnv): WechatPayConfigStatus {
  const cfg = readWechatPayConfig(env);
  const missing = WECHAT_FIELDS.filter(([field]) => !cfg[field]).map(([, name]) => name);
  const invalid: string[] = [];
  if (cfg.apiV3Key && Buffer.byteLength(cfg.apiV3Key) !== 32) invalid.push('WECHAT_PAY_API_V3_KEY');
  if (cfg.privateKeyPem) {
    try { createPrivateKey(cfg.privateKeyPem); } catch { invalid.push('WECHAT_PAY_PRIVATE_KEY'); }
  }
  if (cfg.platformPublicKeyPem) {
    try { createPublicKey(cfg.platformPublicKeyPem); } catch { invalid.push('WECHAT_PAY_PLATFORM_PUBLIC_KEY'); }
  }
  return { configured: missing.length === 0 && invalid.length === 0, missing, invalid };
}

/**
 * Providers are enabled individually: a method with no credentials is simply unavailable (cash, wallet and
 * credit still work). PAY_MODE=mock swaps in local simulators and must never be used with real customers.
 */
export function buildProviders(env: NodeJS.ProcessEnv): Providers {
  if (env.PAY_MODE === 'mock') {
    const secret = env.MOCK_PAY_SECRET ?? 'dev-mock-secret';
    return { wechat: new MockProvider('wechat', secret), alipay: new MockProvider('alipay', secret) };
  }
  const out: Providers = {};

  const wx = readWechatPayConfig(env);
  const status = wechatPayConfigStatus(env);
  if (status.configured) {
    out.wechat = new WechatProvider({
      appId: wx.appId!, mchId: wx.mchId!, serialNo: wx.serialNo!, apiV3Key: wx.apiV3Key!,
      privateKeyPem: wx.privateKeyPem!, platformPublicKeyPem: wx.platformPublicKeyPem!,
    });
  } else if (status.missing.length < WECHAT_FIELDS.length || status.invalid.length > 0) {
    // Partially configured: say which variable names to fix, never their values.
    const problems = [...status.missing.map((n) => `missing ${n}`), ...status.invalid.map((n) => `invalid ${n}`)];
    console.warn(`[nightpos] WeChat Pay disabled: ${problems.join(', ')}`);
  }

  const aliKey = pem(env, ['ALIPAY_PRIVATE_KEY'], ['ALIPAY_PRIVATE_KEY_PATH'], 'PRIVATE KEY');
  const aliPub = pem(env, ['ALIPAY_PUBLIC_KEY'], ['ALIPAY_PUBLIC_KEY_PATH'], 'PUBLIC KEY');
  if (env.ALIPAY_APP_ID && aliKey && aliPub) {
    out.alipay = new AlipayProvider({ appId: env.ALIPAY_APP_ID, privateKeyPem: aliKey, alipayPublicKeyPem: aliPub, gateway: env.ALIPAY_GATEWAY });
  }
  return out;
}
