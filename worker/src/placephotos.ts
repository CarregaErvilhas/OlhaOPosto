// «Fotos de um local ou posto» (Docs/arquitetura.md, *Categorias das fotos*):
// a moderation page with the published photos of one station, or of every
// station of a location, in a column per category. The moderator ticks some
// and moves them together, to another category, socket, station of the same
// location, or part; each goes through movePhoto (src/move.ts), which keeps
// the same-place rule. A photo that is the main photo of a target says so:
// moving it takes that static link away until the next main is chosen.
// An overview of the active location can also be made the location's main
// photo here (PLACE_MAIN_ACTION, through chooseMain like PUT
// /api/v1/selections): the only page where a location's main photo changes.
// «Local» photos are also removed here, with a reason (PLACE_REMOVE_ACTION,
// through deletePhoto): the station's page (src/stationadmin.ts) leaves them out.

import { currentUser, page, sameOrigin, type SessionUser } from './auth.ts';
import { CATEGORY, MOVABLE, PARTS, PART_NAME, categoryOf, isMovable, isPart, type Movable } from './categories.ts';
import { LOCATION_ID, locationPath } from './locations.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { deletePhoto } from './photoapi.ts';
import type { PhotoEnv } from './photos.ts';
import { chooseMain, type PublishEnv } from './publish.ts';
import { canModerate, STAGING_PREFIX } from './moderation.ts';
import { movePhoto } from './move.ts';
import { isReason, reasonOptions } from './reasons.ts';
import type { TakedownEnv } from './takedown.ts';
import { STATION_ID } from './types.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt };

export const placePhotosPath = (lang: Lang) => (lang === 'pt' ? '/admin/fotos' : '/en/admin/photos');
export const PLACE_MOVE_ACTION = '/admin/fotos/mover';
export const PLACE_MAIN_ACTION = '/admin/fotos/principal';
export const PLACE_REMOVE_ACTION = '/admin/fotos/remover';
export const PLACE_PHOTO_LIMIT = 200;
// Each move tags the photo on Panoramax (a few subrequests): a handful per
// request keeps a submission inside the Worker's subrequest limit.
export const PLACE_MOVE_MAX = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PlaceStation { id: string; name: string | null; location_id: string | null }
interface PlacePhoto {
  id: string; station_id: string; kind: string | null; evse_compact: string | null;
  location_id: string | null; part: string | null; credit: string | null;
}
interface PlaceSocket { station_id: string; evse_compact: string; evse_id: string | null; connector: string | null; max_kw: number | null }

export interface Place {
  kind: 'local' | 'posto';
  id: string;
  name: string | null;
  // The location «Local» photos go to: the location itself, or the station's.
  location: { id: string; name: string | null } | null;
  stations: PlaceStation[];
  photos: PlacePhoto[];
  sockets: PlaceSocket[];
  // Static links each photo serves (selections.target), live ones only.
  mains: Map<string, string[]>;
}

