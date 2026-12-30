# WeChat Pay server variables (Railway)

WeChat Pay credentials live in the server environment only — never in this
repo, never in chat. The merchant private key file WeChat gives you
(`private.<appid>.key`) is pasted whole into one Railway variable.

## Railway steps

1. Railway → POS service → **Variables** → **New Variable** for each row below.
2. For `WECHAT_PAY_PRIVATE_KEY`: open the `private.<appid>.key` file, copy
   **everything** including the `-----BEGIN PRIVATE KEY-----` and
   `-----END PRIVATE KEY-----` lines, paste as the value. Real newlines are
   fine; literal `\n` escapes and a bare base64 body also work.
3. Redeploy the POS service.
4. Check the deploy log: if anything is missing or unusable it prints
   `[nightpos] WeChat Pay disabled: missing WECHAT_PAY_...` (variable names
   only, never values). No warning + WeChat offered at checkout = configured.

## Variables

| Variable | What it is | Where it comes from |
| --- | --- | --- |
| `WECHAT_PAY_PRIVATE_KEY` | Merchant API private key (whole `.key` file) | WeChat Pay merchant console → API security → API certificate download |
| `WECHAT_PAY_APPID` | AppID bound to the merchant account (mini program / Official Account) | WeChat console; falls back to `WECHAT_APPID`, then `WECHAT_MP_APPID` |
| `WECHAT_PAY_MCHID` | Merchant ID (商户号) | WeChat Pay merchant console |
| `WECHAT_PAY_SERIAL_NO` | API certificate serial number | Merchant console → API security → API certificate |
| `WECHAT_PAY_API_V3_KEY` | APIv3 key, exactly 32 characters | Merchant console → API security → set APIv3 key |
| `WECHAT_PAY_PLATFORM_PUBLIC_KEY` | WeChat Pay platform public key PEM (verifies payment callbacks) | Merchant console → API security → platform certificate / public key download |

Older names still work as fallbacks: `WECHAT_PRIVATE_KEY`,
`WECHAT_PLATFORM_PUBKEY`, `WECHAT_MCHID`, `WECHAT_SERIAL_NO`,
`WECHAT_API_V3_KEY`. `WECHAT_PAY_PRIVATE_KEY_PATH` /
`WECHAT_PAY_PLATFORM_PUBLIC_KEY_PATH` point at key files on the server
instead of inline values.

## Safety

- The private key signs payment requests as the merchant. Anyone with it can
  act as the merchant — treat it like a bank password.
- `.gitignore` blocks `*.key`, `*.pem` and `.env`; keep it that way.
- If the key was ever sent through chat/email or committed anywhere, rotate
  it: merchant console → API security → apply for a new API certificate, then
  update `WECHAT_PAY_PRIVATE_KEY` + `WECHAT_PAY_SERIAL_NO` in Railway.
- WeChat Pay stays off until **all six** variables are set and valid; cash,
  wallet and other methods keep working meanwhile.
