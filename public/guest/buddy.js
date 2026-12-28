// Customer app: Buddy Tables. Guests join a session, or create their own table (host takes the
// first seat, friends join by invite link or ask and the host approves). The booking code kept
// on this phone is the guest's key, same as the API.
import { t, addStrings } from './i18n.js';
import { html, setHtml, get, post, busy, sheet, skeleton, toast, toastError, fmtDateTime, fmtMoney, session } from './core.js';

addStrings({
  en: {
    'bd.title': 'Buddy Tables', 'bd.text': 'Meet drinking buddies: join a table, or create your own and invite friends.',
    'bd.hours': 'Venue hours 5pm-2am (Fri-Sat to 3am). 18+ only.',
    'bd.create': 'Create my table', 'bd.join': 'Join', 'bd.ask': 'Ask to join', 'bd.none': 'No open tables yet — create the first one.',
    'bd.off': 'Buddy Tables are not switched on at this venue yet.',
    'bd.people': '{n} people', 'bd.seats': '{booked}/{capacity} seats', 'bd.free': 'Free', 'bd.hostedBy': 'Hosted by {name}',
    'bd.venueTable': 'Venue table', 'bd.pendingN': '{n} waiting for host',
    'bd.when': 'Date & time', 'bd.size': 'Table size', 'bd.tableTitle': 'Table title (optional)',
    'bd.approval': 'I approve who joins (invite link still lets friends straight in)',
    'bd.name': 'Your name', 'bd.phone': 'Phone number', 'bd.age': 'Age range', 'bd.gender': 'Gender',
    'bd.language': 'Language', 'bd.vibe': 'Vibe', 'bd.drink': 'Drink preference', 'bd.tablePref': 'Table preference',
    'bd.adult': 'I confirm I am 18 or over',
    'bd.gender.woman': 'Woman', 'bd.gender.man': 'Man', 'bd.gender.nonbinary': 'Non-binary', 'bd.gender.prefer_not_say': 'Prefer not to say',
    'bd.lang.en': 'English', 'bd.lang.zh': 'Chinese', 'bd.lang.id': 'Indonesian', 'bd.lang.ms': 'Malay', 'bd.lang.other': 'Other',
    'bd.vibe.chill': 'Chill', 'bd.vibe.party': 'Party', 'bd.vibe.singing': 'Singing',
    'bd.drink.beer': 'Beer', 'bd.drink.spirits': 'Spirits', 'bd.drink.wine': 'Wine', 'bd.drink.soju': 'Soju',
    'bd.drink.cocktail': 'Cocktail', 'bd.drink.non_alcoholic': 'Non-alcoholic', 'bd.drink.any': 'Anything',
    'bd.pref.mixed': 'Mixed table', 'bd.pref.all_women': 'All-women table',
    'bd.myTable': 'My table', 'bd.youHost': 'You are the host', 'bd.invite': 'Invite link', 'bd.copy': 'Copy link',
    'bd.copied': 'Invite link copied.', 'bd.requests': 'Join requests', 'bd.approve': 'Approve', 'bd.reject': 'Reject',
    'bd.members': 'At the table', 'bd.cancelTable': 'Cancel my table', 'bd.cancelSeat': 'Cancel my seat',
    'bd.cancelAsk': 'Cancel this? Everyone on the table will be cancelled too.',
    'bd.created': 'Your table is created — share the invite link!',
    'bd.joined': 'You are in! See you at the table.', 'bd.asked': 'Request sent — the host will approve you.',
    'bd.waitlisted': 'Table full — you are on the waitlist.',
    'bd.st.booked': 'Booked', 'bd.st.waitlist': 'Waitlist', 'bd.st.checked_in': 'Checked in',
    'bd.st.cancelled': 'Cancelled', 'bd.pending': 'Waiting for host approval',
    'bd.location': 'Location', 'bd.firstDrink': 'First drink included',
  },
  zh: {
    'bd.title': '拼桌酒友', 'bd.text': '认识新酒友：加入一桌，或自己开一桌邀请朋友。',
    'bd.hours': '营业时间 17:00-02:00（周五、周六到 03:00），仅限 18 岁以上。',
    'bd.create': '我来开桌', 'bd.join': '加入', 'bd.ask': '申请加入', 'bd.none': '还没有开放的桌子 — 开第一桌吧。',
    'bd.off': '本店尚未启用拼桌酒友。',
    'bd.people': '{n} 人桌', 'bd.seats': '{booked}/{capacity} 个座位', 'bd.free': '免费', 'bd.hostedBy': '桌主 {name}',
    'bd.venueTable': '门店场次', 'bd.pendingN': '{n} 人等待桌主确认',
    'bd.when': '日期时间', 'bd.size': '桌子人数', 'bd.tableTitle': '桌名（选填）',
    'bd.approval': '由我确认谁能加入（邀请链接仍可直接加入）',
    'bd.name': '你的名字', 'bd.phone': '手机号', 'bd.age': '年龄段', 'bd.gender': '性别',
    'bd.language': '语言', 'bd.vibe': '氛围', 'bd.drink': '酒水偏好', 'bd.tablePref': '拼桌偏好',
    'bd.adult': '我确认已满 18 岁',
    'bd.gender.woman': '女', 'bd.gender.man': '男', 'bd.gender.nonbinary': '非二元', 'bd.gender.prefer_not_say': '不愿透露',
    'bd.lang.en': '英语', 'bd.lang.zh': '中文', 'bd.lang.id': '印尼语', 'bd.lang.ms': '马来语', 'bd.lang.other': '其他',
    'bd.vibe.chill': '轻松聊天', 'bd.vibe.party': '热闹派对', 'bd.vibe.singing': '唱歌',
    'bd.drink.beer': '啤酒', 'bd.drink.spirits': '烈酒', 'bd.drink.wine': '葡萄酒', 'bd.drink.soju': '烧酒',
    'bd.drink.cocktail': '鸡尾酒', 'bd.drink.non_alcoholic': '无酒精', 'bd.drink.any': '都可以',
    'bd.pref.mixed': '混合桌', 'bd.pref.all_women': '全女生桌',
    'bd.myTable': '我的桌子', 'bd.youHost': '你是桌主', 'bd.invite': '邀请链接', 'bd.copy': '复制链接',
    'bd.copied': '邀请链接已复制。', 'bd.requests': '加入申请', 'bd.approve': '同意', 'bd.reject': '拒绝',
    'bd.members': '桌上成员', 'bd.cancelTable': '取消我的桌子', 'bd.cancelSeat': '取消我的座位',
    'bd.cancelAsk': '确定取消吗？桌上所有人都会被取消。',
    'bd.created': '开桌成功 — 把邀请链接发给朋友吧！',
    'bd.joined': '加入成功，桌上见！', 'bd.asked': '申请已发送 — 等待桌主同意。',
    'bd.waitlisted': '本桌已满 — 你已加入候补。',
    'bd.st.booked': '已预订', 'bd.st.waitlist': '候补', 'bd.st.checked_in': '已签到',
    'bd.st.cancelled': '已取消', 'bd.pending': '等待桌主确认',
    'bd.location': '门店', 'bd.firstDrink': '含第一杯酒',
  },
});

