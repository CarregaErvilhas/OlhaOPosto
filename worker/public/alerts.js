// The bell in the header, and the same number on the moderation menu
// (src/alerts.ts). Only the browser of a moderator or admin has the hint
// cookie, so nobody else asks. The count is never in the HTML, which most
// pages share through the cache.
(() => {
  const bell = document.querySelector('.alerts-bell');
  if (!bell || !/(?:^|;\s*)__Host-oop_staff=1/.test(document.cookie)) return;
  fetch('/conta/alertas.json', { credentials: 'same-origin', cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((a) => {
      const n = a && Number(a.total);
      if (!n) return;
      const text = n > 99 ? '99+' : String(n);
      bell.querySelector('.alerts-n').textContent = text;
      bell.setAttribute('aria-label', n === 1 ? bell.dataset.one : bell.dataset.many.replace('{n}', String(n)));
      bell.hidden = false;
      for (const el of document.querySelectorAll('[data-mod-total]')) {
        el.textContent = text;
        el.hidden = false;
      }
    })
    .catch(() => {});
})();
