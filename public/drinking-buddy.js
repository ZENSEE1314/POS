// Drinking-buddy tab ("Buddy Table"): sessions, counter seat sale with the guest questionnaire,
// compatibility matching into tables of 2, 4 or 6, check-in, cancel/refund, reports and topic cards.
import { t, tOr, addStrings, getLang } from './i18n.js';
import { get, post, patch, can } from './session.js';
import { html, setHtml, fmtDateTime, fmtMoney, toYuanInput } from './util.js';
import { delegate, formDialog, confirmDialog, infoDialog, dataTable, badge, skeleton, toast, notifyError } from './ui.js';

const HOUR_MS = 60 * 60 * 1000;
const AGE_RANGES = ['18-24', '25-34', '35-44', '45+'];
const GENDERS = ['woman', 'man', 'nonbinary', 'prefer_not_say'];
const LANGUAGES = ['en', 'zh', 'id', 'ms', 'other'];
const VIBES = ['chill', 'party', 'singing'];
const DRINKS = ['beer', 'spirits', 'wine', 'soju', 'cocktail', 'non_alcoholic', 'any'];
const TABLE_PREFS = ['mixed', 'all_women'];
const TABLE_SIZES = [2, 4, 6];
const STATUS_TONE = { open: 'success', booked: 'success', checked_in: 'success', waitlist: 'warning', draft: 'neutral' };

