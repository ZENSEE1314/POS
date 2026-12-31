// Members / 全部顾客 CRM: every customer with total spending, sign-up, who introduced them and
// last visit; click one for sales history, what they like and staff notes. Wallet top-up stays.
// Staff without audit.read keep the plain member wallet list.
import { t } from './i18n.js';
import { get, post, put, can } from './session.js';
import { html, setHtml, fmtMoney, fmtDate, fmtDateTime } from './util.js';
import { delegate, formDialog, dataTable, notifyError, skeleton, toast } from './ui.js';

const maskPhone = (p) => (p && p.length > 7 ? `${p.slice(0, 3)}****${p.slice(-4)}` : p || '-');
const dateOr = (ms) => (ms ? fmtDate(ms) : '-');

export function mountMembers(root) {
  const crm = can('audit.read');
  const state = { q: '', rows: null, summary: null, detail: null };

  const topup = (phone = '') => formDialog({
    title: t('members.topup'),
    intro: t('members.topupIntro'),
    fields: [
      { name: 'phone', label: t('floor.phone'), type: 'tel', required: true, value: phone },
      { name: 'amount', label: t('members.amount'), type: 'money', required: true },
      { name: 'bonus', label: t('members.bonus'), type: 'money', value: '0', hint: t('members.bonusHint') },
    ],
    submit: 'members.topup',
    onSubmit: async (v) => {
      const m = await post('/api/members/topup', { phone: v.phone, amount: v.amount, bonus: v.bonus ?? 0 });
      toast(t('members.topupDone', { balance: fmtMoney(m.balance) }), 'success');
      await search(state.q);
    },
  });

  function detailHtml() {
    const d = state.detail;
    if (!d) return '';
    const c = d.customer;
    const stat = (label, value) => html`<div class="stat"><span class="stat__label">${label}</span><strong class="stat__value">${value}</strong></div>`;
    return html`<div class="panel" id="crm-detail">
      <div class="view-bar"><h3 class="section-title">${c.name || maskPhone(c.phone)}</h3>
        <button type="button" class="btn btn--small" data-action="closeDetail">${t('common.close')}</button></div>
      <p>${c.phone || '-'}${c.email ? html` · ${c.email}` : ''} · ${t('crm.signup')} ${dateOr(c.signupAt)}
        · ${t('crm.intro')} ${c.intro || c.ownerName || '-'}${c.promoCode ? html` (${c.promoCode})` : ''}
        · ${t('crm.firstVisit')} ${dateOr(c.firstVisitAt)} · ${t('crm.lastVisit')} ${dateOr(c.lastVisitAt)}</p>
      <div class="stats">${stat(t('crm.totalSpend'), fmtMoney(c.totalSpend))}${stat(t('crm.visits'), c.visits)}
        ${stat(t('crm.avgSpend'), fmtMoney(c.avgSpend))}${stat(t('members.balance'), fmtMoney(c.balance))}
        ${stat(t('crm.topups'), fmtMoney(d.topups))}${stat(t('crm.bookings'), d.bookings)}
        ${stat(t('crm.points'), d.points)}${stat(t('crm.keptWine'), d.keptWine)}</div>
      ${c.tags && html`<p><strong>${t('crm.tags')}:</strong> ${c.tags}</p>`}
      ${c.note && html`<p><strong>${t('crm.note')}:</strong> ${c.note}</p>`}
      ${can('admin.write') && html`<button type="button" class="btn btn--primary" data-action="editNote">${t('crm.editNote')}</button>
        ${c.phone && html`<button type="button" class="btn" data-action="topup" data-phone="${c.phone}">${t('members.topup')}</button>`}`}
      <h3 class="section-title">${t('crm.likes')}</h3>
      <div class="split">
        <div>${dataTable({ caption: t('crm.likes'), empty: t('common.noData'), rows: d.likes,
          cols: [{ label: t('stash.item'), cell: (x) => x.name }, { label: t('floor.qty'), cell: (x) => x.qty, num: true },
            { label: t('reports.amount'), cell: (x) => fmtMoney(x.amount), num: true }] })}</div>
        <div>${dataTable({ caption: t('crm.categories'), empty: t('common.noData'), rows: d.categories,
          cols: [{ label: t('crm.categories'), cell: (x) => x.category }, { label: t('floor.qty'), cell: (x) => x.qty, num: true },
            { label: t('reports.amount'), cell: (x) => fmtMoney(x.amount), num: true }] })}</div>
      </div>
      ${d.favourites.length ? html`<p>${t('crm.favourites')}: ${d.favourites.map((f) => `${f.tableName} / ${f.repName} x${f.n}`).join(' · ')}</p>` : ''}
      <h3 class="section-title">${t('crm.history')}</h3>
      ${dataTable({ caption: t('crm.history'), empty: t('common.noData'), rows: d.history,
        cols: [{ label: t('reports.date'), cell: (x) => (x.closedAt ? fmtDateTime(x.closedAt) : '-') },
          { label: t('crm.table'), cell: (x) => x.tableName }, { label: t('reports.employee'), cell: (x) => x.repName },
          { label: t('stash.item'), cell: (x) => x.items || '-' },
          { label: t('reports.method'), cell: (x) => x.methods || '-' },
          { label: t('reports.amount'), cell: (x) => fmtMoney(x.paid), num: true }] })}
    </div>`;
  }

  function tableHtml() {
    if (state.rows === null) return skeleton(4);
    if (!crm) {
      const cols = [
        { label: t('floor.phone'), cell: (m) => m.phone },
        { label: t('members.name'), cell: (m) => m.name || '-' },
        { label: t('members.balance'), cell: (m) => fmtMoney(m.balance), num: true },
        ...(can('admin.write') ? [{ label: t('common.actions'), cell: (m) => html`<button type="button" class="btn btn--small btn--primary" data-action="topup" data-phone="${m.phone}">${t('members.topup')}</button>` }] : []),
      ];
      return dataTable({ cols, rows: state.rows, empty: t('members.empty'), caption: t('nav.members') });
    }
    const s = state.summary ?? { total: 0, newToday: 0, newYesterday: 0, totalSpend: 0 };
    const stat = (label, value) => html`<div class="stat"><span class="stat__label">${label}</span><strong class="stat__value">${value}</strong></div>`;
    const cols = [
      { label: t('crm.customer'), cell: (c) => html`<button type="button" class="btn btn--small" data-action="detail" data-key="${c.key}">${c.name || maskPhone(c.phone)}</button>
        <div>${maskPhone(c.phone)}${c.email ? html` · ${c.email}` : ''}</div>` },
      { label: t('crm.intro'), cell: (c) => c.intro || c.ownerName || '-' },
      { label: t('crm.signup'), cell: (c) => dateOr(c.signupAt) },
      { label: t('crm.lastVisit'), cell: (c) => dateOr(c.lastVisitAt) },
      { label: t('crm.visits'), cell: (c) => c.visits, num: true },
      { label: t('members.balance'), cell: (c) => fmtMoney(c.balance), num: true },
      { label: t('crm.totalSpend'), cell: (c) => fmtMoney(c.totalSpend), num: true },
    ];
    return html`<div class="stats">${stat(t('crm.total'), s.total)}${stat(t('crm.newToday'), s.newToday)}
      ${stat(t('crm.newYesterday'), s.newYesterday)}${stat(t('crm.totalSpend'), fmtMoney(s.totalSpend))}</div>
      ${dataTable({ cols, rows: state.rows, empty: t('members.empty'), caption: t('crm.all') })}`;
  }

  const render = () => {
    setHtml(root.querySelector('#members-table'), tableHtml());
    const slot = root.querySelector('#crm-slot');
    if (slot) setHtml(slot, detailHtml());
  };

  async function search(q = state.q) {
    state.q = q;
    if (crm) {
      const r = await get(`/api/crm/customers?q=${encodeURIComponent(q)}`);
      state.rows = r.customers; state.summary = r.summary;
    } else {
      state.rows = await get(`/api/members?q=${encodeURIComponent(q)}`);
    }
    render();
  }

  setHtml(root, html`<section aria-labelledby="mb-title">
    <div class="view-bar"><h2 id="mb-title" class="view-title">${crm ? t('crm.all') : t('nav.members')}</h2>
      ${can('admin.write') && html`<button type="button" class="btn btn--primary" data-action="newTopup">${t('members.topup')}</button>`}</div>
    <form class="panel search-bar" data-form="search" role="search">
      <div class="field field--grow"><label for="member-q">${crm ? t('crm.search') : t('members.search')}</label>
        <input id="member-q" name="q" type="search" placeholder="${t('members.searchPlaceholder')}" autocomplete="off"></div>
      <button type="submit" class="btn btn--primary">${t('common.search')}</button>
    </form>
    <div id="crm-slot"></div>
    <div class="panel" id="members-table">${tableHtml()}</div></section>`);
  search('').catch(notifyError);

  delegate(root, {
    click: {
      topup: (el) => topup(el.dataset.phone),
      newTopup: () => topup(),
      detail: async (el) => {
        state.detail = await get(`/api/crm/customers/${encodeURIComponent(el.dataset.key)}`);
        render();
        root.querySelector('#crm-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
      closeDetail: () => { state.detail = null; render(); },
      editNote: () => {
        const c = state.detail.customer;
        return formDialog({
          title: t('crm.editNote'),
          fields: [
            { name: 'tags', label: t('crm.tags'), value: c.tags, hint: t('crm.tagsHint') },
            { name: 'note', label: t('crm.note'), type: 'textarea', value: c.note, hint: t('crm.noteHint') },
          ],
          submit: 'common.save',
          onSubmit: async (v) => {
            await put(`/api/crm/customers/${encodeURIComponent(c.key)}/note`, { note: v.note, tags: v.tags });
            state.detail = await get(`/api/crm/customers/${encodeURIComponent(c.key)}`);
            await search(state.q);
            toast(t('crm.noteSaved'), 'success');
          },
        });
      },
    },
    submit: { search: (form) => search(new FormData(form).get('q').trim()) },
  });
}
