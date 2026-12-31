// Shared auto-refresh guard: every user/admin screen refreshes itself, but
// never while the person is typing, a dialog/sheet/bill is open, or a form
// holds unsaved typed values. Screens with their own faster polling
// (floor, counter, queue, display, guest table…) are skipped by callers.
const EDITABLE = 'input, textarea, select, [contenteditable="true"]';
const TYPED = 'input:not([type=checkbox]):not([type=radio]):not([type=date]):not([type=time]):not([type=file]), textarea';

export function canAutoRefresh(root = document) {
  if (document.visibilityState !== 'visible' || navigator.onLine === false) return false;
  if (document.querySelector('dialog[open]')) return false;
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

/** Run `refresh` every `ms` while safe; also refresh on tab-return. Returns stop(). */
export function startAutoRefresh(refresh, ms, root = document) {
  let last = Date.now();
  const tick = () => {
    if (!canAutoRefresh(root)) return;
    last = Date.now();
    refresh();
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

/** Preserve scroll position across a view remount. */
export function keepScroll(remount) {
  const y = window.scrollY;
  remount();
  requestAnimationFrame(() => window.scrollTo(0, y));
}