addStrings({
  en: {
    'nav.buddy': 'Buddy Tables',
    'buddy.title': 'Buddy Table — drinking buddies',
    'buddy.intro': 'Guests buy one seat, answer a few questions, and are matched into a table of 2, 4 or 6.',
    'buddy.settings': 'Settings', 'buddy.enabled': 'Switched on for this store',
    'buddy.seatPrice': 'Default seat price (yuan, 0 = free)', 'buddy.firstDrink': 'First drink included',
    'buddy.cutoff': 'Free-cancel cutoff (minutes before start)', 'buddy.saved': 'Settings saved.',
    'buddy.off': 'Drinking-buddy tables are switched off for this store. An admin can switch them on in Settings.',
    'buddy.newSession': 'New session', 'buddy.sessionTitle': 'Title', 'buddy.starts': 'Starts', 'buddy.ends': 'Ends',
    'buddy.tables': 'Number of tables', 'buddy.price': 'Seat price (yuan)', 'buddy.sessions': 'Sessions',
    'buddy.tableSize': 'People per table', 'buddy.defaultTableSize': 'Default people per table',
    'buddy.perTable': '{n} per table', 'buddy.people': '{n} people',
    'buddy.none': 'No sessions yet. Create one to start selling seats.',
    'buddy.seats': '{booked}/{capacity} seats', 'buddy.waitlist': '{n} waitlisted',
    'buddy.sell': 'Sell a seat', 'buddy.match': 'Match tables', 'buddy.matchPartial': 'Seat leftovers as a smaller table too',
    'buddy.matched': 'Matched {tables} table(s), {unassigned} guest(s) still unseated.',
    'buddy.guests': 'Guests', 'buddy.noGuests': 'No seats sold yet.',
    'buddy.guest': 'Guest', 'buddy.profile': 'Questionnaire', 'buddy.table': 'Table', 'buddy.status': 'Status',
    'buddy.payment': 'Payment', 'buddy.actions': 'Actions',
    'buddy.name': 'Name', 'buddy.phone': 'Phone', 'buddy.age': 'Age range', 'buddy.gender': 'Gender',
    'buddy.language': 'Language', 'buddy.vibe': 'Vibe', 'buddy.drink': 'Drink preference', 'buddy.tablePref': 'Table preference',
    'buddy.adult': 'Guest confirms they are 18 or over', 'buddy.paidMethod': 'Paid by', 'buddy.paid': 'Paid now',
    'buddy.sold': 'Seat sold. Booking code: {code}', 'buddy.waitlisted': 'Session full — guest is on the waitlist. Code: {code}',
    'buddy.checkIn': 'Check in', 'buddy.cancel': 'Cancel', 'buddy.refund': 'Refund', 'buddy.noShow': 'No-show',
    'buddy.drinkRedeem': 'First drink', 'buddy.block': 'Block', 'buddy.blockAsk': 'Block {name} from buddy tables at this store and cancel their seat?',
    'buddy.cancelAsk': 'Cancel the seat for {name}?', 'buddy.topic': 'Topic card', 'buddy.topicFor': 'Table {n} topic card',
    'buddy.reports': 'Reports', 'buddy.resolve': 'Resolve', 'buddy.dismiss': 'Dismiss',
    'buddy.sessionStatus': 'Session status', 'buddy.editSession': 'Edit session',
    'buddy.gender.woman': 'Woman', 'buddy.gender.man': 'Man', 'buddy.gender.nonbinary': 'Non-binary', 'buddy.gender.prefer_not_say': 'Prefer not to say',
    'buddy.lang.en': 'English', 'buddy.lang.zh': 'Chinese', 'buddy.lang.id': 'Indonesian', 'buddy.lang.ms': 'Malay', 'buddy.lang.other': 'Other',
    'buddy.vibe.chill': 'Chill', 'buddy.vibe.party': 'Party', 'buddy.vibe.singing': 'Singing',
    'buddy.drink.beer': 'Beer', 'buddy.drink.spirits': 'Spirits', 'buddy.drink.wine': 'Wine', 'buddy.drink.soju': 'Soju',
    'buddy.drink.cocktail': 'Cocktail', 'buddy.drink.non_alcoholic': 'Non-alcoholic', 'buddy.drink.any': 'Anything',
    'buddy.pref.mixed': 'Mixed table', 'buddy.pref.all_women': 'All-women table',
    'buddy.pay.cash': 'Cash', 'buddy.pay.card': 'Card', 'buddy.pay.member': 'Member wallet', 'buddy.pay.online': 'Online',
    'buddy.st.draft': 'Draft', 'buddy.st.open': 'Open', 'buddy.st.closed': 'Closed', 'buddy.st.completed': 'Completed',
    'buddy.st.cancelled': 'Cancelled', 'buddy.st.booked': 'Booked', 'buddy.st.waitlist': 'Waitlist',
    'buddy.st.checked_in': 'Checked in', 'buddy.st.refunded': 'Refunded', 'buddy.st.no_show': 'No-show',
    'buddy.ps.unpaid': 'Unpaid', 'buddy.ps.paid': 'Paid', 'buddy.ps.refund_pending': 'Refund pending',
    'buddy.ps.refunded': 'Refunded', 'buddy.ps.free': 'Free',
    'buddy.unassigned': 'Unseated', 'buddy.score': 'match {n}', 'buddy.drinkDone': 'drink ✓', 'buddy.drinkPending': 'drink due',
    'buddy.allowUserCreate': 'Guests can create their own table', 'buddy.userMaxActive': 'Max upcoming tables per guest host',
    'buddy.timezone': 'Venue timezone (guest tables must be 5pm-2am, Fri-Sat 3am)',
    'buddy.guestTable': 'Guest-created', 'buddy.hostedBy': 'host {name}', 'buddy.pendingN': '{n} join request(s)',
    'buddy.remove': 'Remove table', 'buddy.removeAsk': 'Remove "{title}" and cancel every seat on it?',
    'buddy.host': 'Host', 'buddy.pending': 'Waiting for host',
  },
  zh: {
    'nav.buddy': '拼桌酒友',
    'buddy.title': '拼桌酒友',
    'buddy.intro': '客人购买一个座位、回答几个问题，系统按匹配度拼成 2 人、4 人或 6 人一桌。',
    'buddy.settings': '设置', 'buddy.enabled': '在本店启用',
    'buddy.seatPrice': '默认座位价（元，0 = 免费）', 'buddy.firstDrink': '含第一杯酒',
    'buddy.cutoff': '免费取消截止（开始前分钟）', 'buddy.saved': '设置已保存。',
    'buddy.off': '本店尚未启用拼桌酒友，管理员可在“设置”中开启。',
    'buddy.newSession': '新建场次', 'buddy.sessionTitle': '标题', 'buddy.starts': '开始', 'buddy.ends': '结束',
    'buddy.tables': '桌数', 'buddy.price': '座位价（元）', 'buddy.sessions': '场次',
    'buddy.tableSize': '每桌人数', 'buddy.defaultTableSize': '默认每桌人数',
    'buddy.perTable': '每桌 {n} 人', 'buddy.people': '{n} 人',
    'buddy.none': '还没有场次，先新建一个开始售座。',
    'buddy.seats': '{booked}/{capacity} 个座位', 'buddy.waitlist': '{n} 人候补',
    'buddy.sell': '售座', 'buddy.match': '匹配拼桌', 'buddy.matchPartial': '剩余客人也拼成小桌',
    'buddy.matched': '已匹配 {tables} 桌，{unassigned} 位客人尚未入座。',
    'buddy.guests': '客人', 'buddy.noGuests': '还没有售出的座位。',
    'buddy.guest': '客人', 'buddy.profile': '问卷', 'buddy.table': '桌号', 'buddy.status': '状态',
    'buddy.payment': '付款', 'buddy.actions': '操作',
    'buddy.name': '姓名', 'buddy.phone': '手机号', 'buddy.age': '年龄段', 'buddy.gender': '性别',
    'buddy.language': '语言', 'buddy.vibe': '氛围', 'buddy.drink': '酒水偏好', 'buddy.tablePref': '拼桌偏好',
    'buddy.adult': '客人确认已满 18 岁', 'buddy.paidMethod': '付款方式', 'buddy.paid': '已付款',
    'buddy.sold': '售座成功，预订码：{code}', 'buddy.waitlisted': '本场已满，客人已加入候补。预订码：{code}',
    'buddy.checkIn': '签到', 'buddy.cancel': '取消', 'buddy.refund': '退款', 'buddy.noShow': '未到场',
    'buddy.drinkRedeem': '第一杯', 'buddy.block': '拉黑', 'buddy.blockAsk': '将 {name} 拉黑（本店拼桌）并取消其座位？',
    'buddy.cancelAsk': '取消 {name} 的座位？', 'buddy.topic': '话题卡', 'buddy.topicFor': '{n} 号桌话题卡',
    'buddy.reports': '举报', 'buddy.resolve': '已处理', 'buddy.dismiss': '忽略',
    'buddy.sessionStatus': '场次状态', 'buddy.editSession': '编辑场次',
    'buddy.gender.woman': '女', 'buddy.gender.man': '男', 'buddy.gender.nonbinary': '非二元', 'buddy.gender.prefer_not_say': '不愿透露',
    'buddy.lang.en': '英语', 'buddy.lang.zh': '中文', 'buddy.lang.id': '印尼语', 'buddy.lang.ms': '马来语', 'buddy.lang.other': '其他',
    'buddy.vibe.chill': '轻松聊天', 'buddy.vibe.party': '热闹派对', 'buddy.vibe.singing': '唱歌',
    'buddy.drink.beer': '啤酒', 'buddy.drink.spirits': '烈酒', 'buddy.drink.wine': '葡萄酒', 'buddy.drink.soju': '烧酒',
    'buddy.drink.cocktail': '鸡尾酒', 'buddy.drink.non_alcoholic': '无酒精', 'buddy.drink.any': '都可以',
    'buddy.pref.mixed': '混合桌', 'buddy.pref.all_women': '全女生桌',
    'buddy.pay.cash': '现金', 'buddy.pay.card': '刷卡', 'buddy.pay.member': '会员钱包', 'buddy.pay.online': '线上',
    'buddy.st.draft': '草稿', 'buddy.st.open': '开放售座', 'buddy.st.closed': '已关闭', 'buddy.st.completed': '已结束',
    'buddy.st.cancelled': '已取消', 'buddy.st.booked': '已预订', 'buddy.st.waitlist': '候补',
    'buddy.st.checked_in': '已签到', 'buddy.st.refunded': '已退款', 'buddy.st.no_show': '未到场',
    'buddy.ps.unpaid': '未付款', 'buddy.ps.paid': '已付款', 'buddy.ps.refund_pending': '待退款',
    'buddy.ps.refunded': '已退款', 'buddy.ps.free': '免费',
    'buddy.unassigned': '未入座', 'buddy.score': '匹配 {n}', 'buddy.drinkDone': '酒已领 ✓', 'buddy.drinkPending': '待领酒',
    'buddy.allowUserCreate': '允许客人自己开桌', 'buddy.userMaxActive': '每位客人最多同时开桌数',
    'buddy.timezone': '门店时区（客人开桌须在 17:00-02:00，周五周六到 03:00）',
    'buddy.guestTable': '客人开桌', 'buddy.hostedBy': '桌主 {name}', 'buddy.pendingN': '{n} 个加入申请',
    'buddy.remove': '移除桌子', 'buddy.removeAsk': '移除「{title}」并取消桌上所有座位？',
    'buddy.host': '桌主', 'buddy.pending': '等待桌主确认',
  },
});