const enc = encodeURIComponent;
const AGE_RANGES = ['18-24', '25-34', '35-44', '45+'];
const GENDERS = ['woman', 'man', 'nonbinary', 'prefer_not_say'];
const LANGUAGES = ['en', 'zh', 'id', 'ms', 'other'];
const VIBES = ['chill', 'party', 'singing'];
const DRINKS = ['beer', 'spirits', 'wine', 'soju', 'cocktail', 'non_alcoholic', 'any'];
const TABLE_PREFS = ['mixed', 'all_women'];
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const storageKey = (company) => `nightpos.buddy.${company.toLowerCase()}`;
const readCode = (company) => { try { return localStorage.getItem(storageKey(company)); } catch { return null; } };
const writeCode = (company, code) => {
  try {
    if (code) localStorage.setItem(storageKey(company), code); else localStorage.removeItem(storageKey(company));
  } catch { /* private mode */ }
};

const selectField = (name, label, values, prefix) => html`<div class="g-field"><label for="bd-${name}">${label}</label>
  <select id="bd-${name}" name="${name}">${values.map((v) =>
    html`<option value="${v}">${prefix ? t(`${prefix}.${v}`) : v}</option>`)}</select></div>`;

/** The questionnaire every seat answers, host included. */
const questionnaireHtml = () => html`
  <div class="g-field"><label for="bd-name">${t('bd.name')}</label>
    <input id="bd-name" name="name" autocomplete="name" maxlength="40" required value="${session.customer?.name ?? ''}"></div>
  <div class="g-field"><label for="bd-phone">${t('bd.phone')}</label>
    <input id="bd-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" required value="${session.customer?.phone ?? ''}"></div>
  ${selectField('ageRange', t('bd.age'), AGE_RANGES)}
  ${selectField('gender', t('bd.gender'), GENDERS, 'bd.gender')}
  ${selectField('language', t('bd.language'), LANGUAGES, 'bd.lang')}
  ${selectField('vibe', t('bd.vibe'), VIBES, 'bd.vibe')}
  ${selectField('drinkPref', t('bd.drink'), DRINKS, 'bd.drink')}
  ${selectField('tablePref', t('bd.tablePref'), TABLE_PREFS, 'bd.pref')}
  <div class="g-field"><label><input type="checkbox" name="confirmAdult"> ${t('bd.adult')}</label></div>`;

