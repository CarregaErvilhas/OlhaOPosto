// olh'o'posto Worker (olhaoposto.ocarroeletrico.com): the station pages, the
// read-only API and sign-in with OpenStreetMap (auth.ts). Fonts, CSS and icons in public/ are Workers static assets,
// served before this code runs. Static photo links are served by the R2
// bucket on pictures.ocarroeletrico.com, never by this Worker (Docs/arquitetura.md).
import { homeCsp } from './homemap.ts';
import { LOCATION_ID, getLocation, locationBody, locationHitBody, locationIdOf, locationMessages, locationPage, locationPath, nearLocations, searchLocations } from './locations.ts';
import { ROLE_ACTION, setRole, usersHtml } from './admin.ts';
import { decisionsHtml } from './decisions.ts';
import { OWN_THUMB_PREFIX, ownThumbnail, uploadsHtml } from './uploads.ts';
import { BULK_ACTION, DECIDE_ACTION, STAGING_PREFIX, approveMany, decide, stagingImage } from './moderation.ts';
import { NOT_SAME_ACTION, inboxHtml, inboxReturn, markNotSame, movedToInbox } from './inbox.ts';
import { afterMerges } from './construction.ts';
import { movePhoto, syncMoveTags } from './move.ts';
import { dropOrphans } from './galleries.ts';
import { relocatePhotos } from './relocate.ts';
import { ALIAS_ACTION, getStationAlias, rekey } from './aliases.ts';
import { ALERTS_JSON, alertsJson } from './alerts.ts';
import { ACCOUNT_ACTION, accountAction, accountHtml } from './account.ts';
import { callback, login, logout } from './auth.ts';
import { apiCaller, canChooseMain } from './tokens.ts';
import { APP_AUTH, APP_TOKEN, appAuthorize, appToken } from './appauth.ts';
import { submitPhoto, sweepIncoming, sweepLarge, sweepStaging, uploadHtml, uploadLarge, type PhotoEnv } from './photos.ts';
import { chooseMain, drainPurgeQueue } from './publish.ts';
import { syncCredits } from './credit.ts';
import { RETRY_AFTER, allowed, clientIp, appLimit, mcpLimit, type RateEnv } from './ratelimit.ts';
import { filterStations, findEvse, getStation, isD1Error, isD1QuotaError, listMainPhotos, nearStations, recentPhotoStations, searchStations, type Env } from './data.ts';
import { deletePhoto, getPhoto, optionalCaller } from './photoapi.ts';
import { loadPhotosExportBody, loadSitemapXml, readPhotosToken, readSitemapToken, refreshExports } from './exports.ts';
import { openApiSpec } from './openapi.ts';
import { noPhotoData, noPhotoPage } from './nophoto.ts';
import { ranking, type RankingRow } from './points.ts';
import { HOME_RECENT_MEMO, HOME_STATS_MEMO, MAIN_PHOTOS_MEMO, memo } from './memo.ts';
import { PLACE_TTL, creditMemoKey, locationMemoKey, stationMemoKey } from './placecache.ts';
import {
  PICTURES, SITE, evseChoicePage, homePage, messages, notFoundPage, rankingPage, rankingPath, searchPage, socketAnchor, stationPage, stationPath, tripPath, unavailablePage, type Lang,
} from './pages.ts';
import { privacyPage } from './privacy.ts';
import { helpPage } from './help.ts';
import { manualHtml } from './manual.ts';
import { termsPage } from './terms.ts';
import { groupPage } from './grupo.ts';
import { evseBody, mainPhotoBody, searchBody, stationBody } from './bodies.ts';
import { creditPage, getCredit } from './photopage.ts';
import { FILL_ACTION, PROMOTE_ACTION, fillMissing, promoteMain } from './mains.ts';
import { changesHtml } from './locationchanges.ts';
import {
  COMMENT_ACCEPT, COMMENT_DECIDE, COMMENT_DELETE, COMMENT_REPORT, COMMENT_SUBMIT, PAGE_COMMENTS, cachedComments, commentsAdminHtml, commentsBody, commentsSection,
  acceptCommentAnswer, commentByApi, decideComment, deleteComment, myCommentsHtml, purgeDeleted, reportComment, submitComment,
} from './comments.ts';
import {
  FEEDBACK_DELETE, FEEDBACK_SUBMIT, cachedStationFeedback, deleteFeedback, feedbackBody, feedbackChip, feedbackSection,
  myFeedbackHtml, purgeDeletedCheckins, socketIssueBadge, submitFeedback,
} from './feedback.ts';
import { FLAG_CLOSE, FLAG_MOVE, FLAG_SUBMIT, closeFlag, flagHtml, moveFlagged, submitFlag } from './flags.ts';
import { PLACE_MAIN_ACTION, PLACE_MOVE_ACTION, PLACE_REMOVE_ACTION, movePlacePhotos, placePhotosHtml, promotePlaceMain, removePlacePhoto } from './placephotos.ts';
import { REDRAWN_ACTION, confirmRedrawn, getLocationAlias } from './locationaliases.ts';
import { DISSOLVED_ACTION, moveDissolved } from './dissolved.ts';
import { currentUser } from './auth.ts';
import { canModerate } from './moderation.ts';
import { blurHtml, blurPhoto, continueBlur, finishBlurs, sweepBlurred } from './blur.ts';
import { TAKEDOWN_DECIDE, decideTakedown, reconcile, submitTakedown, takedownHtml, type TakedownEnv } from './takedown.ts';
import { SITES_CRON, readHomeStats, refreshSites, sitesResponse, type SitesEnv } from './sites.ts';
import { runTasks } from './tasks.ts';
import { ADD_STATION_ACTION, ADD_STATION_PATH, addStationAction, addStationHtml } from './addstation.ts';
import { MANUAL_KEEP_ACTION, MANUAL_REJECT_ACTION, keepManualStation, rejectManualStation } from './manualqueue.ts';
import { isMcpPath } from './mcp.ts';
import { readCappedText } from './http.ts';
import type { OAuthEnv } from './oauth.ts';

// The MCP server and its OAuth provider load only when used: the provider
// imports cloudflare:workers, which the tests (under Node) cannot load.
const oauth = () => import('./oauth.ts');
const agentGrants = async (env: OAuthEnv) => (env.OAUTH_KV ? (await oauth()).agentGrants(env) : undefined);
import {
  API_MAX_RESULTS, compactCode, ftsQuery, locationQuery, hasFilters, isPublic, MAX_QUERY, NEAR_MAX_M, osmStationId, parseFilters, parseNear, STATION_ID,
} from './types.ts';

// The API is for apps and agents, not for search results.
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'x-robots-tag': 'noindex',
  'x-content-type-options': 'nosniff',
};

// The pages load nothing from third parties: fonts, CSS and script are ours,
// and images can only come from the static photo links.
const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'none'; style-src 'self'; font-src 'self'; script-src 'self'; " +
    // connect-src: the alert bell's count (src/alerts.ts, public/alerts.js).
    "connect-src 'self'; img-src 'self' https://pictures.ocarroeletrico.com; manifest-src 'self'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(self)',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-opener-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000',
  // For agents: what the site, the API and the MCP server offer.
  link: '</llms.txt>; rel="describedby"; type="text/markdown"',
};

