// Progressive enhancement for /admin/fotos: category tab filtering,
// selected photo counter, and showing only the relevant target selector.
(() => {
  const form = document.querySelector('.place-form');
  if (!form) return;

  // 1. Category tabs
  const tabs = form.querySelectorAll('[data-place-tab]');
  const cards = form.querySelectorAll('.place-card[data-cat]');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const cat = tab.dataset.placeTab;
      tabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
      cards.forEach((card) => {
        card.hidden = cat !== 'all' && card.dataset.cat !== cat;
      });
    });
  });

  // 2. Selection count
  const countEl = form.querySelector('.place-selected-count');
  const boxes = form.querySelectorAll('.place-card input[type="checkbox"]');
  const syncCount = () => {
    if (!countEl) return;
    const n = Array.from(boxes).filter((b) => b.checked).length;
    if (!n) {
      countEl.hidden = true;
      countEl.textContent = '';
    } else {
      countEl.hidden = false;
      countEl.textContent = (countEl.dataset.tpl || '{n}').replace('{n}', String(n));
    }
  };
  boxes.forEach((b) => b.addEventListener('change', syncCount));
  syncCount();

  // 3. Target category -> show matching field(s)
  const catSel = form.querySelector('[data-move-cat]');
  const stationField = form.querySelector('[data-move-field="station"]');
  const socketField = form.querySelector('[data-move-field="socket"]');
  const partField = form.querySelector('[data-move-field="part"]');
  const syncFields = () => {
    if (!catSel) return;
    const v = catSel.value;
    if (stationField) stationField.hidden = v === 'tomada' || v === 'local';
    if (socketField) socketField.hidden = v !== 'tomada';
    if (partField) partField.hidden = v !== 'local';
  };
  if (catSel) {
    catSel.addEventListener('change', syncFields);
    syncFields();
  }
})();
