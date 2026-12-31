// Shared silent auto-refresh: every user/admin screen refreshes itself in the
// background, but the person never sees it happen — no flash, no skeleton,
// no scroll jump, no remount. The fresh view renders into a detached shadow
// node first; only when it has fully settled do we morph the live DOM toward
// it, touching just the text/attributes/nodes that actually changed. If
// nothing changed, the live DOM is not touched at all. Identical nodes keep
// their identity, so delegated listeners, focus, scroll positions (page and
// inner scrollers like the promo carousel), images and animations survive.
// A refresh also never runs while typing, a dialog/sheet/bill/popup is open,
// or a form holds unsaved typed values. Screens with their own faster polling
// (floor, counter, queue, display, guest table…) are skipped by callers.
const EDITABLE = 'input, textarea, select, [contenteditable="true"]';
const TYPED = 'input:not([type=checkbox]):not([type=radio]):not([type=date]):not([type=time]):not([type=file]), textarea';
const LOADING = '.skeleton, .g-skel';

export function canAutoRefresh(root = document) {
  if (document.visibilityState !== 'visible' || navigator.onLine === false) return false;
  if (document.querySelector('dialog[open], .g-popup, [aria-modal="true"]')) return false;
  const active = document.activeElement;
  if (active && active !== document.body && active.matches?.(EDITABLE)) return false;
  // Unsaved typed values (search boxes, notes, counts) block the refresh
  // until submitted/cleared; prefilled values equal their defaults.
  for (const el of root.querySelectorAll(TYPED)) {
    if (el.value !== el.defaultValue) return false;
  }
  for (const el of root.querySelectorAll('input[type=checkbox], input[type=radio]')) {
    if (el.checked !== el.defaultChecked) return false;
  }
  return true;
}

/** Run `refresh` every `ms` while safe; also refresh on tab-return. Returns stop().
 *  Async refreshes never overlap: ticks are skipped while one is in flight. */
export function startAutoRefresh(refresh, ms, root = document) {
  let last = Date.now();
  let busy = false;
  const tick = () => {
    if (busy || !canAutoRefresh(root)) return;
    last = Date.now();
    busy = true;
    Promise.resolve()
      .then(refresh)
      .catch(() => { /* a failed background refresh keeps the last good screen */ })
      .finally(() => { busy = false; });
  };
  const timer = setInterval(tick, ms);
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - last >= ms) tick();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
  };
}

/**
 * Wait until a shadow render has finished loading: no skeleton left and the
 * DOM quiet for `quietMs`. Resolves false on timeout while still loading —
 * the caller then discards the shadow and the live screen stays untouched.
 */
export function waitSettled(root, { timeoutMs = 8000, quietMs = 250 } = {}) {
  return new Promise((resolve) => {
    let quietTimer = null;
    let deadline = null;
    const done = (ok) => {
      clearTimeout(quietTimer);
      clearTimeout(deadline);
      observer.disconnect();
      resolve(ok);
    };
    const check = () => {
      clearTimeout(quietTimer);
      if (root.querySelector(LOADING)) return; // still loading: wait for more mutations
      quietTimer = setTimeout(() => done(!root.querySelector(LOADING)), quietMs);
    };
    const observer = new MutationObserver(check);
    observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
    deadline = setTimeout(() => done(!root.querySelector(LOADING)), timeoutMs);
    check();
  });
}