// The upload page also asks our API for stations (connect-src; also the
// HEIC decoder and the face and number plate models, fetched from /vendor/ and /models/),
// shows the prepared photo from a blob: URL, loads Turnstile (its script and
// its iframe), compiles WebAssembly (libheif for HEIC, MediaPipe for faces and plates:
// 'wasm-unsafe-eval' allows compiling wasm, not eval of JavaScript) and,
// only when the person opens the map, shows OpenStreetMap tiles and, when
// they search an address there, asks Nominatim. The photos a place already
// has come from pictures.* and, the ones that are not a main photo, from
// Panoramax. Only that page gets these.
const PANORAMAX_IMAGES = 'https://panoramax.ocarroeletrico.com';
const UPLOAD_HEADERS = {
  ...HTML_HEADERS,
  'content-security-policy': HTML_HEADERS['content-security-policy']
    .replace("img-src 'self'", `img-src 'self' blob: https://tile.openstreetmap.org ${PANORAMAX_IMAGES}`)
    // The map's place search asks Nominatim for addresses (public/nominatim.js).
    .replace("connect-src 'self'", "connect-src 'self' https://nominatim.openstreetmap.org")
    .replace("default-src 'none';", "default-src 'none'; frame-src https://challenges.cloudflare.com;")
    .replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com"),
};

// The page that blurs a published photo and the one with the waiting photos look
// for number plates in them, with the same library as the upload page and
// nothing else of it.
const PLATES_HEADERS = {
  ...HTML_HEADERS,
  'content-security-policy': HTML_HEADERS['content-security-policy'].replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"),
};

// The add-station page has the Leaflet map (OpenStreetMap tiles) and the
// address search (Nominatim), like the upload page's map, and nothing else.
const ADD_STATION_HEADERS = {
  ...HTML_HEADERS,
  'content-security-policy': HTML_HEADERS['content-security-policy']
    .replace("img-src 'self'", "img-src 'self' https://tile.openstreetmap.org")
    .replace("connect-src 'self'", "connect-src 'self' https://nominatim.openstreetmap.org"),
};

// The removal form loads Turnstile, like the upload page, and nothing else.
const TURNSTILE_HEADERS = {
  ...HTML_HEADERS,
  'content-security-policy': HTML_HEADERS['content-security-policy']
    .replace("default-src 'none';", "default-src 'none'; frame-src https://challenges.cloudflare.com;")
    .replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com"),
};

// The credit page may show a published photo that is not the main one, which
// only Panoramax serves (the sizes in pictures.* are the main photos').
const CREDIT_HEADERS = {
  ...HTML_HEADERS,
  'content-security-policy': HTML_HEADERS['content-security-policy']
    .replace("img-src 'self'", `img-src 'self' ${PANORAMAX_IMAGES}`),
};

// 429 from the request limits (src/ratelimit.ts): JSON for the API, a short
// bilingual line for pages (the page may be the OSM callback, with no language).
function tooMany(pathname: string): Response {
  const headers = { 'cache-control': 'no-store', 'retry-after': RETRY_AFTER };
  if (pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: 'rate_limited' }), {
      status: 429, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
    });
  }
  return new Response('Demasiados pedidos: tenta outra vez daqui a um minuto.\nToo many requests: try again in a minute.\n', {
    status: 429, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' },
  });
}

// Public HTML pages and live place JSON: browsers revalidate on each visit so
// newly approved or changed photos show up without a hard refresh, while the
// Worker's memo (src/memo.ts, purged by forgetPhoto) absorbs repeat D1 reads.
const PAGE_CACHE = 'public, no-cache';

function json(body: unknown, status = 200, cache = 'public, max-age=300'): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, 'cache-control': cache } });
}

function html(lang: Lang, body: string, status = 200, cache = PAGE_CACHE): Response {
  return new Response(body, {
    status,
    headers: { ...HTML_HEADERS, 'content-language': lang === 'pt' ? 'pt-PT' : 'en', 'cache-control': cache },
  });
}

const pageNotFound = (lang: Lang, what: string) => html(lang, notFoundPage(lang, what), 404, 'public, max-age=60');
const notFound = () => json({ error: 'not_found' }, 404, 'public, max-age=60');

