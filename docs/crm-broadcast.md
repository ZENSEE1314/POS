# CRM capture + broadcast setup

WeChat sign-up records name, verified phone, email and WeChat openid/unionid
into `crm_contacts` (per company; platform row before a venue is picked), with
per-channel marketing consent. Admin > CRM lists contacts and the broadcast
queue for WeChat / SMS / email. Only consented contacts are queued, consent is
re-checked at send time, and a channel with no provider configured stays
queued with the reason shown — nothing is silently dropped or faked.

## What WeChat actually gives

- `wx.login` → openid/unionid only. No name, phone or email.
- Name: nickname input in the mini program (user fills/confirms).
- Phone: `getPhoneNumber` consent button → server swaps the code at
  `wxa/business/getuserphonenumber` (needs the mini program's phone-number
  capability enabled in the WeChat backend).
- Email: typed by the user, verified with a 6-digit code.
- WeChat broadcast: subscribe messages only. Needs a template approved in the
  WeChat backend (订阅消息) and each user's consent grant for that template;
  one grant = one send. Set the template id(s) server-side:

```
WECHAT_MP_SUBSCRIBE_TEMPLATE_ID=<template id>
# or several the mini program may ask consent for:
WECHAT_MP_SUBSCRIBE_TEMPLATES=<id1>,<id2>
# if the approved template's keywords are not thing1/thing2:
WECHAT_MP_SUBSCRIBE_FIELDS=thing1,thing2
```

## SMS broadcast (Aliyun)

Uses the same Aliyun SMS account/sign as login codes, plus an approved
marketing template (variables `title`/`body`/`content` are passed):

```
ALIYUN_SMS_ACCESS_KEY_ID=...
ALIYUN_SMS_ACCESS_KEY_SECRET=...
ALIYUN_SMS_SIGN_NAME=...
ALIYUN_SMS_TEMPLATE_CODE=<login code template>
ALIYUN_SMS_BROADCAST_TEMPLATE_CODE=<approved marketing template>
```

## Email broadcast

Any mail service webhook; the server POSTs JSON `{to, subject, text, from}`:

```
EMAIL_WEBHOOK_URL=https://...
EMAIL_FROM=venue@example.com
```

The same webhook sends email verification codes. Without it, codes/broadcasts
queue and the admin queue shows why.
