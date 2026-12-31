import { createHash } from 'node:crypto';
import { AlipayProvider } from '../payments/alipay.ts';
import { fetchWithTimeout } from '../payments/http.ts';

export type LoginProvider = 'wechat' | 'alipay' | 'douyin';
export const LOGIN_PROVIDERS: LoginProvider[] = ['wechat', 'alipay', 'douyin'];

/** Who the provider says signed in. `subject` is stable per (provider, appId). */
export interface IdentityProfile {
  subject: string;
  appId: string;
  unionId?: string;
  displayName: string;
}

export interface IdentityProvider {
  readonly name: LoginProvider;
  /** Name of the query parameter the provider puts the one-time code in on the callback. */
  readonly codeParam: string;
  authorizeUrl(state: string, redirectUri: string): string;
  exchange(code: string): Promise<IdentityProfile>;
}

const MAX_NAME = 40;
const cleanName = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_NAME) : '');

async function getJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetchWithTimeout(url, init);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`unexpected response ${res.status}`);
  }
}

/**
 * WeChat Official Account (公众号) web authorisation. Works inside the WeChat app only; the account must be a verified
 * 服务号 and the callback domain must be set as its 网页授权域名 (needs an ICP-filed domain).
 */
export class WechatLogin implements IdentityProvider {
  readonly name = 'wechat' as const;
  readonly codeParam = 'code';
  private appId: string;
  private secret: string;

  constructor(appId: string, secret: string) {
    this.appId = appId;
    this.secret = secret;
  }

  authorizeUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({ appid: this.appId, redirect_uri: redirectUri, response_type: 'code', scope: 'snsapi_userinfo', state });
    return `https://open.weixin.qq.com/connect/oauth2/authorize?${q}#wechat_redirect`;
  }

  async exchange(code: string): Promise<IdentityProfile> {
    const q = new URLSearchParams({ appid: this.appId, secret: this.secret, code, grant_type: 'authorization_code' });
    const tok = await getJson(`https://api.weixin.qq.com/sns/oauth2/access_token?${q}`);
    if (tok.errcode || !tok.openid) throw new Error(`wechat token: ${tok.errcode ?? 'no openid'} ${tok.errmsg ?? ''}`);
    let displayName = '';
    try {
      const info = await getJson(`https://api.weixin.qq.com/sns/userinfo?${new URLSearchParams({ access_token: tok.access_token, openid: tok.openid, lang: 'zh_CN' })}`);
      displayName = cleanName(info.nickname);
    } catch { /* the nickname is cosmetic; the openid is what signs the guest in */ }
    return { subject: tok.openid, appId: this.appId, unionId: tok.unionid || undefined, displayName };
  }
}

/** Alipay web authorisation (auth_user); the app needs the 获取会员信息 product for the nickname. */
export class AlipayLogin implements IdentityProvider {
  readonly name = 'alipay' as const;
  readonly codeParam = 'auth_code';
  private alipay: AlipayProvider;

  constructor(alipay: AlipayProvider) {
    this.alipay = alipay;
  }

  authorizeUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({ app_id: this.alipay.appId, scope: 'auth_user', redirect_uri: redirectUri, state });
    return `https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?${q}`;
  }

  async exchange(code: string): Promise<IdentityProfile> {
    const tok = await this.alipay.call('alipay.system.oauth.token', { grant_type: 'authorization_code', code });
    // Newer apps get open_id instead of user_id; either is stable for this app.
    const subject = tok?.open_id ?? tok?.user_id;
    if (!subject) throw new Error('alipay token: no user id');
    let displayName = '';
    try {
      const info = await this.alipay.call('alipay.user.info.share', { auth_token: tok.access_token });
      displayName = cleanName(info?.nick_name);
    } catch { /* nickname needs an extra permission; signing in does not */ }
    return { subject: String(subject), appId: this.alipay.appId, displayName };
  }
}

/** Douyin Open Platform web authorisation (user_info scope). */
export class DouyinLogin implements IdentityProvider {
  readonly name = 'douyin' as const;
  readonly codeParam = 'code';
  private clientKey: string;
  private clientSecret: string;

