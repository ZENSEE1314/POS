// Header widgets for every staff member: clock in / clock out, and messages from managers (broadcasts).
import { t } from './i18n.js';
import { app, get, post, readStore, writeStore } from './session.js';
import { qrSvg } from './qr.js';
import { html, raw, setHtml, fmtTime, fmtDateTime } from './util.js';
import { infoDialog, notifyError, toast } from './ui.js';

const SEEN_KEY = 'nightpos.newsSeen';
const SEEN_KEEP = 50;
let shift = null;

const seenIds = () => {
  try { return JSON.parse(readStore(localStorage, SEEN_KEY) ?? '[]'); } catch { return []; }
};

export const clockSlot = () => html`<span id="clock-slot"></span>`;
export const newsSlot = () => html`<div id="news-slot" aria-live="polite"></div>`;

function renderClock() {
  const slot = document.getElementById('clock-slot');
  if (!slot) return;
  setHtml(slot, shift
    ? html`<button type="button" class="btn btn--small btn--ghost clock clock--on" data-action="clockOut" title="${t('clock.outHint')}">
        <span class="clock__dot" aria-hidden="true"></span>${t('clock.since', { time: fmtTime(shift.clockIn) })} · ${t('clock.out')}</button>`
    : html`<button type="button" class="btn btn--small btn--primary clock" data-action="clockIn">${t('clock.in')}</button>`);
}

function renderNews(items) {
  const slot = document.getElementById('news-slot');
  if (!slot) return;
  const seen = new Set(seenIds());
  const fresh = items.filter((n) => !seen.has(n.id));
  setHtml(slot, html`${fresh.map((n) => html`<div class="news" role="status">
    <span class="news__mark" aria-hidden="true">✉</span>
    <div class="news__text"><strong>${n.title}</strong>${n.body && html`<p>${n.body}</p>`}
      <p class="news__meta">${n.author ?? ''} · ${fmtDateTime(n.createdAt)}</p></div>
    <button type="button" class="btn btn--small btn--ghost" data-action="newsSeen" data-id="${n.id}">${t('news.ok')}</button></div>`)}`);
}

/** Loads both widgets after the shell is drawn. Offline: they stay empty and the till keeps working. */
export async function refreshHeaderWidgets() {
  try {
    const [mine, news] = await Promise.all([get('/api/attendance/me'), get('/api/news')]);
    shift = mine;
    renderClock();
    renderNews(news);
  } catch { /* offline: nothing to show */ }
}

const ISSUERS = ['security', 'manager', 'owner'];
let qrTimer = null;

/** Clocking is scan-only: staff scan the rotating QR security / main admin / manager shows. */
async function openClockQr() {
  const canShow = ISSUERS.includes(app.actor?.role);
  const dlg = infoDialog(t('clock.qrTitle'), html`<div class="table-qr">
    <p class="hint">${t(canShow ? 'clock.showHint' : 'clock.scanHint')}</p>
    <div id="clock-qr-box"></div><p class="hint" id="clock-qr-meta"></p></div>`);
  if (!canShow) return;
  const box = dlg.querySelector('#clock-qr-box');
  const meta = dlg.querySelector('#clock-qr-meta');
  const draw = async () => {
    if (!dlg.open) { clearInterval(qrTimer); return; }
    try {
      const r = await get('/api/attendance/clock-qr');
      const url = `${location.origin}/admin#clockQr=${encodeURIComponent(r.token)}`;
      setHtml(box, raw(qrSvg(url, t('clock.qrTitle')) ?? ''));
      let left = Math.round((r.refreshMs ?? 30_000) / 1000);
      meta.textContent = `${r.issuer} · ${t('clock.refreshIn', { s: left })}`;
      clearInterval(qrTimer);
      qrTimer = setInterval(() => {
        if (!dlg.open) { clearInterval(qrTimer); return; }
        left -= 1;
        if (left <= 0) { clearInterval(qrTimer); draw(); }
        else meta.textContent = `${r.issuer} · ${t('clock.refreshIn', { s: left })}`;
      }, 1000);
    } catch (e) { notifyError(e); }
  };
  dlg.addEventListener('close', () => clearInterval(qrTimer), { once: true });
  draw();
}

/** A scanned clock QR (#clockQr=…) toggles in/out once signed in. */
export async function consumeClockQr(token) {
  if (!token) return;
  try {
    const r = await post('/api/attendance/clock-qr', { token });
    shift = r.action === 'in' ? { id: r.id, clockIn: r.clockIn } : null;
    renderClock();
    toast(r.action === 'in'
      ? t('clock.inDone', { time: fmtTime(r.clockIn) })
      : t('clock.outDone', { hours: ((r.clockOut - r.clockIn) / 3_600_000).toFixed(1) }), 'success');
  } catch (e) { notifyError(e); }
}

export const clockActions = {
  clockIn: openClockQr,
  clockOut: openClockQr,
  clockQr: openClockQr,
  newsSeen: (el) => {
    writeStore(localStorage, SEEN_KEY, JSON.stringify([Number(el.dataset.id), ...seenIds()].slice(0, SEEN_KEEP)));
    el.closest('.news')?.remove();
  },
};
