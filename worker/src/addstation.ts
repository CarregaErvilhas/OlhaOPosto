// Adding a station by hand (Docs/arquitetura.md, *Postos adicionados
// manualmente*): someone searched for the station they photographed, did not
// find it (not in the NAP, not in OSM), and places it on the map with a name
// and, if they have one, a reference.
//
// A manual station is never created without a photo: this form only validates
// the details and sends the person to the upload page with a draft station.
// The row (MAN-XXXXXXXXXX, source 'manual', status 'active') is only written
// to D1 when the first photo is actually submitted (src/photos.ts); if they
// leave without sending a photo, nothing is saved. Once created, it waits in
// src/manualqueue.ts until a moderator keeps it, rejects it or merges it into
// the NAP/OSM station that shows up.
import { currentUser, loginEnabled, page, sameOrigin, type AuthEnv, type SessionUser } from './auth.ts';
import { BRAND, esc, layout, uploadPath, type Lang } from './pages.ts';
import { normalizeName } from './types.ts';
import { allowed, clientIp, type RateEnv } from './ratelimit.ts';

export const ADD_STATION_PATH = { pt: '/postos/adicionar', en: '/en/stations/add' } as const;
// One POST for both languages; the form says which page to go back to.
export const ADD_STATION_ACTION = '/postos/adicionar';
export const addStationPath = (lang: Lang, q?: string) => ADD_STATION_PATH[lang] + (q ? `?nome=${encodeURIComponent(q)}` : '');

// The country with its islands, as the home map draws it (public/mapsites.js,
// LIMITS): a pin outside it is a mistake, not a station.
export const MANUAL_LIMITS = { minLat: 28, maxLat: 44.5, minLon: -34, maxLon: -3.5 } as const;
// A person adds a few stations at most; a script makes more.
export const DAILY_MANUAL_LIMIT = 10;
export const MAX_STATION_NAME = 120;
export const MAX_STATION_REF = 120;

export interface ManualStationInput {
  name: string;
  ref: string | null;
  lat: number;
  lon: number;
}

export function inPortugal(lat: number, lon: number): boolean {
  return lat >= MANUAL_LIMITS.minLat && lat <= MANUAL_LIMITS.maxLat
    && lon >= MANUAL_LIMITS.minLon && lon <= MANUAL_LIMITS.maxLon;
}

export function validateManualStation(raw: {
  name?: unknown;
  ref?: unknown;
  lat?: unknown;
  lon?: unknown;
}): ManualStationInput | 'name' | 'long' | 'coords' | 'outside' {
  const name = typeof raw.name === 'string' ? normalizeName(raw.name) : '';
  const ref = typeof raw.ref === 'string' ? normalizeName(raw.ref) : '';
  if (name.length > MAX_STATION_NAME || ref.length > MAX_STATION_REF) return 'long';
  if (!name) return 'name';
  const lat = typeof raw.lat === 'number'
    ? raw.lat
    : typeof raw.lat === 'string' && raw.lat.trim() !== '' ? Number(raw.lat.trim()) : NaN;
  const lon = typeof raw.lon === 'number'
    ? raw.lon
    : typeof raw.lon === 'string' && raw.lon.trim() !== '' ? Number(raw.lon.trim()) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'coords';
  if (!inPortugal(lat, lon)) return 'outside';
  return { name, ref: ref || null, lat, lon };
}

export function uploadNewStationPath(lang: Lang, s: ManualStationInput): string {
  const q = new URLSearchParams({ novo: '1', nome: s.name, lat: String(s.lat), lon: String(s.lon) });
  if (s.ref) q.set('ref', s.ref);
  return `${uploadPath(lang)}?${q}`;
}

export function editNewStationPath(lang: Lang, s: ManualStationInput): string {
  const q = new URLSearchParams({ nome: s.name, lat: String(s.lat), lon: String(s.lon) });
  if (s.ref) q.set('ref', s.ref);
  return `${ADD_STATION_PATH[lang]}?${q}`;
}

export function presetNewStation(params: URLSearchParams): ManualStationInput | null {
  if (params.get('novo') !== '1') return null;
  const v = validateManualStation({
    name: params.get('nome') ?? '',
    ref: params.get('ref') ?? '',
    lat: params.get('lat') ?? '',
    lon: params.get('lon') ?? '',
  });
  return typeof v === 'string' ? null : v;
}