  constructor(clientKey: string, clientSecret: string) {
    this.clientKey = clientKey;
    this.clientSecret = clientSecret;
  }

  authorizeUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({ client_key: this.clientKey, response_type: 'code', scope: 'user_info', redirect_uri: redirectUri, state });
    return `https://open.douyin.com/platform/oauth/connect/?${q}`;
  }

  async exchange(code: string): Promise<IdentityProfile> {
    const tok = await getJson('https://open.douyin.com/oauth/access_token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_key: this.clientKey, client_secret: this.clientSecret, code, grant_type: 'authorization_code' }),
    });
    const d = tok.data ?? {};
    if (d.error_code || !d.open_id) throw new Error(`douyin token: ${d.error_code ?? 'no open_id'} ${d.description ?? ''}`);
    let displayName = '';
    try {
      const info = await getJson('https://open.douyin.com/oauth/userinfo/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: d.access_token, open_id: d.open_id }).toString(),
      });
      displayName = cleanName(info.data?.nickname);
    } catch { /* cosmetic */ }
    return { subject: d.open_id, appId: this.clientKey, unionId: d.union_id || undefined, displayName };
  }
}

/**
 * Development stand-in: the "provider" is a consent page on this server where you type a name. The same name always
 * maps to the same account, so several test guests can be simulated. Only installed with PAY_MODE=mock.
 */
export class MockLogin implements IdentityProvider {
  readonly name: LoginProvider;
  readonly codeParam = 'code';

  constructor(name: LoginProvider) {
    this.name = name;
  }

  authorizeUrl(state: string, redirectUri: string): string {
    return `/api/guest/auth/${this.name}/mock-consent?${new URLSearchParams({ state, redirect_uri: redirectUri })}`;
  }

  async exchange(code: string): Promise<IdentityProfile> {
    const name = cleanName(code) || 'Guest';
    return { subject: `mock-${createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 24)}`, appId: `mock-${this.name}`, displayName: name };
  }
}

/** WeChat mini program (小程序) sign-in: wx.login gives a one-time code that only the server, with the AppSecret, can swap. */
export interface MiniProgramLogin {
  readonly appId: string;
  login(code: string): Promise<IdentityProfile>;
  /** Swaps a getPhoneNumber button code (user tapped 同意) for the verified mobile number. */
  getPhoneNumber?(code: string): Promise<string>;
  /** Sends one subscribe message; the user must have granted that template (one grant = one send). */
  sendSubscribeMessage?(openid: string, templateId: string, title: string, body: string): Promise<void>;
}

export class WechatMiniProgramLogin implements MiniProgramLogin {
  readonly appId: string;
  private secret: string;
  private tokenCache: { token: string; expiresAt: number } | null = null;

  constructor(appId: string, secret: string) {
    this.appId = appId;
    this.secret = secret;
  }

  async login(code: string): Promise<IdentityProfile> {
    const q = new URLSearchParams({ appid: this.appId, secret: this.secret, js_code: code, grant_type: 'authorization_code' });
    const r = await getJson(`https://api.weixin.qq.com/sns/jscode2session?${q}`);
    if (r.errcode || !r.openid) throw new Error(`wechat jscode2session: ${r.errcode ?? 'no openid'} ${r.errmsg ?? ''}`);
    // Mini programs no longer get the nickname at sign-in; the guest can set a name in the app.
    return { subject: r.openid, appId: this.appId, unionId: r.unionid || undefined, displayName: '' };
  }

  /** Server access token (cgi-bin/token), cached until shortly before it expires. */
  async accessToken(): Promise<string> {
    if (this.tokenCache && this.tokenCache.expiresAt > Date.now() + 60_000) return this.tokenCache.token;
    const q = new URLSearchParams({ grant_type: 'client_credential', appid: this.appId, secret: this.secret });
    const r = await getJson(`https://api.weixin.qq.com/cgi-bin/token?${q}`);
    if (r.errcode || !r.access_token) throw new Error(`wechat token: ${r.errcode ?? 'no token'} ${r.errmsg ?? ''}`);
    this.tokenCache = { token: r.access_token, expiresAt: Date.now() + (Number(r.expires_in) || 7200) * 1000 };
    return r.access_token;
  }

