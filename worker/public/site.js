// Static-link size picker and copy buttons. Loaded as an external file: the CSP
// allows no inline script. Messages come from the page (data-* on #copy-status),
// so this file has no language of its own.
(() => {
  const suffix = { thumb: '.thumb.jpg', main: '.jpg', full: '.full.jpg' };
  const sizes = document.querySelectorAll('.sizes button');
  for (const b of sizes) {
    b.addEventListener('click', () => {
      for (const o of sizes) o.setAttribute('aria-pressed', String(o === b));
      for (const c of document.querySelectorAll('code[data-base]')) {
        c.textContent = c.dataset.base + suffix[b.dataset.size];
      }
    });
  }

  // One live region for every copy button. The button keeps its own label;
  // the result is announced here and shown on the button as a check icon.
  const status = document.getElementById('copy-status');
  let timer;
  const report = (btn, key) => {
    clearTimeout(timer);
    for (const o of document.querySelectorAll('button.copy[data-done]')) delete o.dataset.done;
    if (key === 'copied') btn.dataset.done = '';
    if (status) status.textContent = status.dataset[key] ?? '';
    // Clear it after a while so no stale "copied" is left for screen-reader browse mode.
    timer = setTimeout(() => {
      delete btn.dataset.done;
      if (status) status.textContent = '';
    }, 2000);
  };

  for (const btn of document.querySelectorAll('button.copy')) {
    btn.addEventListener('click', async () => {
      const code = document.getElementById(btn.dataset.target);
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code.textContent);
        report(btn, 'copied');
      } catch {
        // No clipboard (http, old browser): select the text so it can be copied by hand.
        const r = document.createRange();
        r.selectNodeContents(code);
        const s = getSelection();
        s?.removeAllRanges();
        s?.addRange(r);
        report(btn, 'failed');
      }
    });
  }

  // «Moderar fotos» on a station page: the page is cached for everyone, so
  // only the browser of a moderator or admin shows the link (no-store).
  const mod = document.querySelector('.mod-link');
  if (mod) {
    fetch('/api/v1/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((me) => { if (me && me.moderator) mod.hidden = false; })
      .catch(() => {});
  }

  // Progressive native <dialog> lightbox for station and location galleries.
  const dlg = document.getElementById('photo-lightbox');
  const items = [...document.querySelectorAll('a img[data-lb-src]')].map((el) => ({ el, link: el.closest('a') })).filter((x) => x.link);
  // Without showModal the links keep working as plain links.
  if (dlg && typeof dlg.showModal === 'function' && items.length) {
    const img = document.getElementById('lb-img');
    const caption = document.getElementById('lb-caption');
    const count = document.getElementById('lb-count');
    const prev = document.getElementById('lb-prev');
    const next = document.getElementById('lb-next');
    const closeBtn = document.getElementById('lb-close');
    const pageLink = document.getElementById('lb-page');
    const reportLink = document.getElementById('lb-report');
    let index = 0;

    const show = (i) => {
      index = (i + items.length) % items.length;
      const { el, link } = items[index];
      const src = el.dataset.lbSrc || link.href;
      // A thumbnail's alt names its link, not the photo shown here.
      const alt = el.dataset.lbAlt || el.alt || '';
      const credit = el.dataset.lbCredit ?? '';
      img.referrerPolicy = src.includes('panoramax.') ? 'no-referrer' : '';
      img.src = src;
      img.alt = alt;
      caption.replaceChildren();
      if (credit) {
        const cc = document.createElement('a');
        cc.href = dlg.dataset.deed || 'https://creativecommons.org/licenses/by-sa/4.0/';
        cc.rel = 'license noopener';
        cc.target = '_blank';
        cc.textContent = 'CC BY-SA 4.0';
        caption.append(`${dlg.dataset.by || ''} ${credit} · `, cc);
      } else {
        caption.textContent = alt;
      }
      count.textContent = items.length > 1 ? `${index + 1} / ${items.length}` : '';
      if (items.length > 1) {
        // Read with the count, so a screen reader hears that the photo changed.
        const said = document.createElement('span');
        said.className = 'sr-only';
        said.textContent = `: ${alt}`;
        count.append(said);
      }
      prev.hidden = items.length < 2;
      next.hidden = items.length < 2;
      const page = el.dataset.lbPage || '';
      pageLink.hidden = !page;
      if (page) pageLink.href = page;
      const report = el.dataset.lbReport || '';
      reportLink.hidden = !report;
      if (report) reportLink.href = report;
    };

    items.forEach(({ link }, i) => {
      link.addEventListener('click', (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        show(i);
        if (!dlg.open) dlg.showModal();
      });
    });

    prev.addEventListener('click', () => show(index - 1));
    next.addEventListener('click', () => show(index + 1));
    closeBtn.addEventListener('click', () => dlg.close());
    dlg.addEventListener('keydown', (e) => {
      if (items.length < 2) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(index - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); show(index + 1); }
    });

    // Light-dismiss fallback for browsers without closedby="any" (Safari).
    if (typeof HTMLDialogElement === 'undefined' || !('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (ev) => {
        const r = dlg.getBoundingClientRect();
        return ev.clientY < r.top || ev.clientY > r.bottom || ev.clientX < r.left || ev.clientX > r.right;
      };
      let downOutside = false;
      dlg.addEventListener('pointerdown', (ev) => {
        downOutside = (ev.pointerType !== 'mouse' || ev.button === 0) && outside(ev);
      });
      dlg.addEventListener('pointerup', (ev) => {
        if (downOutside && outside(ev)) dlg.close();
        downOutside = false;
      });
      dlg.addEventListener('pointercancel', () => { downOutside = false; });
    }
  }
})();