const T = {
  pt: {
    title: 'Adicionar posto',
    desc: `Adicionar ao ${BRAND} um posto que não está no NAP nem no OpenStreetMap.`,
    intro: 'Procura a morada para centrar o mapa e coloca o pino no posto. No passo seguinte envias a foto do posto — sem foto, o posto é descartado e não fica criado. Um moderador revê os postos adicionados assim.',
    login: 'Para adicionar um posto, inicia sessão com a tua conta OpenStreetMap.',
    loginButton: 'Iniciar sessão com o OpenStreetMap',
    loginOff: 'O início de sessão ainda não está disponível.',
    nameLabel: 'Nome do posto',
    nameHint: 'O nome pelo qual o conheces: o do carregador, do local ou da rua.',
    refLabel: 'Referência (opcional)',
    refHint: 'Um código MOBI.E, o código do carregador, o nome do operador ou outra referência que ajude a encontrá-lo.',
    placeLabel: 'Centrar o mapa numa morada',
    placeHint: 'Morada, localidade ou coordenadas GPS (38.72, -9.14). A morada é procurada no Nominatim do OpenStreetMap; as coordenadas são lidas no teu dispositivo.',
    placeButton: 'Procurar',
    nearMe: 'Ir para a minha localização',
    mapLabel: 'Mapa. Toca no lugar do posto para pôr o pino.',
    mapNote: 'O mapa carrega os mosaicos do OpenStreetMap, que recebe o teu endereço IP, como qualquer site que os mostre.',
    pinHint: 'Toca no mapa (ou arrasta o pino) para marcar o posto.',
    pinCenter: 'Pôr pino no centro do mapa',
    submit: 'Continuar para enviar foto',
    cancel: 'Cancelar',
    back: 'Voltar ao envio',
    errors: {
      name: 'Escreve o nome do posto.',
      long: 'O nome ou a referência é demasiado longo.',
      coords: 'Marca o posto no mapa.',
      outside: 'Esse ponto fica fora do mapa de Portugal.',
      limit: 'Já adicionaste demasiados postos hoje. Tenta outra vez amanhã.',
      rate: 'Demasiados pedidos: tenta outra vez daqui a um minuto.',
      bad: 'Pedido inválido.',
      failed: 'Não foi possível guardar o posto. Tenta outra vez.',
    } as Record<string, string>,
    js: {
      loading: 'A abrir o mapa…',
      failed: 'Não foi possível abrir o mapa. Recarrega a página para tentar de novo.',
      searching: 'A procurar o local…',
      locating: 'A procurar a tua localização…',
      locateFailed: 'Não foi possível saber a tua localização.',
      placeCentred: 'Mapa centrado. Toca no sítio do posto para pôr o pino.',
      outside: 'Esse ponto fica fora do mapa de Portugal.',
      notFound: 'Não encontrei esse local. Tenta uma morada mais simples.',
      placeFailed: 'A pesquisa de moradas não respondeu. Podes pôr o pino no mapa à mão.',
      noCoords: 'Marca o posto no mapa antes de o adicionar.',
      pinAt: 'Pino em',
    },
  },
  en: {
    title: 'Add a station',
    desc: `Add to ${BRAND} a station that is not in the NAP or OpenStreetMap.`,
    intro: 'Search an address to centre the map and put the pin on the station. Next you send a photo of the station — without a photo, the station is discarded and not created. A moderator reviews stations added this way.',
    login: 'To add a station, sign in with your OpenStreetMap account.',
    loginButton: 'Sign in with OpenStreetMap',
    loginOff: 'Signing in is not available yet.',
    nameLabel: 'Station name',
    nameHint: 'The name you know it by: the charger, the place or the street.',
    refLabel: 'Reference (optional)',
    refHint: 'A MOBI.E code, the charger code, the operator name or another reference that helps find it.',
    placeLabel: 'Centre the map on an address',
    placeHint: 'Address, town or GPS coordinates (38.72, -9.14). The address is looked up in OpenStreetMap’s Nominatim; coordinates are read on your device.',
    placeButton: 'Search',
    nearMe: 'Go to my location',
    mapLabel: 'Map. Tap the station’s spot to put the pin.',
    mapNote: 'The map loads its tiles from OpenStreetMap, which receives your IP address, like any site that shows them.',
    pinHint: 'Tap the map (or drag the pin) to mark the station.',
    pinCenter: 'Put pin at map centre',
    submit: 'Continue to upload photo',
    cancel: 'Cancel',
    back: 'Back to upload',
    errors: {
      name: 'Write the station’s name.',
      long: 'The name or the reference is too long.',
      coords: 'Mark the station on the map.',
      outside: 'That point is outside the map of Portugal.',
      limit: 'You have added too many stations today. Try again tomorrow.',
      rate: 'Too many requests: try again in a minute.',
      bad: 'Invalid request.',
      failed: 'Could not save the station. Try again.',
    } as Record<string, string>,
    js: {
      loading: 'Opening the map…',
      failed: 'Could not open the map. Reload the page to try again.',
      searching: 'Looking for the place…',
      locating: 'Finding your location…',
      locateFailed: 'Could not get your location.',
      placeCentred: 'Map centred. Tap the station’s spot to put the pin.',
      outside: 'That point is outside the map of Portugal.',
      notFound: 'I could not find that place. Try a simpler address.',
      placeFailed: 'The address search did not answer. You can put the pin on the map by hand.',
      noCoords: 'Mark the station on the map before adding it.',
      pinAt: 'Pin at',
    },
  },
};