const opts = (values, prefix) => values.map((v) => ({ value: v, label: tOr(`${prefix}.${v}`, v) }));
const sizeOpts = () => TABLE_SIZES.map((n) => ({ value: String(n), label: t('buddy.people', { n }) }));
const btn = (action, id, label, cls = 'btn--ghost') =>
  html`<button type="button" class="btn btn--small ${cls}" data-action="${action}" data-id="${id}">${label}</button>`;

export function mountBuddy(root) {
  const state = { settings: null, sessions: [], detail: null, sessionId: null };
  const isAdmin = () => can('admin.write');

  function sessionRow(s) {
    return html`<div class="panel">
      <div class="row"><strong>${s.title}</strong> ${badge(tOr(`buddy.st.${s.status}`, s.status), STATUS_TONE[s.status] ?? 'neutral')}
        ${s.origin === 'guest' && badge(t('buddy.guestTable'), 'warning')}
        ${s.origin === 'guest' && s.hostName && html`<span class="muted">${t('buddy.hostedBy', { name: s.hostName })}</span>`}
        ${s.pendingSeats > 0 && html`<span class="muted">${t('buddy.pendingN', { n: s.pendingSeats })}</span>`}
        <span class="muted">${fmtDateTime(s.startsAt)} – ${fmtDateTime(s.endsAt)}</span>
        <span>${t('buddy.perTable', { n: s.tableSize ?? 4 })}</span>
        <span>${t('buddy.seats', { booked: s.bookedSeats ?? 0, capacity: s.capacitySeats })}</span>
        ${s.waitlistSeats > 0 && html`<span class="muted">${t('buddy.waitlist', { n: s.waitlistSeats })}</span>`}
        <span>${fmtMoney(s.seatPriceFen)}${s.firstDrinkIncluded ? ` · ${t('buddy.firstDrink')}` : ''}</span></div>
      <div class="row">
        ${btn('open', s.id, t('buddy.guests'), 'btn--primary')}
        ${s.status === 'open' && btn('sell', s.id, t('buddy.sell'))}
        ${isAdmin() && btn('match', s.id, t('buddy.match'))}
        ${isAdmin() && btn('editSession', s.id, t('buddy.editSession'))}
        ${isAdmin() && s.status !== 'cancelled' && btn('removeSession', s.id, t('buddy.remove'))}
      </div>
      ${state.sessionId === s.id && state.detail ? detailHtml() : ''}
    </div>`;
  }

  function bookingActions(b) {
    const out = [];
    if (b.status === 'booked') out.push(btn('checkIn', b.id, t('buddy.checkIn'), 'btn--primary'));
    if (b.firstDrinkIncluded && !b.firstDrinkRedeemedAt && ['booked', 'checked_in'].includes(b.status)) {
      out.push(btn('firstDrink', b.id, t('buddy.drinkRedeem')));
    }
    if (['booked', 'waitlist'].includes(b.status)) out.push(btn('cancel', b.id, t('buddy.cancel')), btn('noShow', b.id, t('buddy.noShow')));
    if (b.paymentStatus === 'refund_pending' && isAdmin()) out.push(btn('refund', b.id, t('buddy.refund'), 'btn--primary'));
    if (isAdmin() && !['cancelled', 'refunded'].includes(b.status)) out.push(btn('block', b.id, t('buddy.block')));
    return html`<div class="row">${out}</div>`;
  }

  function detailHtml() {
    const { bookings, reports, topicDraws } = state.detail;
    const cols = [
      { label: t('buddy.guest'), cell: (b) => html`<strong>${b.name}</strong>${b.isHost ? ` · ${t('buddy.host')}` : ''}<br><span class="muted">${b.phone}</span>` },
      {
        label: t('buddy.profile'),
        cell: (b) => `${b.ageRange} · ${tOr(`buddy.gender.${b.gender}`, b.gender)} · ${tOr(`buddy.lang.${b.language}`, b.language)} · ${tOr(`buddy.vibe.${b.vibe}`, b.vibe)} · ${tOr(`buddy.drink.${b.drinkPref}`, b.drinkPref)} · ${tOr(`buddy.pref.${b.tablePref}`, b.tablePref)}`,
      },
      {
        label: t('buddy.table'),
        cell: (b) => b.assignedTableNo
          ? html`#${b.assignedTableNo} · ${b.seatNo} <span class="muted">${t('buddy.score', { n: b.compatibilityScore ?? 0 })}</span>`
          : t('buddy.unassigned'),
      },
      {
        label: t('buddy.status'),
        cell: (b) => html`${badge(b.approval === 'pending' ? t('buddy.pending') : tOr(`buddy.st.${b.status}`, b.status), b.approval === 'pending' ? 'warning' : STATUS_TONE[b.status] ?? 'neutral')}
          ${b.firstDrinkIncluded && html`<br><span class="muted">${b.firstDrinkRedeemedAt ? t('buddy.drinkDone') : t('buddy.drinkPending')}</span>`}`,
      },
      { label: t('buddy.payment'), cell: (b) => `${tOr(`buddy.ps.${b.paymentStatus}`, b.paymentStatus)} · ${fmtMoney(b.amountFen)}` },
      { label: t('buddy.actions'), cell: bookingActions },
    ];
    const tables = [...new Set(bookings.map((b) => b.assignedTableNo).filter(Boolean))].sort((a, b) => a - b);
    return html`<div>
      ${dataTable({ cols, rows: bookings, empty: t('buddy.noGuests'), caption: t('buddy.guests') })}
      ${tables.length > 0 && html`<div class="row">${tables.map((n) =>
        html`<button type="button" class="btn btn--small btn--ghost" data-action="topic" data-id="${n}">${t('buddy.topicFor', { n })}</button>`)}</div>`}
      ${topicDraws.length > 0 && html`<ul>${topicDraws.map((d) =>
        html`<li>#${d.tableNo}: ${getLang() === 'zh' ? d.card.zh : d.card.en}</li>`)}</ul>`}
      ${reports.filter((r) => r.status === 'open').length > 0 && html`<h3>${t('buddy.reports')}</h3>
        <ul>${reports.filter((r) => r.status === 'open').map((r) => html`<li>
          <strong>${r.reporterName}</strong> → <strong>${r.reportedName}</strong>: ${r.reason}
          ${isAdmin() && btn('resolveReport', r.id, t('buddy.resolve'))} ${isAdmin() && btn('dismissReport', r.id, t('buddy.dismiss'))}
        </li>`)}</ul>`}
    </div>`;
  }

  function render() {
    setHtml(root, html`<section aria-labelledby="buddy-title">
      <div class="view-bar"><h2 id="buddy-title" class="view-title">${t('buddy.title')}</h2>
        <div class="row">
          ${isAdmin() && btn('settings', '', t('buddy.settings'))}
          ${isAdmin() && state.settings?.enabled && btn('newSession', '', t('buddy.newSession'), 'btn--primary')}
        </div></div>
      <p class="muted">${t('buddy.intro')}</p>
      ${state.settings && !state.settings.enabled && html`<div class="panel">${t('buddy.off')}</div>`}
      ${state.sessions.length
        ? state.sessions.map(sessionRow)
        : html`<div class="panel">${t('buddy.none')}</div>`}
    </section>`);
  }

  async function load() {
    [state.settings, state.sessions] = await Promise.all([get('/api/buddy/settings'), get('/api/buddy/sessions')]);
    if (state.sessionId) state.detail = await get(`/api/buddy/sessions/${state.sessionId}`);
    render();
  }
  const reload = () => load().catch(notifyError);
  const findBooking = (el) => state.detail?.bookings.find((b) => b.id === Number(el.dataset.id));
  const findSession = (el) => state.sessions.find((s) => s.id === Number(el.dataset.id));

  const settings = () => formDialog({
    title: t('buddy.settings'),
    fields: [
      { name: 'enabled', label: t('buddy.enabled'), type: 'checkbox', value: state.settings.enabled },
      { name: 'defaultTableSize', label: t('buddy.defaultTableSize'), type: 'select', value: String(state.settings.defaultTableSize ?? 4), options: sizeOpts() },
      { name: 'seatPriceFen', label: t('buddy.seatPrice'), type: 'money', value: toYuanInput(state.settings.seatPriceFen) },
      { name: 'firstDrinkIncluded', label: t('buddy.firstDrink'), type: 'checkbox', value: state.settings.firstDrinkIncluded },
      { name: 'cancelCutoffMinutes', label: t('buddy.cutoff'), type: 'int', min: 0, value: state.settings.cancelCutoffMinutes },
      { name: 'allowUserCreate', label: t('buddy.allowUserCreate'), type: 'checkbox', value: state.settings.allowUserCreate !== false },
      { name: 'userMaxActive', label: t('buddy.userMaxActive'), type: 'int', min: 1, max: 10, value: state.settings.userMaxActive ?? 2 },
      { name: 'timezone', label: t('buddy.timezone'), type: 'select', value: state.settings.timezone ?? 'Asia/Jakarta',
        options: ['Asia/Jakarta', 'Asia/Shanghai', 'Asia/Kuala_Lumpur', 'Asia/Singapore'].map((v) => ({ value: v, label: v })) },
    ],
    onSubmit: async (v) => {
      await patch('/api/buddy/settings', { ...v, defaultTableSize: Number(v.defaultTableSize), seatPriceFen: v.seatPriceFen ?? 0 });
      toast(t('buddy.saved'), 'success');
      await load();
    },
  });

  const sessionFields = (s) => [
    { name: 'title', label: t('buddy.sessionTitle'), type: 'text', value: s?.title ?? 'Buddy Table' },
    { name: 'startsAt', label: t('buddy.starts'), type: 'datetime', required: true, value: s?.startsAt ?? Date.now() + HOUR_MS },
    { name: 'endsAt', label: t('buddy.ends'), type: 'datetime', required: true, value: s?.endsAt ?? Date.now() + 4 * HOUR_MS },
    { name: 'capacityTables', label: t('buddy.tables'), type: 'int', min: 1, max: 50, value: s?.capacityTables ?? 2 },
    { name: 'tableSize', label: t('buddy.tableSize'), type: 'select', value: String(s?.tableSize ?? state.settings.defaultTableSize ?? 4), options: sizeOpts() },
    { name: 'seatPriceFen', label: t('buddy.price'), type: 'money', value: toYuanInput(s?.seatPriceFen ?? state.settings.seatPriceFen) },
    { name: 'firstDrinkIncluded', label: t('buddy.firstDrink'), type: 'checkbox', value: s?.firstDrinkIncluded ?? state.settings.firstDrinkIncluded },
    ...(s ? [{ name: 'status', label: t('buddy.sessionStatus'), type: 'select', value: s.status, options: opts(['draft', 'open', 'closed', 'completed', 'cancelled'], 'buddy.st') }] : []),
  ];

  const newSession = () => formDialog({
    title: t('buddy.newSession'), fields: sessionFields(null), submit: 'common.create',
    onSubmit: async (v) => { await post('/api/buddy/sessions', { ...v, tableSize: Number(v.tableSize), seatPriceFen: v.seatPriceFen ?? 0 }); await load(); },
  });

  const editSession = (el) => {
    const s = findSession(el);
    return formDialog({
      title: t('buddy.editSession'), fields: sessionFields(s),
      onSubmit: async (v) => { await patch(`/api/buddy/sessions/${s.id}`, { ...v, tableSize: Number(v.tableSize), seatPriceFen: v.seatPriceFen ?? 0 }); await load(); },
    });
  };

  // Counter seat sale: the full questionnaire, taken at the till.
  const sell = (el) => {
    const s = findSession(el);
    return formDialog({
      title: `${t('buddy.sell')} — ${s.title} · ${fmtMoney(s.seatPriceFen)}`,
      fields: [
        { name: 'name', label: t('buddy.name'), type: 'text', required: true },
        { name: 'phone', label: t('buddy.phone'), type: 'tel', required: true },
        { name: 'ageRange', label: t('buddy.age'), type: 'select', options: AGE_RANGES.map((v) => ({ value: v, label: v })) },
        { name: 'gender', label: t('buddy.gender'), type: 'select', options: opts(GENDERS, 'buddy.gender') },
        { name: 'language', label: t('buddy.language'), type: 'select', options: opts(LANGUAGES, 'buddy.lang') },
        { name: 'vibe', label: t('buddy.vibe'), type: 'select', options: opts(VIBES, 'buddy.vibe') },
        { name: 'drinkPref', label: t('buddy.drink'), type: 'select', options: opts(DRINKS, 'buddy.drink') },
        { name: 'tablePref', label: t('buddy.tablePref'), type: 'select', options: opts(TABLE_PREFS, 'buddy.pref') },
        { name: 'paidMethod', label: t('buddy.paidMethod'), type: 'select', options: opts(['cash', 'card', 'member', 'online'], 'buddy.pay') },
        { name: 'paid', label: t('buddy.paid'), type: 'checkbox', value: true },
        { name: 'confirmAdult', label: t('buddy.adult'), type: 'checkbox', value: false },
      ],
      submit: 'buddy.sell',
      onSubmit: async (v) => {
        const booking = await post('/api/buddy/counter-sale', { sessionId: s.id, ...v });
        toast(t(booking.status === 'waitlist' ? 'buddy.waitlisted' : 'buddy.sold', { code: booking.code }), 'success');
        state.sessionId = s.id;
        await load();
      },
    });
  };

  const match = (el) => formDialog({
    title: t('buddy.match'),
    fields: [{ name: 'allowPartial', label: t('buddy.matchPartial'), type: 'checkbox', value: false }],
    submit: 'buddy.match',
    onSubmit: async (v) => {
      const r = await post(`/api/buddy/sessions/${el.dataset.id}/match`, v);
      toast(t('buddy.matched', { tables: r.tables.length, unassigned: r.unassigned.length }), 'success');
      state.sessionId = Number(el.dataset.id);
      await load();
    },
  });

  const act = (path, body = {}) => async (el) => { await post(path(el), body); await load(); };

  setHtml(root, skeleton(5));
  reload();
  delegate(root, {
    click: {
      settings, newSession, editSession, sell, match,
      open: async (el) => {
        state.sessionId = state.sessionId === Number(el.dataset.id) ? null : Number(el.dataset.id);
        state.detail = state.sessionId ? await get(`/api/buddy/sessions/${state.sessionId}`) : null;
        render();
      },
      checkIn: act((el) => `/api/buddy/bookings/${el.dataset.id}/check-in`, { paid: true }),
      firstDrink: act((el) => `/api/buddy/bookings/${el.dataset.id}/first-drink`),
      refund: act((el) => `/api/buddy/bookings/${el.dataset.id}/refund`),
      noShow: act((el) => `/api/buddy/bookings/${el.dataset.id}/no-show`),
      resolveReport: act((el) => `/api/buddy/reports/${el.dataset.id}/resolve`, { status: 'resolved' }),
      dismissReport: act((el) => `/api/buddy/reports/${el.dataset.id}/resolve`, { status: 'dismissed' }),
      cancel: async (el) => {
        const b = findBooking(el);
        if (!await confirmDialog({ title: t('buddy.cancel'), message: t('buddy.cancelAsk', { name: b.name }), danger: true, submit: 'buddy.cancel' })) return;
        await post(`/api/buddy/bookings/${b.id}/cancel`);
        await load();
      },
      removeSession: async (el) => {
        const s = findSession(el);
        if (!await confirmDialog({ title: t('buddy.remove'), message: t('buddy.removeAsk', { title: s.title }), danger: true, submit: 'buddy.remove' })) return;
        await post(`/api/buddy/sessions/${s.id}/remove`);
        await load();
      },
      block: async (el) => {
        const b = findBooking(el);
        if (!await confirmDialog({ title: t('buddy.block'), message: t('buddy.blockAsk', { name: b.name }), danger: true, submit: 'buddy.block' })) return;
        await post(`/api/buddy/bookings/${b.id}/block`, {});
        await load();
      },
      topic: async (el) => {
        const r = await post(`/api/buddy/sessions/${state.sessionId}/tables/${el.dataset.id}/topic-card`);
        infoDialog(t('buddy.topicFor', { n: r.tableNo }),
          html`<p>${getLang() === 'zh' ? r.card.zh : r.card.en}</p><p class="muted">${getLang() === 'zh' ? r.card.en : r.card.zh}</p>`);
        await load();
      },
    },
  });
}
