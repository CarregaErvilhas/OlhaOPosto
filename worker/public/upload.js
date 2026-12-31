// Upload page: open the photos (JPEG, PNG or HEIC, one or several), read their
// EXIF, ask what the photo shows (its category), suggest the station (from the GPS, a map or a search), look for faces and let the person mark faces and
// number plates, and re-encode each photo without metadata.
// Everything that touches the photo runs on the device; the only requests
// are station lookups on our own API, with the GPS rounded to about 100 m
// first (the Worker logs keep the URL), and, only if the person opens it,
// the map tiles from OpenStreetMap and, if they search an address on the
// map, Nominatim (nominatim.js). When uploads are open (canSend), the
// prepared files go to POST /api/v1/photos, which checks them again;
// otherwise the page stops at the prepared files.
import { isCleanJpeg, readExif, stripMetadata } from './jpeg.js';
import { isHeic, readHeicExif } from './heif.js';
import { groupCodes, locationPreset, offeredLocation, operatorCounts } from './codes.js';
import { parseCoords } from './coords.js';
import { findPlace, mayAsk } from './nominatim.js';
import { GRID, lumaDiff } from './samepicture.js';
import { addPhotos, anotherHref, nextUnsent, opensAdded, previousStation, removePhoto, stationPageHref } from './queue.js';