export interface AddStationView {
  user: SessionUser | null;
  enabled: boolean;
  error?: string;
  name?: string;
  ref?: string;
  lat?: number;
  lon?: number;
}

export function addStationPage(lang: Lang, p: AddStationView): string {
  const t = T[lang];
  const kept = new URLSearchParams();
  if (p.name) kept.set('nome', p.name);
  if (p.ref) kept.set('ref', p.ref);
  if (p.lat !== undefined && p.lon !== undefined && Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
    kept.set('lat', String(p.lat));
    kept.set('lon', String(p.lon));
  }
  const suffix = kept.size ? `?${kept}` : '';
  const here = ADD_STATION_PATH[lang] + suffix;
  const err = p.error ? t.errors[p.error] : undefined;
  const errHtml = err ? `<p class="notice" role="alert">${esc(err)}</p>` : '';
  let body: string;
  if (!p.user) {
    body = `<h1>${t.title}</h1>
<p>${t.intro}</p>
${errHtml}
${p.enabled
    ? `<p>${t.login}</p>
<p><a class="button" href="/auth/osm/login?next=${encodeURIComponent(here)}">${t.loginButton}</a></p>`
    : `<p>${t.loginOff}</p>`}
<p><a href="${uploadPath(lang)}">${t.back}</a></p>`;
  } else {
    body = `<h1>${t.title}</h1>
<p>${t.intro}</p>
${errHtml}
<form method="post" action="${ADD_STATION_ACTION}" id="add-station-form" class="add-station-form">
<input type="hidden" name="lang" value="${lang}">
<div class="field">
  <label for="station-name">${t.nameLabel}</label>
  <input id="station-name" name="name" required maxlength="${MAX_STATION_NAME}" autocomplete="off" value="${esc(p.name ?? '')}" aria-describedby="station-name-hint">
  <p id="station-name-hint" class="hint">${t.nameHint}</p>
</div>
<div class="field">
  <label for="station-ref">${t.refLabel}</label>
  <input id="station-ref" name="ref" maxlength="${MAX_STATION_REF}" autocomplete="off" value="${esc(p.ref ?? '')}" aria-describedby="station-ref-hint">
  <p id="station-ref-hint" class="hint">${t.refHint}</p>
</div>
<div class="place-search">
  <label for="place-q">${t.placeLabel}</label>
  <div class="search-row">
    <input id="place-q" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-describedby="place-q-hint">
    <button type="button" id="place-go" class="button">${t.placeButton}</button>
  </div>
  <p id="place-q-hint" class="hint">${t.placeHint}</p>
  <p class="zone-tools"><button type="button" id="place-near" class="button secondary" hidden>${t.nearMe}</button></p>
</div>
<p class="hint">${t.mapNote}</p>
<div id="add-map" class="map" role="region" aria-label="${esc(t.mapLabel)}"></div>
<p class="zone-tools"><button type="button" id="pin-center" class="button secondary" hidden>${t.pinCenter}</button></p>
<p id="pin-hint" class="hint">${t.pinHint}</p>
<p id="pin-at" class="hint" aria-live="polite"></p>
<input type="hidden" id="station-lat" name="lat" value="${p.lat ?? ''}">
<input type="hidden" id="station-lon" name="lon" value="${p.lon ?? ''}">
<p id="map-status" class="status" role="status"></p>
<p class="zone-tools"><button type="submit" class="button">${t.submit}</button>
<a class="button secondary" href="${uploadPath(lang)}">${t.cancel}</a></p>
</form>
<script type="application/json" id="add-station-msg">${JSON.stringify({ lang, ...t.js }).replace(/</g, '\\u003c')}</script>`;
  }
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.desc,
    noindex: true,
    switchTo: { pt: ADD_STATION_PATH.pt + suffix, en: ADD_STATION_PATH.en + suffix },
    module: p.user ? '/addstation.js' : undefined,
    body: `<div class="upload-page">\n${body}\n</div>`,
  });
}