export async function getPlace(env: { DB: unknown }, kind: 'local' | 'posto', id: string): Promise<Place | null> {
  let name: string | null;
  let location: Place['location'];
  let stations: PlaceStation[];
  if (kind === 'local') {
    if (!LOCATION_ID.test(id)) return null;
    const l = await db(env).prepare(`SELECT id, name FROM locations WHERE id = ? AND status = 'active'`).bind(id).first<{ id: string; name: string | null }>();
    if (!l) return null;
    name = l.name;
    location = l;
    // Both indexes (stations_location, stations_area): a hub's stations and
    // an area's, wherever it sits.
    stations = (await db(env).prepare(
      `SELECT id, name, location_id FROM stations WHERE location_id = ?1
       UNION SELECT id, name, location_id FROM stations WHERE area_id = ?1 ORDER BY name, id`,
    ).bind(id).all<PlaceStation>()).results;
  } else {
    if (!STATION_ID.test(id)) return null;
    const s = await db(env).prepare('SELECT id, name, location_id FROM stations WHERE id = ?').bind(id).first<PlaceStation>();
    if (!s) return null;
    name = s.name;
    stations = [s];
    location = s.location_id
      ? await db(env).prepare(`SELECT id, name FROM locations WHERE id = ? AND status = 'active'`).bind(s.location_id).first<{ id: string; name: string | null }>()
      : null;
  }
  const ids = stations.map((s) => s.id);
  if (!ids.length) return { kind, id, name, location, stations, photos: [], sockets: [], mains: new Map() };
  const marks = ids.map(() => '?').join(', ');
  const [photos, sockets, sel] = await Promise.all([
    db(env).prepare(
      `SELECT id, station_id, kind, evse_compact, location_id, part, credit FROM photos
        WHERE station_id IN (${marks}) AND status = 'published' AND origin = 'olhaoposto'
        ORDER BY created_at DESC LIMIT ${PLACE_PHOTO_LIMIT}`,
    ).bind(...ids).all<PlacePhoto>(),
    db(env).prepare(
      `SELECT station_id, evse_compact, evse_id, connector, max_kw FROM evses
        WHERE station_id IN (${marks}) AND COALESCE(evse_compact, '') <> '' ORDER BY station_id, point_id`,
    ).bind(...ids).all<PlaceSocket>(),
    db(env).prepare(`SELECT target, photo_id FROM selections WHERE station_id IN (${marks}) AND lost_at IS NULL`)
      .bind(...ids).all<{ target: string; photo_id: string }>(),
  ]);
  const mains = new Map<string, string[]>();
  for (const s of sel.results) mains.set(s.photo_id, [...(mains.get(s.photo_id) ?? []), s.target]);
  return { kind, id, name, location, stations, photos: photos.results, sockets: sockets.results, mains };
}

