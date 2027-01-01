// The page that blurs a published photo (src/blur.ts): the moderator marks the
// areas with the same editor as the upload page (zones.js), the files are made
// again here, and the server swaps them for the original, a step per request.
// From the first answer on it ends by itself: this only asks it to go faster
// and says how it is going.
import { SIZES, drawn, encodeSizes, makeLarge, sendLarge, zoneEditor } from './zones.js';

const $ = (id) => document.getElementById(id);
const M = JSON.parse($('blur-msg').textContent);
const progress = $('blur-progress');
const status = $('blur-status');
const error = $('blur-error');

const ASK_MS = 3000;
// After this many asks it is taking longer than usual: say so, ask less often.
const SLOW_AFTER = 40;
const SLOW_MS = 20_000;
// A step takes seconds; one that never answers must not stop the asking.
const STEP_TIMEOUT_MS = 60_000;
// The files go up in this one, maybe over a phone's connection.
const SEND_TIMEOUT_MS = 180_000;

const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
function say(text) {
  if (status.textContent !== text) status.textContent = text;
}
function fail(text) {
  say('');
  error.textContent = text;
  error.hidden = !text;
}

const post = (path, body, signal) => fetch(path, { method: 'POST', body, signal, headers: { accept: 'application/json' } });

function end(state) {
  progress.hidden = true;
  $('blur-links').hidden = false;
  say({ done: M.done, report: M.report, gone: M.goneState }[state]);
  status.focus();
}

async function follow(state) {
  progress.hidden = false;
  progress.removeAttribute('value');
  $('blur-links').hidden = false;
  say(M.working);
  for (let asked = 1; state === 'working'; asked++) {
    if (asked === SLOW_AFTER) say(M.slow);
    await wait(asked < SLOW_AFTER ? ASK_MS : SLOW_MS);
    const r = await post(`${M.action}/acabar`, undefined, AbortSignal.timeout(STEP_TIMEOUT_MS)).catch(() => null);
    // Signed out, or no longer a moderator: the cron ends it.
    if (r && [401, 403].includes(r.status)) {
      progress.hidden = true;
      return say(M.slow);
    }
    if (r?.ok) ({ state } = await r.json().catch(() => ({ state })));
  }
  end(state);
}

// Suggests the number plates (detect.js). Nothing waits for it: the moderator
// marks areas and sends the photo with or without it.
function lookForPlates(editor, base) {
  const again = $('detect');
  const bar = $('detect-progress');
  const said = $('detect-status');
  async function search() {
    again.disabled = true;
    bar.hidden = false;
    said.textContent = M.detecting;
    let text = `${M.search.failed.plate} ${M.search.detectCheck}`;
    try {
      const { detectPlates, foundText, suggest, suggested } = await import('./detect.js');
      const found = await detectPlates(base).catch(() => null);
      // Too late for a photo on its way: nobody would see what it hides.
      if ($('blur').hidden) text = '';
      else {
        if (found) editor.set(suggest(editor.zones, 'plate', found));
        text = foundText(M.search, { plate: found && suggested(editor.zones, 'plate') });
      }
    } catch { /* said below */ }
    said.textContent = text;
    bar.hidden = true;
    again.disabled = false;
  }
  again.addEventListener('click', search);
  // Saving data: no 17 MB download unless the person asks for it.
  if (!navigator.connection?.saveData) search();
}

async function edit() {
  const form = $('blur');
  progress.hidden = false;
  let photo;
  let side;
  let base;
  const openImage = () => createImageBitmap(photo);
  try {
    const r = await fetch(M.image, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    photo = await r.blob();
    const image = await openImage();
    side = Math.max(image.width, image.height);
    base = drawn(image, SIZES[0]);
  } catch {
    return fail(M.loadFailed);
  } finally {
    progress.hidden = true;
    $('blur-loading').hidden = true;
  }
  form.hidden = false;
  const editor = zoneEditor({
    stage: $('stage'), zoom: $('zoom'), preview: $('preview'), zones: $('zones'), list: $('zone-list'), summary: $('zone-summary'), draw: $('draw'), add: $('add-zone'),
  }, { M, onChange: () => { error.hidden = true; } });
  editor.open(base);
  lookForPlates(editor, base);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { shot, hidden } = editor.shot();
    if (!hidden.length) {
      fail(M.none);
      return $('draw').focus();
    }
    fail('');
    form.hidden = true;
    progress.hidden = false;
    say(M.preparing);
    status.focus();
    // Back to the photo, with the areas as they were.
    const again = (text, offerSmall = false) => {
      if (offerSmall) $('small-row').hidden = false;
      progress.hidden = true;
      form.hidden = false;
      fail(text);
    };
    const body = new FormData();
    try {
      const files = await encodeSizes(shot);
      files.forEach((f, i) => body.append(['full', 'main', 'thumb'][i], f.blob, `${f.px}.jpg`));
      // The original is deleted: unlike on the upload page, the photo never
      // goes without its large file unless the person ticks the box, which only
      // shows once that file could not be made or sent.
      if (side > SIZES[0] && !$('small').checked) {
        const large = await makeLarge(openImage, { base, shot, hidden });
        if (!large) return again(M.smaller, true);
        say(M.sending);
        let status = 0;
        const token = await sendLarge(large, (s) => { status = s; });
        if (!token) return [401, 403].includes(status) ? again(M.errors.login) : again(M.largeFailed, true);
        body.append('large', token);
      }
      body.append('reports', JSON.stringify(M.reports));
      body.append('version', M.version);
    } catch {
      return again(M.failed);
    }
    say(M.sending);
    const r = await post(M.action, body, AbortSignal.timeout(SEND_TIMEOUT_MS)).catch(() => null);
    const answer = await r?.json().catch(() => null);
    if (r?.ok && answer?.state) return answer.state === 'working' ? follow('working') : end(answer.state);
    // Without an answer of ours, the swap may have started.
    if (!answer?.error || answer.error === 'store') {
      progress.hidden = true;
      return fail(M.unknown);
    }
    again(M.errors[answer.error] ?? M.failed);
  });
}

if (M.finishing) follow('working');
else edit();