const questionnaireOf = (form) => {
  const f = form.elements;
  return {
    name: f.name.value, phone: f.phone.value, ageRange: f.ageRange.value, gender: f.gender.value,
    language: f.language.value, vibe: f.vibe.value, drinkPref: f.drinkPref.value,
    tablePref: f.tablePref.value, confirmAdult: f.confirmAdult.checked,
  };
};

export async function mountBuddy(root, { company, stores }) {
  const params = new URLSearchParams(location.search);
  let storeCode = params.get('store') || stores[0]?.code;
  if (!stores.some((s) => s.code === storeCode)) storeCode = stores[0]?.code;
  const inviteCode = params.get('invite') || undefined;
  let data = null;
  let mine = null;

  const apiBase = () => `/api/guest/buddy/${enc(company)}/${enc(storeCode)}`;
  const inviteLink = (code) =>
    `${location.origin}/g/${enc(company)}/buddy?store=${enc(storeCode)}&invite=${enc(code)}`;

  async function load() {
    data = await get(apiBase());
    const code = readCode(company);
    mine = code ? await get(`/api/guest/buddy-booking/${enc(code)}`).catch(() => null) : null;
    if (code && !mine) writeCode(company, null);
    render();
  }

  function sessionCard(s) {
    const full = (s.bookedSeats ?? 0) >= s.capacitySeats;
    return html`<article class="g-tile g-tile--top"><span class="g-tile__text">
      <strong>${s.title}</strong>
      <span>${fmtDateTime(s.startsAt)} · ${t('bd.people', { n: s.tableSize })} ·
        ${t('bd.seats', { booked: s.bookedSeats ?? 0, capacity: s.capacitySeats })} ·
        ${s.seatPriceFen ? fmtMoney(s.seatPriceFen) : t('bd.free')}${s.firstDrinkIncluded ? ` · ${t('bd.firstDrink')}` : ''}<br>
        ${s.origin === 'guest' ? t('bd.hostedBy', { name: s.hostName ?? '' }) : t('bd.venueTable')}
        ${s.pendingSeats > 0 ? ` · ${t('bd.pendingN', { n: s.pendingSeats })}` : ''}</span></span>
      <button type="button" class="g-btn g-btn--small" data-join="${s.id}" ${full && !s.approvalRequired ? 'disabled' : ''}>
        ${s.origin === 'guest' && s.approvalRequired ? t('bd.ask') : t('bd.join')}</button></article>`;
  }

  function mineHtml() {
    if (!mine) return '';
    const { booking, session: s, members, pendingRequests } = mine;
    if (s.status === 'cancelled' || booking.status === 'cancelled') return '';
    return html`<h2 class="g-cat">${t('bd.myTable')}</h2><section class="g-card">
      <p><strong>${s.title}</strong> · ${fmtDateTime(s.startsAt)} · ${t('bd.people', { n: s.tableSize })}<br>
      <span class="g-hint">${booking.isHost ? `${t('bd.youHost')} · ` : ''}${booking.approval === 'pending'
        ? t('bd.pending') : t(`bd.st.${booking.status}`)}</span></p>
      ${members.length > 0 && html`<p class="g-hint">${t('bd.members')}: ${members.map((m) => m.name).join(', ')}</p>`}
      ${booking.isHost && s.inviteCode && html`<div class="g-field"><label for="bd-invite">${t('bd.invite')}</label>
        <input id="bd-invite" readonly value="${inviteLink(s.inviteCode)}"></div>
        <button type="button" class="g-btn g-btn--block" data-copy>${t('bd.copy')}</button>`}
      ${booking.isHost && pendingRequests.length > 0 && html`<h3>${t('bd.requests')}</h3>
        ${pendingRequests.map((r) => html`<div class="g-row"><span><strong>${r.name}</strong>
          <span class="g-hint">${r.ageRange} · ${t(`bd.gender.${r.gender}`)} · ${t(`bd.lang.${r.language}`)} · ${t(`bd.vibe.${r.vibe}`)}</span></span>
          <button type="button" class="g-btn g-btn--small g-btn--primary" data-approve="${r.id}">${t('bd.approve')}</button>
          <button type="button" class="g-btn g-btn--small" data-reject="${r.id}">${t('bd.reject')}</button></div>`)}`}
      <button type="button" class="g-btn g-btn--block g-gap" data-cancel-mine>
        ${booking.isHost ? t('bd.cancelTable') : t('bd.cancelSeat')}</button>
    </section>`;
  }

  function render() {
    setHtml(root, html`<div class="g-hero"><h1 class="g-hero__title">${t('bd.title')}</h1>
        <p class="g-hero__text">${t('bd.text')}<br>${t('bd.hours')}</p></div>
      ${stores.length > 1 && html`<div class="g-field"><label for="bd-store">${t('bd.location')}</label>
        <select id="bd-store">${stores.map((s) =>
          html`<option value="${s.code}" ${s.code === storeCode ? 'selected' : ''}>${s.name}</option>`)}</select></div>`}
      ${mineHtml()}
      ${!data?.enabled ? html`<p class="g-empty">${t('bd.off')}</p>` : html`
        ${data.allowUserCreate && html`<button type="button" class="g-btn g-btn--primary g-btn--block g-gap" data-create>${t('bd.create')}</button>`}
        <div class="g-actions g-gap">${data.sessions.length ? data.sessions.map(sessionCard) : html`<p class="g-empty">${t('bd.none')}</p>`}</div>`}`);
    root.querySelector('#bd-store')?.addEventListener('change', (e) => { storeCode = e.target.value; void load().catch(toastError); });
    root.querySelector('[data-create]')?.addEventListener('click', createSheet);
    root.querySelectorAll('[data-join]').forEach((b) => b.addEventListener('click', () => joinSheet(Number(b.dataset.join))));
    root.querySelector('[data-copy]')?.addEventListener('click', async () => {
      const input = root.querySelector('#bd-invite');
      try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
      toast(t('bd.copied'), 'success');
    });
    root.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', busy(b, async () => {
      await post(`/api/guest/buddy-booking/${enc(readCode(company))}/approve`, { bookingId: Number(b.dataset.approve) });
      await load();
    })));
    root.querySelectorAll('[data-reject]').forEach((b) => b.addEventListener('click', busy(b, async () => {
      await post(`/api/guest/buddy-booking/${enc(readCode(company))}/reject`, { bookingId: Number(b.dataset.reject) });
      await load();
    })));
    root.querySelector('[data-cancel-mine]')?.addEventListener('click', async (e) => {
      const yes = await sheet(t('bd.cancelAsk'), (body, close) => {
        setHtml(body, html`<div class="g-row">
          <button type="button" class="g-btn g-btn--block" data-no>${t('common.close')}</button>
          <button type="button" class="g-btn g-btn--primary g-btn--block" data-yes>${mine.booking.isHost ? t('bd.cancelTable') : t('bd.cancelSeat')}</button></div>`);
        body.querySelector('[data-no]').addEventListener('click', () => close(false));
        body.querySelector('[data-yes]').addEventListener('click', () => close(true));
      });
      if (!yes) return;
      await busy(e.currentTarget, async () => {
        await post(`/api/guest/buddy-booking/${enc(readCode(company))}/cancel`, {});
        writeCode(company, null);
        await load();
      })();
    });
  }

  function createSheet() {
    return sheet(t('bd.create'), (body, close) => {
      const tonight = new Date(); tonight.setHours(20, 0, 0, 0);
      if (tonight.getTime() < Date.now()) tonight.setDate(tonight.getDate() + 1);
      setHtml(body, html`<form novalidate>
        <div class="g-field"><label for="bd-when">${t('bd.when')}</label>
          <input id="bd-when" name="startsAt" type="datetime-local" required value="${toLocalInput(tonight.getTime())}">
          <p class="g-hint">${t('bd.hours')}</p></div>
        ${selectField('tableSize', t('bd.size'), ['2', '4', '6'])}
        <div class="g-field"><label for="bd-ttitle">${t('bd.tableTitle')}</label>
          <input id="bd-ttitle" name="title" maxlength="40"></div>
        <div class="g-field"><label><input type="checkbox" name="approvalRequired" checked> ${t('bd.approval')}</label></div>
        ${questionnaireHtml()}
        <p class="g-error" role="alert" hidden></p>
        <button type="submit" class="g-btn g-btn--primary g-btn--block">${t('bd.create')}</button></form>`);
      body.querySelector('#bd-tableSize').value = String(data?.defaultTableSize ?? 4);
      const form = body.querySelector('form');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = form.elements;
        try {
          const created = await post(`${apiBase()}/create`, {
            title: f.title.value, startsAt: new Date(f.startsAt.value).getTime(),
            tableSize: Number(f.tableSize.value), approvalRequired: f.approvalRequired.checked,
            ...questionnaireOf(form),
          });
          writeCode(company, created.booking.code);
          close(true);
          toast(t('bd.created'), 'success');
          await load();
        } catch (err) {
          const el = body.querySelector('.g-error');
          el.textContent = err.message; el.hidden = false;
        }
      });
    });
  }

  function joinSheet(sessionId, withInvite = inviteCode) {
    const s = data?.sessions.find((x) => x.id === sessionId);
    return sheet(s ? `${t('bd.join')} — ${s.title}` : t('bd.join'), (body, close) => {
      setHtml(body, html`<form novalidate>${questionnaireHtml()}
        <p class="g-error" role="alert" hidden></p>
        <button type="submit" class="g-btn g-btn--primary g-btn--block">${t('bd.join')}</button></form>`);
      const form = body.querySelector('form');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const booking = await post(`${apiBase()}/book`, {
            sessionId, ...(withInvite ? { inviteCode: withInvite } : {}), ...questionnaireOf(form),
          });
          writeCode(company, booking.code);
          close(true);
          toast(t(booking.approval === 'pending' ? 'bd.asked' : booking.status === 'waitlist' ? 'bd.waitlisted' : 'bd.joined'), 'success');
          await load();
        } catch (err) {
          const el = body.querySelector('.g-error');
          el.textContent = err.message; el.hidden = false;
        }
      });
    });
  }

  setHtml(root, skeleton(4));
  await load();
  // Arrived by invite link: open that table's join form straight away.
  if (inviteCode && data?.enabled) {
    try {
      const { session: invited } = await get(`${apiBase()}/invite/${enc(inviteCode)}`);
      if (!data.sessions.some((x) => x.id === invited.id)) data.sessions = [invited, ...data.sessions];
      render();
      void joinSheet(invited.id, inviteCode);
    } catch (e) { toastError(e); }
  }
}