function param(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

// A redirect the browser can follow from another site (the postos site asks
// these live): CORS on the 301 too, it is checked before following.
const movedJson = (location: string) =>
  new Response(null, { status: 301, headers: { location, 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });

const cachedStation = (env: Env, id: string, origin: string) =>
  memo(origin, stationMemoKey(id), PLACE_TTL, async () => {
    const alias = await getStationAlias(env, id);
    return alias ? { alias } : { found: await getStation(env, id) };
  });

const cachedLocation = (env: Env, id: string, origin: string) =>
  memo(origin, locationMemoKey(id), PLACE_TTL, async () => {
    const found = await getLocation(env, id);
    const alias = found?.location.status === 'dissolved' ? await getLocationAlias(env, id) : null;
    return { found, alias };
  });

// GET /api/v1/stations/{id}. The alias and the station are kept a few
// minutes in this data centre (src/placecache.ts): the postos site asks for
// it each time someone opens a station there, and stationHtml shares the memo.
// The location's photos come from the location's own memo, which every change
// to one of them already purges: kept in the station's, a new photo would
// leave the other stations of the location behind.
async function stationJson(env: Env, id: string, url: URL): Promise<Response> {
  const got = await cachedStation(env, id, url.origin);
  if ('alias' in got && got.alias) return movedJson(`/api/v1/stations/${encodeURIComponent(got.alias)}`);
  const found = 'found' in got ? got.found : null;
  if (!found) return notFound();
  const at = found.station.location_id ? (await cachedLocation(env, found.station.location_id, url.origin)).found : null;
  return json(stationBody(found, at), 200, PAGE_CACHE);
}


// GET /api/v1/stations/{id}/comments: the published comments (src/comments.ts),
// for the postos site and other apps. An old id answers 301 like the station.
async function commentsJson(env: Env, id: string, url: URL): Promise<Response> {
  const alias = await getStationAlias(env, id);
  if (alias) {
    // CORS on the redirect too: the browser checks it before following.
    return new Response(null, { status: 301, headers: { location: `/api/v1/stations/${encodeURIComponent(alias)}/comments${url.search}`, 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  }
  const s = await env.DB.prepare(`SELECT source, status FROM stations WHERE id = ?`).bind(id).first<{ source: string; status: string }>();
  if (!s || !isPublic(s)) return notFound();
  return json(await commentsBody(url.origin, env, { kind: 'station', id }, url.searchParams.get('limit')), 200, 'public, max-age=300');
}

// GET /api/v1/locations/{id}/comments, the same for a location.
async function locationCommentsJson(env: Env, id: string, url: URL): Promise<Response> {
  const got = await cachedLocation(env, id, url.origin);
  if (got.alias) return movedJson(`/api/v1/locations/${encodeURIComponent(got.alias)}/comments${url.search}`);
  if (!got.found) return notFound();
  return json(await commentsBody(url.origin, env, { kind: 'location', id }, url.searchParams.get('limit')), 200, 'public, max-age=300');
}

// GET /api/v1/stations/{id}/feedback: ratings and recent check-ins (src/feedback.ts),
// for the postos site and other apps. Reuses the station memo for alias and
// visibility checks so repeat hits and postos detail opens cost zero extra D1 reads.
async function feedbackJson(env: Env, id: string, url: URL): Promise<Response> {
  const got = await cachedStation(env, id, url.origin);
  if ('alias' in got && got.alias) {
    return new Response(null, { status: 301, headers: { location: `/api/v1/stations/${encodeURIComponent(got.alias)}/feedback`, 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  }
  const found = 'found' in got ? got.found : null;
  if (!found || !isPublic(found.station)) return notFound();
  return json(await feedbackBody(url.origin, env, id), 200, PAGE_CACHE);
}

// GET /api/v1/locations/{id}, kept like a station (src/placecache.ts).
async function locationJson(env: Env, id: string, url: URL): Promise<Response> {
  const got = await cachedLocation(env, id, url.origin);
  if (got.alias) return movedJson(`/api/v1/locations/${encodeURIComponent(got.alias)}`);
  return got.found ? json(locationBody(got.found), 200, PAGE_CACHE) : notFound();
}

function locationHtml(lang: Lang) {
  return async (env: Env, id: string, url?: URL): Promise<Response> => {
    const got = await cachedLocation(env, id, url?.origin ?? SITE);
    if (got.alias) return new Response(null, { status: 301, headers: { location: locationPath(lang, got.alias), 'cache-control': 'no-store' } });
    const found = got.found;
    if (!found) return pageNotFound(lang, locationMessages(lang).noLocation(id));
    const target = { kind: 'location', id } as const;
    const comments = commentsSection(lang, target, await cachedComments(url?.origin ?? SITE, env, target, PAGE_COMMENTS), {
      msg: url?.searchParams.get('comentario'), closed: found.location.status !== 'active',
    });
    const res = html(lang, locationPage(lang, found, comments));
    // Panoramax only on a page that loads from it (thumbnails of the other
    // photos, or the main one in the lightbox), as on the station page.
    if (found.photos.length || found.main?.panoramax_id) {
      res.headers.set('content-security-policy',
        HTML_HEADERS['content-security-policy'].replace("img-src 'self'", `img-src 'self' ${PANORAMAX_IMAGES}`));
    }
    return res;
  };
}

// GET /api/v1/photos/{id}. A published photo is public; its author and the
// moderators also read the others, so nothing cached for them is shared.
async function photoJson(request: Request, env: Env, id: string): Promise<Response> {
  const user = request.headers.has('authorization') || request.headers.has('cookie') ? await optionalCaller(request, env) : null;
  const r = await getPhoto(env, id, user);
  if ('notFound' in r) return notFound();
  return json(r.photo, 200, r.private ? 'private, no-store' : 'public, max-age=300');
}

const MAX_PHOTO_BODY = 32 * 1024;

// DELETE /api/v1/photos/{id}: the author, or a moderator (src/photoapi.ts).
async function deletePhotoJson(request: Request, env: Env & TakedownEnv, id: string): Promise<Response> {
  const caller = await apiCaller(request, env, 'photos:write');
  if ('error' in caller) return json({ error: caller.error }, caller.status, 'no-store');
  let body: { reason?: unknown; note?: unknown } = {};
  let text: string | null;
  try { text = await readCappedText(request, MAX_PHOTO_BODY); } catch { return json({ error: 'bad_body' }, 400, 'no-store'); }
  if (text === null) return json({ error: 'payload_too_large' }, 413, 'no-store');
  if (text.trim()) {
    try { body = JSON.parse(text); } catch { return json({ error: 'bad_body' }, 400, 'no-store'); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad_body' }, 400, 'no-store');
  }
  const r = await deletePhoto(env, caller.user, id, body);
  return 'ok' in r ? json({ removed: true }, 200, 'no-store') : json({ error: r.error }, r.status, 'no-store');
}

// PATCH /api/v1/photos/{id} { category, target? }: a moderator moves a photo
// to another category or target (src/move.ts).
async function movePhotoJson(request: Request, env: Env & TakedownEnv, id: string): Promise<Response> {
  const caller = await apiCaller(request, env, 'photos:write');
  if ('error' in caller) return json({ error: caller.error }, caller.status, 'no-store');
  let text: string | null;
  try { text = await readCappedText(request, MAX_PHOTO_BODY); } catch { return json({ error: 'bad_body' }, 400, 'no-store'); }
  if (text === null) return json({ error: 'payload_too_large' }, 413, 'no-store');
  let body: { category?: unknown; target?: unknown };
  try { body = JSON.parse(text); } catch { return json({ error: 'bad_body' }, 400, 'no-store'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad_body' }, 400, 'no-store');
  const r = await movePhoto(env, caller.user, id, body);
  if ('ok' in r) {
    const { ok: _, ...moved } = r;
    return json({ moved: true, ...moved }, 200, 'no-store');
  }
  return json({ error: r.error, ...(r.candidates ? { candidates: r.candidates } : {}) }, r.status, 'no-store');
}

// The whole gallery, served from generation-keyed Cache API -> R2 (src/exports.ts)
// so PoP misses never scan D1 and an in-flight build can never refill a key
// invalidated by a concurrent takedown.
async function photosExportJson(request: Request, env: Env & RateEnv, ctx: ExecutionContext): Promise<Response> {
  const tok = await readPhotosToken(env.DB);
  const key = new Request(new URL(`/__export/photos/${tok.token}`, request.url));
  const hit = typeof caches === 'undefined' ? undefined : await caches.default.match(key);
  if (hit) return hit;
  if (!(await allowed(env.SEARCH_LIMIT, clientIp(request)))) return tooMany('/api/v1/photos.json');
  const loaded = await loadPhotosExportBody(env, ctx, tok);
  const res = new Response(loaded.body, { headers: { ...JSON_HEADERS, 'cache-control': 'public, max-age=86400' } });
  if (typeof caches !== 'undefined' && loaded.token) {
    ctx.waitUntil(caches.default.put(new Request(new URL(`/__export/photos/${loaded.token}`, request.url)), res.clone()));
  }
  return res;
}

async function evseJson(env: Env, raw: string): Promise<Response> {
  const results = await findEvse(env, raw);
  if (results.length === 0) return notFound();
  // The NAP does not promise one code per socket. When it repeats, say so and
  // list the candidates instead of picking one at random.
  if (results.length > 1) return json({ error: 'ambiguous', candidates: results.map(evseBody) }, 300);
  return json(evseBody(results[0]));
}

// How long the public D1 reads below are kept (src/memo.ts): the same five
// minutes the browser may already keep them.
const PUBLIC_D1_TTL = 300;

// Every published main photo, for sites that copy the thumbnails with their
// credit (the NAP dashboard reads this every 6 hours). A few hundred rows at most
// for a long while; the five minutes of browser cache match the other JSON.
// Public and unauthenticated: the rows are kept for those same five minutes
// (src/memo.ts), so a burst of requests reads D1 once, not once per hit. A
// takedown purges that copy (src/takedown.ts).
async function mainPhotosJson(env: Env, url: URL): Promise<Response> {
  const rows = await memo(url.origin, MAIN_PHOTOS_MEMO, PUBLIC_D1_TTL, () => listMainPhotos(env));
  return json({
    license: 'CC-BY-SA-4.0',
    photos: rows.map(mainPhotoBody),
  });
}

async function homeHtml(lang: Lang, env: Env, url: URL): Promise<Response> {
  const statsP = memo(url.origin, HOME_STATS_MEMO, PUBLIC_D1_TTL, () => readHomeStats(env as SitesEnv))
    .catch((err) => { console.error('homeHtml stats failed:', err); return null; });
  try {
    const [recent, stats] = await Promise.all([
      memo(url.origin, HOME_RECENT_MEMO, PUBLIC_D1_TTL, () => recentPhotoStations(env)),
      statsP,
    ]);
    const res = html(lang, homePage(lang, recent, false, stats));
    // The basemap and the map's worker only here (src/homemap.ts); the Panoramax
    // host only when there are thumbnails to show.
    const base = recent.length ? CREDIT_HEADERS : HTML_HEADERS;
    res.headers.set('content-security-policy', homeCsp(base['content-security-policy']));
    return res;
  } catch (err) {
    // D1 unavailable (e.g. daily free-tier limit exceeded): serve the full
    // home page in light mode so the R2-backed interactive map keeps working.
    console.error('homeHtml fallback to light mode:', err);
    const stats = await statsP;
    const res = html(lang, homePage(lang, [], isD1QuotaError(err) ? 'quota' : 'down', stats), 200, 'no-store');
    res.headers.set('content-security-policy', homeCsp(HTML_HEADERS['content-security-policy']));
    return res;
  }
}

function stationHtml(lang: Lang) {
  return async (env: Env, id: string, url?: URL): Promise<Response> => {
    const origin = url?.origin ?? SITE;
    const got = await cachedStation(env, id, origin);
    if ('alias' in got && got.alias) return new Response(null, { status: 301, headers: { location: stationPath(lang, got.alias), 'cache-control': 'no-store' } });
    const found = 'found' in got ? got.found : null;
    if (!found) return pageNotFound(lang, messages(lang).noStation(id));
    // Panoramax only on a page that loads from it: a gallery of our other
    // photos, or a main photo in the lightbox.
    // connect-src 'self' (in HTML_HEADERS) also lets site.js ask /api/v1/me whether to show «Moderar fotos».
    const csp = HTML_HEADERS['content-security-policy'];
    const headers = {
      ...HTML_HEADERS,
      'content-security-policy': found.own.length || Object.values(found.mains).some((m) => m.panoramax_id) ? csp.replace("img-src 'self'", `img-src 'self' ${PANORAMAX_IMAGES}`) : csp,
    };
    // Comments and feedback on every station with a page, whatever its source.
    const target = { kind: 'station', id } as const;
    const [published, fbSummary] = await Promise.all([
      cachedComments(origin, env, target, PAGE_COMMENTS), cachedStationFeedback(origin, env, id),
    ]);
    const sockets: Record<string, string> = {};
    for (const [pid, sock] of Object.entries(fbSummary.sockets)) {
      const badge = socketIssueBadge(lang, sock);
      if (badge) sockets[pid] = badge;
    }
    const feedback = {
      section: feedbackSection(lang, id, found.points, fbSummary, url?.searchParams.get('avaliacao') ?? null),
      chip: feedbackChip(lang, fbSummary),
      sockets,
    };
    const comments = commentsSection(lang, target, published, {
      msg: url?.searchParams.get('comentario'), points: found.points, socket: url?.searchParams.get('tomada'),
    });
    return new Response(stationPage(lang, found.station, found.points, found.mains, found.own, comments, feedback), {
      status: 200,
      headers: {
        ...headers,
        'content-language': lang === 'pt' ? 'pt-PT' : 'en',
        'cache-control': PAGE_CACHE,
      },
    });
  };
}

function creditHtml(lang: Lang) {
  return async (env: Env, id: string, url?: URL): Promise<Response> => {
    const row = await memo(url?.origin ?? SITE, creditMemoKey(id), PLACE_TTL, () => getCredit(env, id));
    if (!row) return pageNotFound(lang, messages(lang).noPublishedPhoto(id));
    return new Response(creditPage(lang, row), {
      status: 200,
      headers: { ...CREDIT_HEADERS, 'content-language': lang === 'pt' ? 'pt-PT' : 'en', 'cache-control': PAGE_CACHE },
    });
  };
}

function evseHtml(lang: Lang) {
  return async (env: Env, raw: string): Promise<Response> => {
    const results = await findEvse(env, raw);
    if (results.length === 0) return pageNotFound(lang, messages(lang).noSocket(raw));
    if (results.length > 1) return html(lang, evseChoicePage(lang, compactCode(raw) ?? raw, results), 300);
    const m = results[0];
    // 302, not 301: a code can move to another station in a later import.
    return new Response(null, {
      status: 302,
      headers: {
        location: stationPath(lang, m.station_id) + socketAnchor(m.evse_compact),
        'cache-control': 'public, max-age=300',
      },
    });
  };
}

// The ranking groups every row of points: one copy per period and month,
// shared by the page and the JSON (src/memo.ts). Leaving the ranking or a new
// pseudonym shows up a few minutes later, as a new month's ranking does.
const cachedRanking = (url: URL, env: Env, period: 'month' | 'all', now: Date): Promise<RankingRow[]> =>
  memo(url.origin, `ranking/${period}/${now.toISOString().slice(0, 7)}`, PUBLIC_D1_TTL, () => ranking(env.DB, period, now));

async function rankingJson(env: Env, url: URL): Promise<Response> {
  const period = url.searchParams.get('period') === 'all' ? 'all' : 'month';
  const now = new Date();
  const rows = await cachedRanking(url, env, period, now);
  return json({
    period,
    month: period === 'month' ? now.toISOString().slice(0, 7) : undefined,
    contributors: rows.map((r, i) => ({ rank: i + 1, name: r.name, points: r.points, photos: r.photos, medal: r.medal })),
  });
}

// Served from generation-keyed Cache API -> R2 (src/exports.ts, rebuilt daily
// by cron and advanced immediately on takedown) so crawler hits across PoPs
// avoid D1 table scans and in-flight builds never refill a stale key.
async function sitemap(request: Request, env: Env & RateEnv, ctx: ExecutionContext): Promise<Response> {
  const tok = await readSitemapToken(env.DB);
  const key = new Request(new URL(`/__export/sitemap/${tok.token}`, request.url));
  const hit = typeof caches === 'undefined' ? undefined : await caches.default.match(key);
  if (hit) return hit;
  if (!(await allowed(env.SEARCH_LIMIT, clientIp(request)))) return tooMany('/sitemap.xml');
  const loaded = await loadSitemapXml(env, ctx, tok);
  const res = new Response(loaded.xml, {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=86400' },
  });
  if (typeof caches !== 'undefined' && loaded.token) {
    ctx.waitUntil(caches.default.put(new Request(new URL(`/__export/sitemap/${loaded.token}`, request.url)), res.clone()));
  }
  return res;
}

const PAGE_RESULTS = 20;
const PAGE_LOCATIONS = 10;
const queryOf = (url: URL) => (url.searchParams.get('q') ?? '').trim().slice(0, MAX_QUERY);


function limitOf(url: URL): number {
  const asked = Number(url.searchParams.get('limit') ?? PAGE_RESULTS);
  return Number.isInteger(asked) ? Math.min(Math.max(asked, 1), API_MAX_RESULTS) : PAGE_RESULTS;
}

// Three ways in: words (?q=), a place (?lat=&lon=&radius=), or the filters
// alone (?has_photo=false&opc=…). Words and place never combine; the filters
// narrow any of them.
async function searchJson(env: Env, url: URL): Promise<Response> {
  const filters = parseFilters(url.searchParams);
  if (filters === 'bad') {
    return json({
      error: 'bad_filter',
      detail: 'opc is an operator id, municipality a name, has_photo true or false',
    }, 400, 'no-store');
  }
  const near = parseNear(url.searchParams);
  if (near !== null) {
    if (url.searchParams.has('q')) {
      return json({ error: 'q_or_coordinates', detail: 'use either q or lat/lon, not both' }, 400, 'no-store');
    }
    if (near === 'bad') {
      return json({
        error: 'bad_coordinates',
        detail: `lat and lon in decimal degrees; radius in whole metres, 1 to ${NEAR_MAX_M}`,
      }, 400, 'no-store');
    }
    const results = await nearStations(env, near, limitOf(url), filters);
    return json({ ...near, results: results.map((r) => ({ ...searchBody(r), distance_m: r.distance_m })) });
  }
  const q = queryOf(url);
  if (!ftsQuery(q)) {
    if (!q && hasFilters(filters)) {
      const page = await filterStations(env, filters, limitOf(url), (url.searchParams.get('after') ?? '').slice(0, 64));
      return json({ results: page.rows.map(searchBody), next: page.next });
    }
    return json({
      error: 'q_required',
      detail: 'q needs a word of at least two letters or digits, or search by place with lat and lon, or give opc, municipality or has_photo',
    }, 400, 'no-store');
  }
  return json({ q, results: (await searchStations(env, q, limitOf(url), filters)).map(searchBody) });
}

// GET /api/v1/locations: the hubs and station areas that match words (?q=) or
// have a station near a point (?lat=&lon=&radius=), for choosing one, as
// searchJson does for the stations.
async function searchLocationsJson(env: Env, url: URL): Promise<Response> {
  const near = parseNear(url.searchParams);
  const q = queryOf(url);
  if (near !== null) {
    if (url.searchParams.has('q')) {
      return json({ error: 'q_or_coordinates', detail: 'use either q or lat/lon, not both' }, 400, 'no-store');
    }
    if (near === 'bad') {
      return json({
        error: 'bad_coordinates',
        detail: `lat and lon in decimal degrees; radius in whole metres, 1 to ${NEAR_MAX_M}`,
      }, 400, 'no-store');
    }
    const results = await nearLocations(env, near, limitOf(url));
    return json({ ...near, results: results.map((l) => ({ ...locationHitBody(l), nearest: l.nearest, distance_m: l.distance_m })) });
  }
  if (!locationQuery(q)) {
    return json({
      error: 'q_required', detail: 'q needs a word of at least two letters or digits, or search by place with lat and lon',
    }, 400, 'no-store');
  }
  return json({ q, results: (await searchLocations(env, q, limitOf(url))).map(locationHitBody) });
}

// A typed station or socket code goes straight to its page; anything else is
// a word search. Both lookups are on primary keys or indexes.
async function searchHtml(lang: Lang, env: Env, url: URL): Promise<Response> {
  const q = queryOf(url);
  // A location code (HUB-w…, EST-w…) goes to its page, which answers 404 or
  // the 301 of a redrawn location: no D1 read here.
  const loc = locationIdOf(q);
  if (loc) return new Response(null, { status: 302, headers: { location: locationPath(lang, loc), 'cache-control': 'no-store' } });
  // Most codes are upper case (EZC-AMD-00051), Tesla's are lower case hex,
  // and OSM references may arrive as way/123 or URLs: try each.
  for (const id of new Set([q, q.toUpperCase(), osmStationId(q)].filter((v): v is string => !!v))) {
    if (STATION_ID.test(id) && (await getStation(env, id))) {
      return new Response(null, { status: 302, headers: { location: stationPath(lang, id), 'cache-control': 'no-store' } });
    }
  }
  if (compactCode(q)) {
    const evses = await findEvse(env, q);
    if (evses.length === 1) {
      const m = evses[0];
      return new Response(null, {
        status: 302,
        headers: { location: stationPath(lang, m.station_id) + socketAnchor(m.evse_compact), 'cache-control': 'no-store' },
      });
    }
  }
  if (!ftsQuery(q)) return html(lang, searchPage(lang, q, null, PAGE_RESULTS), 200, 'no-store');
  // Both in parallel: two index reads, not two trips one after the other.
  const [results, locations] = await Promise.all([searchStations(env, q, PAGE_RESULTS), searchLocations(env, q, PAGE_LOCATIONS)]);
  return html(lang, searchPage(lang, q, results, PAGE_RESULTS, locations, PAGE_LOCATIONS), 200, 'no-store');
}

type Handler = (env: Env, value: string, url: URL) => Promise<Response>;
const ROUTES: [RegExp, Handler, () => Response][] = [
  [/^\/api\/v1\/stations\/([^/]+)\/comments$/, commentsJson, notFound],
  [/^\/api\/v1\/stations\/([^/]+)\/feedback$/, feedbackJson, notFound],
  [/^\/api\/v1\/stations\/([^/]+)$/, stationJson, notFound],
  [/^\/api\/v1\/locations\/([^/]+)\/comments$/, locationCommentsJson, notFound],
  [/^\/api\/v1\/locations\/([^/]+)$/, locationJson, notFound],
  [/^\/locais\/([^/]+)$/, locationHtml('pt'), () => pageNotFound('pt', locationMessages('pt').noLocation('?'))],
  [/^\/en\/locations\/([^/]+)$/, locationHtml('en'), () => pageNotFound('en', locationMessages('en').noLocation('?'))],
  [/^\/api\/v1\/evses\/([^/]+)$/, evseJson, notFound],
  [/^\/postos\/([^/]+)$/, stationHtml('pt'), () => pageNotFound('pt', messages('pt').badStation)],
  [/^\/tomadas\/([^/]+)$/, evseHtml('pt'), () => pageNotFound('pt', messages('pt').badSocket)],
  [/^\/p\/([^/]+)$/, creditHtml('pt'), () => pageNotFound('pt', messages('pt').noPublishedPhoto('?'))],
  [/^\/en\/p\/([^/]+)$/, creditHtml('en'), () => pageNotFound('en', messages('en').noPublishedPhoto('?'))],
  [/^\/en\/stations\/([^/]+)$/, stationHtml('en'), () => pageNotFound('en', messages('en').badStation)],
  [/^\/en\/sockets\/([^/]+)$/, evseHtml('en'), () => pageNotFound('en', messages('en').badSocket)],
];

async function setSelection(request: Request, env: Env & PhotoEnv, ctx: ExecutionContext, target: string): Promise<Response> {
  const caller = await apiCaller(request, env, 'selections:write');
  if ('error' in caller) return json({ error: caller.error }, caller.status, 'no-store');
  const { user } = caller;
  if (!canChooseMain(user.role)) return json({ error: 'forbidden' }, 403, 'no-store');
  let body: { photo?: unknown };
  try { body = await request.json(); } catch { return json({ error: 'bad_body' }, 400, 'no-store'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad_body' }, 400, 'no-store');
  if (typeof body.photo !== 'string' || !body.photo) return json({ error: 'bad_photo' }, 400, 'no-store');
  try {
    const { targets, cachePending, cacheError, stale } = await chooseMain(env, target, body.photo, user.id, fetch, new Date());
    if (stale) return json({ error: 'stale' }, 409, 'no-store');
    return json({ targets, cachePending, ...(cacheError ? { cacheError } : {}) }, 200, 'no-store');
  } catch {
    return json({ error: 'publish_failed' }, 502, 'no-store');
  }
}

const secondsUntilUtcMidnight = (now = new Date()): number => {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - now.getTime()) / 1000));
};

function targetFromPath(pathname: string): string | undefined {
  if (
    pathname === '/postos/sem-foto'
    || pathname === '/en/stations/without-photo'
    || pathname === ADD_STATION_PATH.pt
    || pathname === ADD_STATION_PATH.en
  ) return undefined;
  const m = pathname.match(/^\/(?:postos|en\/stations|locais|en\/locations)\/([^/]+)$/);
  if (!m) return undefined;
  const id = param(m[1]);
  return id && (STATION_ID.test(id) || LOCATION_ID.test(id)) ? id : undefined;
}

function errorResponse(pathname: string, err: unknown): Response {
  const quota = isD1QuotaError(err);
  const retryAfter = quota ? secondsUntilUtcMidnight() : 60;
  if (pathname.startsWith('/api/') || pathname === '/mcp' || pathname.startsWith('/oauth/') || pathname === APP_TOKEN || pathname === ALERTS_JSON) {
    return new Response(
      JSON.stringify({
        error: quota ? 'db_quota_exceeded' : 'db_unavailable',
        detail: quota
          ? 'Daily D1 free-tier limit exceeded; resets at 00:00 UTC. GET /api/v1/sites, GET /api/v1/missions and pictures.ocarroeletrico.com keep working.'
          : 'Database temporarily unavailable.',
        retry_after: retryAfter,
      }),
      {
        status: 503,
        headers: { ...JSON_HEADERS, 'cache-control': 'no-store', 'retry-after': String(retryAfter) },
      },
    );
  }
  const lang: Lang = pathname.startsWith('/en/') ? 'en' : 'pt';
  return new Response(unavailablePage(lang, { quota, target: targetFromPath(pathname) }), {
    status: 503,
    headers: {
      ...HTML_HEADERS,
      'content-language': lang === 'pt' ? 'pt-PT' : 'en',
      'cache-control': 'no-store',
      'retry-after': String(retryAfter),
    },
  });
}

async function handleFetch(request: Request, env: Env & TakedownEnv & RateEnv & OAuthEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    // The MCP server and its OAuth (src/oauth.ts), with their request limits
    // (src/ratelimit.ts).
    if (isMcpPath(pathname)) {
      if (request.method !== 'OPTIONS' && !(await mcpLimit(env, pathname, clientIp(request)))) return tooMany('/api/');
      return (await oauth()).mcpFetch(request, env, ctx);
    }
    // Signing in from the Android app (src/appauth.ts).
    if (pathname === APP_AUTH || pathname === APP_TOKEN) {
      if (!(await appLimit(env, pathname === APP_TOKEN, clientIp(request)))) return tooMany(pathname === APP_TOKEN ? '/api/' : pathname);
      if (pathname === APP_TOKEN) return appToken(request, env);
      if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'POST') return appAuthorize(request, env, HTML_HEADERS);
    }
    // The POSTs: everything else on this site only reads.
    if (request.method === 'POST' && pathname === '/auth/logout') return logout(request, env);
    if (request.method === 'POST' && pathname === ACCOUNT_ACTION) return accountAction(request, env, HTML_HEADERS, ctx, undefined, undefined, await agentGrants(env));
    if (request.method === 'POST' && pathname === ROLE_ACTION) return setRole(request, env);
    if (request.method === 'POST' && pathname === DECIDE_ACTION) return decide(request, env);
    if (request.method === 'POST' && pathname === BULK_ACTION) return approveMany(request, env);
    if (request.method === 'POST' && (pathname === ALIAS_ACTION || pathname === '/admin/alias' || pathname === '/admin/rekeys' || pathname === '/admin/aliases')) return rekey(request, env);
    if (request.method === 'POST' && pathname === '/api/v1/photos') return submitPhoto(request, env, ctx);
    if (request.method === 'POST' && pathname === '/api/v1/photos/large') return uploadLarge(request, env);
    if (request.method === 'POST' && pathname === ADD_STATION_ACTION) return addStationAction(request, env);
    if (request.method === 'POST' && pathname === MANUAL_KEEP_ACTION) return keepManualStation(request, env);
    if (request.method === 'POST' && pathname === MANUAL_REJECT_ACTION) return rejectManualStation(request, env);
    if (request.method === 'POST' && pathname === '/report') return submitTakedown(request, env);
    if (request.method === 'POST' && pathname === TAKEDOWN_DECIDE) return decideTakedown(request, env);
    if (request.method === 'POST' && pathname === PROMOTE_ACTION) return promoteMain(request, env);
    if (request.method === 'POST' && pathname === FILL_ACTION) return fillMissing(request, env);
    if (request.method === 'POST' && pathname === DISSOLVED_ACTION) return moveDissolved(request, env);
    if (request.method === 'POST' && pathname === REDRAWN_ACTION) return confirmRedrawn(request, env);
    if (request.method === 'POST' && pathname === COMMENT_SUBMIT) return submitComment(request, env, new Date());
    if (request.method === 'POST') {
      const m = pathname.match(/^\/api\/v1\/stations\/([^/]+)\/comments$/);
      if (m) {
        const value = param(m[1]);
        return value === null ? notFound() : commentByApi(request, env, value);
      }
    }
    if (request.method === 'POST' && pathname === COMMENT_REPORT) return reportComment(request, env);
    if (request.method === 'POST' && pathname === COMMENT_DELETE) return deleteComment(request, env);
    if (request.method === 'POST' && pathname === COMMENT_DECIDE) return decideComment(request, env, new Date());
    if (request.method === 'POST' && pathname === COMMENT_ACCEPT) return acceptCommentAnswer(request, env);
    if (request.method === 'POST' && pathname === FEEDBACK_SUBMIT) return submitFeedback(request, env);
    if (request.method === 'POST' && pathname === FEEDBACK_DELETE) return deleteFeedback(request, env);
    if (request.method === 'POST' && pathname === FLAG_SUBMIT) return submitFlag(request, env);
    if (request.method === 'POST' && pathname === FLAG_CLOSE) return closeFlag(request, env);
    if (request.method === 'POST' && pathname === PLACE_MOVE_ACTION) return movePlacePhotos(request, env, fetch, new Date(), HTML_HEADERS);
    if (request.method === 'POST' && pathname === PLACE_MAIN_ACTION) return promotePlaceMain(request, env);
    if (request.method === 'POST' && pathname === PLACE_REMOVE_ACTION) return removePlacePhoto(request, env, fetch, new Date(), HTML_HEADERS);
    if (request.method === 'POST') {
      const m = pathname.match(/^\/admin\/desfocar\/([0-9a-f-]{36})(\/acabar)?$/);
      if (m) return m[2] ? continueBlur(request, env, m[1]) : blurPhoto(request, env, m[1]);
    }
    if (request.method === 'POST' && pathname === FLAG_MOVE) return moveFlagged(request, env);
    if (request.method === 'POST' && pathname === NOT_SAME_ACTION) return markNotSame(request, env);
    if (request.method === 'PUT') {
      const m = pathname.match(/^\/api\/v1\/selections\/([^/]+)$/);
      if (m) {
        const value = param(m[1]);
        if (value === null) return notFound();
        return setSelection(request, env, ctx, value);
      }
    }
    if (request.method === 'PATCH') {
      const m = pathname.match(/^\/api\/v1\/photos\/([^/]+)$/);
      if (m) {
        const value = param(m[1]);
        if (value === null) return notFound();
        return movePhotoJson(request, env, value);
      }
    }
    if (request.method === 'DELETE') {
      const m = pathname.match(/^\/api\/v1\/photos\/([^/]+)$/);
      if (m) {
        const value = param(m[1]);
        if (value === null) return notFound();
        return deletePhotoJson(request, env, value);
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return json({ error: 'method_not_allowed' }, 405, 'no-store');
    }
    // Before ROUTES: "sem-foto" and "adicionar" would read as station ids.
    if (pathname === ADD_STATION_PATH.pt || pathname === ADD_STATION_PATH.en) {
      return addStationHtml(pathname === ADD_STATION_PATH.pt ? 'pt' : 'en', request, env, ADD_STATION_HEADERS);
    }
    if (pathname === '/postos/sem-foto' || pathname === '/en/stations/without-photo') {
      if (!(await allowed(env.SEARCH_LIMIT, clientIp(request)))) return tooMany(pathname);
      const lang: Lang = pathname === '/postos/sem-foto' ? 'pt' : 'en';
      return html(lang, noPhotoPage(lang, await noPhotoData(env, lang, url)));
    }
    const photoRoute = pathname.match(/^\/api\/v1\/photos\/([^/]+)$/);
    if (photoRoute) {
      const value = param(photoRoute[1]);
      return value === null ? notFound() : photoJson(request, env, value);
    }
    for (const [re, handler, bad] of ROUTES) {
      const m = pathname.match(re);
      if (!m) continue;
      const value = param(m[1]);
      return value === null ? bad() : handler(env, value, url);
    }
    if (pathname === '/api/v1/main-photos') return mainPhotosJson(env, url);
    if (pathname === '/api/v1/sites') return sitesResponse(request, env, ctx, JSON_HEADERS);
    if (pathname === '/api/v1/missions') return sitesResponse(request, env, ctx, JSON_HEADERS, 'missions');
    // Who is signed in here, for a cached page that shows moderators more
    // (the station page's «Moderar fotos»). Session cookie only, never cached.
    if (pathname === '/api/v1/me') {
      const user = await currentUser(request, env).catch(() => null);
      return json({ role: user?.role ?? null, moderator: user ? canModerate(user.role) : false }, 200, 'private, no-store');
    }
    if (pathname === '/api/v1/photos.json') return photosExportJson(request, env, ctx);
    if (pathname === '/api/v1/openapi.json') return json(openApiSpec(), 200, 'public, max-age=3600');
    if (pathname === '/api/v1/ranking') return rankingJson(env, url);
    if (pathname === '/api/v1/stations' || pathname === '/api/v1/locations' || pathname === '/pesquisa' || pathname === '/en/search') {
      if (!(await allowed(env.SEARCH_LIMIT, clientIp(request)))) return tooMany(pathname);
      if (pathname === '/api/v1/locations') return searchLocationsJson(env, url);
      if (pathname === '/api/v1/stations') return searchJson(env, url);
      return searchHtml(pathname === '/pesquisa' ? 'pt' : 'en', env, url);
    }
    if (pathname === '/') return homeHtml('pt', env, url);
    if (pathname === '/en/') return homeHtml('en', env, url);
    if (pathname === '/en') return new Response(null, { status: 301, headers: { location: '/en/' } });
    if (pathname === '/ajuda') return html('pt', helpPage('pt'));
    if (pathname === '/en/help') return html('en', helpPage('en'));
    if (pathname === '/privacidade') return html('pt', privacyPage('pt'));
    if (pathname === '/en/privacy') return html('en', privacyPage('en'));
    if (pathname === '/condicoes') return html('pt', termsPage('pt'));
    if (pathname === '/en/terms') return html('en', termsPage('en'));
    if (pathname === '/volta') return new Response(null, { status: 301, headers: { location: tripPath('pt') } });
    if (pathname === '/en/trip') return new Response(null, { status: 301, headers: { location: tripPath('en') } });
    if (pathname === '/grupo') return html('pt', groupPage('pt'));
    if (pathname === '/en/group') return html('en', groupPage('en'));
    if (pathname === '/conta') return accountHtml('pt', request, env, HTML_HEADERS, undefined, await agentGrants(env));
    if (pathname === '/en/account') return accountHtml('en', request, env, HTML_HEADERS, undefined, await agentGrants(env));
    if (pathname === ALERTS_JSON) return alertsJson(request, env);
    if (pathname === '/conta/comentarios') return myCommentsHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/account/comments') return myCommentsHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/conta/avaliacoes') return myFeedbackHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/account/feedback') return myFeedbackHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/admin/comentarios') return commentsAdminHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/comments') return commentsAdminHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/conta/envios') return uploadsHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/account/uploads') return uploadsHtml('en', request, env, HTML_HEADERS);
    if (pathname.startsWith(OWN_THUMB_PREFIX)) return ownThumbnail(request, env, pathname.slice(OWN_THUMB_PREFIX.length));
    if (pathname === '/admin/decisoes') return decisionsHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/decisions') return decisionsHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/admin/manual') return manualHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/manual') return manualHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/admin/fila') return inboxHtml('pt', request, env, PLATES_HEADERS);
    if (pathname === '/en/admin/queue') return inboxHtml('en', request, env, PLATES_HEADERS);
    // The pages «Por tratar» and «Gerir um sítio» took over: old links.
    const inbox = movedToInbox(url);
    if (inbox) return new Response(null, { status: 302, headers: { location: inbox, 'cache-control': 'no-store' } });
    const oldStation = pathname.match(/^(\/en)?\/admin\/(?:posto|station)\/([^/]+)$/);
    if (oldStation) {
      const station = param(oldStation[2]);
      if (station === null) return new Response('bad request', { status: 400, headers: { 'cache-control': 'no-store' } });
      const q = new URLSearchParams(url.search);
      q.set('posto', station);
      return new Response(null, { status: 302, headers: { location: `${oldStation[1] ? '/en/admin/photos' : '/admin/fotos'}?${q}`, 'cache-control': 'no-store' } });
    }
    if (pathname.startsWith(STAGING_PREFIX)) return stagingImage(request, env, pathname.slice(STAGING_PREFIX.length));
    if (pathname === '/admin/utilizadores') return usersHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/users') return usersHtml('en', request, env, HTML_HEADERS);
    // The removal form loads Turnstile, like the upload page.
    if (pathname === '/categoria-errada') return flagHtml('pt', request, env, TURNSTILE_HEADERS);
    if (pathname === '/en/wrong-category') return flagHtml('en', request, env, TURNSTILE_HEADERS);
    if (pathname === '/report') return takedownHtml('pt', request, env, TURNSTILE_HEADERS);
    if (pathname === '/en/report') return takedownHtml('en', request, env, TURNSTILE_HEADERS);
    if (pathname === '/admin/fotos') return placePhotosHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/photos') return placePhotosHtml('en', request, env, HTML_HEADERS);
    const blur = pathname.match(/^(?:\/admin\/desfocar|(\/en)\/admin\/blur)\/([^/]+)$/);
    if (blur) return blurHtml(blur[1] ? 'en' : 'pt', request, env, param(blur[2]) ?? '', PLATES_HEADERS);
    if (pathname === '/admin/locais-mudados') return changesHtml('pt', request, env, HTML_HEADERS);
    if (pathname === '/en/admin/changed-locations') return changesHtml('en', request, env, HTML_HEADERS);
    if (pathname === '/enviar') return uploadHtml('pt', request, env, UPLOAD_HEADERS);
    if (pathname === '/en/upload') return uploadHtml('en', request, env, UPLOAD_HEADERS);
    if (pathname === '/auth/osm/login' || pathname === '/auth/osm/callback') {
      if (!(await allowed(env.LOGIN_LIMIT, clientIp(request)))) return tooMany(pathname);
      if (pathname === '/auth/osm/login') return login(request, env, HTML_HEADERS);
      return callback(request, env, ctx, HTML_HEADERS);
    }
    if (pathname === '/ranking' || pathname === '/en/ranking') {
      const lang = pathname.startsWith('/en/') ? 'en' : 'pt';
      const periodRaw = url.searchParams.get('period') ?? 'all';
      const period = periodRaw === 'month' ? 'month' : 'all';
      const rows = await cachedRanking(url, env, period, new Date());
      return html(lang, rankingPage(lang, period, rows));
    }
    if (pathname === '/sitemap.xml') return sitemap(request, env, ctx);
    if (pathname.startsWith('/api/')) return notFound();
    const lang: Lang = pathname.startsWith('/en/') ? 'en' : 'pt';
    return pageNotFound(lang, messages(lang).noPage);
}

export default {
  async fetch(request: Request, env: Env & TakedownEnv & RateEnv & OAuthEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      const res = await handleFetch(request, env, ctx);
      // A decision sent from «Por tratar» goes back there (src/inbox.ts).
      return request.method === 'POST' && new URL(request.url).pathname.startsWith('/admin/') ? await inboxReturn(new URL(request.url), res) : res;
    } catch (err) {
      if (!isD1Error(err)) throw err;
      console.error('worker D1 error:', err);
      return errorResponse(new URL(request.url).pathname, err);
    }
  },
  // Two crons (wrangler.json). Every hour (SITES_CRON), the map's file, rebuilt
  // when it changed (src/sites.ts), and a photo being blurred whose page was
  // closed (src/blur.ts): it is hidden until that ends; also a picture that no
  // photo names and Panoramax would not delete (src/galleries.ts). Every 6
  // hours: retries the hides
  // that half-failed, and follows any auto-hide report that did not come from
  // our form (src/takedown.ts); then a batch of what is left of credit changes
  // (src/credit.ts); then what merges of stations under construction left
  // (src/construction.ts); uploads that died halfway out of pictures-staging
  // (src/photos.ts); last, expired OAuth grants out of KV (src/oauth.ts).
  // One after the other: they share the subrequest limit. A failure does not
  // stop the next task; it goes to the logs with the task's name.
  async scheduled(event: ScheduledController, env: Env & TakedownEnv & OAuthEnv, ctx: ExecutionContext): Promise<void> {
    if (event.cron === SITES_CRON) {
      const at = new Date(event.scheduledTime);
      ctx.waitUntil(runTasks([
        ['refreshSites', () => refreshSites(env, at)],
        ['refreshExports', () => refreshExports(env, at, fetch)],
        // Before dropOrphans: a delete job of its own on Panoramax would make
        // a photo that waited for long go back with another id.
        ['finishBlurs', () => finishBlurs(env, fetch)],
        ['dropOrphans', () => dropOrphans(env, fetch)],
      ]));
      return;
    }
    ctx.waitUntil(runTasks([
      ['reconcile', () => reconcile(env, fetch)],
      ['syncCredits', () => syncCredits(env, fetch)],
      ['afterMerges', () => afterMerges(env, fetch)],
      ['relocatePhotos', () => relocatePhotos(env, fetch)],
      ['syncMoveTags', () => syncMoveTags(env, fetch)],
      ['drainPurgeQueue', () => drainPurgeQueue(env, fetch)],
      ['purgeDeleted', () => purgeDeleted(env)],
      ['purgeDeletedCheckins', () => purgeDeletedCheckins(env)],
      ['sweepStaging', () => sweepStaging(env as unknown as PhotoEnv)],
      ['sweepIncoming', () => sweepIncoming(env as unknown as PhotoEnv)],
      ['sweepBlurred', () => sweepBlurred(env as unknown as PhotoEnv)],
      ['sweepLarge', () => sweepLarge(env as unknown as PhotoEnv)],
      ['purgeOAuth', async () => { if (env.OAUTH_KV) await (await oauth()).purgeOAuth(env); }],
    ]));
  },
} satisfies ExportedHandler<Env & TakedownEnv & OAuthEnv>;
