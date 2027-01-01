// Theme picker and the «Voltar ao topo» link, on every page. Loaded in <head> without defer, so data-theme is on <html>
// before the first paint and a dark choice never flashes light. External file:
// the CSP allows no inline script.
// "auto" is no attribute and nothing stored: the CSS follows the OS setting.
(() => {
  const KEY = 'oop.theme';
  const root = document.documentElement;
  const valid = (v) => v === 'light' || v === 'dark';
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
  if (valid(saved)) root.dataset.theme = saved;
  // The CSS shows the game's Android app only where it can be installed: in the
  // map's card, the footer and the banner, where it replaces «Instalar».
  if (/Android/.test(navigator.userAgent)) root.dataset.os = 'android';

  // «Voltar ao topo»: shown once the header is more than one screen above the
  // viewport, so a page shorter than about two screens never gets it.
  document.addEventListener('DOMContentLoaded', () => {
    const link = document.querySelector('.to-top');
    const header = document.getElementById('top');
    if (!link || !header) return;
    // The link hides at the top: hand its focus to the first link of the page.
    const refocus = () => document.querySelector('.brand')?.focus({ preventScroll: true });
    new IntersectionObserver((entries) => {
      const show = !entries.at(-1).isIntersecting;
      if (!show && document.activeElement === link) refocus();
      link.classList.toggle('show', show);
    }, { rootMargin: '100% 0px 0px 0px' }).observe(header);
    link.addEventListener('click', (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      refocus();
      scrollTo({ top: 0, behavior: still ? 'instant' : 'smooth' });
    });
    // The install banner is fixed at the bottom too, and its height follows the
    // text size: the link sits above whatever it measures (0 while hidden).
    const bar = document.getElementById('install-bar');
    if (bar) {
      new ResizeObserver(() => {
        const h = bar.offsetHeight;
        root.style.setProperty('--install-space', h ? `${h + 8}px` : '0px');
      }).observe(bar);
    }
  });

  let syncButton = null;
  const applyRoot = (value) => {
    if (valid(value)) root.dataset.theme = value;
    else delete root.dataset.theme;
    if (syncButton) syncButton();
  };

  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    let next = e.key === KEY ? e.newValue : null;
    if (e.key === null) {
      try { next = localStorage.getItem(KEY); } catch { next = null; }
    }
    applyRoot(next);
  });

  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('theme');
    if (!btn) return;
    const MODES = ['auto', 'light', 'dark'];
    const apply = (mode) => {
      btn.dataset.mode = mode;
      const label = btn.dataset[mode] || mode;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    };
    const current = () => (valid(root.dataset.theme) ? root.dataset.theme : 'auto');
    syncButton = () => apply(current());
    apply(current());
    btn.hidden = false;
    btn.addEventListener('click', () => {
      const next = MODES[(MODES.indexOf(current()) + 1) % MODES.length];
      try {
        if (valid(next)) localStorage.setItem(KEY, next);
        else localStorage.removeItem(KEY);
      } catch { /* the choice still holds for this page */ }
      applyRoot(next);
    });
  });
})();
