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

const wait = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
function say(text) {
  if (status.textContent !== text) status.textContent = text;
}
function fail(text) {
  say('');
  error.textContent = text;
  error.hidden = !text;
}

const post = (path, body) => fetch(path, { method: 'POST', body, headers: { accept: 'application/json' } });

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
    const r = await post(`${M.action}/acabar`).catch(() => null);
    // Signed out, or no longer a moderator: the cron ends it.
    if (r && [401, 403].includes(r.status)) {
      progress.hidden = true;
      return say(M.slow);
    }
    if (r?.ok) ({ state } = await r.json().catch(() => ({ state })));
  }
  end(state);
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
    preview: $('preview'), zones: $('zones'), list: $('zone-list'), summary: $('zone-summary'), draw: $('draw'), add: $('add-zone'),
  }, { M, onChange: () => { error.hidden = true; } });
  editor.open(base);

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
    const again = (text) => {
      progress.hidden = true;
      form.hidden = false;
      fail(text);
    };
    try {
      const files = await encodeSizes(shot);
      const large = side > SIZES[0] ? await makeLarge(openImage, { base, shot, hidden }) : null;
      say(M.sending);
      const token = large ? await sendLarge(large) : null;
      const body = new FormData();
      files.forEach((f, i) => body.append(['full', 'main', 'thumb'][i], f.blob, `${f.px}.jpg`));
      if (token) body.append('large', token);
      body.append('reports', JSON.stringify(M.reports));
      const r = await post(M.action, body);
      const answer = await r.json().catch(() => ({}));
      if (!r.ok) return again(M.errors[answer.error] ?? M.failed);
      if (answer.state === 'working') return await follow('working');
      end(answer.state);
    } catch {
      again(M.failed);
    }
  });
}

if (M.finishing) follow('working');
else edit();