const T = {
  pt: {
    title: 'Fotos de um local ou posto',
    intro: 'As fotos publicadas deste sítio, numa coluna por categoria. Escolhe as que estão mal e move-as juntas: para outra categoria, outra tomada, outro posto do mesmo local ou outra parte do local.',
    allTab: 'Todas',
    emptyPlace: 'Ainda não há fotos publicadas neste local ou posto.',
    selectedCount: (n: number) => (n === 1 ? '1 selecionada' : `${n} selecionadas`),
    of: (n: string) => `Fotos de ${n}`,
    lookup: 'Abrir', lookupLabel: 'Código de um posto (EZC-AMD-00051) ou de um local (HUB-w…, EST-w…)',
    notFound: 'Não há nenhum posto ou local ativo com esse código.',
    none: 'Nenhuma foto nesta categoria.',
    main: (t: string) => `Principal de ${t}`,
    mainWarn: 'Uma foto principal que mude de alvo tira-lhe o link estático, até se escolher a seguinte em «Sem foto principal».',
    moveTitle: 'Mover as escolhidas',
    to: 'Para', station: 'Posto', socket: 'Tomada', part: 'Parte',
    move: 'Mover', max: (n: number) => `Até ${n} fotos de cada vez.`,
    done: (n: number, f: number) => `${n === 1 ? '1 foto movida' : `${n} fotos movidas`}.${f ? ` ${f === 1 ? '1 não mudou' : `${f} não mudaram`} (já estava assim, ou o alvo é de outro sítio).` : ''}`,
    errors: { bad: 'Pedido inválido.', none: 'Não escolheste nenhuma foto.', many: 'Demasiadas fotos de uma vez.' } as Record<string, string>,
    makeMain: 'Tornar principal do local',
    mainDone: {
      ok: 'Feito: é a nova foto principal do local. O link estático já a mostra.',
      cache: 'É a nova foto principal do local, mas a cache da Cloudflare não foi limpa: o link estático ainda mostra a antiga. Tentamos outra vez de 6 em 6 horas; os logs do Worker dizem porquê.',
      photo: 'Essa foto já não é uma vista geral publicada deste local. Nada mudou.',
      busy: 'Outra foto está a ser publicada para este local. Espera um pouco e tenta outra vez.',
      publish: 'Não foi possível copiar a foto para o link estático. Nada mudou; tenta outra vez.',
    } as Record<string, string>,
    remove: 'Remover', removeMain: 'Remover a principal',
    reason: 'Motivo', reasonPick: 'Escolhe o motivo', note: 'Nota (opcional)',
    removed: {
      ok: 'Foto removida.',
      reason: 'Escolhe um motivo para remover.',
      photo: 'Essa foto já não está publicada, ou não é de um local. Nada mudou.',
      panoramax: 'Não foi possível remover a foto no Panoramax. Tenta outra vez.',
    } as Record<string, string>,
    retry: 'Esta foto já está oculta, mas falta apagá-la no Panoramax. Repete a remoção:',
    station2: 'Posto da foto', back: 'Voltar à conta', sentBy: 'Foto de',
    forbidden: 'Só moderadores e administradores podem ver esta página.',
  },
  en: {
    title: 'Photos of a location or station',
    intro: 'The published photos of this place, in a column per category. Pick the wrong ones and move them together: to another category, another socket, another station of the same location, or another part of the location.',
    allTab: 'All',
    emptyPlace: 'No published photos for this location or station yet.',
    selectedCount: (n: number) => (n === 1 ? '1 selected' : `${n} selected`),
    of: (n: string) => `Photos of ${n}`,
    lookup: 'Open', lookupLabel: 'Code of a station (EZC-AMD-00051) or of a location (HUB-w…, EST-w…)',
    notFound: 'There is no active station or location with that code.',
    none: 'No photo in this category.',
    main: (t: string) => `Main photo of ${t}`,
    mainWarn: 'A main photo that moves to another target takes its static link away, until the next one is chosen in “Without a main photo”.',
    moveTitle: 'Move the chosen ones',
    to: 'To', station: 'Station', socket: 'Socket', part: 'Part',
    move: 'Move', max: (n: number) => `Up to ${n} photos at a time.`,
    done: (n: number, f: number) => `${n === 1 ? '1 photo moved' : `${n} photos moved`}.${f ? ` ${f === 1 ? '1 did not change' : `${f} did not change`} (already so, or the target is elsewhere).` : ''}`,
    errors: { bad: 'Invalid request.', none: 'You did not choose any photo.', many: 'Too many photos at once.' } as Record<string, string>,
    makeMain: 'Make it the location’s main photo',
    mainDone: {
      ok: 'Done: it is the location’s new main photo. The static link shows it already.',
      cache: 'It is the location’s new main photo, but the Cloudflare cache was not cleared: the static link still shows the old one. We try again every 6 hours; the Worker logs say why.',
      photo: 'That photo is no longer a published overview of this location. Nothing changed.',
      busy: 'Another photo is being published for this location. Wait a moment and try again.',
      publish: 'Copying the photo to the static link failed. Nothing changed; try again.',
    } as Record<string, string>,
    remove: 'Remove', removeMain: 'Remove the main photo',
    reason: 'Reason', reasonPick: 'Choose the reason', note: 'Note (optional)',
    removed: {
      ok: 'Photo removed.',
      reason: 'Choose a reason to remove it.',
      photo: 'That photo is no longer published, or is not of a location. Nothing changed.',
      panoramax: 'Removing the photo on Panoramax failed. Try again.',
    } as Record<string, string>,
    retry: 'This photo is already hidden, but still has to be deleted on Panoramax. Repeat the removal:',
    station2: 'Photo’s station', back: 'Back to the account', sentBy: 'Photo by',
    forbidden: 'Only moderators and admins can see this page.',
  },
};

const placeQuery = (p: { kind: string; id: string }) => `?${p.kind === 'local' ? 'local' : 'posto'}=${encodeURIComponent(p.id)}`;

function lookupForm(lang: Lang, value: string): string {
  const t = T[lang];
  return `<form method="get" action="${placePhotosPath(lang)}" class="card place-lookup">
<label for="place-id">${t.lookupLabel}</label>
<div class="place-lookup-row">
  <input id="place-id" name="id" value="${esc(value)}" autocomplete="off" spellcheck="false" placeholder="EZC-AMD-00051 / EST-w…">
  <button type="submit" class="button compact">${t.lookup}</button>
</div>
</form>`;
}