// Identity key for matching a live node to its fresh counterpart, so rows and
// cards are reused (and merely patched) instead of replaced.
function nodeKey(node) {
  if (node.nodeType === 3) return '#text';
  if (node.nodeType !== 1) return `#${node.nodeType}`;
  const el = node;
  if (el.id) return `${el.tagName}#${el.id}`;
  const id = el.getAttribute('data-id') ?? el.getAttribute('data-phone')
    ?? el.getAttribute('data-store') ?? el.getAttribute('data-tab');
  if (id !== null) return `${el.tagName}[${el.getAttribute('data-action') ?? ''}=${id}]`;
  const href = el.getAttribute('href');
  if (href) return `${el.tagName}[href=${href}]`;
  // State classes (is-on/active…) are not identity: excluding them stops
  // e.g. carousel dots from matching each other and swapping places.
  const cls = typeof el.className === 'string'
    ? el.className.split(/\s+/).filter((c) => c && !/^(is-|active$|selected$)/.test(c)).join(' ')
    : '';
  return `${el.tagName}.${cls}`;
}

// Attributes the morph must never fight the person/animation over.
function syncAttributes(live, fresh) {
  const focused = live.contains(document.activeElement) && document.activeElement !== document.body;
  for (const attr of [...live.attributes]) {
    if (!fresh.hasAttribute(attr.name)) {
      if (attr.name === 'open' && live.tagName === 'DETAILS') continue; // keep expanded state
      live.removeAttribute(attr.name);
    }
  }
  for (const attr of fresh.attributes) {
    if (live.getAttribute(attr.name) === attr.value) continue;
    if (attr.name === 'open' && live.tagName === 'DETAILS') continue;
    // Carousel dots track the live scroll position, not the fresh render.
    if (attr.name === 'class' && live.classList.contains('g-promo__dot')) continue;
    // Never rewrite a field the person has touched (guard blocks most cases).
    if ((attr.name === 'value' || attr.name === 'checked') && focused) continue;
    live.setAttribute(attr.name, attr.value);
  }
  if (live.tagName === 'INPUT' && !focused) {
    if (live.value === live.defaultValue) live.value = fresh.value;
    if (live.checked === live.defaultChecked) live.checked = fresh.checked;
  }
}

function morphNode(live, fresh) {
  if (live.nodeType === 3 && fresh.nodeType === 3) {
    if (live.data !== fresh.data) live.data = fresh.data;
    return;
  }
  if (live.nodeType !== 1 || fresh.nodeType !== 1 || live.tagName !== fresh.tagName) return;
  if (live.outerHTML === fresh.outerHTML) return; // identical: zero DOM writes
  // Media/canvas keep playing/painting; only their attributes may change.
  const leaf = ['IMG', 'CANVAS', 'VIDEO', 'IFRAME', 'INPUT', 'TEXTAREA', 'SELECT'].includes(live.tagName);
  syncAttributes(live, fresh);
  if (!leaf) morphChildren(live, fresh);
}

/** Patch `live`'s children toward `fresh`'s, reusing every node that matches. */
export function morphChildren(live, fresh) {
  if (live.innerHTML === fresh.innerHTML) return false; // nothing changed: invisible
  const pool = new Map();
  for (const child of live.childNodes) {
    const key = nodeKey(child);
    if (!pool.has(key)) pool.set(key, []);
    pool.get(key).push(child);
  }
  let cursor = live.firstChild;
  for (const freshChild of [...fresh.childNodes]) {
    const candidates = pool.get(nodeKey(freshChild)) ?? [];
    const node0 = candidates.find((c) => c.nodeType === freshChild.nodeType
      && (c.nodeType !== 1 || c.tagName === freshChild.tagName));
    let node;
    if (node0) {
      candidates.splice(candidates.indexOf(node0), 1);
      morphNode(node0, freshChild);
      node = node0;
    } else {
      node = document.importNode(freshChild, true);
    }
    if (node === cursor) {
      cursor = cursor.nextSibling;
    } else {
      live.insertBefore(node, cursor); // moves reused nodes, inserts new ones
    }
  }
  for (const leftover of pool.values()) {
    for (const node of leftover) node.remove();
  }
  return true;
}

/** Preserve scroll position across a view remount (legacy callers). */
export function keepScroll(remount) {
  const y = window.scrollY;
  remount();
  requestAnimationFrame(() => window.scrollTo(0, y));
}
