// Admin > CRM: contacts recorded at WeChat sign-up (name, phone, email, WeChat
// id, per-channel consent) and the broadcast queue for WeChat / SMS / email.
// Only consented contacts are queued; a channel with no provider configured
// stays queued with the reason shown, and Send/retry processes the queue.
import { t } from './i18n.js';
import { get, post } from './session.js';
import { html, fmtDateTime } from './util.js';
import { formDialog, dataTable, badge } from './ui.js';

const CHANNELS = ['wechat', 'sms', 'email'];
const consentMark = (on) => (on ? '✓' : '—');
const statusBadge = (b) => {
  if (b.status === 'sent') return badge(t('crm.sent'), 'success', '●');
  if (b.status === 'partial') return badge(t('crm.partial'), 'warning', '◐');
  if (b.status === 'failed') return badge(t('crm.failed'), 'danger', '✕');
  return badge(t('crm.queued'), 'neutral', '…');
};

export function crmSection(reload) {
  let broadcasts = [];
  return {
    crm: {
      load: async () => {
        const [contacts, queue] = await Promise.all([get('/api/crm/contacts'), get('/api/crm/broadcasts')]);
        broadcasts = queue;
        return { contacts, queue };
      },
      add: 'crm.newBroadcast',
      view: ({ contacts, queue }) => html`
        <h4>${t('crm.contacts')} (${contacts.length})</h4>
        ${dataTable({ caption: t('crm.contacts'), empty: t('crm.noContacts'), rows: contacts, cols: [
          { label: t('admin.name'), cell: (c) => (c.avatarUrl ? html`<img src="${c.avatarUrl}" alt="" style="width:28px;height:28px;border-radius:50%;object-fit:cover;vertical-align:middle"> ${c.name || '-'}` : c.name || '-') },
          { label: t('crm.phone'), cell: (c) => c.phone || '-' },
          { label: t('crm.email'), cell: (c) => (c.email ? html`${c.email}${c.emailVerifiedAt ? ' ✓' : ''}` : '-') },
          { label: '生日/性别/地区', cell: (c) => [c.dob, c.gender === 'male' ? '男' : c.gender === 'female' ? '女' : c.gender, c.region, c.language].filter(Boolean).join(' · ') || '-' },
          { label: t('crm.wechatId'), cell: (c) => html`<span class="muted">${c.wechatId || '-'}</span>` },
          { label: t('crm.consent'), cell: (c) => `${t('crm.channel.wechat')} ${consentMark(c.consentWechat)} · SMS ${consentMark(c.consentSms)} · ${t('crm.email')} ${consentMark(c.consentEmail)}` },
          { label: t('crm.lastSeen'), cell: (c) => fmtDateTime(c.lastSeenAt) },
        ] })}
        <h4>${t('crm.queue')}</h4>
        ${dataTable({ caption: t('crm.queue'), empty: t('crm.noBroadcasts'), rows: queue, cols: [
          { label: t('crm.channelLabel'), cell: (b) => t(`crm.channel.${b.channel}`) },
          { label: t('bc.message'), cell: (b) => html`<strong>${b.title}</strong>${b.body && html`<br><span class="muted">${b.body}</span>`}${b.note && html`<br><span class="muted">${b.note}</span>`}` },
          { label: t('crm.counts'), cell: (b) => `${t('crm.sent')} ${b.sent}/${b.total}${b.queued ? ` · ${t('crm.queued')} ${b.queued}` : ''}${b.failed ? ` · ${t('crm.failed')} ${b.failed}` : ''}${b.skipped ? ` · ${t('crm.skipped')} ${b.skipped}` : ''}` },
          { label: t('bc.sent'), cell: (b) => fmtDateTime(b.createdAt) },
          { label: t('common.status'), cell: statusBadge },
          { label: t('common.actions'), cell: (b) => (b.status !== 'sent'
            ? html`<button type="button" class="btn btn--small" data-action="sendCrmBroadcast" data-id="${b.id}">${t('crm.sendRetry')}</button>` : '') },
        ] })}`,
      dialog: () => formDialog({
        title: t('crm.newBroadcast'), intro: t('crm.intro'), submit: 'bc.send',
        fields: [
          { name: 'channel', label: t('crm.channelLabel'), type: 'select', options: CHANNELS.map((c) => ({ value: c, label: t(`crm.channel.${c}`) })) },
          { name: 'title', label: t('bc.title'), required: true, hint: t('bc.titleHint') },
          { name: 'body', label: t('bc.body'), type: 'textarea' },
        ],
        onSubmit: async (v) => {
          await post('/api/crm/broadcasts', v);
          await reload();
        },
      }),
      actions: {
        sendCrmBroadcast: async (el) => {
          const b = broadcasts.find((x) => x.id === Number(el.dataset.id));
          if (b) await post(`/api/crm/broadcasts/${b.id}/send`);
          await reload();
        },
      },
    },
  };
}
