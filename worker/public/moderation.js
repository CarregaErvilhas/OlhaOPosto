// Moderation queue (src/moderation.ts): keeps «O que muda» and the approve
// button's words in step with the category chosen on each photo, shows the
// socket choice only for a socket photo and the part only for a location
// photo, and adds the shortcuts 1–4 for the category of the photo that has
// the focus. Without this script
// the forms still send the choice.
// Also the bulk approve: shows the checkboxes and the bar, keeps the count
// and «pick the first N» in step, never lets more than the limit be ticked
// (the server refuses more anyway), and asks before sending.
// Also checks that the sizes of each photo are the same picture
// (public/samepicture.js): only the thumb shows on the card, but all of them
// are published.
// Also looks for number plates in a photo (public/detect.js), on this device,
// when its card opens or it is ticked for the bulk approval. It only points at
// them: whoever sent the photo, by the page, the app, the API or the MCP, said
// there were none, and the moderator decides.
import { detectPlates } from './detect.js';
import { GRID, verdict } from './samepicture.js';

// Before init: the bulk boxes start held (data-hold) and only become
// selectable once their photo's sizes are checked.
const checking = sizes();
const msgEl = document.getElementById('queue-msg');
if (msgEl) init(JSON.parse(msgEl.textContent));
checking();

// Each card's sizes, compared one card at a time from the top, without
// waiting for a scroll. Until a card passes, its bulk box stays held and its
// single-approve button requires the moderator to tick the manual size-review
// confirmation: a mismatch shows the warning, and a size that does not load
// shows its own notice and keeps it out of the bulk approval too.
function sizes() {
  const cards = [...document.querySelectorAll('.queue-item[data-staged]')];
  // On the photo's line, outside the card (src/inbox.ts).
  const boxOf = (card) => document.querySelector(`input[form="bulk-approve"][name="photo"][value="${card.dataset.photo}"]`);
  const syncApprove = (card) => {
    const ok = card.querySelector('[data-sizes-ok]')?.value === '1';
    const reviewed = card.querySelector('input[name="sizes_reviewed"]');
    const btn = card.querySelector('[data-approve]');
    if (btn) btn.disabled = !ok && !reviewed?.checked;
  };
  for (const c of cards) {
    const box = boxOf(c);
    if (box) box.dataset.hold = '';
    c.querySelector('input[name="sizes_reviewed"]')?.addEventListener('change', () => syncApprove(c));
    syncApprove(c);
  }
  return async () => {
    if (!cards.length) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = GRID;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    // A size that never answers counts as not loaded after 15 s, so one stuck
    // request holds only its own card, never the ones below it.
    const grid = (src) => new Promise((resolve) => {
      const img = new Image();
      let settled = false;
      const timer = setTimeout(() => { settled = true; img.src = ''; resolve(null); }, 15000);
      img.decoding = 'async';
      img.onload = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.clearRect(0, 0, GRID, GRID);
        ctx.drawImage(img, 0, 0, GRID, GRID);
        resolve({ data: ctx.getImageData(0, 0, GRID, GRID).data, long: Math.max(img.naturalWidth, img.naturalHeight) });
      };
      img.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      };
      img.src = src;
    });
    for (const card of cards) {
      const base = card.dataset.staged;
      // One at a time: the canvas is shared. `large` is the 2048 px file for a
      // photo that has no larger one: no need to load that one twice.
      const large = await grid(`${base}large.jpg`);
      const grids = [large];
      for (const size of large && large.long > 2048 ? ['full', 'main', 'thumb'] : ['main', 'thumb']) grids.push(await grid(`${base}${size}.jpg`));
      const box = boxOf(card);
      const okInput = card.querySelector('[data-sizes-ok]');
      const confirmRow = card.querySelector('[data-sizes-confirm]');
      const reviewed = card.querySelector('input[name="sizes_reviewed"]');
      const v = verdict(grids.map((g) => g && g.data));
      if (v === 'same') {
        if (okInput) okInput.value = '1';
        if (reviewed) reviewed.required = false;
        if (confirmRow) confirmRow.hidden = true;
        if (box) delete box.dataset.hold;
      } else {
        if (okInput) okInput.value = '';
        if (reviewed) reviewed.required = true;
        if (confirmRow) confirmRow.hidden = false;
        card.querySelector(v === 'mismatch' ? '[data-mismatch]' : '[data-unverified]')?.removeAttribute('hidden');
      }
      syncApprove(card);
      if (box) box.dispatchEvent(new Event('change'));
    }
  };
}