  async getPhoneNumber(code: string): Promise<string> {
    const token = await this.accessToken();
    const r = await getJson(`https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const phone = r.phone_info?.purePhoneNumber || r.phone_info?.phoneNumber;
    if (r.errcode || !phone) throw new Error(`wechat phone: ${r.errcode ?? 'no phone'} ${r.errmsg ?? ''}`);
    return String(phone);
  }

  async sendSubscribeMessage(openid: string, templateId: string, title: string, body: string): Promise<void> {
    const token = await this.accessToken();
    // Template field names depend on the template chosen in the WeChat backend;
    // thing1/thing2 is the common two-field shape. WECHAT_MP_SUBSCRIBE_FIELDS
    // (comma list) overrides when the approved template uses other keywords.
    const fields = (process.env.WECHAT_MP_SUBSCRIBE_FIELDS || 'thing1,thing2').split(',').map((s) => s.trim()).filter(Boolean);
    const values = [title, body || title];
    const data: Record<string, { value: string }> = {};
    fields.forEach((f, i) => { data[f] = { value: (values[i] ?? title).slice(0, 20) }; });
    const r = await getJson(`https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ touser: openid, template_id: templateId, page: 'pages/index/index', data }),
    });
    if (r.errcode) throw new Error(`wechat subscribe: ${r.errcode} ${r.errmsg ?? ''}`);
  }
}

/** Development: WeChat DevTools with a test AppID; the same code always maps to the same test guest. */
export class MockMiniProgramLogin implements MiniProgramLogin {
  readonly appId = 'mock-miniprogram';
  /** Test hook: every subscribe send the mock was asked to make. */
  sentSubscribe: Array<{ openid: string; templateId: string; title: string }> = [];

  async login(code: string): Promise<IdentityProfile> {
    return { subject: `mock-mp-${createHash('sha256').update(code).digest('hex').slice(0, 24)}`, appId: this.appId, displayName: '' };
  }

  /** Development: the button code itself carries the number, e.g. "phone:13800138000". */
  async getPhoneNumber(code: string): Promise<string> {
    const m = /^phone:(1[3-9]\d{9})$/.exec(code);
    if (!m) throw new Error('wechat phone: mock code must be phone:<11-digit mobile>');
    return m[1];
  }

  async sendSubscribeMessage(openid: string, templateId: string, title: string): Promise<void> {
    this.sentSubscribe.push({ openid, templateId, title });
  }
}

export function buildMiniProgramLogin(env: NodeJS.ProcessEnv): MiniProgramLogin | undefined {
  if (env.WECHAT_MP_APPID && env.WECHAT_MP_SECRET) return new WechatMiniProgramLogin(env.WECHAT_MP_APPID, env.WECHAT_MP_SECRET);
  if (env.PAY_MODE === 'mock') return new MockMiniProgramLogin();
  return undefined;
}

export type IdentityProviders = Partial<Record<LoginProvider, IdentityProvider>>;

/** Each login is enabled only when its credentials exist, like payments. */
export function buildIdentityProviders(env: NodeJS.ProcessEnv, alipay?: AlipayProvider): IdentityProviders {
  if (env.PAY_MODE === 'mock') return { wechat: new MockLogin('wechat'), alipay: new MockLogin('alipay'), douyin: new MockLogin('douyin') };
  const out: IdentityProviders = {};
  // The Official Account is usually the same appid WeChat Pay is bound to, which is what lets JSAPI pay reuse the openid.
  const wxAppId = env.WECHAT_OA_APPID ?? env.WECHAT_APPID;
  if (wxAppId && env.WECHAT_OA_SECRET) out.wechat = new WechatLogin(wxAppId, env.WECHAT_OA_SECRET);
  if (alipay && env.ALIPAY_LOGIN !== '0') out.alipay = new AlipayLogin(alipay);
  if (env.DOUYIN_CLIENT_KEY && env.DOUYIN_CLIENT_SECRET) out.douyin = new DouyinLogin(env.DOUYIN_CLIENT_KEY, env.DOUYIN_CLIENT_SECRET);
  return out;
}
