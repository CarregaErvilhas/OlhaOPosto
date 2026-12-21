// Progressive enhancement for «Gerir um sítio» (src/placephotos.ts): how many
// photos are ticked, only the buttons that fit that number, and only the
// fields of the category chosen. The server checks all of it again.
(() => {
  const form = document.querySelector('.place-form');
  if (!form) return;

  const count = form.querySelector('.place-count');
  const boxes = [...form.querySelectorAll('.place-card input[type="checkbox"]')];
  const sync = () => {
    const n = boxes.filter((b) => b.checked).length;
    count.firstElementChild.textContent = n === 0 ? count.dataset.none : n === 1 ? count.dataset.one : count.dataset.many.replace('{n}', String(n));
    for (const b of form.querySelectorAll('[data-needs]')) b.disabled = b.dataset.needs === 'one' ? n !== 1 : n === 0;
  };
  for (const b of boxes) b.addEventListener('change', sync);
  // Back from the bfcache: the ticks may be back too.
  window.addEventListener('pageshow', sync);
  sync();

  const cat = form.querySelector('[data-move-cat]');
  const show = (name, on) => { const el = form.querySelector(`[data-move-field="${name}"]`); if (el) el.hidden = !on; };
  const fields = () => {
    show('station', cat.value !== 'tomada' && cat.value !== 'local');
    show('socket', cat.value === 'tomada');
    show('part', cat.value === 'local');
  };
  cat.addEventListener('change', fields);
  fields();
})();