function init(M) {
  const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

  function update(form) {
    const cat = form.querySelector('input[name="category"]:checked')?.value ?? form.dataset.category;
    const select = form.querySelector('select[name="socket"]');
    if (select) select.closest('.queue-socket').hidden = cat !== 'tomada';
    const part = form.querySelector('select[name="part"]');
    if (part) part.closest('.queue-part').hidden = cat !== 'local';
    // The station choice for a station or plate photo; a socket picks its own.
    const station = form.querySelector('select[name="station"]');
    if (station) station.closest('.queue-station').hidden = cat !== 'posto' && cat !== 'chapa';
    const otherCategory = cat !== form.dataset.category;
    const otherSocket = !otherCategory && cat === 'tomada' && select && select.value !== form.dataset.socket;
    const otherPart = !otherCategory && cat === 'local' && part && part.value !== form.dataset.part;
    const otherStation = (cat === 'posto' || cat === 'chapa') && station && station.value !== form.dataset.station;
    const what = otherCategory
      ? fill(M.change, { from: M.names[form.dataset.category], to: M.names[cat] }) + (otherStation ? ` ${M.stationChange}` : '')
      : otherSocket ? M.socketChange : otherPart ? M.partChange : otherStation ? M.stationChange : M.keep;
    form.querySelector('[data-effect]').textContent = `${what} ${M.effects[cat]}`;
    form.querySelector('[data-approve]').textContent = otherCategory || otherSocket || otherPart || otherStation
      ? fill(M.approveAs, { name: M.names[cat] })
      : M.approve;
  }

  bulk(M.bulk, fill, plates(M.plates, fill));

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

// Each photo once, one at a time. Returns what the bulk approval needs: `ask`
// looks at the photos with these ids, `note` is what to say about them.
function plates(M, fill) {
  const cards = new Map([...document.querySelectorAll('.queue-item[data-staged]')].map((c) => [c.dataset.photo, c]));
  /** id → 'looking', 'found' or 'over' */
  const state = new Map();
  let turn = Promise.resolve();
  let changed = () => {};

  async function look(id, card) {
    const said = card.querySelector('[data-plates]');
    let photo = null;
    try {
      const r = await fetch(`${card.dataset.staged}full.jpg`, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(String(r.status));
      photo = await createImageBitmap(await r.blob());
      const found = await detectPlates(photo);
      state.set(id, found.length ? 'found' : 'over');
      said.textContent = found.length ? M.found : M.none;
      if (found.length) {
        said.classList.add('notice');
        said.after(crops(photo, found));
        const mark = document.createElement('span');
        mark.className = 'chip warn';
        mark.textContent = M.mark;
        card.closest('.inbox-row')?.querySelector('.inbox-what')?.append(' ', mark);
      }
    } catch {
      state.set(id, 'over');
      said.textContent = M.failed;
    } finally {
      photo?.close();
    }
    changed();
  }

  // Large enough to tell a readable plate from a hidden one at a glance.
  function crops(photo, found) {
    const box = document.createElement('div');
    box.className = 'plate-crops';
    found.forEach((b, i) => {
      const [w, h] = [b.w * photo.width, b.h * photo.height];
      const c = document.createElement('canvas');
      const scale = Math.min(280 / w, 160 / h);
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', fill(M.crop, { n: i + 1 }));
      c.getContext('2d').drawImage(photo, b.x * photo.width, b.y * photo.height, w, h, 0, 0, c.width, c.height);
      box.append(c);
    });
    return box;
  }

  function ask(ids) {
    // Saving data: no 17 MB download.
    if (navigator.connection?.saveData) return;
    for (const id of ids) {
      const card = cards.get(id);
      if (!card || state.has(id)) continue;
      state.set(id, 'looking');
      const said = card.querySelector('[data-plates]');
      said.hidden = false;
      said.textContent = M.looking;
      turn = turn.then(() => look(id, card));
    }
  }

  for (const [id, card] of cards) {
    const row = card.closest('details');
    const opened = () => { if (!row || row.open) ask([id]); };
    row?.addEventListener('toggle', opened);
    opened();
  }
  return {
    ask,
    onChange(f) { changed = f; },
    note(ids) {
      const n = ids.filter((id) => state.get(id) === 'found').length;
      return [n ? fill(M.bulkFound, { n }) : '', ids.some((id) => state.get(id) === 'looking') ? M.bulkLooking : ''].filter(Boolean).join(' ');
    },
  };
}

function bulk(B, fill, search) {
  const form = document.getElementById('bulk-approve');
  const dialog = document.getElementById('bulk-confirm');
  if (!form || !dialog || !B) return;
  const boxes = [...document.querySelectorAll('input[form="bulk-approve"][name="photo"]')];
  const all = form.querySelector('[data-bulk-all]');
  const open = form.querySelector('[data-bulk-open]');
  const confirm = form.querySelector('[data-bulk-confirm]');
  const note = form.querySelector('[data-bulk-plates]');
  const room = () => Math.min(B.limit, boxes.filter((b) => !('hold' in b.dataset)).length);

  function sync() {
    const n = boxes.filter((b) => b.checked).length;
    // At the limit, the rest cannot be ticked.
    for (const b of boxes) b.disabled = 'hold' in b.dataset || (!b.checked && n >= B.limit);
    all.checked = n > 0 && n >= room();
    all.indeterminate = n > 0 && n < room();
    open.disabled = n === 0;
    open.textContent = fill(B.button, { n });
    const ids = boxes.filter((b) => b.checked).map((b) => b.value);
    for (const old of form.querySelectorAll('input[name="verified"]')) old.remove();
    for (const b of boxes) {
      if (b.checked && !('hold' in b.dataset)) {
        const h = document.createElement('input');
        h.type = 'hidden';
        h.name = 'verified';
        h.value = b.value;
        form.append(h);
      }
    }
    search.ask(ids);
    note.textContent = search.note(ids);
    note.hidden = !note.textContent;
    return n;
  }

  // Ticked: the first ones up to the limit. Cleared: none.
  all.addEventListener('change', () => {
    const on = all.checked;
    let n = on ? boxes.filter((b) => b.checked).length : 0;
    for (const b of boxes) {
      if (!on) b.checked = false;
      else if (!b.checked && !('hold' in b.dataset) && n < B.limit) { b.checked = true; n++; }
    }
    sync();
  });
  for (const b of boxes) b.addEventListener('change', sync);
  search.onChange(sync);

  open.addEventListener('click', () => {
    const n = sync();
    if (n === 0) return;
    dialog.querySelector('h1').textContent = fill(B.title, { n });
    confirm.textContent = fill(B.confirm, { n });
    dialog.showModal();
  });
  dialog.querySelector('[data-bulk-cancel]').addEventListener('click', () => dialog.close());
  // One send: the button stays off until the page comes back.
  form.addEventListener('submit', () => { confirm.disabled = true; });
  // Back from the bfcache after a send: usable again.
  window.addEventListener('pageshow', () => { confirm.disabled = false; sync(); });

  for (const el of [form, ...document.querySelectorAll('.bulk-pick')]) el.hidden = false;
  sync();
}