const MAX_BYTES = 40 * 1024 * 1024;
// Below this, the map shows no stations (the nearby API caps at 5 km).
const MAP_MIN_ZOOM = 13;
const PT_CENTER = [39.6, -8.0];
const SIZES = [2048, 1024, 400];
// The first one may be what Panoramax gets, so it is compressed less.
const QUALITY = [0.92, 0.85, 0.85];
// The file only Panoramax gets, for a photo larger than SIZES[0]: its longest
// side, the largest file the server takes (src/photos.ts), and the qualities
// tried until it fits.
const LARGE_SIDE = 4096;
const LARGE_BYTES = 6_000_000;
const LARGE_QUALITY = [0.92, 0.85, 0.75];
// On a connection slower than this allows, the photo goes without it.
const LARGE_TIMEOUT_MS = 60_000;
// Mean difference (0–255) from the preview above which it came out wrong.
const LARGE_DIFF = 8;
// Longest side below this: most likely a copy a site or a chat app made
// smaller. The page says so, but never refuses it: it may be all there is.
const SMALL_SIDE = 1600;
const RADIUS = 500;
const STEP = 0.01;
const MIN_ZONE = 0.02;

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
  const sections = ['step-category', 'step-station', 'step-blur', 'step-send'].map($);
  const categoryList = $('category-list');
  const stationIntro = $('station-intro');
  const previousBox = $('previous-station');
  const previousButton = $('use-previous');
  const previousName = $('previous-name');
  const nearActions = $('near-actions');
  const nearMeButton = $('near-me');
  const stationsBox = $('stations');
  const stationList = $('station-list');
  const searchInput = $('station-q');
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
  const stationHeading = $('h-station');
  const stationsLegend = $('stations-legend');
  const locationCard = $('location-card');
  const locationName = $('location-name');
  const locationMeta = $('location-meta');
  const locationOperators = $('location-operators');
  const locationCodes = $('location-codes');
  const localCard = categoryList.querySelector('input[value="local"]').closest('label');
  const targetEffect = $('target-effect');
  const preview = $('preview');
  const zonesEl = $('zones');
  const zoneList = $('zone-list');
  const drawButton = $('draw');
  const addButton = $('add-zone');
  const zoneSummary = $('zone-summary');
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
  /** Areas to blur, as fractions of the image: { x, y, w, h, on }. */
  let zones = [];
  // The photo `zones` belong to, and whether its faces were already looked for.
  let openFile = null;
  let detected = false;
  // Kept for a photo left unsent: coming back must not drop a blurred area.
  const edits = new WeakMap();
  let station = null;
  // Draft manual station (from /postos/adicionar or inline panel): never saved
  // in D1 until the photo is actually submitted.
  let draftStation = M.newStation ?? null;
  // The station's details are in: its sockets are listed.
  let stationReady = false;
  // What the photo shows (src/categories.ts): posto, tomada, chapa or local.
  // The server takes station, target (the station or a socket's code), kind
  // ('plate' for a rating plate) and, for «Local», location and part.
  let category = null;
  // The hub or station area of the chosen station ({ id, name }), if any:
  // «Local» is only offered then.
  let stationLocation = null;
  // The station has sockets, but none with an EVSE code to link to.
  let noSockets = false;
  let target = null;
  let kind = 'photo';
  // ?tomada=: the socket to pick once the preset station is listed (first photo only).
  let wantSocket = M.presetSocket;
  // ?local=: the location of the link, kept for every photo of this visit, and
  // whether «Local» is still to be picked (first photo only).
  let linkedLocation = null;
  let wantLocal = false;
  let lookup = 0;
  /** The chosen station's name and where it is, for the next photo. */
  let stationPos = null;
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
  /** The station of the last photo sent, for the next one (previousStation). */
  let lastStation = null;

  form.hidden = false;
  // The guard (upload-guard.js) may have given up on a slow load.
  const loadFailed = $('upload-failed');
  if (loadFailed) loadFailed.hidden = true;

  // ---- 1. Photo ----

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
    skipButton.hidden = !(more && !sent);
    // Moving on mid-send would mark the wrong photo as sent.
    skipButton.disabled = busy;
    nextButton.disabled = busy;
    showList();
  }

  function showList() {
    listEl.hidden = !queue.length;
    listEl.replaceChildren(...queue.map((file, i) => {
      const state = sentFiles.has(file) ? M.itemSent : i === current ? M.itemOpen : '';
      const shot = thumbFor(file);
      const thumb = typeof shot === 'string'
        ? el('img', { className: 'photo-thumb', src: shot, alt: '', width: 40, height: 40 })
        : shot ?? el('span', { className: 'photo-thumb empty', 'aria-hidden': 'true' });
      const nameNode = i === current || sentFiles.has(file)
        ? el('span', { className: 'photo-name' }, file.name)
        : (() => {
            const openBtn = el('button', { type: 'button', className: 'photo-name photo-open', disabled: busy }, file.name);
            openBtn.setAttribute('aria-label', fill(M.openPhoto, { name: file.name }));
            openBtn.addEventListener('click', () => openAt(i));
            return openBtn;
          })();
      const button = el('button', { type: 'button', className: 'linkbtn', disabled: busy && i === current }, M.remove);
      button.setAttribute('aria-label', fill(M.removeName, { name: file.name }));
      button.addEventListener('click', () => remove(file));
      const item = el('li', {}, [
        thumb,
        nameNode,
        ...(state ? [el('span', { className: `chip${sentFiles.has(file) ? ' ok' : ''}` }, state)] : []),
        button,
      ]);
      if (i === current) item.setAttribute('aria-current', 'true');
      return item;
    }));
  }

  async function openAt(index) {
    if (busy || index < 0 || index >= queue.length || index === current || sentFiles.has(queue[index])) return;
    current = index;
    reset();
    showQueue();
    await openPhoto(queue[current]);
  }

  function remove(file) {
    const index = queue.indexOf(file);
    if (index < 0 || (busy && index === current)) return;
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
  skipButton.addEventListener('click', () => openNext());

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

  // An opened photo on a new canvas, no larger than `px`. A transparent PNG
  // gets a white background. Lets go of the photo.
  function drawn(image, px) {
    const scale = Math.min(1, px / Math.max(image.width, image.height));
    const c = document.createElement('canvas');
    c.width = Math.round(image.width * scale);
    c.height = Math.round(image.height * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, c.width, c.height);
    image.close?.();
    return c;
  }

  function fail(text) {
    failed = true;
    photoProgress.hidden = true;
    sayPhotoError(text);
  }

  async function openPhoto(file) {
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
    openFile = file;
    const kept = edits.get(file);
    if (kept) ({ zones, detected } = kept);
    preview.width = base.width;
    preview.height = base.height;
    photoProgress.hidden = true;
    sayPhoto('');
    for (const s of sections) s.hidden = false;
    render();
    renderZones();
    showList();
    updateStrip();
    // The five steps appear at once: take the reader to the next one.
    $('h-category').focus();
    const away = lastStation && meta?.lat != null ? distance(meta.lat, meta.lon, lastStation.lat, lastStation.lon) : null;
    const previous = previousStation(Boolean(lastStation), away, RADIUS);
    if (draftStation) selectDraftStation(draftStation);
    else if (previous === 'keep') preset(lastStation.id, M.previous);
    else if (previous === 'offer') offerPrevious();
    else if (M.location && current === 0) presetFromLocation(M.location);
    else presetFromStation();
    // Saving data: no 15 MB download unless the person asks for it.
    if (!detected && !navigator.connection?.saveData) detect();
  }

  // «No people» holds for what was on screen when ticked: anything that
  // uncovers part of the photo asks for it again.
  function unconfirm() {
    const privacy = $('ok-privacy');
    if (privacy) privacy.checked = false;
  }

  function reset() {
    openRun++;
    sent = false;
    failed = false;
    photoProgress.hidden = true;
    detectProgress.hidden = true;
    sendProgress.hidden = true;
    photoStrip.hidden = true;
    say(photoSmall, '');
    previousBox.hidden = true;
    nearActions.hidden = true;
    nearMeButton.disabled = false;
    detectButton.disabled = false;
    submitButton.hidden = false;
    sayPhoto('');
    base = null;
    largeSent = null;
    meta = null;
    // «No people» and «I took this photo» are said about one photo: never
    // carried to the next.
    unconfirm();
    const license = $('ok-license');
    if (license) license.checked = false;
    if (openFile) edits.set(openFile, { zones, detected });
    openFile = null;
    detected = false;
    zones = [];
    station = null;
    stationReady = false;
    stationLocation = null;
    wantLocal = false;
    localCard.hidden = true;
    // The next photo may never reach applyTarget (no GPS): drop the card now.
    showLocation(null);
    category = null;
    for (const i of categoryList.querySelectorAll('input')) i.checked = false;
    target = null;
    kind = 'photo';
    detectRun++;
    say(detectStatus, '');
    nextButton.hidden = true;
    skipButton.hidden = true;
    anotherEl.hidden = true;
    $('sent-links').hidden = true;
    lookup++;
    for (const s of sections) s.hidden = true;
    stationsBox.hidden = true;
    stationList.replaceChildren();
    addStationBox.hidden = true;
    addStationLink.href = addStationLink.dataset.base;
    closeNewStationPanel();
    targetsBox.hidden = true;
    targetList.replaceChildren();
    targetSummary.hidden = true;
    say(targetNote, '');
    zonesEl.replaceChildren();
    zoneList.replaceChildren();
    zoneList.hidden = true;
    say(stationIntro, '');
    saySend('');
    clearResult();
  }

  // ---- 2. Station ----

  const R = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;
  function distance(lat1, lon1, lat2, lon2) {
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  const metres = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const km = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const showDistance = (m) => (m < 1000 ? `${metres.format(m)} m` : `${km.format(m / 1000)} km`);

  async function api(path) {
    const r = await fetch(path, { headers: { accept: 'application/json' } });
    if (!r.ok && r.status !== 404) throw new Error(String(r.status));
    return r.ok ? r.json() : null;
  }

  async function findNear() {
    if (meta?.lat == null) {
      say(stationIntro, meta?.gpsWiped ? M.gpsWiped : M.noGps);
      nearActions.hidden = !navigator.geolocation;
      return;
    }
    nearActions.hidden = true;
    // About 100 m: enough to list the stations, and all the URL gives away.
    const lat = meta.lat.toFixed(3);
    const lon = meta.lon.toFixed(3);
    const found = await listStations(`/api/v1/stations?lat=${lat}&lon=${lon}&radius=${RADIUS}&limit=10`, M.gps, M.noneNear);
    if (!found && navigator.geolocation) nearActions.hidden = false;
  }

  nearMeButton.addEventListener('click', () => {
    if (!navigator.geolocation) return say(stationIntro, M.locateFailed);
    const mine = openRun;
    // Newer than a search still under way; a station still loading is asked again.
    if (station && !stationReady) pickStation(station);
    else lookup++;
    const myLookup = lookup;
    nearMeButton.disabled = true;
    say(stationIntro, M.locating);
    navigator.geolocation.getCurrentPosition(
      async (p) => {
        nearMeButton.disabled = false;
        if (mine !== openRun || myLookup !== lookup) return;
        const lat = p.coords.latitude.toFixed(3);
        const lon = p.coords.longitude.toFixed(3);
        const ok = await listStations(
          `/api/v1/stations?lat=${lat}&lon=${lon}&radius=${RADIUS}&limit=10`,
          M.nearMeFound,
          M.noneNear,
        );
        if (mine === openRun && ok === true) nearActions.hidden = true;
      },
      () => {
        nearMeButton.disabled = false;
        if (mine !== openRun || myLookup !== lookup) return;
        say(stationIntro, M.locateFailed);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });

  // A photo without GPS, after another was sent: no station is chosen, so one
  // nobody looked at never goes out. The last one is a tap away.
  function offerPrevious() {
    findNear();
    // The code too: several stations can share a name.
    say(previousName, [lastStation.id, lastStation.name].filter(Boolean).join(' · '));
    previousBox.hidden = false;
  }

  previousButton.addEventListener('click', async () => {
    const mine = openRun;
    const ok = await listStations(`/api/v1/stations/${encodeURIComponent(lastStation.id)}`, M.previous, M.errors.bad_target, true);
    if (ok !== true || mine !== openRun) return;
    // Merged since that photo: from now on it is the station the API answered with.
    lastStation = { ...lastStation, id: station };
    // The button goes once the station is in (pickStation): go on from there.
    stationList.querySelector('input')?.focus();
  });

  // ?posto=<id>: the station the link came from goes first; the search and
  // the photo's GPS stay there to pick another. Unknown id: as if absent.
  async function preset(id, intro) {
    const ok = await listStations(`/api/v1/stations/${encodeURIComponent(id)}`, intro, '', true);
    if (!ok) findNear();
  }

  // The first photo of the visit starts from the link's station, if any.
  function presetFromStation() {
    if (M.station && current === 0) preset(M.station, M.preset);
    else findNear();
  }

  // ?local=<HUB-…|EST-…>: «Local» of that location, listed next to one of its
  // stations. Unknown or dissolved: as if absent, so ?posto= or the GPS decide.
  // A location redrawn in OSM answers 301 to the new one, and the line says so.
  async function presetFromLocation(id) {
    const mine = ++lookup;
    say(stationIntro, M.searching);
    let body;
    try {
      body = await api(`/api/v1/locations/${encodeURIComponent(id)}`);
    } catch {
      // Not the same as unknown: the link may be fine. Say so and let the
      // person reload or search, instead of searching near the photo.
      if (mine === lookup) say(stationIntro, M.linkFailed);
      return;
    }
    // A search or another photo took over while this one loaded.
    if (mine !== lookup) return;
    const found = locationPreset(body);
    if (!found) return presetFromStation();
    linkedLocation = found;
    locations.set(found.id, body);
    wantLocal = true;
    wantSocket = null;
    const name = [found.name, found.floor ? fill(M.floor, { f: found.floor }) : null].filter(Boolean).join(', ');
    const intro = found.level === 'hub' ? M.presetHub : M.presetArea;
    const line = fill(intro, { name: name ? `${name} (${found.id})` : found.id });
    preset(found.carrier, found.id === id ? line : `${line} ${fill(M.redrawn, { id })}`);
  }

  async function search() {
    const q = searchInput.value.trim();
    if (q.length < 2) return say(stationIntro, M.tooShort);
    await listStations(`/api/v1/stations?q=${encodeURIComponent(q)}&limit=10`, '', M.noResults, false, q);
  }

  async function listStations(path, intro, empty, one = false, searchQuery = '') {
    const mine = ++lookup;
    say(stationIntro, M.searching);
    let body;
    try {
      body = await api(path);
    } catch {
      if (mine === lookup) say(stationIntro, M.failed);
      return mine !== lookup && 'superseded';
    }
    // A newer lookup took over: nothing left to do here. Truthy, so callers
    // start no fallback of their own.
    if (mine !== lookup) return 'superseded';
    // A list of results, filled or empty: the way to add the missing station.
    // Not for a station opened from a link. Reset href when not a text search.
    if (!one) {
      addStationLink.href = searchQuery
        ? `${addStationLink.dataset.base}?nome=${encodeURIComponent(searchQuery)}`
        : addStationLink.dataset.base;
      addStationBox.hidden = false;
    }
    const found = one ? (body?.id ? [body] : []) : (body?.results ?? []);
    if (one && found.length === 0) {
      say(stationIntro, empty);
      return false;
    }
    const rows = found.map((s) => ({
      ...s,
      // From the exact GPS, which stays on the device.
      d: meta?.lat != null ? distance(meta.lat, meta.lon, s.lat, s.lon) : null,
    }));
    // Nearest first, whatever the source; without a position, the search's own order.
    if (rows.every((s) => s.d !== null)) rows.sort((a, b) => a.d - b.d);
    if (rows.length === 0) {
      say(stationIntro, empty);
      return;
    }
    say(stationIntro, intro);
    stationList.replaceChildren(...rows.map((s) => choice('station', s.id, [
      el('strong', {}, s.id),
      el('span', { className: 'meta', lang: 'pt-PT' }, [s.name, s.municipality].filter(Boolean).join(' · ')),
      ...(s.lifecycle === 'construction' ? [el('span', { className: 'meta' }, M.building)] : []),
      ...(s.lifecycle === 'unconfirmed' ? [el('span', { className: 'meta' }, M.unconfirmed)] : []),
    ], s.d === null ? null : showDistance(s.d))));
    stationsBox.hidden = false;
    const first = stationList.querySelector('input');
    first.checked = true;
    pickStation(first.value);
    return true;
  }

  searchButton.addEventListener('click', search);
  searchInput.addEventListener('keydown', (e) => {
    // Enter searches instead of submitting the form; not while an IME is composing.
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      search();
    }
  });
  stationList.addEventListener('change', (e) => pickStation(e.target.value));

  const inPortugal = (lat, lon) => lat >= 28 && lat <= 44.5 && lon >= -34 && lon <= -3.5;

  function setLangLinks(query) {
    for (const a of document.querySelectorAll('header a[hreflang]')) {
      const base = a.getAttribute('hreflang') === 'pt-PT' ? '/enviar' : '/en/upload';
      a.setAttribute('href', query ? `${base}?${query}` : base);
    }
  }

  function updateDraftBanner() {
    if (!draftBanner) return;
    if (!draftStation) {
      draftBanner.hidden = true;
      return;
    }
    if (draftBannerName) draftBannerName.textContent = draftStation.name;
    if (draftEditLink) {
      const q = new URLSearchParams({
        nome: draftStation.name,
        lat: String(draftStation.lat),
        lon: String(draftStation.lon),
      });
      if (draftStation.ref) q.set('ref', draftStation.ref);
      draftEditLink.href = `${addStationLink.dataset.base}?${q}`;
    }
    draftBanner.hidden = false;
  }

  function selectDraftStation(draft) {
    lookup++;
    draftStation = draft;
    station = null;
    stationPos = null;
    stationLocation = null;
    localCard.hidden = true;
    wantLocal = false;
    wantSocket = null;
    if (category === 'local') {
      categoryList.querySelector('input[value="local"]').checked = false;
      category = null;
    }
    targetList.replaceChildren();
    noSockets = true;
    stationReady = true;
    previousBox.hidden = true;
    nearActions.hidden = true;
    const d = meta?.lat != null ? distance(meta.lat, meta.lon, draft.lat, draft.lon) : null;
    const details = [
      draft.ref,
      `${draft.lat.toFixed(5)}, ${draft.lon.toFixed(5)}`,
    ].filter(Boolean).join(' · ');
    stationList.replaceChildren(choice('station', '__new__', [
      el('strong', {}, draft.name),
      el('span', { className: 'meta' }, details),
      el('span', { className: 'meta' }, M.newStationBadge),
    ], d === null ? null : showDistance(d)));
    stationList.querySelector('input').checked = true;
    stationsBox.hidden = false;
    say(stationIntro, M.newStationIntro);
    updateDraftBanner();
    applyTarget();
  }

  async function pickStation(id) {
    if (id === '__new__' && draftStation) {
      selectDraftStation(draftStation);
      return;
    }
    if (draftStation) {
      draftStation = null;
      updateDraftBanner();
    }
    station = id;
    stationReady = false;
    const mine = ++lookup;
    applyTarget();
    let s;
    try {
      s = await api(`/api/v1/stations/${encodeURIComponent(id)}`);
    } catch {
      if (mine === lookup) say(stationIntro, M.failed);
      return;
    }
    if (mine !== lookup || !s) return;
    // A merged station under construction redirects to its NAP station: the
    // photo goes to the id the API answered with, not the one in the link.
    station = s.id;
    stationPos = { id: s.id, name: s.name, lat: s.lat, lon: s.lon };
    // Numbered as on the station page (every socket counts), with the plug,
    // the power and the EVSE code of its sticker to tell them apart.
    const points = s.points ?? [];
    const sockets = points.map((p, i) => ({ ...p, n: i + 1 })).filter((p) => p.compact);
    targetList.replaceChildren(...sockets.map((p) => choice('target', p.compact, [
      el('span', {}, fill(M.socket, { n: p.n })),
      el('span', { className: 'meta' }, [M.connectors[p.connector] ?? p.connector, p.kw ? `${km.format(p.kw)} kW` : null].filter(Boolean).join(' · ')),
      el('span', { className: 'meta mono' }, p.evse),
    ], el('span', { className: `chip${p.photo ? ' ok' : ' warn'}` }, p.photo ? M.socketHasPhoto : M.socketNeedsPhoto))));
    noSockets = sockets.length === 0 && points.length > 0;
    // A link from a socket (?tomada=) picks that socket, and so the category.
    const wanted = wantSocket && sockets.find((p) => p.compact === wantSocket);
    wantSocket = null;
    if (wanted) {
      targetList.querySelector(`input[value="${CSS.escape(wanted.compact)}"]`).checked = true;
      categoryList.querySelector('input[value="tomada"]').checked = true;
      category = 'tomada';
    }
    stationLocation = offeredLocation(s, linkedLocation);
    localCard.hidden = !stationLocation;
    // Not over a category the person picked while the station was loading.
    if (wantLocal && !category && linkedLocation.stations.has(s.id)) {
      categoryList.querySelector('input[value="local"]').checked = true;
      category = 'local';
    }
    wantLocal = false;
    if (!stationLocation && category === 'local') {
      categoryList.querySelector('input[value="local"]').checked = false;
      category = null;
    }
    stationReady = true;
    // Only now: after an error both are still there, to try again.
    if (station === lastStation?.id) {
      previousBox.hidden = true;
      nearActions.hidden = true;
    }
    applyTarget();
  }

  // No default category: the person says what the photo shows.
  categoryList.addEventListener('change', (e) => {
    category = e.target.value;
    applyTarget();
  });
  targetList.addEventListener('change', applyTarget);
  partsBox.addEventListener('change', applyTarget);
  const partValue = () => partsBox.querySelector('input:checked')?.value ?? 'overview';

  // The three fields the server takes, from the category, the station and,
  // for a socket, the one checked.
  function applyTarget() {
    const hasDraft = Boolean(draftStation && !station);
    const ready = Boolean(category && (station || hasDraft) && stationReady);
    const socket = targetList.querySelector('input:checked')?.value ?? null;
    kind = category === 'chapa' ? 'plate' : 'photo';
    target = !ready ? null : category === 'tomada' ? socket : (station ?? '__new__');
    targetsBox.hidden = !(ready && category === 'tomada' && targetList.children.length);
    // The socket radios are required: hidden, they would block the submit
    // ("not focusable"). A disabled fieldset takes them out of validation.
    targetsBox.disabled = targetsBox.hidden;
    partsBox.hidden = !(ready && category === 'local');
    showLocation(ready && category === 'local' ? stationLocation : null);
    say(targetNote, ready && category === 'tomada' && noSockets ? M.noEvse : '');
    targetSummary.hidden = !ready;
    if (!ready) return;
    say(targetEffect, M.effects[category]);
    // A rating plate goes on the station, in its own gallery: no static link.
    // A location photo: only the overview gets the location's link.
    if (category === 'local') {
      say(targetLink, partValue() === 'overview' ? `${M.host}/${stationLocation.id}.jpg` : M.partNoLink);
      return;
    }
    if (hasDraft) {
      say(targetLink, category === 'chapa' ? M.plateNoLink : M.newStationNoLink);
      return;
    }
    say(targetLink, category === 'chapa' ? M.plateNoLink : target ? `${M.host}/${target}.jpg` : '');
  }

  // «Local»: step 3 is about the location, not the station. The station
  // stays listed, as where the photo was taken (its coordinates go to
  // Panoramax), under the location's name, operators and codes.
  /** Location details by id, fetched once per page. */
  const locations = new Map();
  let shownLocation = null;
  // Fetches in flight, by location id: going back to a location that is
  // still loading waits for the same request. A failed one is dropped, so
  // the next call tries again.
  const pendingLocations = new Map();
  // Codes of this many prefixes at most; the rest is «+N».
  const CODE_GROUPS = 3;

  async function showLocation(loc) {
    const on = Boolean(loc);
    say(stationHeading, on ? M.stepLocal : M.stepStation);
    say(stationsLegend, on ? M.stationsLocal : M.stationsLegend);
    if (!on) {
      shownLocation = null;
      locationCard.hidden = true;
      return;
    }
    if (shownLocation === loc.id && !locationCard.hidden && (locations.has(loc.id) || pendingLocations.has(loc.id))) return;
    shownLocation = loc.id;
    say(locationName, loc.name ?? loc.id);
    say(locationMeta, '');
    say(locationOperators, '');
    say(locationCodes, '');
    locationCard.hidden = false;
    let body = locations.get(loc.id);
    if (!body) {
      let request = pendingLocations.get(loc.id);
      if (!request) {
        request = api(`/api/v1/locations/${encodeURIComponent(loc.id)}`).finally(() => pendingLocations.delete(loc.id));
        pendingLocations.set(loc.id, request);
      }
      try {
        body = await request;
      } catch {
        return;
      }
      if (body) locations.set(loc.id, body);
    }
    // Another location (or category) took over while this one loaded.
    if (!body || shownLocation !== loc.id) return;
    const stations = body.stations ?? [];
    const count = stations.length === 1 ? M.localStation : fill(M.localStations, { n: stations.length });
    say(locationMeta, [body.municipality, count].filter(Boolean).join(' · '));
    say(locationOperators, operatorCounts(stations).map((o) => `${o.name ?? M.noOperator} (${o.n})`).join(', '));
    const groups = groupCodes(stations.map((s) => s.id));
    const shown = groups.slice(0, CODE_GROUPS).join(' · ');
    say(locationCodes, `${M.localCodes} ${shown}${groups.length > CODE_GROUPS ? ' · ' + fill(M.moreCodes, { n: groups.length - CODE_GROUPS }) : ''}`);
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

  // ---- 3. Privacy: areas to blur ----

  const scratch = document.createElement('canvas');

  // A coarse mosaic, about 8 blocks across the longer side of the area: a
  // number plate ends up with roughly one block per character. Always made from
  // `base`, also on the larger file: it hides exactly what the preview hides.
  function pixelate(ctx, z) {
    const W = base.width;
    const H = base.height;
    const x = Math.round(z.x * W);
    const y = Math.round(z.y * H);
    const w = Math.max(1, Math.round(z.w * W));
    const h = Math.max(1, Math.round(z.h * H));
    const block = Math.max(6, Math.round(Math.max(w, h) / 8));
    scratch.width = Math.max(1, Math.ceil(w / block));
    scratch.height = Math.max(1, Math.ceil(h / block));
    const s = scratch.getContext('2d');
    s.imageSmoothingQuality = 'high';
    s.drawImage(base, x, y, w, h, 0, 0, scratch.width, scratch.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // Outwards, so rounding never leaves an edge of the area uncovered.
    const kx = ctx.canvas.width / W;
    const ky = ctx.canvas.height / H;
    const left = Math.floor(x * kx);
    const top = Math.floor(y * ky);
    ctx.drawImage(scratch, 0, 0, scratch.width, scratch.height, left, top, Math.ceil((x + w) * kx) - left, Math.ceil((y + h) * ky) - top);
    ctx.restore();
  }

  // The preview is the image that gets sent: what you see is what leaves.
  function render() {
    if (!base) return;
    const ctx = preview.getContext('2d');
    ctx.drawImage(base, 0, 0);
    for (const z of zones) if (z.on) pixelate(ctx, z);
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function placeZone(button, z) {
    button.style.left = `${z.x * 100}%`;
    button.style.top = `${z.y * 100}%`;
    button.style.width = `${z.w * 100}%`;
    button.style.height = `${z.h * 100}%`;
  }

  function renderZones(focus = -1) {
    zonesEl.replaceChildren(...zones.map((z, i) => {
      const b = el('button', { type: 'button', className: `zone${z.y < 0.12 ? ' inside-top' : ''}` }, [
        el('span', { className: 'tag' }, `${fill(M.zone, { n: i + 1 })} · ${z.on ? M.zoneOn : M.zoneOff}`),
      ]);
      b.setAttribute('aria-pressed', String(z.on));
      b.dataset.i = String(i);
      placeZone(b, z);
      return b;
    }));
    zoneList.hidden = zones.length === 0;
    zoneList.replaceChildren(...zones.map((z, i) => {
      const toggle = el('button', { type: 'button', className: 'button secondary compact' }, `${fill(M.zone, { n: i + 1 })} · ${z.on ? M.zoneOn : M.zoneOff}`);
      toggle.setAttribute('aria-pressed', String(z.on));
      toggle.addEventListener('click', () => {
        zones[i].on = !zones[i].on;
        if (!zones[i].on) unconfirm();
        render();
        renderZones();
        zoneList.children[i]?.querySelector('button')?.focus();
      });
      const del = el('button', { type: 'button', className: 'button danger-ghost compact' }, M.zoneDelete);
      del.setAttribute('aria-label', fill(M.zoneDeleteName, { n: i + 1 }));
      del.addEventListener('click', () => {
        if (zones[i].on) unconfirm();
        zones.splice(i, 1);
        render();
        renderZones();
        if (zones.length) zoneList.children[Math.min(i, zones.length - 1)]?.querySelector('button')?.focus();
        else addButton.focus();
      });
      return el('li', { className: 'zone-chip' }, [toggle, del]);
    }));
    const on = zones.filter((z) => z.on).length;
    say(zoneSummary, zones.length === 0 ? M.zonesNone : fill(M.zonesCount, { on, all: zones.length }));
    updateStrip();
    if (focus >= 0) zonesEl.children[Math.min(focus, zones.length - 1)]?.focus();
  }

  zonesEl.addEventListener('click', (e) => {
    const b = e.target.closest('.zone');
    if (!b || drawing) return;
    const i = Number(b.dataset.i);
    zones[i].on = !zones[i].on;
    if (!zones[i].on) unconfirm();
    render();
    renderZones(i);
  });

  zonesEl.addEventListener('keydown', (e) => {
    const b = e.target.closest('.zone');
    if (!b) return;
    const i = Number(b.dataset.i);
    const z = zones[i];
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (z.on) unconfirm();
      zones.splice(i, 1);
      render();
      renderZones(zones.length ? i : -1);
      if (!zones.length) addButton.focus();
      return;
    }
    const dx = { ArrowLeft: -STEP, ArrowRight: STEP }[e.key] ?? 0;
    const dy = { ArrowUp: -STEP, ArrowDown: STEP }[e.key] ?? 0;
    if (!dx && !dy) return;
    e.preventDefault();
    if (z.on) unconfirm();
    if (e.shiftKey) {
      z.w = clamp(z.w + dx, MIN_ZONE, 1 - z.x);
      z.h = clamp(z.h + dy, MIN_ZONE, 1 - z.y);
    } else {
      z.x = clamp(z.x + dx, 0, 1 - z.w);
      z.y = clamp(z.y + dy, 0, 1 - z.h);
    }
    placeZone(b, z);
    b.classList.toggle('inside-top', z.y < 0.12);
    render();
  });

  addButton.addEventListener('click', () => {
    // Number-plate shaped, in the middle; move and resize it from there.
    zones.push({ x: 0.4, y: 0.44, w: 0.2, h: 0.12, on: true });
    render();
    renderZones(zones.length - 1);
  });

  let drawing = false;
  let start = null;
  let ghost = null;

  function setDrawing(on) {
    drawing = on;
    drawButton.setAttribute('aria-pressed', String(on));
    zonesEl.classList.toggle('drawing', on);
    if (on) say(zoneSummary, M.drawing);
    else if (ghost) { ghost.remove(); ghost = null; start = null; }
  }
  drawButton.addEventListener('click', () => setDrawing(!drawing));

  const at = (e) => {
    const r = zonesEl.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  };
  const box = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), on: true,
  });

  zonesEl.addEventListener('pointerdown', (e) => {
    if (!drawing || !e.isPrimary) return;
    e.preventDefault();
    zonesEl.setPointerCapture(e.pointerId);
    start = at(e);
    ghost = el('div', { className: 'zone ghost' });
    placeZone(ghost, box(start, start));
    zonesEl.append(ghost);
  });
  zonesEl.addEventListener('pointermove', (e) => {
    if (start && ghost) placeZone(ghost, box(start, at(e)));
  });
  zonesEl.addEventListener('pointerup', (e) => {
    if (!start) return;
    const z = box(start, at(e));
    setDrawing(false);
    if (z.w >= MIN_ZONE && z.h >= MIN_ZONE) zones.push(z);
    render();
    renderZones(z.w >= MIN_ZONE && z.h >= MIN_ZONE ? zones.length - 1 : -1);
  });
  zonesEl.addEventListener('pointercancel', () => setDrawing(false));

  // ---- 4. Prepare ----

  function scaled(src, px) {
    const scale = Math.min(1, px / Math.max(src.width, src.height));
    if (scale === 1) return src;
    const c = document.createElement('canvas');
    c.width = Math.round(src.width * scale);
    c.height = Math.round(src.height * scale);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  const toBlob = (c, quality) => new Promise((ok, fail) => {
    c.toBlob((b) => (b ? ok(b) : fail(new Error('encode'))), 'image/jpeg', quality);
  });

  // Canvas output carries no EXIF; strip anyway, then check, so a browser that
  // adds a segment never gets one past this point.
  async function cleanJpeg(c, quality) {
    const clean = stripMetadata(new Uint8Array(await (await toBlob(c, quality)).arrayBuffer()));
    if (!clean || !isCleanJpeg(clean)) throw new Error('metadata');
    return new Blob([clean], { type: 'image/jpeg' });
  }

  const gridOf = (c) => {
    const g = document.createElement('canvas');
    g.width = g.height = GRID;
    const ctx = g.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(c, 0, 0, GRID, GRID);
    return ctx.getImageData(0, 0, GRID, GRID).data;
  };

  // The photo at up to LARGE_SIDE, for Panoramax, with the areas hidden as in
  // `shot`. Opened again only now, and let go of right after: a phone may not
  // have the memory to keep it around while the person works. Null when there
  // is no larger photo, the person is saving data, or the device cannot make
  // it: Panoramax then gets the 2048 px one.
  async function makeLarge(file, shot, hidden) {
    if (sourceSide <= SIZES[0] || navigator.connection?.saveData) return null;
    let c = null;
    try {
      c = drawn((await open(file, -1)).image, LARGE_SIDE);
      const ctx = c.getContext('2d');
      for (const z of hidden) pixelate(ctx, z);
      // Out of memory, a canvas can come out blank without an error.
      if (lumaDiff(gridOf(c), gridOf(shot)) > LARGE_DIFF) return null;
      for (const quality of LARGE_QUALITY) {
        const blob = await cleanJpeg(c, quality);
        if (blob.size <= LARGE_BYTES) return { px: Math.max(c.width, c.height), w: c.width, h: c.height, blob };
      }
      return null;
    } catch {
      return null;
    } finally {
      // Safari frees a canvas's memory late unless it is emptied.
      if (c) c.width = c.height = 0;
    }
  }

  function clearResult() {
    for (const u of urls) URL.revokeObjectURL(u);
    urls = [];
    result.replaceChildren();
    result.hidden = true;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!base) return;
    // One photo, one upload: a second click would send a re-encoded copy.
    if (sent) return saySend(M.sent);
    if (!target) {
      if (!category) {
        saySendError(M.chooseTarget);
        categoryList.querySelector('input')?.focus();
      } else if (!station && !draftStation) {
        saySendError(M.chooseStation);
        searchInput.focus();
      } else {
        saySendError(M.chooseSocket);
        targetList.querySelector('input')?.focus();
      }
      return;
    }
    // A lookup finishing while the sizes encode must not change where it goes.
    const isNewStation = Boolean(draftStation && !station);
    const asked = isNewStation
      ? {
        new_station: { name: draftStation.name, ref: draftStation.ref ?? null, lat: draftStation.lat, lon: draftStation.lon },
        kind,
        license: $('ok-license')?.checked ?? false,
        no_people: $('ok-privacy')?.checked ?? false,
      }
      : {
        station,
        target,
        kind,
        location: category === 'local' ? stationLocation.id : null,
        part: category === 'local' ? partValue() : null,
        license: $('ok-license')?.checked ?? false,
        no_people: $('ok-privacy')?.checked ?? false,
      };
    const button = e.submitter ?? submitButton;
    if (button) button.disabled = true;
    busy = true;
    showQueue();
    clearResult();
    sendProgress.value = 10;
    sendProgress.hidden = false;
    saySend(M.preparing);
    try {
      render();
      // One copy for every size, and of the areas: they stay editable while it encodes.
      const hidden = zones.filter((z) => z.on).map((z) => ({ ...z }));
      const shot = document.createElement('canvas');
      shot.width = preview.width;
      shot.height = preview.height;
      shot.getContext('2d').drawImage(preview, 0, 0);
      const out = [];
      for (let i = 0; i < SIZES.length; i++) {
        const px = SIZES[i];
        const c = scaled(shot, px);
        out.push({ px, w: c.width, h: c.height, blob: await cleanJpeg(c, QUALITY[i]) });
        sendProgress.value = 25 + (i + 1) * 15;
      }
      const areas = JSON.stringify(hidden);
      const already = largeSent?.file === openFile && largeSent.areas === areas;
      const large = already ? largeSent.large : await makeLarge(openFile, shot, hidden);
      if (M.canSend) {
        if (!already) largeSent = { file: openFile, areas, large, token: null };
        await send(out, asked, largeSent);
      } else {
        showResult(out, large, asked.target ?? 'novo-posto');
        saySend(M.ready);
      }
    } catch (err) {
      saySendError(err.message === 'metadata' ? M.notClean : M.failed);
    } finally {
      sendProgress.hidden = true;
      if (button) button.disabled = false;
      submitButton.hidden = sent;
      busy = false;
      showQueue();
      if (sent) (nextButton.hidden ? anotherLink : nextButton).focus();
    }
  });

  // The large file, on its own and before the photo. If it cannot be sent, the
  // photo goes without it.
  async function sendLarge(kept) {
    if (!kept.large || kept.token) return;
    const r = await fetch('/api/v1/photos/large', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: kept.large.blob, signal: AbortSignal.timeout(LARGE_TIMEOUT_MS) }).catch(() => null);
    kept.token = r?.ok ? (await r.json().catch(() => null))?.large ?? null : null;
  }

  async function send(out, asked, kept) {
    sendProgress.removeAttribute('value');
    saySend(M.sending);
    const turnstile = () => form.querySelector('[name="cf-turnstile-response"]')?.value ?? '';
    // Before the large file: no use sending it without this.
    if (!turnstile()) return saySendError(M.errors.turnstile);
    await sendLarge(kept);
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
    // Turnstile puts its token in a hidden input inside the form. Tokens are
    // single use, so the widget is reset after every attempt. Read again: it
    // lasts 5 minutes, and the large file may have taken some of them.
    const token = turnstile();
    if (!token) return saySendError(M.errors.turnstile);
    body.append('turnstile', token);
    let r;
    try {
      r = await fetch('/api/v1/photos', { method: 'POST', body });
    } catch {
      return saySendError(M.errors.upload_failed);
    } finally {
      window.turnstile?.reset();
    }
    if (r.ok) {
      sent = true;
      largeSent = null;
      // It names the station before this one.
      previousBox.hidden = true;
      // Too late to swap it.
      say(photoSmall, '');
      sentFiles.add(queue[current]);
      const body = await r.json().catch(() => ({}));
      const finalStation = body.station ?? asked.station;
      if (body.station && asked.new_station) {
        const sameDraft = draftStation
          && draftStation.name === asked.new_station.name
          && (draftStation.ref ?? null) === (asked.new_station.ref ?? null)
          && draftStation.lat === asked.new_station.lat
          && draftStation.lon === asked.new_station.lon;
        const created = { id: body.station, name: asked.new_station.name, lat: asked.new_station.lat, lon: asked.new_station.lon };
        lastStation = created;
        if (sameDraft) {
          draftStation = null;
          station = body.station;
          stationPos = created;
          updateDraftBanner();
          const q = `posto=${encodeURIComponent(body.station)}`;
          history.replaceState(null, '', `${location.pathname}?${q}`);
          setLangLinks(q);
        }
      } else if (stationPos && stationPos.id === asked.station) {
        lastStation = stationPos;
      }
      // Another photo of what was just sent, not the home page (issue #185).
      // It says so: the station comes chosen, even for a photo without GPS.
      say(anotherLink, asked.location ? M.anotherLocal : M.another);
      anotherLink.href = anotherHref(location.pathname, {
        ...asked,
        station: finalStation,
        target: asked.target ?? finalStation,
      });
      // And the station's page, to see how the photo landed (issue #190).
      const stationHref = stationPageHref(location.pathname, finalStation);
      stationPageLink.href = stationHref ?? '#';
      stationPageLink.hidden = !stationHref;
      $('sent-links').hidden = false;
      showResult(out, kept.token ? kept.large : null);
      saySend(body.status === 'published' ? M.sentPublished : M.sent);
      return;
    }
    const code = await r.json().then((j) => j.error).catch(() => null);
    // The server no longer has the large file: the next try sends it again.
    if (code === 'bad_large') {
      kept.token = null;
      return saySendError(M.errors.upload_failed);
    }
    saySendError(M.errors[code] ?? M.errors.other);
  }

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

  // ---- Face detection (public/detect.js) ----

  let detectRun = 0;

  async function detect() {
    if (!base) return;
    const mine = ++detectRun;
    detectButton.disabled = true;
    detectProgress.removeAttribute('value');
    detectProgress.hidden = false;
    say(detectStatus, M.detecting);
    try {
      const { detectFaces } = await import('./detect.js');
      const faces = await detectFaces(base);
      if (mine !== detectRun) return;
      // Replace the earlier suggestions, keep what the person drew.
      zones = zones.filter((z) => !z.auto).concat(faces.map((f) => ({ ...f, on: true, auto: true })));
      detected = true;
      render();
      renderZones();
      say(detectStatus, faces.length === 0 ? M.detectedNone : faces.length === 1 ? M.detectedOne : fill(M.detected, { n: faces.length }));
    } catch {
      if (mine === detectRun) say(detectStatus, M.detectFailed);
    } finally {
      if (mine === detectRun) {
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
  // Set by the place search, shown once in front of the next map status.
  let placeNote = '';
  const sayMap = (text) => { say(mapStatus, placeNote ? `${placeNote} ${text}` : text); placeNote = ''; };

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
      if (!mapBox.hidden) map.invalidateSize();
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
    const start = meta?.lat != null ? [meta.lat, meta.lon] : stationPos ? [stationPos.lat, stationPos.lon] : PT_CENTER;
    map = L.map('map', { zoomControl: true }).setView(start, start === PT_CENTER ? 7 : 16);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(map);
    markers = L.layerGroup().addTo(map);
    map.on('moveend', () => mapStations(L));
    mapStations(L);
  });

  async function mapStations(L) {
    const mine = ++mapLookup;
    if (map.getZoom() < MAP_MIN_ZOOM) {
      markers.clearLayers();
      return sayMap(M.mapZoom);
    }
    const c = map.getCenter();
    const b = map.getBounds();
    const radius = Math.min(5000, Math.ceil(map.distance(c, b.getNorthEast())));
    // Rounded like the photo's GPS: the URL is all the logs see.
    const path = `/api/v1/stations?lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}&radius=${radius}&limit=50`;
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
      m.on('click', () => preset(s.id, M.preset));
      markers.addLayer(m);
    }
    sayMap(fill(M.mapStations, { n: rows.length }));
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
      // mapStations (on the moveend this causes) puts the place name in front.
      placeNote = fill(M.placeFound, { name: hit.name });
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
      (p) => map.setView([p.coords.latitude, p.coords.longitude], 17),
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
    const start = nsPin
      ? [nsPin.lat, nsPin.lon]
      : meta?.lat != null && inPortugal(meta.lat, meta.lon)
        ? [meta.lat, meta.lon]
        : PT_CENTER;
    const zoom = nsPin || (meta?.lat != null && inPortugal(meta.lat, meta.lon)) ? 17 : 7;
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
      openNewStationPanel(draftStation);
    });
  }

  if (draftEditLink && nsPanel) {
    draftEditLink.addEventListener('click', (e) => {
      // If a photo is already open, edit inline so the photo queue is preserved.
      if (!base || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      openNewStationPanel(draftStation);
    });
  }

  if (draftDiscardLink) {
    draftDiscardLink.addEventListener('click', (e) => {
      if (!base || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      draftStation = null;
      station = null;
      stationReady = false;
      updateDraftBanner();
      closeNewStationPanel();
      stationList.replaceChildren();
      stationsBox.hidden = true;
      history.replaceState(null, '', location.pathname);
      setLangLinks('');
      applyTarget();
      if (lastStation && meta?.lat == null) offerPrevious();
      else findNear();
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
      selectDraftStation({ name, ref: ref || null, lat: nsPin.lat, lon: nsPin.lon });
      closeNewStationPanel();
    });
  }

  if (nsCancelButton) nsCancelButton.addEventListener('click', closeNewStationPanel);
}