// GET /postos/adicionar and /en/stations/add.
export async function addStationHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const enabled = loginEnabled(env);
  const user = enabled ? await currentUser(request, env).catch(() => null) : null;
  const params = new URL(request.url).searchParams;
  const name = normalizeName(params.get('nome') ?? '').slice(0, MAX_STATION_NAME);
  const ref = normalizeName(params.get('ref') ?? '').slice(0, MAX_STATION_REF);
  const rawLat = (params.get('lat') ?? '').trim();
  const rawLon = (params.get('lon') ?? '').trim();
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  const kept = rawLat !== '' && rawLon !== '' && Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : {};
  return page(lang, addStationPage(lang, { user, enabled, name, ref, ...kept, error: params.get('erro') ?? undefined }), 200, headers);
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });

// A random id in our own namespace, never a NAP or OSM one.
export function manualStationId(random = crypto.randomUUID()): string {
  return `MAN-${random.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}

// POST /postos/adicionar: validate the station details and send the person to
// the upload page with a draft station. Nothing is written to D1 here: the
// station is only created atomically when the first photo is submitted
// (src/photos.ts), so abandoning the upload leaves no photoless station behind.
export async function addStationAction(
  request: Request, env: AuthEnv & RateEnv, now = new Date(),
): Promise<Response> {
  if (!sameOrigin(request)) return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return new Response('bad request', { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${ADD_STATION_PATH[lang]}?${q}`);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(ADD_STATION_PATH[lang])}`);
  const name = normalizeName(String(form.get('name') ?? ''));
  const ref = normalizeName(String(form.get('ref') ?? ''));
  const rawLat = String(form.get('lat') ?? '').trim();
  const rawLon = String(form.get('lon') ?? '').trim();
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  const hasCoords = rawLat !== '' && rawLon !== '' && Number.isFinite(lat) && Number.isFinite(lon);
  const keep = new URLSearchParams();
  if (name) keep.set('nome', name.slice(0, MAX_STATION_NAME));
  if (ref) keep.set('ref', ref.slice(0, MAX_STATION_REF));
  if (hasCoords) {
    keep.set('lat', String(lat));
    keep.set('lon', String(lon));
  }
  const failWith = (code: string) => {
    const q = new URLSearchParams(keep);
    q.set('erro', code);
    return back(q.toString());
  };
  const ip = clientIp(request);
  if (!(await allowed(env.UPLOAD_LIMIT, user.id)) || (ip && !(await allowed(env.UPLOAD_LIMIT, `ip:${ip}`)))) {
    return failWith('rate');
  }
  const valid = validateManualStation({ name, ref, lat: rawLat, lon: rawLon });
  if (typeof valid === 'string') return failWith(valid);
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  // Fail fast if the daily cap is already full (re-enforced atomically when
  // the photo is actually submitted in src/photos.ts).
  let count: { n: number } | null;
  try {
    count = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM stations WHERE source = 'manual' AND added_by = ? AND added_at >= ? AND status != 'failed'`,
    ).bind(user.id, dayStart).first<{ n: number }>();
  } catch (err) {
    console.error('add station cap check failed:', err);
    return failWith('failed');
  }
  if ((count?.n ?? 0) >= DAILY_MANUAL_LIMIT) return failWith('limit');
  return redirect(uploadNewStationPath(lang, valid));
}
