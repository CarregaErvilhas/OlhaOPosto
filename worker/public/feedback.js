// Progressive feedback dialog and star rating control for station pages.
// Loaded as an external ES module (CSP script-src 'self'). All copy comes
// from data-* attributes rendered in src/feedback.ts.
(() => {
  // 1. CSS attr() fallback for browsers without typed attr() (e.g. Safari):
  // syncs min/max/step/value attributes into CSS custom properties on both
  // read-only <meter class="rating"> and interactive <input type="range" class="rating">.
  if (typeof CSS !== 'undefined' && !CSS.supports('width', 'attr(value type(<number>), 0)')) {
    const props = { min: '--min', max: '--max', step: '--step', value: '--control-value' };
    const syncAttrs = (el) => {
      for (const [attr, prop] of Object.entries(props)) {
        if (el.hasAttribute(attr)) el.style.setProperty(prop, el[attr]);
      }
    };
    const observer = new MutationObserver((records) => {
      for (const r of records) syncAttrs(r.target);
    });
    for (const el of document.querySelectorAll('meter.rating, input[type="range"].rating')) {
      syncAttrs(el);
      observer.observe(el, { attributes: true, attributeFilter: Object.keys(props) });
    }
  }

  const range = document.getElementById('fb-stars');
  const out = document.getElementById('fb-stars-out');
  const tagsBox = document.getElementById('fb-tags-box');
  const form = document.getElementById('feedback-form');

  const formatStars = (v) => {
    if (!range) return '';
    const n = Number(v);
    if (!n) return range.dataset.empty || '0';
    if (n === 1) return range.dataset.one || '1';
    return (range.dataset.many || '{n}').replace('{n}', String(n));
  };

  const maybeOpenTags = () => {
    if (!tagsBox || !form) return;
    const outcome = form.querySelector('input[name="resultado"]:checked')?.value || '';
    const stars = range ? Number(range.value) : 0;
    if (outcome === 'issue' || (stars >= 1 && stars <= 3)) tagsBox.open = true;
  };

  // 2. Interactive star range input: sync --control-value, aria-valuetext,
  // visible <output>, and pointer hover preview (--pointer-x).
  if (range) {
    const syncRange = () => {
      range.style.setProperty('--control-value', range.value);
      const label = formatStars(range.value);
      range.setAttribute('aria-valuetext', label);
      if (out) out.textContent = label;
      maybeOpenTags();
    };
    syncRange();
    range.classList.add('rating-ready');
    range.addEventListener('input', syncRange);

    const clearPreview = () => range.style.removeProperty('--pointer-x');
    range.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch' || range.disabled) return;
      const { left, right, width } = range.getBoundingClientRect();
      if (!width) return;
      const x = getComputedStyle(range).direction === 'rtl' ? right - event.clientX : event.clientX - left;
      range.style.setProperty('--pointer-x', String(Math.min(1, Math.max(0, x / width))));
    });
    for (const type of ['pointerleave', 'pointercancel', 'blur', 'input']) {
      range.addEventListener(type, clearPreview);
    }
    window.addEventListener('blur', clearPreview);
  }

  if (form) {
    for (const radio of form.querySelectorAll('input[name="resultado"]')) {
      radio.addEventListener('change', () => {
        if (tagsBox) {
          const v = radio.value;
          if (v === 'issue') tagsBox.open = true;
          else if (v === 'ok' && (!range || Number(range.value) === 0 || Number(range.value) >= 4)) tagsBox.open = false;
        }
      });
    }
  }

  // 3. Progressive modal <dialog>: moves the fallback form into #feedback-dialog
  // and reveals the quick action buttons. Without showModal() the <details>
  // fallback stays usable as-is.
  const dlg = document.getElementById('feedback-dialog');
  const dlgBody = document.getElementById('fb-dlg-body');
  const closeBtn = document.getElementById('fb-dlg-close');
  const fallback = document.getElementById('avaliar');
  const openBtns = [...document.querySelectorAll('[data-fb-open]')];

  if (!dlg || !dlgBody || !form || typeof dlg.showModal !== 'function') return;

  dlgBody.appendChild(form);
  if (fallback) fallback.hidden = true;
  for (const b of openBtns) b.hidden = false;

  const socketSelect = document.getElementById('fb-socket');

  const openFor = (mode, socket) => {
    const targetVal = mode === 'ok' || mode === 'issue' ? mode : '';
    const radio = form.querySelector(`input[name="resultado"][value="${targetVal}"]`);
    if (radio) radio.checked = true;
    if (socket && socketSelect) {
      for (const opt of socketSelect.options) {
        if (opt.value === socket || opt.dataset.compact === socket) {
          socketSelect.value = opt.value;
          break;
        }
      }
    }
    if (tagsBox) tagsBox.open = mode === 'issue';
    if (!dlg.open) dlg.showModal();
  };

  for (const b of openBtns) {
    b.addEventListener('click', () => openFor(b.dataset.fbOpen, b.dataset.fbSocket || ''));
  }
  if (closeBtn) closeBtn.addEventListener('click', () => dlg.close());

  // Light-dismiss fallback for browsers without closedby="any" (Safari).
  if (typeof HTMLDialogElement === 'undefined' || !('closedBy' in HTMLDialogElement.prototype)) {
    dlg.addEventListener('click', (event) => {
      if (event.target !== dlg) return;
      const rect = dlg.getBoundingClientRect();
      const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
        && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
      if (!inside) dlg.close();
    });
  }

  // Deep link support (?avaliar=ok|issue|rate, optional &tomada=...): used by
  // postos.ocarroeletrico.com and post-login redirects.
  const params = new URLSearchParams(location.search);
  const ask = params.get('avaliar');
  if (ask === 'ok' || ask === 'issue' || ask === 'rate') {
    openFor(ask, params.get('tomada') || '');
  }
})();
