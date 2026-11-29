// Moderation queue (src/moderation.ts): keeps «O que muda» and the approve
// button's words in step with the category chosen on each photo, hides the
// socket choice unless the photo is a socket photo, and adds the shortcuts
// 1–3 for the category of the photo that has the focus. Without this script
// the forms still send the choice.
const msgEl = document.getElementById('queue-msg');
if (msgEl) init(JSON.parse(msgEl.textContent));

function init(M) {
  const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

  function update(form) {
    const cat = form.querySelector('input[name="category"]:checked')?.value ?? form.dataset.category;
    const select = form.querySelector('select[name="socket"]');
    if (select) select.closest('.queue-socket').hidden = cat !== 'tomada';
    const otherCategory = cat !== form.dataset.category;
    const otherSocket = !otherCategory && cat === 'tomada' && select && select.value !== form.dataset.socket;
    const what = otherCategory
      ? fill(M.change, { from: M.names[form.dataset.category], to: M.names[cat] })
      : otherSocket ? M.socketChange : M.keep;
    form.querySelector('[data-effect]').textContent = `${what} ${M.effects[cat]}`;
    form.querySelector('[data-approve]').textContent = otherCategory || otherSocket
      ? fill(M.approveAs, { name: M.names[cat] })
      : M.approve;
  }

  for (const form of document.querySelectorAll('form.approve-form')) {
    form.addEventListener('change', () => update(form));
    update(form);
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return;
    // The note and the selects take typing; radios and buttons do not.
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || t.matches('select, textarea, input:not([type="radio"])'))) return;
    const n = Number(e.key);
    if (!Number.isInteger(n) || n < 1 || n > M.order.length) return;
    const card = document.activeElement?.closest?.('.queue-item');
    const input = card?.querySelector(`form.approve-form input[name="category"][value="${M.order[n - 1]}"]`);
    if (!input || input.disabled) return;
    e.preventDefault();
    input.checked = true;
    input.focus();
    update(input.form);
  });
}