export function placeBody(
  lang: Lang, p: Place, q: { movidas?: string | null; falhadas?: string | null; erro?: string | null; principal?: string | null; removida?: string | null; retry?: string | null },
): string {
  const t = T[lang];
  const nameOf = (sid: string) => p.stations.find((s) => s.id === sid)?.name ?? sid;
  // Keys from the query string: own entries only, never Object.prototype's.
  const mainMsg = q.principal && Object.hasOwn(t.mainDone, q.principal)
    ? `<p class="notice" role="${q.principal === 'ok' ? 'status' : 'alert'}">${esc(t.mainDone[q.principal])}</p>` : '';
  const removedMsg = q.removida && Object.hasOwn(t.removed, q.removida)
    ? `<p class="notice" role="${q.removida === 'ok' ? 'status' : 'alert'}">${esc(t.removed[q.removida])}</p>` : '';
  const msg = mainMsg || removedMsg || (q.movidas ? `<p class="notice" role="status">${t.done(Number(q.movidas) || 0, Number(q.falhadas) || 0)}</p>`
    : q.erro && Object.hasOwn(t.errors, q.erro) ? `<p class="notice" role="alert">${esc(t.errors[q.erro])}</p>` : '');
  const locationId = p.location?.id ?? null;
  const canPromote = (x: PlacePhoto) => locationId !== null && x.location_id === locationId
    && (x.part ?? 'overview') === 'overview' && !(p.mains.get(x.id) ?? []).includes(locationId);
  const here = p.kind === 'local' ? locationPath(lang, p.id) : stationPath(lang, p.id);

  // The cards sit inside the move form and forms cannot nest: each removal has
  // its own form after it, and its fields point there with `form=`.
  const removeForms: string[] = [];
  const removeDrawer = (id: string, open = false) => {
    const form = `remove-${esc(id)}`;
    const label = p.mains.has(id) ? t.removeMain : t.remove;
    removeForms.push(`<form method="post" action="${PLACE_REMOVE_ACTION}" id="${form}">
<input type="hidden" name="lang" value="${lang}">
<input type="hidden" name="place" value="${esc(p.kind)}:${esc(p.id)}">
<input type="hidden" name="photo" value="${esc(id)}">
</form>`);
    return `<details class="photo-drawer danger"${open ? ' open' : ''}>
<summary class="button danger-ghost compact">${label}</summary>
<div class="drawer-body remove-photo">
<label for="reason-${esc(id)}">${t.reason}</label>
<select id="reason-${esc(id)}" name="reason" form="${form}" required>${reasonOptions(lang, t.reasonPick)}</select>
<label for="note-${esc(id)}">${t.note}</label>
<input id="note-${esc(id)}" name="note" form="${form}" maxlength="200" autocomplete="off">
<button type="submit" form="${form}" class="button danger compact">${label}</button>
</div></details>`;
  };
  // A removal Panoramax did not finish: the photo is hidden, so it has no card.
  const retry = q.retry ? `<p>${t.retry}</p>\n${removeDrawer(q.retry, true)}` : '';

  if (!p.photos.length) {
    return [
      `<section class="card place-panel">`,
      `<div class="place-panel-head"><h2><a href="${here}">${esc(t.of(p.name ?? p.id))}</a></h2><span class="chip mono">${esc(p.id)}</span></div>`,
      msg,
      retry,
      `<div class="place-empty"><p class="muted">${t.emptyPlace}</p></div>`,
      ...removeForms,
      `</section>`,
    ].filter(Boolean).join('\n');
  }

  const counts = new Map<Movable, number>(MOVABLE.map((c) => [c, p.photos.filter((x) => categoryOf(x) === c).length]));
  const tabs = [
    `<button type="button" class="place-tab" data-place-tab="all" aria-pressed="true">${t.allTab} <span class="tab-n">${p.photos.length}</span></button>`,
    ...MOVABLE.map((c) => `<button type="button" class="place-tab" data-place-tab="${c}" aria-pressed="false">${CATEGORY[c].name[lang]} <span class="tab-n">${counts.get(c) ?? 0}</span></button>`),
  ];
  const srHeadings = MOVABLE.map((c) => `<h3>${CATEGORY[c].name[lang]} (${counts.get(c) ?? 0})</h3>`).join('');

  const cards = p.photos.map((x) => {
    const c = categoryOf(x);
    const img = `${STAGING_PREFIX}${encodeURIComponent(x.id)}/`;
    const where = c === 'tomada' ? x.evse_compact : c === 'local' && isPart(x.part) ? PART_NAME[x.part][lang] : null;
    const catLabel = `${CATEGORY[c].name[lang]}${where ? ` · ${where}` : ''}`;
    const main = (p.mains.get(x.id) ?? []).map((m) => `<span class="chip warn">${esc(t.main(m))}</span>`).join(' ');
    return `<li class="place-card" data-cat="${c}">
<label class="place-card-media">
  <input type="checkbox" name="photo" value="${esc(x.id)}">
  <img src="${img}thumb.jpg" alt="" loading="lazy" width="240" height="180">
  <span class="place-cat-pill">${esc(catLabel)}</span>
</label>
<div class="place-card-body">
  <p class="hint">${p.stations.length > 1 ? `<strong>${esc(nameOf(x.station_id))}</strong> · ` : ''}<a href="${img}main.jpg" target="_blank" rel="noopener">${t.sentBy} <span lang="">${esc(x.credit ?? BRAND)}</span></a></p>
  ${main ? `<p class="place-mains">${main}</p>` : ''}
  ${canPromote(x) ? `<p class="place-promote"><button type="submit" class="button secondary compact" formaction="${PLACE_MAIN_ACTION}" formnovalidate name="main" value="${esc(x.id)}">${t.makeMain}</button></p>` : ''}
  ${x.location_id ? removeDrawer(x.id) : ''}
</div>
</li>`;
  });

  const station = `<select name="station">${p.stations.map((s) => `<option value="${esc(s.id)}">${esc(s.name ?? s.id)} (${esc(s.id)})</option>`).join('')}</select>`;
  const sockets = p.stations.map((s) => {
    const of = p.sockets.filter((x) => x.station_id === s.id);
    const opts = of.map((x) => `<option value="${esc(x.evse_compact)}">${esc([x.evse_id ?? x.evse_compact, x.connector, x.max_kw ? `${x.max_kw} kW` : null].filter(Boolean).join(' · '))}</option>`).join('');
    return of.length ? (p.stations.length > 1 ? `<optgroup label="${esc(s.name ?? s.id)}">${opts}</optgroup>` : opts) : '';
  }).join('');
  const cats = MOVABLE.filter((c) => (c !== 'local' || p.location) && (c !== 'tomada' || sockets))
    .map((c) => `<option value="${c}">${CATEGORY[c].name[lang]}</option>`).join('');
  const parts = PARTS.map((x) => `<option value="${x}">${PART_NAME[x][lang]}</option>`).join('');

  return [
    `<section class="card place-panel">`,
    `<div class="place-panel-head"><h2><a href="${here}">${esc(t.of(p.name ?? p.id))}</a></h2><span class="chip mono">${esc(p.id)}</span></div>`,
    msg,
    retry,
    `<form method="post" action="${PLACE_MOVE_ACTION}" class="place-form">`,
    `<input type="hidden" name="lang" value="${lang}">`,
    `<input type="hidden" name="place" value="${esc(p.kind)}:${esc(p.id)}">`,
    `<div class="place-tabs" role="toolbar" aria-label="${esc(t.title)}">${tabs.join('\n')}</div>`,
    `<div class="sr-only">${srHeadings}</div>`,
    `<ul class="place-grid" role="list">${cards.join('\n')}</ul>`,
    `<fieldset class="place-move-bar"><legend>${t.moveTitle} <span class="place-selected-count chip ok" data-tpl="${esc(t.selectedCount(9).replace('9', '{n}'))}" hidden></span></legend>`,
    `<div class="place-move-fields">`,
    `<label class="place-field">${t.to} <select name="category" data-move-cat>${cats}</select></label>`,
    p.stations.length > 1 ? `<label class="place-field" data-move-field="station">${t.station} ${station}</label>` : `<input type="hidden" name="station" value="${esc(p.stations[0]?.id ?? '')}">`,
    sockets ? `<label class="place-field" data-move-field="socket">${t.socket} <select name="socket">${sockets}</select></label>` : '',
    p.location ? `<label class="place-field" data-move-field="part">${t.part} <select name="part">${parts}</select> <span class="muted">${esc(p.location.name ?? p.location.id)}</span></label>` : '',
    `<button type="submit" class="button compact">${t.move}</button>`,
    `</div>`,
    p.mains.size ? `<p class="hint">${t.mainWarn}</p>` : '',
    `<p class="hint">${t.max(PLACE_MOVE_MAX)}</p>`,
    `</fieldset>`,
    `</form>`,
    ...removeForms,
    `</section>`,
  ].filter(Boolean).join('\n');
}

