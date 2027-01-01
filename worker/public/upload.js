// Upload page: choose the place (a station or a location, near the person, by
// text, on a map or near where the photo was taken), open the photos (JPEG, PNG
// or HEIC, one or several), read their EXIF, ask what each shows, look for
// faces and let the person mark faces and number plates, and re-encode each
// photo without metadata.
// Everything that touches the photo runs on the device; the only requests
// are place lookups on our own API, with any position rounded to about 100 m
// first (the Worker logs keep the URL), and, only if the person opens it,
// the map tiles from OpenStreetMap and, if they search an address on the
// map, Nominatim (nominatim.js). When uploads are open (canSend), the
// prepared files go to POST /api/v1/photos, which checks them again;
// otherwise the page stops at the prepared files.
import { readExif } from './jpeg.js';
import { isHeic, readHeicExif } from './heif.js';
import { locationPreset, operatorCounts } from './codes.js';
import { parseCoords } from './coords.js';
import { askedFor, errorCode, missing, nextToFinish, stopsAll } from './drafts.js';
import { findPlace, mayAsk } from './nominatim.js';
import { byDistance, carrierFor, metresBetween, placeQuery, publishedPhotos, rounded } from './place.js';
import { addPhotos, anotherHref, locationPageHref, nextUnsent, opensAdded, previousStation, removePhoto, stationPageHref } from './queue.js';
import { SIZES, drawn, encodeSizes, makeLarge, sendLarge, zoneEditor } from './zones.js';

const MAX_BYTES = 40 * 1024 * 1024;
// Below this, the map shows no stations (the nearby API caps at 5 km).
const MAP_MIN_ZOOM = 13;
const PT_CENTER = [39.6, -8.0];
// Longest side below this: most likely a copy a site or a chat app made
// smaller. The page says so, but never refuses it: it may be all there is.
const SMALL_SIDE = 1600;
const RADIUS = 500;
// The server takes 6 photos a minute (UPLOAD_LIMIT): past them, the page waits
// for the next minute and goes on by itself, this many times for each photo.
const WAIT_S = 60;
const WAITS = 3;
// Turnstile makes a new token after each photo, in a second or two.
const TOKEN_MS = 20_000;

const $ = (id) => document.getElementById(id);
const form = $('upload');
const msgEl = $('upload-msg');
if (form && msgEl) init(form, JSON.parse(msgEl.textContent));