// The photo a failed removal came back with (?foto=), while it is still a
// hidden «Local» photo of this place.
async function retryPhoto(env: { DB: unknown }, place: Place, raw: string | null): Promise<string | null> {
  if (!raw || !UUID.test(raw)) return null;
  const x = await db(env).prepare(`SELECT id, station_id FROM photos WHERE id = ? AND status = 'hidden' AND location_id IS NOT NULL`)
    .bind(raw.toLowerCase()).first<{ id: string; station_id: string }>();
  return x && place.stations.some((s) => s.id === x.station_id) ? x.id : null;
}

// GET /admin/fotos?posto=ID | ?local=ID | ?id=ID (the lookup form).
export async function placePhotosHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>): Promise<Response> {
  const t = T[lang];
  const url = new URL(request.url);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(placePhotosPath(lang) + url.search)}`, 'cache-control': 'no-store' } });
  const shell = (body: string) => layout({
    lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true, module: '/placephotos.js',
    switchTo: { pt: placePhotosPath('pt') + url.search, en: placePhotosPath('en') + url.search }, body,
  });
  if (!canModerate(user.role)) {
    return page(lang, shell(`<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`), 403, headers);
  }
  const raw = (url.searchParams.get('local') ?? url.searchParams.get('posto') ?? url.searchParams.get('id') ?? '').trim();
  const kind = url.searchParams.has('local') || (!url.searchParams.has('posto') && LOCATION_ID.test(raw)) ? 'local' : 'posto';
  const place = raw ? await getPlace(env, kind, raw) : null;
  const retry = place ? await retryPhoto(env, place, url.searchParams.get('foto')) : null;
  const body = [
    `<h1>${t.title}</h1>`,
    `<p>${t.intro}</p>`,
    lookupForm(lang, raw),
    raw && !place ? `<p class="notice" role="alert">${t.notFound}</p>` : '',
    place ? placeBody(lang, place, {
      movidas: url.searchParams.get('movidas'), falhadas: url.searchParams.get('falhadas'), erro: url.searchParams.get('erro'),
      principal: url.searchParams.get('principal'), removida: url.searchParams.get('removida'), retry,
    }) : '',
    `<p><a href="${accountPath(lang)}">${t.back}</a></p>`,
  ].filter(Boolean).join('\n');
  return page(lang, shell(body), 200, headers);
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

// POST /admin/fotos/mover: move the chosen photos, one movePhoto each. The
// target comes from the form, but movePhoto checks it is the same place.
export async function movePlacePhotos(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const placeRaw = String(form.get('place') ?? '');
  const [pk, pid = ''] = placeRaw.split(':');
  const kind = pk === 'local' ? 'local' : 'posto';
  const okPlace = kind === 'local' ? LOCATION_ID.test(pid) : STATION_ID.test(pid);
  const backTo = okPlace ? `${placePhotosPath(lang)}${placeQuery({ kind, id: pid })}` : placePhotosPath(lang);
  const back = (q: string) => redirect(`${backTo}${okPlace ? '&' : '?'}${q}`);
  const user: SessionUser | null = await currentUser(request, env as unknown as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backTo)}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const category = form.get('category');
  const ids = form.getAll('photo').filter((x): x is string => typeof x === 'string' && UUID.test(x)).map((x) => x.toLowerCase());
  if (!okPlace || !isMovable(category)) return back('erro=bad');
  if (!ids.length) return back('erro=none');
  if (ids.length > PLACE_MOVE_MAX) return back('erro=many');
  const station = form.get('station');
  const socket = form.get('socket');
  const part = form.get('part');
  const target = category === 'tomada' ? (typeof socket === 'string' ? socket : '')
    : category === 'local' ? undefined
    : typeof station === 'string' ? station : '';
  let moved = 0;
  let failed = 0;
  // One after the other: each move tags Panoramax and may touch R2.
  for (const id of new Set(ids)) {
    const r = await movePhoto(env, user, id, { category, target, part: category === 'local' && isPart(part) ? part : undefined }, fetcher, now)
      .catch(() => ({ error: 'unavailable' as const, status: 503 }));
    if ('ok' in r) moved++; else failed++;
  }
  return back(`movidas=${moved}&falhadas=${failed}`);
}

// POST /admin/fotos/principal: make one overview the main photo of its
// location. The target is the photo's own location, read from D1 (never
// from the form); chooseMain refuses anything but a published overview of
// an active location.
export async function promotePlaceMain(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const [pk, pid = ''] = String(form.get('place') ?? '').split(':');
  const kind = pk === 'local' ? 'local' : 'posto';
  const okPlace = kind === 'local' ? LOCATION_ID.test(pid) : STATION_ID.test(pid);
  const backTo = okPlace ? `${placePhotosPath(lang)}${placeQuery({ kind, id: pid })}` : placePhotosPath(lang);
  const back = (q: string) => redirect(`${backTo}${okPlace ? '&' : '?'}${q}`);
  const user = await currentUser(request, env as unknown as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backTo)}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = form.get('main');
  if (typeof id !== 'string' || !UUID.test(id)) return back('erro=bad');
  const photo = await db(env).prepare(`SELECT location_id FROM photos WHERE id = ?`).bind(id.toLowerCase()).first<{ location_id: string | null }>();
  if (!photo?.location_id) return back('principal=photo');
  try {
    const done = await chooseMain(env, photo.location_id, id.toLowerCase(), user.id, fetcher, now);
    if (done.stale) return back('principal=busy');
    if (!done.targets.length) return back('principal=photo');
    return back(done.cachePending ? 'principal=cache' : 'principal=ok');
  } catch {
    return back('principal=publish');
  }
}

// POST /admin/fotos/remover: remove one «Local» photo with a reason, the same
// path as DELETE /api/v1/photos/{id}. Station and socket photos are removed on
// the station's page. Removing the main photo leaves the location in «Sem foto
// principal».
export async function removePlacePhoto(request: Request, env: TakedownEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const [pk, pid = ''] = String(form.get('place') ?? '').split(':');
  const kind = pk === 'local' ? 'local' : 'posto';
  const okPlace = kind === 'local' ? LOCATION_ID.test(pid) : STATION_ID.test(pid);
  const backTo = okPlace ? `${placePhotosPath(lang)}${placeQuery({ kind, id: pid })}` : placePhotosPath(lang);
  const back = (q: string) => redirect(`${backTo}${okPlace ? '&' : '?'}${q}`);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backTo)}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const raw = form.get('photo');
  if (!okPlace || typeof raw !== 'string' || !UUID.test(raw)) return back('erro=bad');
  const id = raw.toLowerCase();
  const reason = form.get('reason');
  if (!isReason(reason)) return back(`removida=reason&foto=${id}`);
  // Hidden too: deletePhoto hides the photo before Panoramax deletes it, so a
  // removal that failed there is repeated on a hidden one.
  const photo = await db(env).prepare(`SELECT location_id FROM photos WHERE id = ? AND status IN ('published', 'hidden')`).bind(id).first<{ location_id: string | null }>();
  if (!photo?.location_id) return back('removida=photo');
  const r = await deletePhoto(env, user, id, { reason, note: form.get('note') ?? undefined }, fetcher as typeof fetch, now);
  if ('ok' in r) return back('removida=ok');
  return back(r.error === 'panoramax' ? `removida=panoramax&foto=${id}` : 'removida=photo');
}