function init(form, M) {
  const locale = M.lang === 'pt' ? 'pt-PT' : 'en-GB';
  const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
  const say = (el, text) => { el.textContent = text; };

  const photo = $('photo');
  const photoStatus = $('photo-status');
  const photoError = $('photo-error');
  const photoProgress = $('photo-progress');
  const photoStrip = $('photo-strip');
  const photoSmall = $('photo-small');
  const stripThumb = $('strip-thumb');
  const stripName = $('strip-name');
  const stripGps = $('strip-gps');
  const stripZones = $('strip-zones');
  const dropZone = $('photo-drop');
  const dropNote = $('drop-note');
  const sections = ['step-category', 'step-blur', 'step-send'].map($);
  const placeKinds = $('place-kinds');
  const placeFor = $('place-for');
  const placeCard = $('place-card');
  const placeName = $('place-name');
  const placeKind = $('place-kind');
  const placeTitle = $('place-title');
  const placeMeta = $('place-meta');
  const placeNote = $('place-note');
  const placeFar = $('place-far');
  const placeTree = $('place-tree');
  const placePhotos = $('place-photos');
  const placeList = $('place-list');
  const finder = $('place-find');
  const changeButton = $('place-change');
  const categoriesBox = $('categories');
  const categoryList = $('category-list');
  const stationIntro = $('station-intro');
  const previousBox = $('previous-station');
  const previousButton = $('use-previous');
  const previousName = $('previous-name');
  const nearActions = $('near-actions');
  const nearMeButton = $('near-me');
  const searchInput = $('station-q');
  const searchLabel = $('station-q-label');
  const searchHint = $('station-q-hint');
  const searchButton = $('station-search');
  const addStationBox = $('station-add');
  const addStationLink = $('station-add-link');
  const draftBanner = $('new-station-banner');
  const draftBannerName = $('new-station-banner-name');
  const draftEditLink = $('new-station-edit');
  const draftDiscardLink = $('new-station-discard');
  const nsPanel = $('new-station-panel');
  const nsFields = $('new-station-fields');
  const nsNameInput = $('ns-name');
  const nsRefInput = $('ns-ref');
  const nsPlaceInput = $('ns-place-q');
  const nsPlaceGo = $('ns-place-go');
  const nsNearButton = $('ns-near');
  const nsPinCenter = $('ns-pin-center');
  const nsPinAt = $('ns-pin-at');
  const nsStatus = $('ns-status');
  const nsUseButton = $('ns-use');
  const nsCancelButton = $('ns-cancel');
  const targetsBox = $('targets');
  const targetList = $('target-list');
  const targetNote = $('target-note');
  const targetLink = $('target-link');
  const targetSummary = $('target-summary');
  const partsBox = $('parts');
  const targetEffect = $('target-effect');
  const submitButton = $('submit-photo');
  const sendProgress = $('send-progress');
  const sendStatus = $('send-status');
  const sendError = $('send-error');
  const result = $('result');
  const queueEl = $('photo-queue');
  const listEl = $('photo-list');
  const nextButton = $('next-photo');
  const anotherEl = $('send-another');
  const anotherLink = $('another-photo');
  const stationPageLink = $('station-page');
  const skipButton = $('skip-photo');
  const sendList = $('send-list');
  const sendCount = $('send-count');
  const okPrivacy = $('ok-privacy');
  const okLicense = $('ok-license');
  const beforeSend = $('before-send');
  const detectButton = $('detect');
  const detectProgress = $('detect-progress');
  const detectStatus = $('detect-status');
  const mapOpen = $('map-open');
  const mapBox = $('map-box');
  const mapStatus = $('map-status');
  const locateButton = $('locate');

  const saySend = (text) => { say(sendError, ''); say(sendStatus, text); };
  const saySendError = (text) => { say(sendStatus, ''); say(sendError, text); };
  const sayPhoto = (text) => { say(photoError, ''); say(photoStatus, text); };
  const sayPhotoError = (text) => { say(photoStatus, ''); say(photoError, text); };
  // Preview of each queued File: a blob: URL for a JPEG or PNG not opened yet, then a
  // small canvas (the page's CSP allows no data: images).
  const thumbs = new Map();
  const isBrowserImageFile = (f) => /^image\/(jpe?g|png)$/i.test(f.type) || /\.(jpe?g|png)$/i.test(f.name);
  function thumbFor(file) {
    let t = thumbs.get(file);
    if (!t && isBrowserImageFile(file)) {
      t = URL.createObjectURL(file);
      thumbs.set(file, t);
    }
    return t;
  }
  function dropThumb(file) {
    const prev = thumbs.get(file);
    if (typeof prev === 'string') URL.revokeObjectURL(prev);
    thumbs.delete(file);
  }
  function setThumbFromCanvas(file, canvas) {
    dropThumb(file);
    const s = Math.min(1, 96 / Math.max(canvas.width, canvas.height));
    const c = document.createElement('canvas');
    c.className = 'photo-thumb';
    c.setAttribute('aria-hidden', 'true');
    c.width = Math.max(1, Math.round(canvas.width * s));
    c.height = Math.max(1, Math.round(canvas.height * s));
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    thumbs.set(file, c);
  }
  function updateStrip() {
    const file = queue[current];
    if (!base || !file) {
      photoStrip.hidden = true;
      return;
    }
    const ctx = stripThumb.getContext('2d');
    // The whole photo, not a crop; site.css sizes it, 768 px keeps it sharp on phones.
    const scale = Math.min(1, 768 / Math.max(base.width, base.height));
    stripThumb.width = Math.max(1, Math.round(base.width * scale));
    stripThumb.height = Math.max(1, Math.round(base.height * scale));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(base, 0, 0, stripThumb.width, stripThumb.height);
    stripName.textContent = queue.length > 1
      ? `${file.name} · ${fill(M.queue, { n: current + 1, all: queue.length })}`
      : file.name;
    const hasGps = meta?.lat != null;
    stripGps.textContent = hasGps ? M.gpsBadge : M.noGpsBadge;
    stripGps.className = `chip${hasGps ? ' ok' : ''}`;
    const { zones } = editor;
    const on = zones.filter((z) => z.on).length;
    stripZones.textContent = zones.length === 0 ? M.zonesShortZero : fill(M.zonesShort, { on, all: zones.length });
    stripZones.className = `chip${on > 0 ? ' ok' : ''}`;
    photoStrip.hidden = false;
  }

  /** The photo scaled to SIZES[0], with EXIF orientation applied. */
  let base = null;
  /** The longest side of the photo as picked. */
  let sourceSide = 0;
  // The large file already on the server for this photo and these areas: trying
  // again after an error does not send it twice.
  let largeSent = null;
  let meta = null;
  // The areas to blur (zones.js).
  const editor = zoneEditor({
    stage: $('stage'), zoom: $('zoom'), preview: $('preview'), zones: $('zones'), list: $('zone-list'), summary: $('zone-summary'), draw: $('draw'), add: $('add-zone'),
  }, { M, onChange: () => { updateStrip(); keepDraft(); }, onUncover: unconfirm });
  // The photo they belong to, and whether the search for faces and plates is over.
  let openFile = null;
  let detected = false;
  // Everything done to each photo opened (drafts.js): opening another one, or
  // sending them together, loses nothing.
  const drafts = new WeakMap();
  // Where the open photo goes, or the next one while none is open: a station
  // ({ kind: 'station', id, body }), a location ({ kind: 'location', id, body,
  // carrier }) or a station still to be created ({ kind: 'new', name, ref }),
  // never saved in D1 until its photo is sent. All with name, lat and lon.
  let place = null;
  // The place the last photo had, for the next one (previousStation).
  let lastPlace = null;
  // What a switch between «Posto» and «Local» replaced, to switch back.
  let switched = null;
  // The same, while the location of the station is still on its way: until it
  // arrives, that is what the photo has.
  let moving = null;
  // Goes up with every place lookup: a slower one is dropped. `choosing`: the
  // one under way will set the place.
  let lookup = 0;
  let choosing = false;
  // Where the person is, once they asked for it. Never leaves the device exact.
  let deviceAt = null;
  // What the photo shows (src/categories.ts): posto, tomada, chapa or local.
  // The server takes station, target (the station or a socket's code), kind
  // ('plate' for a rating plate) and, for «Local», location and part.
  let category = null;
  // The station has no socket with an EVSE code to link to.
  let noSockets = false;
  let target = null;
  let kind = 'photo';
  let urls = [];
  let sent = false;
  /** The files picked, and which one is open. */
  let queue = [];
  let current = -1;
  // The open photo could not be read; the photos already sent; a send under way.
  let failed = false;
  const sentFiles = new WeakSet();
  let busy = false;
  // Goes up when the open photo changes: a slower one still opening is dropped.
  let openRun = 0;

  form.hidden = false;
  // The guard (upload-guard.js) may have given up on a slow load.
  const loadFailed = $('upload-failed');
  if (loadFailed) loadFailed.hidden = true;

  // ---- 2. Photo ----

  async function decode(file) {
    // Ask for the EXIF orientation explicitly; an older Safari that does not
    // know the option still applies it by default.
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      return createImageBitmap(file);
    }
  }

  // The picker replaces the input's files: add them to the list, then put the
  // whole list back, so `required` and the file count stay true. A cancelled
  // picker may empty the input, which only puts the list back.
  photo.addEventListener('change', () => {
    const picked = [...(photo.files ?? [])];
    const length = queue.length;
    const { queue: all, added, repeated } = addPhotos(queue, picked);
    queue = all;
    syncInput();
    say(dropNote, repeated.length ? fill(M.repeated, { names: repeated.map((f) => f.name).join(', ') }) : '');
    if (!added.length) return;
    if (opensAdded(length, current, !busy && (sent || failed))) {
      current = length - 1;
      openNext();
    } else {
      showQueue();
    }
  });

  function syncInput() {
    const list = new DataTransfer();
    for (const f of queue) list.items.add(f);
    photo.files = list.files;
  }

  // Dropped files go into the same input as picked ones. A drop ignores
  // `accept`, and the browser would also decode a WebP, so filter here.
  const hasFiles = (e) => e.dataTransfer?.types.includes('Files');

  dropZone.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', (e) => {
    if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('drag-over');
  });
  dropZone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const files = [...e.dataTransfer.files];
    const photos = files.filter((f) => /^image\/(jpeg|png|heic|heif)$/i.test(f.type) || /\.(jpe?g|png|heic|heif)$/i.test(f.name));
    if (!photos.length) return say(dropNote, M.dropNone);
    const picked = new DataTransfer();
    for (const f of photos) picked.items.add(f);
    photo.files = picked.files;
    photo.dispatchEvent(new Event('change', { bubbles: true }));
    if (photos.length < files.length) say(dropNote, [dropNote.textContent, M.dropSkipped].filter(Boolean).join(' '));
  });
  // A drop that misses the zone would open the file in the tab and lose the form.
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e) || e.defaultPrevented) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  });
  document.addEventListener('drop', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });

  const nextUnsentIndex = (withCurrent = false) => nextUnsent(queue, current, (f) => sentFiles.has(f), withCurrent);

  function showQueue() {
    queueEl.hidden = queue.length < 2;
    const more = nextUnsentIndex() >= 0;
    const done = current >= queue.length || (sent && !more);
    say(queueEl, done ? M.queueDone : fill(M.queue, { n: current + 1, all: queue.length }));
    nextButton.hidden = !(sent && more);
    // Leaving the page drops the queue: only once no unsent photo is left.
    anotherEl.hidden = !(sent && !more);
    // Moving on mid-send would mark the wrong photo as sent.
    skipButton.disabled = busy;
    nextButton.disabled = busy;
    showPlaceFor();
    showList();
  }

  const draftOf = (file) => drafts.get(file);
  const isSent = (file) => sentFiles.has(file);
  const isReady = (file) => !isSent(file) && missing(draftOf(file)) === null;

  // What was done to the photo open, as it is now.
  function keepDraft() {
    if (!openFile || sent) return;
    drafts.set(openFile, {
      ...(moving ?? { place, category, socket: chosenSocket(), mode: mode(), note: placeNote.textContent }), part: partValue(),
      zones: editor.zones, faces: detected, noPeople: okPrivacy.checked,
      error: draftOf(openFile)?.error ?? null,
    });
    showList();
  }

  // Where a photo goes, in a few words: seen before sending, a wrong place
  // is still easy to put right.
  function destination(d) {
    if (!d?.place) return '';
    const what = d.category === 'local' ? M.parts[d.part] : M.categories[d.category];
    return ['→', [d.place.kind === 'station' ? d.place.id : d.place.name ?? d.place.id, what].filter(Boolean).join(' · ')].join(' ');
  }

  // Rebuilt whole on every change: the button that had the focus gets it back.
  function fillList(list, rows) {
    const had = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    list.replaceChildren(...rows);
    if (had) [...list.querySelectorAll('button')].find((b) => b.dataset.key === had)?.focus();
  }

  function row(file, i, tools) {
    const done = isSent(file);
    const need = done ? null : missing(draftOf(file));
    const error = done ? null : draftOf(file)?.error;
    const canOpen = i !== current && !done;
    const name = el(canOpen ? 'button' : 'span', { className: `photo-name${canOpen ? ' photo-open' : ''}` }, file.name);
    if (canOpen) {
      Object.assign(name, { type: 'button', disabled: busy });
      name.dataset.key = `open ${i}`;
      name.setAttribute('aria-label', fill(M.openPhoto, { name: file.name }));
      name.addEventListener('click', () => openAt(i));
    }
    const sending = busy && i === current && !done;
    const chip = done ? M.itemSent : sending ? M.itemSending : need === 'faces' && i !== current ? M.facesLater : need ? M.missing[need] : error ? M.itemFailed : M.itemReady;
    const to = destination(draftOf(file));
    const item = el('li', {}, [
      ...(tools ? [thumbOf(file)] : []),
      el('span', { className: 'photo-row' }, [
        name,
        ...(to ? [el('span', { className: 'meta' }, to)] : []),
        ...(error ? [el('span', { className: 'photo-row-error' }, error)] : []),
      ]),
      ...(i === current && !done && !sending ? [el('span', { className: 'chip' }, M.itemOpen)] : []),
      el('span', { className: `chip${need || error ? ' warn' : ' ok'}` }, chip),
      ...(tools ? [removeButton(file, i)] : []),
    ]);
    if (i === current) item.setAttribute('aria-current', 'true');
    return item;
  }

  function thumbOf(file) {
    const shot = thumbFor(file);
    return typeof shot === 'string'
      ? el('img', { className: 'photo-thumb', src: shot, alt: '', width: 40, height: 40 })
      : shot ?? el('span', { className: 'photo-thumb empty', ariaHidden: 'true' });
  }

  function removeButton(file, i) {
    const button = el('button', { type: 'button', className: 'linkbtn', disabled: busy }, M.remove);
    button.dataset.key = `remove ${i}`;
    button.setAttribute('aria-label', fill(M.removeName, { name: file.name }));
    button.addEventListener('click', () => remove(file));
    return button;
  }

  function showList() {
    listEl.hidden = !queue.length;
    fillList(listEl, queue.map((file, i) => row(file, i, true)));
    // The same list before the button that sends them, once there are several.
    const several = queue.length > 1;
    sendList.hidden = !several;
    if (several) fillList(sendList, queue.map((file, i) => row(file, i, false)));
    const ready = queue.filter(isReady).length;
    const left = queue.filter((f) => !isSent(f)).length;
    sendCount.hidden = !several || !left || busy;
    // Said and done, or being sent: nothing left to confirm.
    beforeSend.hidden = busy || sent;
    say(sendCount, fill(ready !== left ? M.readySome : left === 1 ? M.readyLast : M.readyAll, { n: ready, all: left }));
    if (M.canSend) say(submitButton, !several ? M.send : ready === 1 ? M.sendOne : ready ? fill(M.sendMany, { n: ready }) : M.sendNone);
    skipButton.hidden = !base || busy || sent || nextToFinish(queue, current, isSent, draftOf) < 0;
  }

  async function openAt(index) {
    if (busy || index < 0 || index >= queue.length || sentFiles.has(queue[index])) return;
    // Already open; one that could not be opened is tried again.
    if (index === current && openFile === queue[index]) return;
    current = index;
    reset();
    showQueue();
    await openPhoto(queue[current]);
  }

  function remove(file) {
    const index = queue.indexOf(file);
    if (index < 0 || busy) return;
    dropThumb(file);
    const next = removePhoto(queue, current, index);
    queue = next.queue;
    current = next.current;
    syncInput();
    say(dropNote, fill(M.removed, { name: file.name }));
    if (next.reopen) {
      current--;
      openNext(true);
    } else {
      showQueue();
    }
    const buttons = listEl.querySelectorAll('button');
    (buttons[Math.min(index, buttons.length - 1)] ?? photo).focus();
  }

  nextButton.addEventListener('click', () => openNext());
  // On to the next one with something missing; what was done to this one stays.
  skipButton.addEventListener('click', () => openAt(nextToFinish(queue, current, isSent, draftOf)));

  async function openNext(withCurrent = false) {
    const nextIdx = nextUnsentIndex(withCurrent);
    if (nextIdx < 0) {
      current = queue.length;
      reset();
      showQueue();
      if (queue.length > 1) photo.focus();
      return;
    }
    current = nextIdx;
    reset();
    showQueue();
    await openPhoto(queue[current]);
  }

  // A canvas or bitmap of the photo, upright, and its metadata. HEIC goes to
  // the browser first (Safari decodes it) and to libheif when that fails.
  async function open(file, mine) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isHeic(bytes)) {
      const m = readHeicExif(bytes);
      try {
        return { image: await decode(file), meta: m };
      } catch {
        if (mine === openRun) sayPhoto(M.heic);
        try {
          const { decodeHeic } = await import('./heic.js');
          return { image: await decodeHeic(bytes), meta: m };
        } catch (cause) {
          // Not the wrong format: say that the conversion is what failed.
          throw Object.assign(new Error('heic', { cause }), { heic: true });
        }
      }
    }
    return { image: await decode(file), meta: readExif(bytes) };
  }

  function fail(text) {
    failed = true;
    photoProgress.hidden = true;
    sayPhotoError(text);
  }

  // `toSend`: only what sending it needs. Answers whether it is open.
  async function openPhoto(file, toSend = false) {
    const mine = openRun;
    if (file.size > MAX_BYTES) return fail(M.tooBig);
    photoProgress.removeAttribute('value');
    photoProgress.hidden = false;
    sayPhoto(M.reading);
    let opened;
    try {
      opened = await open(file, mine);
    } catch (err) {
      if (mine === openRun) fail(err?.heic ? M.heicFailed : M.notJpeg);
      return;
    }
    const { image } = opened;
    if (mine !== openRun) return image.close?.();
    meta = opened.meta;
    sourceSide = Math.max(image.width, image.height);
    say(photoSmall, sourceSide < SMALL_SIDE ? fill(M.smallPhoto, { w: image.width, h: image.height }) : '');
    base = drawn(image, SIZES[0]);
    setThumbFromCanvas(file, base);
    const kept = draftOf(file);
    photoProgress.hidden = true;
    sayPhoto('');
    for (const s of sections) s.hidden = false;
    editor.open(base, kept?.zones);
    if (kept) restore(kept);
    // From here on, what changes is kept for this photo.
    openFile = file;
    showPlaceFor();
    updateStrip();
    if (toSend) return true;
    // The place chosen before the photo is the photo's. Any other photo starts
    // with none, unless its GPS says it was taken next to the last one's.
    if (kept) {
      if (!place) findNear();
    } else if (place) {
      showFar();
      applyTarget();
    } else if (!choosing) {
      const away = lastPlace && photoAt() ? metresBetween(photoAt(), lastPlace) : null;
      const previous = previousStation(Boolean(lastPlace), away, RADIUS);
      if (previous === 'keep') {
        kindInput(modeOf(lastPlace)).checked = true;
        showMode();
        setPlace(lastPlace, { note: M.previous, focus: false });
      } else {
        if (previous === 'offer') offerPrevious();
        applyTarget();
        findNear();
      }
    }
    // Without a place, the search says it (findNear). With one, it matters all
    // the same: nothing in the photo confirms the place.
    if (meta?.gpsWiped && (place || choosing)) say(photoSmall, [photoSmall.textContent, M.gpsWipedPlaced].filter(Boolean).join(' '));
    if (kept?.error) saySendError(kept.error);
    // Saving data: no 17 MB download unless the person asks for it.
    if (!detected && navigator.connection?.saveData) detected = true;
    keepDraft();
    // The steps appear at once: take the reader to the place or, once there is
    // one, to what the photo shows; back at a photo, to what it still needs.
    focusStep(kept ? missing(draftOf(file)) : place || choosing ? 'category' : 'place');
    if (!detected) detect();
    return true;
  }

  const STEP = { place: 'h-place', category: 'h-category', socket: 'h-category', faces: 'h-blur', privacy: 'h-blur' };
  const focusStep = (need) => $(STEP[need] ?? 'h-send').focus();

  // A photo opened before, as it was left.
  function restore(kept) {
    detected = kept.faces;
    kindInput(kept.place ? modeOf(kept.place) : kept.mode).checked = true;
    showMode();
    if (kept.place) setPlace(kept.place, { note: kept.note, focus: false });
    // As when it was first opened: only without GPS (previousStation).
    else if (lastPlace && !photoAt()) offerPrevious();
    restoreChoice(kept);
    partsBox.querySelector(`input[value="${kept.part}"]`).checked = true;
    okPrivacy.checked = kept.noPeople;
    applyTarget();
  }

  // «No people» holds for what was on screen when ticked: anything that
  // uncovers part of the photo asks for it again.
  function unconfirm() {
    okPrivacy.checked = false;
    keepDraft();
  }
  okPrivacy.addEventListener('change', keepDraft);

  function reset() {
    keepDraft();
    openRun++;
    sent = false;
    failed = false;
    photoProgress.hidden = true;
    detectProgress.hidden = true;
    sendProgress.hidden = true;
    photoStrip.hidden = true;
    say(photoSmall, '');
    detectButton.disabled = false;
    submitButton.hidden = false;
    sayPhoto('');
    base = null;
    largeSent = null;
    meta = null;
    if (openFile) leavePlace();
    // «No people» is said about one photo: never carried to the next.
    okPrivacy.checked = false;
    detected = false;
    editor.close();
    detectRun++;
    say(detectStatus, '');
    nextButton.hidden = true;
    skipButton.hidden = true;
    anotherEl.hidden = true;
    $('sent-links').hidden = true;
    for (const s of sections) s.hidden = true;
    saySend('');
    clearResult();
  }

  // The next photo starts with no place and nothing said about what it shows.
  function leavePlace() {
    openFile = null;
    lastPlace = place ?? moving?.place ?? lastPlace;
    switched = null;
    moving = null;
    lastFind = null;
    noCategory();
    partsBox.querySelector('input').checked = true;
    say(stationIntro, '');
    previousBox.hidden = true;
    addStationBox.hidden = true;
    addStationLink.href = addStationLink.dataset.base;
    closeNewStationPanel();
    clearPlace();
  }

  // ---- 1. Place ----

  const metres = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const km = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const showDistance = (m) => (m < 1000 ? `${metres.format(m)} m` : `${km.format(m / 1000)} km`);
  const photoAt = () => (meta?.lat != null ? { lat: meta.lat, lon: meta.lon } : null);
  const pageOf = (kind, id) => (kind === 'location' ? locationPageHref : stationPageHref)(location.pathname, id);

  async function api(path) {
    const r = await fetch(path, { headers: { accept: 'application/json' } });
    if (!r.ok && r.status !== 404) throw new Error(String(r.status));
    return r.ok ? r.json() : null;
  }

  /** Locations by id, the answers and the requests under way: the context of
   * a station and the switch to «Local» ask for the same one. A failed request
   * is dropped, so the next call tries again. */
  const locations = new Map();
  function locationBody(id) {
    let asked = locations.get(id);
    if (!asked) {
      asked = api(`/api/v1/locations/${encodeURIComponent(id)}`);
      locations.set(id, asked);
      asked.catch(() => locations.delete(id));
    }
    return asked;
  }

  const kindInput = (kind) => placeKinds.querySelector(`input[value="${kind}"]`);
  const mode = () => (kindInput('location').checked ? 'location' : 'station');

  // The search, the results and step 3 follow «Posto» or «Local».
  function showMode() {
    const words = M.find[mode()];
    say(searchLabel, words.search);
    say(searchHint, words.hint);
    // A location is never added by hand: they come from OpenStreetMap.
    if (mode() === 'location') {
      addStationBox.hidden = true;
      closeNewStationPanel();
    }
    if (map && !mapBox.hidden) mapPlaces(window.L);
  }

  placeKinds.addEventListener('change', async () => {
    showMode();
    const from = place;
    const before = switched;
    switched = null;
    // The person's choice wins over a place still on its way.
    lookup++;
    choosing = false;
    moving = null;
    say(stationIntro, '');
    // Back to what it was before the switch, with nothing lost.
    if (before && modeOf(before.place) === mode()) {
      setPlace(before.place, { focus: false });
      restoreChoice(before);
      return;
    }
    if (!from) {
      applyTarget();
      if (lastFind) await list(lastFind);
      return;
    }
    const kept = { place: from, category, socket: chosenSocket(), mode: modeOf(from), note: placeNote.textContent };
    if (mode() === 'station') {
      clearPlace();
      switched = kept;
      showResults(from.body.stations.map((s) => ({ ...s, operator: { name: s.operator } })), M.ofLocation);
      return;
    }
    const at = from.body?.location?.id;
    if (!at) {
      clearPlace();
      switched = kept;
      await list({ at: from, intro: from.id ? fill(M.noLocation, { id: from.id }) : M.newNoLocation });
      return;
    }
    // Nothing chosen while it loads, so a search started meanwhile finds the
    // page in one mode only. The photo keeps the station until then.
    clearPlace();
    switched = kept;
    const asked = chooseLocation(at, { focus: false, near: from.id });
    moving = kept;
    keepDraft();
    const answer = await asked;
    if (answer === 'superseded') return;
    moving = null;
    if (answer === 'ok') {
      switched = kept;
      return;
    }
    // It is still the station: the choice above says so too.
    kindInput('station').checked = true;
    showMode();
    setPlace(from, { note: kept.note, focus: false });
    restoreChoice(kept);
    say(stationIntro, answer === 'failed' ? M.failed : M.errors.bad_target);
  });

  // Looking for another place instead: the station is not the photo's any more.
  // Going back to «Posto» still brings it (switched).
  function stopMoving() {
    if (!moving) return;
    moving = null;
    keepDraft();
  }

  const modeOf = (p) => (p.kind === 'location' ? 'location' : 'station');
  const chosenSocket = () => targetList.querySelector('input:checked')?.value ?? null;

  function restoreChoice({ category: wanted, socket }) {
    if (wanted && wanted !== 'local') {
      category = wanted;
      categoryList.querySelector(`input[value="${wanted}"]`).checked = true;
    }
    if (socket) {
      const input = targetList.querySelector(`input[value="${CSS.escape(socket)}"]`);
      if (input) input.checked = true;
    }
    applyTarget();
  }

  // ---- Finding it ----

  /** The last list asked for, to ask again when «Posto» changes to «Local». */
  let lastFind = null;

  // Places near a point or that match a text, of the kind chosen above. None
  // comes chosen: the nearest one is often not the one in the photo.
  async function list(find) {
    lastFind = find;
    stopMoving();
    const kind = mode();
    const words = M.find[kind];
    const base = kind === 'location' ? '/api/v1/locations' : '/api/v1/stations';
    const mine = ++lookup;
    choosing = false;
    say(stationIntro, find.intro ?? M.searching);
    let body;
    try {
      // About 100 m: enough to list what is there, and all the URL gives away.
      body = await api(find.q ? `${base}?q=${encodeURIComponent(find.q)}&limit=10` : `${base}?${rounded(find.at)}&radius=${RADIUS}&limit=10`);
    } catch {
      if (mine === lookup) say(stationIntro, M.failed);
      return;
    }
    if (mine !== lookup) return;
    if (kind === 'station') {
      addStationLink.href = find.q ? `${addStationLink.dataset.base}?nome=${encodeURIComponent(find.q)}` : addStationLink.dataset.base;
      addStationBox.hidden = false;
    }
    // From the exact position, which stays on the device.
    const rows = byDistance(body?.results ?? [], find.at ?? photoAt() ?? deviceAt);
    const intro = find.intro ? find.intro
      : find.q ? (rows.length ? words.found : words.none)
        : !rows.length ? words.noneNear : find.device ? words.fromDevice : words.fromPhoto;
    showResults(rows, intro);
  }

  function showResults(rows, intro) {
    say(stationIntro, intro);
    placeList.replaceChildren(...rows.map((r) => {
      const isLocation = Boolean(r.level);
      const button = el('button', { type: 'button', className: 'choice place-result' }, [
        el('span', { className: 'choice-text' }, isLocation ? [
          el('strong', { lang: 'pt-PT' }, r.name ?? r.address ?? r.id),
          el('span', { className: 'meta' }, M.kind[r.level]),
          el('span', { className: 'meta', lang: 'pt-PT' }, [r.hub?.name, r.name ? r.address : null, r.municipality].filter(Boolean).join(' · ')),
        ] : [
          el('strong', {}, r.id),
          el('span', { className: 'meta', lang: 'pt-PT' }, [r.name, r.operator?.name, r.municipality].filter(Boolean).join(' · ')),
          ...(r.lifecycle === 'construction' ? [el('span', { className: 'meta' }, M.building)] : []),
          ...(r.lifecycle === 'unconfirmed' ? [el('span', { className: 'meta' }, M.unconfirmed)] : []),
        ]),
        ...(r.d == null ? [] : [el('span', { className: 'dist' }, showDistance(r.d))]),
      ]);
      button.addEventListener('click', () => (isLocation ? chooseLocation(r.id, { near: r.nearest?.id }) : chooseStation(r.id)));
      return el('li', {}, [button]);
    }));
    placeList.hidden = !rows.length;
  }

  // The photo open has no place yet: what its GPS says, else why it says nothing.
  async function findNear() {
    const at = photoAt();
    if (at) return list({ at });
    say(stationIntro, meta?.gpsWiped ? M.gpsWiped : M.noGps);
  }

  nearActions.hidden = !navigator.geolocation;
  nearMeButton.addEventListener('click', () => {
    // Newer than a search still under way.
    const mine = ++lookup;
    choosing = false;
    stopMoving();
    nearMeButton.disabled = true;
    say(stationIntro, M.locating);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        nearMeButton.disabled = false;
        deviceAt = { lat: p.coords.latitude, lon: p.coords.longitude };
        if (mine === lookup) list({ at: deviceAt, device: true });
      },
      () => {
        nearMeButton.disabled = false;
        if (mine === lookup) say(stationIntro, M.locateFailed);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });

  function search() {
    const q = searchInput.value.trim();
    if (q.length < 2) return say(stationIntro, M.tooShort);
    list({ q });
  }
  searchButton.addEventListener('click', search);
  searchInput.addEventListener('keydown', (e) => {
    // Enter searches instead of submitting the form; not while an IME is composing.
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      search();
    }
  });

  // A photo with no place, after another that had one: nothing is chosen, so a
  // place nobody looked at never goes out. The last one is a tap away.
  function offerPrevious() {
    // The code too: several stations can share a name.
    say(previousName, [lastPlace.id, lastPlace.name].filter(Boolean).join(' · '));
    previousBox.hidden = false;
  }
  previousButton.addEventListener('click', () => {
    kindInput(modeOf(lastPlace)).checked = true;
    showMode();
    setPlace(lastPlace, { note: M.previousPicked });
  });

  // ---- Choosing it ----

  // Both answer 'ok', 'missing' (no such place, or one no photo can go to),
  // 'failed' (no answer: worth trying again) or 'superseded'.
  async function choose(load, make, { note = '', focus = true } = {}) {
    const mine = ++lookup;
    choosing = true;
    stopMoving();
    say(stationIntro, M.searching);
    let made;
    try {
      made = make(await load());
    } catch {
      if (mine !== lookup) return 'superseded';
      choosing = false;
      say(stationIntro, M.failed);
      return 'failed';
    }
    // A newer lookup took over: nothing left to do here.
    if (mine !== lookup) return 'superseded';
    choosing = false;
    if (!made) {
      say(stationIntro, M.errors.bad_target);
      return 'missing';
    }
    kindInput(modeOf(made)).checked = true;
    showMode();
    setPlace(made, { note: typeof note === 'function' ? note(made) : note, focus });
    return 'ok';
  }

  // A merged station under construction redirects to its NAP station: the
  // photo goes to the id the API answered with, not the one asked for.
  const chooseStation = (id, options) => choose(
    () => api(`/api/v1/stations/${encodeURIComponent(id)}`),
    (s) => s && { kind: 'station', id: s.id, name: s.name, lat: s.lat, lon: s.lon, body: s },
    options,
  );

  // `near`: its station to send the photo with, when the search or the station
  // chosen before says which one is next to the person.
  const chooseLocation = (id, { near, ...options } = {}) => choose(
    () => locationBody(id),
    (body) => {
      const found = locationPreset(body);
      if (!found) return null;
      const carrier = found.stations.has(near) ? near : found.carrier;
      return { kind: 'location', id: found.id, name: found.name, lat: body.lat, lon: body.lon, body, stations: found.stations, carrier };
    },
    options,
  );

  function setPlace(next, { note = '', focus = true } = {}) {
    lookup++;
    choosing = false;
    switched = null;
    moving = null;
    place = next;
    say(stationIntro, '');
    previousBox.hidden = true;
    closeNewStationPanel();
    updateDraftBanner();
    if (next.kind === 'location') category = 'local';
    else if (category === 'local') noCategory();
    showSockets();
    showPlace(note);
    applyTarget();
    openFinder(false);
    if (focus) placeName.focus();
  }

  function clearPlace() {
    lookup++;
    choosing = false;
    place = null;
    placeCard.hidden = true;
    if (category === 'local') noCategory();
    showSockets();
    placeList.replaceChildren();
    placeList.hidden = true;
    updateDraftBanner();
    openFinder(true);
    applyTarget();
  }

  // Nothing said, and no card that looks chosen.
  function noCategory() {
    category = null;
    for (const i of categoryList.querySelectorAll('input')) i.checked = false;
  }

  function openFinder(open) {
    finder.hidden = !open;
    changeButton.setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (map && !mapBox.hidden) map.invalidateSize();
  }
  // The place stays until another is chosen: looking around loses nothing.
  changeButton.addEventListener('click', () => {
    const open = finder.hidden;
    openFinder(open);
    if (open) (placeList.querySelector('button') ?? (nearActions.hidden ? searchInput : nearMeButton)).focus();
  });

  // Numbered as on the station page (every socket counts), with the plug, the
  // power and the EVSE code of its sticker to tell them apart.
  const socketsOf = (body) => (body?.points ?? []).map((p, i) => ({ ...p, n: i + 1 })).filter((p) => p.compact);
  const socketText = (p) => [M.connectors[p.connector] ?? p.connector, p.kw ? `${km.format(p.kw)} kW` : null].filter(Boolean).join(' · ');
  const photoChip = (has) => el('span', { className: `chip${has ? ' ok' : ' warn'}` }, has ? M.hasPhoto : M.needsPhoto);

  function showSockets() {
    const sockets = place?.kind === 'station' ? socketsOf(place.body) : [];
    noSockets = Boolean(place) && place.kind !== 'location' && sockets.length === 0;
    targetList.replaceChildren(...sockets.map((p) => choice('target', p.compact, [
      el('span', {}, fill(M.socket, { n: p.n })),
      el('span', { className: 'meta' }, socketText(p)),
      el('span', { className: 'meta mono' }, p.evse),
    ], photoChip(p.photo))));
  }

  // ---- What is there already (issue #277) ----

  const newTab = (href, text, props = {}) => el('a', { href, target: '_blank', rel: 'noopener', ...props }, text);

  function showPlace(note) {
    const { kind, body } = place;
    say(placeKind, M.kind[kind === 'location' ? body.level : kind]);
    say(placeTitle, kind === 'station' ? place.id : place.name ?? body?.address ?? place.id);
    say(placeMeta, (kind === 'new' ? [place.ref, `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`]
      : kind === 'station' ? [body.name, body.operator?.name, body.municipality]
        : [body.floor ? fill(M.floor, { f: body.floor }) : null, body.municipality, place.id]).filter(Boolean).join(' · '));
    placeMeta.hidden = !placeMeta.textContent;
    say(placeNote, note);
    placeNote.hidden = !note;
    placeCard.hidden = false;
    showTree();
    showPhotos();
    showFar();
  }

  // The photo open was taken somewhere else, says its GPS: the page never
  // changes what the person chose, only tells them.
  function showFar() {
    const at = photoAt();
    const limit = place?.kind === 'location' ? RADIUS : M.farM;
    const d = place && at ? metresBetween(at, place) : 0;
    if (d <= limit) return placeFar.replaceChildren();
    const button = el('button', { type: 'button', className: 'button secondary' }, M.nearPhoto);
    button.addEventListener('click', () => {
      openFinder(true);
      list({ at });
      searchInput.scrollIntoView({ block: 'center' });
      searchInput.focus({ preventScroll: true });
    });
    placeFar.replaceChildren(el('p', {}, fill(M.far, { d: showDistance(d) })), button);
  }

  // The location, its stations and, for the station chosen, its sockets.
  let treeRun = 0;
  async function showTree() {
    const run = ++treeRun;
    const mine = place;
    const { kind, body } = mine;
    placeTree.replaceChildren();
    if (kind === 'new') return;
    if (kind === 'location') return placeTree.replaceChildren(...locationTree(body, mine));
    const sockets = socketsOf(body);
    const own = el('ul', { className: 'plain-list' }, sockets.map((p) => el('li', {}, [
      `${fill(M.socket, { n: p.n })} · ${socketText(p)} `, photoChip(p.photo),
    ])));
    const at = body.location;
    placeTree.replaceChildren(
      el('p', {}, at ? [`${M.partOf} `, newTab(pageOf('location', at.id), at.name ?? at.id, { lang: 'pt-PT' })] : M.alone),
      ...(sockets.length ? [own] : []),
    );
    if (!at) return;
    // Its neighbours come with the location: without them the rest still stands.
    const all = await locationBody(at.id).catch(() => null);
    if (run !== treeRun || place !== mine || !all) return;
    const others = (all.stations ?? []).filter((s) => s.id !== mine.id);
    if (others.length) placeTree.append(stationList(others, others.length === 1 ? M.otherStation : fill(M.otherStations, { n: others.length })));
  }

  const stationList = (stations, title) => el('details', {}, [
    el('summary', {}, title),
    el('ul', { className: 'plain-list' }, stations.map((s) => el('li', {}, [
      newTab(pageOf('station', s.id), s.id), ` ${s.operator ?? M.noOperator} `, photoChip(s.hasPhoto),
    ]))),
  ]);

  function locationTree(body, mine) {
    const other = (id, text, label) => {
      const b = el('button', { type: 'button', className: 'linkbtn' }, text);
      b.setAttribute('aria-label', `${text}: ${label}`);
      b.addEventListener('click', () => chooseLocation(id, { near: mine.carrier }));
      return b;
    };
    const nameOf = (a) => [a.name ?? a.id, a.floor ? fill(M.floor, { f: a.floor }) : null].filter(Boolean).join(', ');
    const areas = body.stationAreas ?? [];
    const operators = operatorCounts(body.stations).map((o) => `${o.name ?? M.noOperator} (${o.n})`).join(', ');
    return [
      ...(body.hub ? [el('p', {}, [`${M.partOf} `, newTab(pageOf('location', body.hub.id), nameOf(body.hub), { lang: 'pt-PT' }), ' ', other(body.hub.id, M.useHub, nameOf(body.hub))])] : []),
      el('p', {}, operators),
      stationList(body.stations, fill(M.allStations, { n: body.stations.length })),
      ...(areas.length ? [el('p', { className: 'place-areas' }, M.areas), el('ul', { className: 'plain-list' }, areas.map((a) => el('li', {}, [
        el('span', { lang: 'pt-PT' }, nameOf(a)), ' ', photoChip(a.photo), ' ', other(a.id, M.useArea, nameOf(a)),
      ])))] : []),
    ];
  }

  // The photos already there, small, and the page that shows them all.
  const SHOWN_PHOTOS = 5;
  function showPhotos() {
    const { kind, id, body } = place;
    if (kind === 'new') return placePhotos.replaceChildren();
    const shots = publishedPhotos(body);
    const count = !shots.length ? M.photosNone : shots.length === 1 ? M.photosCountOne : fill(M.photosCount, { n: shots.length });
    placePhotos.replaceChildren(
      el('p', {}, [`${count} `, newTab(pageOf(kind, id), kind === 'location' ? M.openLocation : M.openStation)]),
      ...(shots.length ? [el('ul', { className: 'place-shots' }, shots.slice(0, SHOWN_PHOTOS).map((s) => el('li', {}, [
        el('img', { src: s.thumb, alt: s.main ? M.photoMain : M.photoOther, width: 72, height: 72, loading: 'lazy' }),
      ])))] : []),
    );
  }

  // Whether the place chosen is for the photo open or for the next one.
  function showPlaceFor() {
    const file = base && queue.length > 1 ? queue[current] : null;
    placeFor.hidden = !file;
    say(placeFor, file ? fill(M.placeFor, { n: current + 1, all: queue.length, name: file.name }) : '');
  }

  // ---- The link that brings it back ----

  // The language switch and a reload keep the place, as the links that bring
  // one do. A station still to be created stays only as the link wrote it.
  function syncLink() {
    if (place?.kind === 'new' && place.linked) return;
    const query = placeQuery(place, category === 'tomada' ? chosenSocket() : null);
    history.replaceState(null, '', query ? `${location.pathname}?${query}` : location.pathname);
    for (const a of document.querySelectorAll('header a[hreflang]')) {
      const path = a.getAttribute('hreflang') === 'pt-PT' ? '/enviar' : '/en/upload';
      a.setAttribute('href', query ? `${path}?${query}` : path);
    }
  }

  // The link's place is chosen as the page opens, before any photo. `?local=`
  // wins over `?posto=`, which stands in when the location is gone.
  async function openLink() {
    if (M.newStation) return setPlace({ kind: 'new', linked: true, ...M.newStation }, { note: M.newStationIntro, focus: false });
    let answer = null;
    if (M.location) {
      const note = (p) => (p.id === M.location ? M.preset : `${M.preset} ${fill(M.redrawn, { id: M.location })}`);
      answer = await chooseLocation(M.location, { note, focus: false });
    }
    if ((!answer || answer === 'missing') && M.station) {
      answer = await chooseStation(M.station, { note: M.preset, focus: false });
      if (answer === 'ok' && M.presetSocket && socketsOf(place.body).some((p) => p.compact === M.presetSocket)) {
        restoreChoice({ category: 'tomada', socket: M.presetSocket });
      }
    }
    if (!answer || answer === 'ok' || answer === 'superseded') return;
    kindInput('station').checked = answer === 'missing' || !M.location;
    kindInput('location').checked = !kindInput('station').checked;
    showMode();
    // A photo opened meanwhile was waiting for this answer: it has its own say.
    if (base && answer === 'missing') findNear();
    else say(stationIntro, answer === 'failed' ? M.linkFailed : M.linkUnknown);
  }

  // ---- A station that is on no list ----

  const inPortugal = (lat, lon) => lat >= 28 && lat <= 44.5 && lon >= -34 && lon <= -3.5;

  function updateDraftBanner() {
    const draft = place?.kind === 'new' ? place : null;
    draftBanner.hidden = !draft;
    if (!draft) return;
    say(draftBannerName, draft.name);
    const q = new URLSearchParams({ nome: draft.name, lat: String(draft.lat), lon: String(draft.lon) });
    if (draft.ref) q.set('ref', draft.ref);
    draftEditLink.href = `${addStationLink.dataset.base}?${q}`;
  }

  // ---- 3. What it shows ----

  // No default category: the person says what the photo shows.
  categoryList.addEventListener('change', (e) => {
    category = e.target.value;
    applyTarget();
  });
  targetList.addEventListener('change', applyTarget);
  partsBox.addEventListener('change', applyTarget);
  const partValue = () => partsBox.querySelector('input:checked')?.value ?? 'overview';

  // The fields the server takes, from the place, the category and, for a
  // socket, the one checked.
  function applyTarget() {
    const local = mode() === 'location';
    // Required radios block the submit when hidden ("not focusable"). A
    // disabled fieldset takes them out of validation.
    categoriesBox.hidden = categoriesBox.disabled = local;
    partsBox.hidden = partsBox.disabled = !local;
    const ready = Boolean(place && category);
    const socket = chosenSocket();
    kind = category === 'chapa' ? 'plate' : 'photo';
    target = !ready ? null : category === 'tomada' ? socket : place.id ?? '__new__';
    targetsBox.hidden = !(ready && category === 'tomada' && targetList.children.length);
    targetsBox.disabled = targetsBox.hidden;
    say(targetNote, ready && category === 'tomada' && noSockets ? M.noEvse : '');
    targetSummary.hidden = !ready;
    syncLink();
    keepDraft();
    if (!ready) return;
    say(targetEffect, M.effects[category]);
    // A rating plate goes on the station, in its own gallery: no static link.
    // A location photo: only the overview gets the location's link.
    if (category === 'local') say(targetLink, partValue() === 'overview' ? `${M.host}/${place.id}.jpg` : M.partNoLink);
    else if (category === 'chapa') say(targetLink, M.plateNoLink);
    else if (place.kind === 'new') say(targetLink, M.newStationNoLink);
    else say(targetLink, target ? `${M.host}/${target}.jpg` : '');
  }

  function el(tag, props, children) {
    const n = Object.assign(document.createElement(tag), props);
    if (typeof children === 'string') n.textContent = children;
    else if (children) n.append(...children);
    return n;
  }

  // One radio with its label. Text goes in through textContent: names and
  // addresses come from the NAP.
  function choice(name, value, content, aside = null) {
    const input = el('input', { type: 'radio', name, value, required: true });
    const text = el('span', { className: 'choice-text' }, content);
    const label = el('label', { className: 'choice' }, [input, text]);
    if (aside) label.append(typeof aside === 'string' ? el('span', { className: 'dist' }, aside) : aside);
    return label;
  }

  // ---- 3. Prepare ----

  function clearResult() {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
    result.replaceChildren();
    result.hidden = true;
  }

  const NEEDS = {
    place: () => { openFinder(true); return [M.chooseStation, $('h-place')]; },
    category: () => [M.chooseTarget, categoryList.querySelector('input')],
    socket: () => (noSockets ? [M.noEvse, categoryList.querySelector('input')] : [M.chooseSocket, targetList.querySelector('input')]),
    faces: () => [M.waitFaces, $('h-blur')],
    privacy: () => [M.confirmPrivacy, okPrivacy],
  };

  // Every photo that is ready goes with one press, one after the other; the
  // ones with something missing stay for later. While sending is off, only the
  // photo open is prepared.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !base) return;
    // One photo, one upload: a second click would send a re-encoded copy.
    if (sent) return saySend(M.sent);
    // A place still on its way would show one destination and send to another.
    if (choosing) return saySendError(M.waitPlace);
    keepDraft();
    const files = M.canSend ? queue.filter(isReady) : isReady(openFile) ? [openFile] : [];
    const problem = !files.length ? NEEDS[missing(draftOf(openFile))]() : okLicense.checked ? null : [M.confirmLicense, okLicense];
    if (problem) {
      saySendError(problem[0]);
      problem[1].focus();
      return;
    }
    if (!M.canSend) return prepareOpen();
    await sendAll(files);
  });

  function setBusy(on, several = false) {
    busy = on;
    submitButton.disabled = on;
    // What is being sent must not change under it.
    for (const id of ['new-station-banner', 'step-place', 'step-photo', 'photo-steps', 'step-blur']) $(id).inert = on;
    form.classList.toggle('sending', on && several);
    sendProgress.hidden = !on;
    showQueue();
  }

  // The files of the photo open, from what its preview shows. The large one is
  // kept with its token: trying again after an error does not send it twice.
  async function prepare(file) {
    const { shot, hidden } = editor.shot();
    const out = await encodeSizes(shot, (i) => { sendProgress.value = 25 + (i + 1) * 15; });
    const areas = JSON.stringify(hidden);
    if (largeSent?.file !== file || largeSent.areas !== areas) {
      const large = sourceSide <= SIZES[0] ? null
        : await makeLarge(async () => (await open(file, -1)).image, { base, shot, hidden });
      largeSent = { file, areas, large, token: null };
    }
    return { out, kept: largeSent };
  }

  async function prepareOpen() {
    setBusy(true);
    clearResult();
    sendProgress.value = 10;
    saySend(M.preparing);
    try {
      const { out, kept } = await prepare(openFile);
      showResult(out, kept.large, target ?? 'novo-posto');
      saySend(M.ready);
    } catch (err) {
      saySendError(err.message === 'metadata' ? M.notClean : M.failed);
    } finally {
      setBusy(false);
    }
  }

  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

  // Turnstile puts its token in a hidden input inside the form. Tokens are
  // single use, so the widget is reset after every attempt, and the next photo
  // waits for a new one. '' when none comes.
  async function turnstileToken() {
    for (let waited = 0; waited < TOKEN_MS; waited += 250) {
      const token = form.querySelector('[name="cf-turnstile-response"]')?.value;
      if (token) return token;
      await pause(250);
    }
    return '';
  }

  // Sends the photo open. `at` says which one it is, when there are several.
  // Answers with what the server said, or with an `error` code.
  async function sendOpen(file, at) {
    const draft = draftOf(file);
    const to = draft.place;
    const asked = askedFor(draft, okLicense.checked);
    const nextMinute = async () => {
      saySend(at + M.waiting);
      await pause(WAIT_S * 1000);
      saySend(at + M.sending);
    };
    sendProgress.value = 10;
    saySend(at + M.preparing);
    if (to.kind === 'location' && photoAt()) {
      // The location's station nearest to the photo, by its exact GPS: the
      // server compares the two. Without an answer, the one it already has.
      const near = await api(`/api/v1/stations?${rounded(photoAt())}&radius=${RADIUS}&limit=50`).catch(() => null);
      asked.station = asked.target = carrierFor(to, byDistance(near?.results ?? [], photoAt()));
    }
    const { out, kept } = await prepare(file);
    sendProgress.removeAttribute('value');
    saySend(at + M.sending);
    // Before the large file: no use sending it without this.
    if (!await turnstileToken()) return { error: 'turnstile' };
    for (let tries = 0; kept.large && !kept.token; tries++) {
      let refused = 0;
      kept.token = await sendLarge(kept.large, (status) => { refused = status; });
      // Any other failure: the photo goes without it.
      if (refused !== 429) break;
      if (tries === WAITS) return { error: 'too_fast' };
      await nextMinute();
    }
    const body = new FormData();
    out.forEach((o, i) => body.append(['full', 'main', 'thumb'][i], o.blob, `${o.px}.jpg`));
    // In the body, never the URL: the Worker logs keep URLs.
    body.append('meta', JSON.stringify({
      ...asked,
      taken_at: meta?.takenAt ?? null,
      exif_lat: meta?.lat ?? null,
      exif_lon: meta?.lon ?? null,
      large: kept.token,
    }));
    for (let tries = 0; ; tries++) {
      // Read again each time: it lasts 5 minutes, and the large file or the
      // wait may have taken some of them.
      const token = await turnstileToken();
      if (!token) return { error: 'turnstile' };
      body.set('turnstile', token);
      let r;
      try {
        r = await fetch('/api/v1/photos', { method: 'POST', body });
      } catch {
        return { error: 'upload_failed' };
      } finally {
        window.turnstile?.reset();
      }
      const answer = await r.json().catch(() => ({}));
      if (r.ok) return { answer, asked, to, out, large: kept.token ? kept.large : null };
      if (answer.error === 'too_fast' && tries < WAITS) {
        await nextMinute();
        continue;
      }
      // The server no longer has the large file: the next try sends it again.
      if (answer.error === 'bad_large') {
        kept.token = null;
        return { error: 'upload_failed' };
      }
      return { error: errorCode(r.status, answer.error) };
    }
  }

  // The photo open is on the server.
  async function markSent(file, { answer, asked, to }) {
    sent = true;
    largeSent = null;
    // Too late to swap it.
    say(photoSmall, '');
    sentFiles.add(file);
    const station = answer.station ?? asked.station;
    if (answer.station && to.kind === 'new') {
      // It exists now. The other photos of it hold this same object: they go
      // to that station, and none makes a second one.
      const { lat, lon, name } = to;
      const made = await api(`/api/v1/stations/${encodeURIComponent(station)}`).catch(() => null);
      delete to.ref;
      delete to.linked;
      Object.assign(to, { kind: 'station', id: station, name, lat, lon, body: made ?? { id: station, name, points: [] } });
      updateDraftBanner();
      showPlace('');
      syncLink();
    }
    // Another photo of what was just sent, not the home page (issue #185).
    // It says so: the place comes chosen, even for a photo without GPS.
    say(anotherLink, asked.location ? M.anotherLocal : M.another);
    anotherLink.href = anotherHref(location.pathname, { location: null, ...asked, station, target: asked.target ?? station });
    // And its page, to see how the photo landed (issue #190).
    const page = asked.location ? pageOf('location', asked.location) : pageOf('station', station);
    say(stationPageLink, asked.location ? M.locationPage : M.stationPage);
    stationPageLink.href = page ?? '#';
    stationPageLink.hidden = !page;
    $('sent-links').hidden = false;
  }

  async function sendAll(files) {
    const several = files.length > 1;
    const count = { sent: 0, published: 0 };
    let last = null;
    let failedFile = null;
    let awake = null;
    setBusy(true, several);
    clearResult();
    if (several) {
      $('step-send').scrollIntoView({ block: 'start' });
      // A long list outlives the screen's own timeout. Not every browser can.
      awake = await navigator.wakeLock?.request('screen').catch(() => null);
    }
    try {
      for (const [i, file] of files.entries()) {
        const at = several ? `${fill(M.sendingOf, { n: i + 1, all: files.length, name: file.name })} ` : '';
        let result;
        try {
          if (file !== openFile || sent) {
            current = queue.indexOf(file);
            reset();
            sendProgress.hidden = false;
            showQueue();
            if (!await openPhoto(file, true)) throw new Error('unreadable');
          }
          result = await sendOpen(file, at);
        } catch (err) {
          result = { error: { metadata: 'not_clean', unreadable: 'unreadable' }[err.message] ?? 'not_made' };
        }
        if (result.error) {
          draftOf(file).error = { not_clean: M.notClean, unreadable: M.notJpeg, not_made: M.notMade }[result.error] ?? M.errors[result.error] ?? M.errors.other;
          failedFile ??= file;
          if (stopsAll(result.error)) break;
          continue;
        }
        draftOf(file).error = null;
        await markSent(file, result);
        last = result;
        count.sent++;
        if (result.answer.status === 'published') count.published++;
        showQueue();
      }
    } finally {
      // Whatever happens, the page is the person's again.
      awake?.release().catch(() => {});
      setBusy(false);
    }
    // Said about these photos: the next ones, or another try, ask again.
    okLicense.checked = false;
    if (failedFile) {
      // To the first one that did not go, with what to do about it.
      const { error } = draftOf(failedFile);
      if (failedFile !== openFile) await openAt(queue.indexOf(failedFile));
      const text = several ? `${fill(M.sentSome, { n: count.sent, all: files.length })} ${failedFile.name}: ${error}` : error;
      if (openFile === failedFile) {
        saySendError(text);
        submitButton.focus();
      } else {
        // It cannot be opened, so the steps are not on screen: say it by the list.
        sayPhotoError(text);
        photo.focus();
      }
      return;
    }
    submitButton.hidden = true;
    if (several) {
      const { sent: n, published: p } = count;
      saySend(fill(p === n ? M.sentManyPublished : p ? M.sentManyMixed : M.sentMany, { n, p, w: n - p }));
    } else {
      showResult(last.out, last.large);
      saySend(count.published ? M.sentPublished : M.sent);
    }
    (nextButton.hidden ? anotherLink : nextButton).focus();
  }

  // Leaving loses what was done to the photos not sent yet.
  addEventListener('beforeunload', (e) => {
    if (busy || queue.some((f) => !isSent(f) && draftOf(f))) e.preventDefault();
  });

  /** `download`: the name for saving the file, while sending is off. */
  function showResult(out, large, download) {
    const url = (b) => { const u = URL.createObjectURL(b); urls.push(u); return u; };
    const small = out[out.length - 1];
    const img = el('img', { src: url(small.blob), alt: M.resultAlt, width: small.w, height: small.h });
    const list = el('ul', { className: 'plain-list' }, (large ? [large, ...out] : out).map((o) =>
      el('li', {}, fill(M.size, { px: o.px, w: o.w, h: o.h, kb: metres.format(o.blob.size / 1024) }))));
    result.replaceChildren(img, list);
    if (download) {
      result.append(el('p', {}, [el('a', { href: url(out[0].blob), download: `${download}.jpg` }, M.download)]));
    }
    result.hidden = false;
  }

  // ---- The search for faces and number plates (public/detect.js) ----

  let detectRun = 0;

  async function detect() {
    if (!base) return;
    const mine = ++detectRun;
    // Also when asked for again: the photo does not go with areas on their way.
    detected = false;
    keepDraft();
    detectButton.disabled = true;
    detectProgress.removeAttribute('value');
    detectProgress.hidden = false;
    say(detectStatus, M.detecting);
    try {
      const { detectFaces, detectPlates, foundText, suggest, suggested } = await import('./detect.js');
      // One after the other, and one that fails leaves the other alone.
      const count = {};
      for (const [kind, search] of [['face', detectFaces], ['plate', detectPlates]]) {
        const found = await search(base).catch(() => null);
        if (mine !== detectRun) return;
        if (found) editor.set(suggest(editor.zones, kind, found));
        count[kind] = found && suggested(editor.zones, kind);
      }
      say(detectStatus, foundText(M.search, count));
    } catch {
      if (mine !== detectRun) return;
      say(detectStatus, [M.search.failed.face, M.search.failed.plate, M.search.detectCheck].join(' '));
    } finally {
      if (mine === detectRun) {
        // Over, whatever came of it: the person looks at the photo.
        detected = true;
        keepDraft();
        detectButton.disabled = false;
        detectProgress.hidden = true;
      }
    }
  }
  detectButton.addEventListener('click', detect);

  // ---- Map (Leaflet, OpenStreetMap tiles), only when opened ----

  let map = null;
  let markers = null;
  let mapLookup = 0;
  // What its markers are: stations or locations.
  let mapMode = null;
  // Set by the place search, shown once in front of the next map status.
  let foundNote = '';
  const sayMap = (text) => { say(mapStatus, foundNote ? `${foundNote} ${text}` : text); foundNote = ''; };

  let leafletPromise = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve(window.L);
    if (leafletPromise) return leafletPromise;
    const css = el('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' });
    document.head.append(css);
    leafletPromise = new Promise((ok, fail) => {
      const s = el('script', { src: '/vendor/leaflet/leaflet.js' });
      s.onload = () => ok(window.L);
      s.onerror = () => {
        leafletPromise = null;
        fail(new Error('leaflet'));
      };
      document.head.append(s);
    });
    return leafletPromise;
  }

  mapOpen.addEventListener('click', async () => {
    if (map) {
      mapBox.hidden = !mapBox.hidden;
      if (mapBox.hidden) return;
      map.invalidateSize();
      // «Posto» or «Local» changed while it was closed.
      if (mapMode !== mode()) mapPlaces(window.L);
      return;
    }
    say(mapStatus, M.mapLoading);
    mapBox.hidden = false;
    let L;
    try {
      L = await loadLeaflet();
    } catch {
      return say(mapStatus, M.mapFailed);
    }
    // A second tap while it loaded.
    if (map) return;
    const from = photoAt() ?? place ?? deviceAt;
    const start = from ? [from.lat, from.lon] : PT_CENTER;
    map = L.map('map', { zoomControl: true }).setView(start, start === PT_CENTER ? 7 : 16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(map);
    markers = L.layerGroup().addTo(map);
    map.on('moveend', () => mapPlaces(L));
    mapPlaces(L);
  });

  async function mapPlaces(L) {
    const mine = ++mapLookup;
    const kind = mapMode = mode();
    if (map.getZoom() < MAP_MIN_ZOOM) {
      markers.clearLayers();
      return sayMap(M.mapZoom);
    }
    const c = map.getCenter();
    const b = map.getBounds();
    const radius = Math.min(5000, Math.ceil(map.distance(c, b.getNorthEast())));
    // Rounded like the photo's GPS: the URL is all the logs see.
    const path = `/api/v1/${kind === 'location' ? 'locations' : 'stations'}?${rounded({ lat: c.lat, lon: c.lng })}&radius=${radius}&limit=50`;
    let body;
    try {
      body = await api(path);
    } catch {
      if (mine === mapLookup) sayMap(M.failed);
      return;
    }
    if (mine !== mapLookup) return;
    markers.clearLayers();
    const rows = body?.results ?? [];
    for (const s of rows) {
      const m = L.circleMarker([s.lat, s.lon], { radius: 9, weight: 2, color: '#1F3650', fillColor: '#F2B33D', fillOpacity: 0.9 });
      // An element, not a string: Leaflet inserts a string as HTML, and anyone
      // who adds a station chooses its name.
      m.bindTooltip(el('span', null, [s.id, s.name].filter(Boolean).join(' · ')));
      m.on('click', () => (kind === 'location' ? chooseLocation(s.id, { near: s.nearest?.id }) : chooseStation(s.id)));
      markers.addLayer(m);
    }
    sayMap(fill(M.find[kind].map, { n: rows.length }));
  }

  // Place search: coordinates are read here; anything else goes to
  // Nominatim (nominatim.js); the tiles keep the OSM attribution.
  const placeInput = $('place-q');
  const placeGo = $('place-go');
  // Each search, coordinates included, supersedes the ones before it.
  let placeGen = 0;
  async function goToPlace() {
    if (!map) return;
    map.invalidateSize();
    const q = placeInput.value.trim();
    const gen = ++placeGen;
    placeGo.disabled = false;
    if (!q) return say(mapStatus, M.placeEmpty);
    const xy = parseCoords(q);
    if (xy) return map.setView([xy.lat, xy.lon], 17);
    // Only numbers and symbols but not valid coordinates: never sent out.
    if (!mayAsk(q)) return say(mapStatus, M.placeBadCoords);
    try {
      const hit = await findPlace(q, {
        lang: M.lang,
        current: () => gen === placeGen,
        asking: () => { say(mapStatus, M.placeSearching); placeGo.disabled = true; },
      });
      if (hit === undefined || gen !== placeGen) return;
      if (!hit) return say(mapStatus, M.placeNone);
      // mapPlaces (on the moveend this causes) puts the place name in front.
      foundNote = fill(M.placeFound, { name: hit.name });
      const b = hit.bbox;
      if (b) map.fitBounds([[b.south, b.west], [b.north, b.east]], { maxZoom: 17 });
      else map.setView([hit.lat, hit.lon], 17);
    } catch {
      if (gen === placeGen) say(mapStatus, M.placeFailed);
    } finally {
      if (gen === placeGen) placeGo.disabled = false;
    }
  }
  placeGo.addEventListener('click', goToPlace);
  placeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); goToPlace(); }
  });

  locateButton.addEventListener('click', () => {
    if (!navigator.geolocation || !map) return say(mapStatus, M.locateFailed);
    say(mapStatus, M.locating);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        deviceAt = { lat: p.coords.latitude, lon: p.coords.longitude };
        map.setView([deviceAt.lat, deviceAt.lon], 17);
      },
      () => say(mapStatus, M.locateFailed),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });

  // ---- Inline missing-station panel (created atomically with the photo) ----

  let nsMap = null;
  let nsMarker = null;
  let nsPin = null;
  let nsSelection = 0;
  let nsGeoGen = 0;
  let nsSearchGen = 0;
  let nsAsking = false;
  // The station the panel changes, if it was made before.
  let nsEditing = null;

  function closeNewStationPanel() {
    if (!nsPanel) return;
    nsSelection++;
    nsGeoGen++;
    nsSearchGen++;
    nsAsking = false;
    if (nsPlaceGo) nsPlaceGo.disabled = false;
    if (nsNearButton) nsNearButton.disabled = false;
    nsPanel.hidden = true;
    if (nsFields) nsFields.disabled = true;
    if (nsStatus) say(nsStatus, '');
  }

  function setNsPin(lat, lon, recenter) {
    nsPin = { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
    if (nsPinAt) nsPinAt.textContent = `${M.nsPinAt} ${nsPin.lat.toFixed(5)}, ${nsPin.lon.toFixed(5)}`;
    if (!nsMap || !window.L) return;
    const L = window.L;
    if (!nsMarker) {
      const icon = L.divIcon({
        className: 'station-pin',
        html: '<svg viewBox="0 0 24 32" width="24" height="32" aria-hidden="true"><path d="M12 1C5.9 1 1 5.9 1 12c0 8.2 11 19 11 19s11-10.8 11-19c0-6.1-4.9-11-11-11z" fill="#F2B33D" stroke="#1F3650" stroke-width="1.5"/><circle cx="12" cy="12" r="4.5" fill="#1F3650"/></svg>',
        iconSize: [24, 32],
        iconAnchor: [12, 32],
      });
      nsMarker = L.marker([nsPin.lat, nsPin.lon], { draggable: true, icon }).addTo(nsMap);
      nsMarker.on('dragend', () => {
        const p = nsMarker.getLatLng();
        nsSelection++;
        nsPin = { lat: Number(p.lat.toFixed(6)), lon: Number(p.lng.toFixed(6)) };
        if (nsPinAt) nsPinAt.textContent = `${M.nsPinAt} ${nsPin.lat.toFixed(5)}, ${nsPin.lon.toFixed(5)}`;
        if (nsStatus) say(nsStatus, inPortugal(p.lat, p.lng) ? '' : M.nsOutside);
      });
    } else {
      nsMarker.setLatLng([nsPin.lat, nsPin.lon]);
    }
    if (recenter) nsMap.setView([nsPin.lat, nsPin.lon], Math.max(nsMap.getZoom(), 16));
  }

  async function openNewStationPanel(prefill) {
    if (!nsPanel || !nsFields) return;
    nsEditing = prefill;
    const openGen = ++nsSelection;
    nsGeoGen++;
    nsSearchGen++;
    nsAsking = false;
    if (nsPlaceGo) nsPlaceGo.disabled = false;
    if (nsNearButton) nsNearButton.disabled = false;
    nsFields.disabled = false;
    nsPanel.hidden = false;
    if (nsNameInput) nsNameInput.value = prefill?.name ?? searchInput.value.trim();
    if (nsRefInput) nsRefInput.value = prefill?.ref ?? '';
    if (nsStatus) say(nsStatus, '');
    if (prefill?.lat != null && prefill?.lon != null) {
      nsPin = { lat: prefill.lat, lon: prefill.lon };
      if (nsPinAt) nsPinAt.textContent = `${M.nsPinAt} ${nsPin.lat.toFixed(5)}, ${nsPin.lon.toFixed(5)}`;
    } else {
      nsPin = null;
      if (nsPinAt) nsPinAt.textContent = '';
      if (nsMarker && nsMap) { nsMap.removeLayer(nsMarker); nsMarker = null; }
    }
    if (nsNameInput) nsNameInput.focus();
    const near = [photoAt(), deviceAt].find((p) => p && inPortugal(p.lat, p.lon));
    const from = nsPin ?? near;
    const start = from ? [from.lat, from.lon] : PT_CENTER;
    const zoom = from ? 17 : 7;
    if (nsMap) {
      nsMap.invalidateSize();
      nsMap.setView(start, zoom);
      if (nsPin) setNsPin(nsPin.lat, nsPin.lon, false);
      return;
    }
    if (nsStatus) say(nsStatus, M.mapLoading);
    let L;
    try {
      L = await loadLeaflet();
    } catch {
      if (openGen === nsSelection && nsStatus) say(nsStatus, M.mapFailed);
      return;
    }
    if (openGen !== nsSelection || nsPanel.hidden) return;
    if (nsMap) {
      nsMap.invalidateSize();
      nsMap.setView(start, zoom);
      if (nsPin) setNsPin(nsPin.lat, nsPin.lon, false);
      if (nsStatus) say(nsStatus, '');
      return;
    }
    nsMap = L.map('ns-map', { zoomControl: true }).setView(start, zoom);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(nsMap);
    nsMap.on('click', (e) => {
      nsSelection++;
      setNsPin(e.latlng.lat, e.latlng.lng, false);
      if (nsStatus) say(nsStatus, inPortugal(e.latlng.lat, e.latlng.lng) ? '' : M.nsOutside);
    });
    if (nsPin) setNsPin(nsPin.lat, nsPin.lon, false);
    if (nsPinCenter) nsPinCenter.hidden = false;
    if (nsNearButton && navigator.geolocation) nsNearButton.hidden = false;
    if (nsStatus) say(nsStatus, '');
  }

  if (addStationLink && nsPanel) {
    addStationLink.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      openNewStationPanel(null);
    });
  }

  if (draftEditLink && nsPanel) {
    draftEditLink.addEventListener('click', (e) => {
      // Here, so the photos picked are not lost.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      if (busy) return;
      openFinder(true);
      openNewStationPanel(place);
    });
  }

  if (draftDiscardLink) {
    draftDiscardLink.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      if (busy) return;
      clearPlace();
      $('h-place').focus();
      if (base) findNear();
    });
  }

  if (nsPinCenter) {
    nsPinCenter.addEventListener('click', () => {
      if (!nsMap) return;
      const c = nsMap.getCenter();
      nsSelection++;
      if (!inPortugal(c.lat, c.lng)) {
        if (nsStatus) say(nsStatus, M.nsOutside);
        return;
      }
      setNsPin(c.lat, c.lng, false);
      if (nsStatus) say(nsStatus, '');
    });
  }

  if (nsNearButton) {
    nsNearButton.addEventListener('click', () => {
      if (!navigator.geolocation || !nsMap) return;
      const gen = ++nsSelection;
      const geoGen = ++nsGeoGen;
      nsNearButton.disabled = true;
      if (nsStatus) say(nsStatus, M.locating);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (geoGen === nsGeoGen) nsNearButton.disabled = false;
          if (gen !== nsSelection) return;
          const { latitude: lat, longitude: lon } = pos.coords;
          if (!inPortugal(lat, lon)) {
            if (nsStatus) say(nsStatus, M.nsOutside);
            return;
          }
          nsMap.setView([lat, lon], Math.max(nsMap.getZoom(), 17));
          if (nsStatus) say(nsStatus, M.nsPlaceCentred);
        },
        () => {
          if (geoGen === nsGeoGen) nsNearButton.disabled = false;
          if (gen === nsSelection && nsStatus) say(nsStatus, M.locateFailed);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    });
  }

  async function nsSearchPlace() {
    if (!nsMap || !nsPlaceInput || nsAsking) return;
    const q = nsPlaceInput.value.trim();
    if (!q) return;
    const coords = parseCoords(q);
    if (coords) {
      nsSelection++;
      if (!inPortugal(coords.lat, coords.lon)) {
        if (nsStatus) say(nsStatus, M.nsOutside);
        return;
      }
      setNsPin(coords.lat, coords.lon, true);
      if (nsStatus) say(nsStatus, '');
      return;
    }
    nsAsking = true;
    const gen = ++nsSelection;
    const searchGen = ++nsSearchGen;
    if (nsPlaceGo) nsPlaceGo.disabled = true;
    if (nsStatus) say(nsStatus, M.placeSearching);
    try {
      const hit = await findPlace(q, { lang: M.lang, current: () => gen === nsSelection });
      if (gen !== nsSelection) return;
      if (hit) {
        if (hit.bbox) {
          nsMap.fitBounds([[hit.bbox.south, hit.bbox.west], [hit.bbox.north, hit.bbox.east]], { maxZoom: 17, padding: [16, 16] });
        } else {
          nsMap.setView([hit.lat, hit.lon], Math.max(nsMap.getZoom(), 16));
        }
        if (nsStatus) say(nsStatus, M.nsPlaceCentred);
      } else if (nsStatus) {
        say(nsStatus, M.nsNotFound);
      }
    } catch {
      if (gen === nsSelection && nsStatus) say(nsStatus, M.nsPlaceFailed);
    } finally {
      if (searchGen === nsSearchGen) {
        nsAsking = false;
        if (nsPlaceGo) nsPlaceGo.disabled = false;
      }
    }
  }

  if (nsPlaceGo) nsPlaceGo.addEventListener('click', nsSearchPlace);
  if (nsPlaceInput) {
    nsPlaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); nsSearchPlace(); }
    });
  }
  for (const inp of [nsNameInput, nsRefInput]) {
    if (inp) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
      });
    }
  }

  if (nsUseButton) {
    nsUseButton.addEventListener('click', () => {
      const name = (nsNameInput?.value ?? '').replace(/\s+/g, ' ').trim();
      const ref = (nsRefInput?.value ?? '').replace(/\s+/g, ' ').trim();
      if (!name) {
        if (nsStatus) say(nsStatus, M.nsNeedName);
        nsNameInput?.focus();
        return;
      }
      if (name.length > 120 || ref.length > 120) {
        if (nsStatus) say(nsStatus, M.nsTooLong);
        return;
      }
      if (!nsPin) {
        if (nsStatus) say(nsStatus, M.nsNoCoords);
        return;
      }
      if (!inPortugal(nsPin.lat, nsPin.lon)) {
        if (nsStatus) say(nsStatus, M.nsOutside);
        return;
      }
      // Edited, it is still the same station for the other photos of it.
      const draft = nsEditing ?? {};
      setPlace(Object.assign(draft, { kind: 'new', linked: false, name, ref: ref || null, lat: nsPin.lat, lon: nsPin.lon }), { note: M.newStationIntro });
    });
  }

  if (nsCancelButton) nsCancelButton.addEventListener('click', closeNewStationPanel);

  // Last: everything the steps use is set up by now.
  showMode();
  openLink();
}
