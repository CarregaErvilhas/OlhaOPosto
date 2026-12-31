// «Gerir um sítio» (Docs/arquitetura.md, *Moderação*): the published photos of
// one station, or of every station of a location, in a section per target. The
// moderator ticks some and makes one the main photo, moves them, or removes
// one. The only page where a published photo changes by hand.
//
// One rule for a main photo that leaves its target, by a move or a removal: if
// the target has other photos, the moderator says which one takes its place, in
// the same step (the page asks, src: stepPage); with none, the page says that
// the static link will answer 404. Choosing goes first (chooseMain, like PUT
// /api/v1/selections), so if the first choice fails nothing else changes; if a
// later one fails among several targets, the page reports a partial update.
//
// Each move goes through movePhoto (src/move.ts), which keeps the same-place
// rule, and a removal through deletePhoto (DELETE /api/v1/photos/{id}).

import { currentUser, page, sameOrigin, type SessionUser } from './auth.ts';
import { CATEGORY, MOVABLE, PARTS, PART_NAME, categoryOf, columnsFor, isMovable, isPart, mainTargets, type Movable } from './categories.ts';
import { searchStations } from './data.ts';
import { LOCATION_ID, locationPath, searchLocations } from './locations.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { deletePhoto } from './photoapi.ts';
import type { PhotoEnv } from './photos.ts';
import { chooseMain, type PublishEnv } from './publish.ts';
import { canModerate, STAGING_PREFIX } from './moderation.ts';
import { blurPath, modLabels, modNav, placePhotosPath } from './modnav.ts';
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

export { placePhotosPath };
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
  // The photo's own location: it may be another than the place's (a zone of
  // the hub), or one that dissolved.
  location_name?: string | null; location_status?: string | null;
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
  // Dissolved locations: their static link keeps the photo it has when that
  // photo moves, and nothing else can take its place (src/move.ts).
  frozen: Set<string>;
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
  if (!ids.length) return { kind, id, name, location, stations, photos: [], sockets: [], mains: new Map(), frozen: new Set() };
  // One JSON parameter: D1 takes 100 at most.
  const marks = 'SELECT value FROM json_each(?)';
  const list = JSON.stringify(ids);
  const [photos, sockets, sel] = await Promise.all([
    db(env).prepare(
      `SELECT p.id, p.station_id, p.kind, p.evse_compact, p.location_id, p.part, p.credit, l.name AS location_name, l.status AS location_status
         FROM photos p LEFT JOIN locations l ON l.id = p.location_id
        WHERE p.station_id IN (${marks}) AND p.status = 'published' AND p.origin = 'olhaoposto'
        ORDER BY p.created_at DESC LIMIT ${PLACE_PHOTO_LIMIT}`,
    ).bind(list).all<PlacePhoto>(),
    db(env).prepare(
      `SELECT station_id, evse_compact, evse_id, connector, max_kw FROM evses
        WHERE station_id IN (${marks}) AND COALESCE(evse_compact, '') <> '' ORDER BY station_id, point_id`,
    ).bind(list).all<PlaceSocket>(),
    db(env).prepare(
      `SELECT sel.target, sel.photo_id, l.status AS location_status FROM selections sel LEFT JOIN locations l ON l.id = sel.target
        WHERE sel.station_id IN (${marks}) AND sel.lost_at IS NULL`,
    ).bind(list).all<{ target: string; photo_id: string; location_status: string | null }>(),
  ]);
  const mains = new Map<string, string[]>();
  for (const s of sel.results) mains.set(s.photo_id, [...(mains.get(s.photo_id) ?? []), s.target]);
  return { kind, id, name, location, stations, photos: photos.results, sockets: sockets.results, mains,
    frozen: new Set(sel.results.filter((x) => x.location_status === 'dissolved').map((x) => x.target)) };
}

const T = {
  pt: {
    intro: 'Todas as fotos publicadas de um posto ou de um local, por alvo. Escolhe uma ou mais e diz o que fazer com elas.',
    lookup: 'Abrir', lookupLabel: 'Nome ou código do posto ou do local',
    notFound: 'Não há nenhum posto ou local ativo com esse nome ou código.', found: 'Escolhe o sítio',
    of: (n: string) => `Fotos de ${n}`,
    emptyPlace: 'Ainda não há fotos publicadas neste local ou posto.',
    selected: { none: 'Escolhe fotos na lista', one: '1 foto escolhida', many: '{n} fotos escolhidas' },
    makeMain: 'Tornar principal', move: 'Mover', remove: 'Remover',
    oneOnly: 'Uma foto de cada vez.', upTo: (n: number) => `Até ${n} fotos de cada vez, dentro do mesmo sítio.`,
    to: 'Para', station: 'Posto', socket: 'Tomada', part: 'Parte',
    reason: 'Motivo', reasonPick: 'Escolhe o motivo', note: 'Nota para o autor (opcional)',
    removeWhat: 'Apaga a foto do Panoramax e tira os pontos ao autor.',
    main: 'Principal', mainOf: (t: string) => `Principal de ${t}`, noMain: 'Sem foto principal: escolhe uma.', never: 'Nunca são a foto principal.',
    overviewOnly: 'Só uma vista geral pode ser a principal.', gone: 'Local desfeito: já não pode ter outra foto principal. Passa as fotos para o local novo em «Por tratar».',
    sentBy: 'Foto de', blur: 'Desfocar',
    stepTitle: 'É a foto principal', stepPick: (t: string) => `Que foto fica como principal de ${t}?`,
    stepNobody: 'Nenhuma destas: o link estático passa a dar 404', stepAlone: (t: string) => `${t}: não há outra foto para o lugar dela. O link estático passa a dar 404 até chegar uma.`,
    stepFrozen: (t: string) => `${t} é um local desfeito: o link estático dele passa a dar 404 e já não pode ter outra foto.`,
    cancel: 'Cancelar',
    done: (n: number, f: number) => `${n === 1 ? '1 foto movida' : `${n} fotos movidas`}.${f ? ` ${f === 1 ? '1 não mudou' : `${f} não mudaram`} (já estava assim, ou o alvo é de outro sítio).` : ''}`,
    errors: {
      bad: 'Pedido inválido.', none: 'Não escolheste nenhuma foto.', many: `Demasiadas fotos de uma vez: até ${PLACE_MOVE_MAX}.`, one: 'Escolhe só uma foto para isso.',
    } as Record<string, string>,
    mainDone: {
      ok: 'Feito: é a nova foto principal. O link estático já a mostra.',
      cache: 'É a nova foto principal, mas a cache da Cloudflare não foi limpa: o link estático ainda mostra a antiga. Tentamos outra vez de 6 em 6 horas; os logs do Worker dizem porquê.',
      photo: 'Essa foto não pode ser a principal: tem de estar publicada, e não ser uma chapa, uma entrada ou uma sinalética. Nada mudou.',
      busy: 'Outra foto está a ser publicada para este alvo. Nada mudou; espera um pouco e tenta outra vez.',
      publish: 'Não foi possível copiar a foto para o link estático. Nada mudou; tenta outra vez.',
      partial: 'Algumas fotos principais já mudaram, mas uma das seguintes falhou. A foto não foi movida nem removida; verifica as principais e tenta outra vez.',
    } as Record<string, string>,
    removed: {
      ok: 'Foto removida.', reason: 'Escolhe um motivo para remover. Nada mudou.', photo: 'Essa foto já não está publicada. Nada mudou.',
      panoramax: 'Não foi possível remover a foto no Panoramax. Tenta outra vez.',
    } as Record<string, string>,
    retry: 'Esta foto já está oculta, mas falta apagá-la no Panoramax. Repete a remoção:',
    forbidden: 'Só moderadores e administradores podem ver esta página.', back: 'Voltar à conta',
  },
  en: {
    intro: 'Every published photo of a station or a location, by target. Pick one or more and say what to do with them.',
    lookup: 'Open', lookupLabel: 'Name or code of the station or location',
    notFound: 'There is no active station or location with that name or code.', found: 'Choose the place',
    of: (n: string) => `Photos of ${n}`,
    emptyPlace: 'No published photos for this location or station yet.',
    selected: { none: 'Pick photos in the list', one: '1 photo picked', many: '{n} photos picked' },
    makeMain: 'Make main', move: 'Move', remove: 'Remove',
    oneOnly: 'One photo at a time.', upTo: (n: number) => `Up to ${n} photos at a time, within the same place.`,
    to: 'To', station: 'Station', socket: 'Socket', part: 'Part',
    reason: 'Reason', reasonPick: 'Choose the reason', note: 'Note for the author (optional)',
    removeWhat: 'Deletes the photo from Panoramax and takes the points from its author.',
    main: 'Main', mainOf: (t: string) => `Main photo of ${t}`, noMain: 'No main photo: choose one.', never: 'Never the main photo.',
    overviewOnly: 'Only an overview can be the main one.', gone: 'Dissolved location: it cannot take another main photo. Move its photos to the new location in “To do”.',
    sentBy: 'Photo by', blur: 'Blur',
    stepTitle: 'It is the main photo', stepPick: (t: string) => `Which photo becomes the main one of ${t}?`,
    stepNobody: 'None of these: the static link starts answering 404', stepAlone: (t: string) => `${t}: there is no other photo to take its place. The static link answers 404 until one arrives.`,
    stepFrozen: (t: string) => `${t} is a dissolved location: its static link starts answering 404 and cannot take another photo.`,
    cancel: 'Cancel',
    done: (n: number, f: number) => `${n === 1 ? '1 photo moved' : `${n} photos moved`}.${f ? ` ${f === 1 ? '1 did not change' : `${f} did not change`} (already so, or the target is elsewhere).` : ''}`,
    errors: {
      bad: 'Invalid request.', none: 'You did not choose any photo.', many: `Too many photos at once: up to ${PLACE_MOVE_MAX}.`, one: 'Pick a single photo for that.',
    } as Record<string, string>,
    mainDone: {
      ok: 'Done: it is the new main photo. The static link shows it already.',
      cache: 'It is the new main photo, but the Cloudflare cache was not cleared: the static link still shows the old one. We try again every 6 hours; the Worker logs say why.',
      photo: 'That photo cannot be the main one: it must be published, and not a plate, an entrance or signs. Nothing changed.',
      busy: 'Another photo is being published for this target. Nothing changed; wait a moment and try again.',
      publish: 'Copying the photo to the static link failed. Nothing changed; try again.',
      partial: 'Some main photos already changed, but a later one failed. The photo was not moved or removed; check the main photos and try again.',
    } as Record<string, string>,
    removed: {
      ok: 'Photo removed.', reason: 'Choose a reason to remove it. Nothing changed.', photo: 'That photo is no longer published. Nothing changed.',
      panoramax: 'Removing the photo on Panoramax failed. Try again.',
    } as Record<string, string>,
    retry: 'This photo is already hidden, but still has to be deleted on Panoramax. Repeat the removal:',
    forbidden: 'Only moderators and admins can see this page.', back: 'Back to the account',
  },
};

const placeQuery = (p: { kind: string; id: string }) => `?${p.kind === 'local' ? 'local' : 'posto'}=${encodeURIComponent(p.id)}`;

function lookupForm(lang: Lang, value: string): string {
  const t = T[lang];
  return `<form method="get" action="${placePhotosPath(lang)}" class="card place-lookup">
<label for="place-id">${t.lookupLabel}</label>
<div class="place-lookup-row">
  <input id="place-id" name="id" type="search" value="${esc(value)}" maxlength="100" autocomplete="off" spellcheck="false">
  <button type="submit" class="button compact">${t.lookup}</button>
</div>
</form>`;
}

// The name a target goes by on this page.
function targetName(lang: Lang, p: Place, target: string): string {
  if (LOCATION_ID.test(target)) return (target === p.location?.id ? p.location.name : p.photos.find((x) => x.location_id === target)?.location_name) ?? target;
  const station = p.stations.find((s) => s.id === target);
  if (station) return station.name ?? target;
  return `${T[lang].socket} ${p.sockets.find((x) => x.evse_compact === target)?.evse_id ?? target}`;
}

// The target a photo can be the main one of by hand, as chooseMain has it: a
// socket photo only of its socket, a location's only if it is an overview.
const ownTarget = (x: PlacePhoto): string | null => mainTargets(x)[0] ?? null;

// `incumbent`: the main photo that leaves, so its successor replaces only it.
interface Leaving { target: string; incumbent: string; heirs: PlacePhoto[]; frozen: boolean }
// The static links that lose their photo when `ids` go: all of theirs when
// removed; when moved, those the photo no longer stands for.
function leaving(p: Place, ids: string[], stays: (x: PlacePhoto) => string[] | null): Leaving[] {
  const out: Leaving[] = [];
  for (const x of p.photos.filter((q) => ids.includes(q.id))) {
    const keeps = stays(x);
    for (const target of p.mains.get(x.id) ?? []) {
      const frozen = p.frozen.has(target);
      if (keeps && (frozen || keeps.includes(target))) continue;
      out.push({ target, incumbent: x.id, frozen, heirs: frozen ? [] : p.photos.filter((h) => !ids.includes(h.id) && ownTarget(h) === target) });
    }
  }
  return out;
}

const thumb = (id: string, size = 'thumb') => `${STAGING_PREFIX}${encodeURIComponent(id)}/${size}.jpg`;

// Asked between the button and the change: who takes the place of a main photo.
function stepPage(lang: Lang, p: Place, action: string, label: string, danger: boolean, form: FormData, lost: Leaving[]): string {
  const t = T[lang];
  const kept = [...form].filter(([k, v]) => typeof v === 'string' && !k.startsWith('heir:') && k !== 'confirmed')
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(String(v))}">`).join('');
  const blocks = lost.map((l) => {
    const name = esc(targetName(lang, p, l.target));
    if (!l.heirs.length) return `<p class="notice">${l.frozen ? t.stepFrozen(name) : t.stepAlone(name)}</p>`;
    const choice = (value: string, inner: string) => `<label class="lost-choice"><input type="radio" name="heir:${esc(l.target)}" value="${value}" required>${inner}</label>`;
    return `<fieldset><legend>${t.stepPick(name)}</legend>
<div class="lost-gallery">
${l.heirs.map((h) => choice(esc(h.id), `<img src="${thumb(h.id)}" alt="" loading="lazy"><span>${t.sentBy} <span lang="">${esc(h.credit ?? BRAND)}</span> · <a href="${thumb(h.id, 'main')}" target="_blank" rel="noopener">1024 px</a></span>`)).join('\n')}
</div>
<p>${choice('none', `<span>${t.stepNobody}</span>`)}</p>
</fieldset>`;
  });
  return `<section class="card place-step lost-item">
<h2>${t.stepTitle}</h2>
<form method="post" action="${action}">
${kept}<input type="hidden" name="confirmed" value="1">
${blocks.join('\n')}
<div class="queue-actions"><button type="submit" class="button${danger ? ' danger' : ''}">${label}</button>
<a class="button secondary" href="${placePhotosPath(lang)}${placeQuery(p)}">${t.cancel}</a></div>
</form>
</section>`;
}

function removeFields(lang: Lang, n = ''): string {
  const t = T[lang];
  return `<label for="reason${n}">${t.reason}</label>
<select id="reason${n}" name="reason">${reasonOptions(lang, t.reasonPick)}</select>
<label for="note${n}">${t.note}</label>
<input id="note${n}" name="note" maxlength="200" autocomplete="off">`;
}

export function placeBody(
  lang: Lang, p: Place, q: { movidas?: string | null; falhadas?: string | null; erro?: string | null; principal?: string | null; removida?: string | null; retry?: string | null },
): string {
  const t = T[lang];
  // Keys from the query string: own entries only, never Object.prototype's.
  const say = (texts: Record<string, string>, key: string | null | undefined) => (key && Object.hasOwn(texts, key)
    ? `<p class="notice${key === 'ok' ? ' ok' : ''}" role="${key === 'ok' ? 'status' : 'alert'}">${esc(texts[key])}</p>` : '');
  const msg = say(t.mainDone, q.principal) + say(t.removed, q.removida) + say(t.errors, q.erro)
    + (q.movidas ? `<p class="notice ok" role="status">${t.done(Number(q.movidas) || 0, Number(q.falhadas) || 0)}</p>` : '');
  const here = p.kind === 'local' ? locationPath(lang, p.id) : stationPath(lang, p.id);
  const hidden = `<input type="hidden" name="lang" value="${lang}"><input type="hidden" name="place" value="${esc(p.kind)}:${esc(p.id)}">`;
  // A removal Panoramax did not finish: the photo is hidden, so it has no card.
  const retry = q.retry ? `<form method="post" action="${PLACE_REMOVE_ACTION}" class="drawer-body place-retry">
${hidden}<input type="hidden" name="photo" value="${esc(q.retry)}">
<p>${t.retry}</p>
${removeFields(lang, '-retry')}
<button type="submit" class="button danger">${t.remove}</button>
</form>` : '';
  const top = [
    `<div class="place-top"><h2><a href="${here}">${esc(t.of(p.name ?? p.id))}</a></h2><span class="chip mono">${esc(p.id)}</span></div>`,
    msg,
    retry,
  ];
  if (!p.photos.length) return [...top, `<p class="muted">${t.emptyPlace}</p>`].filter(Boolean).join('\n');

  const card = (x: PlacePhoto) => {
    const mains = p.mains.get(x.id) ?? [];
    const c = categoryOf(x);
    const what = c === 'local' && isPart(x.part) ? PART_NAME[x.part][lang] : c === 'chapa' && p.stations.length > 1 ? p.stations.find((s) => s.id === x.station_id)?.name ?? x.station_id : '';
    // «Principal» where its section says of what; the others by name (a socket
    // photo is often its station's main one too).
    const badge = mains.map((m) => `<span class="chip warn">${m === ownTarget(x) ? t.main : esc(t.mainOf(targetName(lang, p, m)))}</span>`).join(' ');
    return `<li class="place-card${mains.length ? ' is-main' : ''}">
<label class="place-card-media">
  <input type="checkbox" name="photo" value="${esc(x.id)}" aria-label="${esc(`${t.sentBy} ${x.credit ?? BRAND}${what ? ` (${what})` : ''}`)}">
  <img src="${thumb(x.id)}" alt="" loading="lazy" width="240" height="180">
  ${what ? `<span class="place-cat-pill">${esc(what)}</span>` : ''}
</label>
<div class="place-card-body">
  ${badge ? `<p class="place-mains">${badge}</p>` : ''}
  <p class="hint"><a href="${thumb(x.id, 'main')}" target="_blank" rel="noopener">${t.sentBy} <span lang="">${esc(x.credit ?? BRAND)}</span></a> · <a href="${blurPath(lang, x.id)}">${t.blur}</a></p>
</div>
</li>`;
  };
  const section = (title: string, code: string, photos: PlacePhoto[], note = '', canMain = true) => {
    // The main photo first, then as they came.
    const isMain = (x: PlacePhoto) => Number((p.mains.get(x.id) ?? []).includes(ownTarget(x) ?? ''));
    const list = [...photos].sort((a, b) => isMain(b) - isMain(a));
    const missing = canMain && photos.some((x) => ownTarget(x)) && !photos.some(isMain);
    return `<section class="card place-target">
<h3>${title} <span class="muted">${esc(code)} (${photos.length})</span></h3>
${note ? `<p class="hint">${note}</p>` : ''}${missing ? `<p class="notice">${t.noMain}</p>` : ''}
<ul class="place-grid" role="list">${list.map(card).join('\n')}</ul>
</section>`;
  };
  const of = (c: Movable) => p.photos.filter((x) => categoryOf(x) === c);
  const groups: string[] = [];
  // The place's own location first; dissolved ones last.
  const rank = (x: PlacePhoto) => (x.location_id === p.location?.id ? 0 : x.location_status === 'dissolved' ? 2 : 1);
  const locations = Map.groupBy(of('local').sort((a, b) => rank(a) - rank(b)), (x) => x.location_id ?? '');
  for (const [id, photos] of locations) {
    const gone = photos[0].location_status === 'dissolved';
    groups.push(section(`${CATEGORY.local.name[lang]}: ${esc(targetName(lang, p, id))}`, id, photos, gone ? t.gone : t.overviewOnly, !gone));
  }
  for (const st of p.stations) {
    const general = of('posto').filter((x) => x.station_id === st.id);
    if (general.length) groups.push(section(`${CATEGORY.posto.name[lang]}: ${esc(st.name ?? st.id)}`, st.id, general));
    const bySocket = Map.groupBy(of('tomada').filter((x) => x.station_id === st.id), (x) => x.evse_compact ?? '');
    for (const [evse, photos] of [...bySocket].sort(([a], [b]) => a.localeCompare(b))) {
      const k = p.sockets.find((x) => x.evse_compact === evse);
      groups.push(section(`${CATEGORY.tomada.name[lang]}: ${esc(k?.evse_id ?? evse)}`, [k?.connector, k?.max_kw ? `${k.max_kw} kW` : null].filter(Boolean).join(' · '), photos));
    }
  }
  if (of('chapa').length) groups.push(section(CATEGORY.chapa.name[lang], '', of('chapa'), t.never, false));

  const station = `<select name="station">${p.stations.map((s) => `<option value="${esc(s.id)}">${esc(s.name ?? s.id)} (${esc(s.id)})</option>`).join('')}</select>`;
  const sockets = p.stations.map((s) => {
    const mine = p.sockets.filter((x) => x.station_id === s.id);
    const opts = mine.map((x) => `<option value="${esc(x.evse_compact)}">${esc([x.evse_id ?? x.evse_compact, x.connector, x.max_kw ? `${x.max_kw} kW` : null].filter(Boolean).join(' · '))}</option>`).join('');
    return mine.length ? (p.stations.length > 1 ? `<optgroup label="${esc(s.name ?? s.id)}">${opts}</optgroup>` : opts) : '';
  }).join('');
  const cats = MOVABLE.filter((c) => (c !== 'local' || p.location) && (c !== 'tomada' || sockets))
    .map((c) => `<option value="${c}">${CATEGORY[c].name[lang]}</option>`).join('');
  const parts = PARTS.map((x) => `<option value="${x}">${PART_NAME[x][lang]}</option>`).join('');

  // One form: the photos ticked, and three buttons that each go to their own
  // POST. No `required` inside: it would stop the other two.
  return [
    ...top,
    `<form method="post" action="${PLACE_MOVE_ACTION}" class="place-form">`,
    hidden,
    `<div class="place-bar">
<p class="place-count" role="status" data-none="${esc(t.selected.none)}" data-one="${esc(t.selected.one)}" data-many="${esc(t.selected.many)}"><strong>${t.selected.none}</strong></p>
<div class="place-actions">
<button type="submit" class="button compact" formaction="${PLACE_MAIN_ACTION}" data-needs="one">${t.makeMain}</button>
<details class="place-act" name="place-act"><summary class="button secondary compact">${t.move}…</summary>
<div class="drawer-body">
<label class="place-field">${t.to} <select name="category" data-move-cat>${cats}</select></label>
${p.stations.length > 1 ? `<label class="place-field" data-move-field="station">${t.station} ${station}</label>` : `<input type="hidden" name="station" value="${esc(p.stations[0]?.id ?? '')}">`}
${sockets ? `<label class="place-field" data-move-field="socket">${t.socket} <select name="socket">${sockets}</select></label>` : ''}
${p.location ? `<label class="place-field" data-move-field="part">${t.part} <select name="part">${parts}</select></label>` : ''}
<p class="hint">${t.upTo(PLACE_MOVE_MAX)}</p>
<button type="submit" class="button compact" data-needs="some">${t.move}</button>
</div></details>
<details class="place-act danger" name="place-act"><summary class="button danger-ghost compact">${t.remove}…</summary>
<div class="drawer-body">
${removeFields(lang)}
<p class="hint">${t.oneOnly} ${t.removeWhat} ${modLabels(lang).noUndo}</p>
<button type="submit" class="button danger compact" formaction="${PLACE_REMOVE_ACTION}" data-needs="one">${t.remove}</button>
</div></details>
</div>
</div>`,
    ...groups,
    `</form>`,
  ].filter(Boolean).join('\n');
}

// The photo a failed removal came back with (?foto=), while it is still a
// hidden photo of this place.
async function retryPhoto(env: { DB: unknown }, place: Place, raw: string | null): Promise<string | null> {
  if (!raw || !UUID.test(raw)) return null;
  const x = await db(env).prepare(`SELECT id, station_id FROM photos WHERE id = ? AND status = 'hidden'`)
    .bind(raw.toLowerCase()).first<{ id: string; station_id: string }>();
  return x && place.stations.some((s) => s.id === x.station_id) ? x.id : null;
}

function shell(lang: Lang, search: string, body: string): string {
  const title = modLabels(lang).place;
  return layout({
    lang, title: `${title} · ${BRAND}`, description: title, noindex: true, module: '/placephotos.js',
    switchTo: { pt: placePhotosPath('pt') + search, en: placePhotosPath('en') + search }, body,
  });
}

// What was typed is not a code: the stations and locations it names.
const HITS = 10;
async function lookupHits(lang: Lang, env: { DB: unknown }, raw: string): Promise<string> {
  const E = env as { DB: D1Database };
  const [locations, stations] = await Promise.all([searchLocations(E, raw, HITS), searchStations(E as never, raw, HITS)]);
  const link = (kind: 'local' | 'posto', id: string, name: string | null) =>
    `<li><a href="${placePhotosPath(lang)}${placeQuery({ kind, id })}">${esc(name ?? id)}</a> <span class="muted">${esc(id)}</span></li>`;
  const items = [...locations.map((l) => link('local', l.id, l.name)), ...stations.map((s) => link('posto', s.id, s.name))];
  return items.length ? `<h2>${T[lang].found}</h2>\n<ul class="place-hits">${items.join('')}</ul>` : `<p class="notice" role="alert">${T[lang].notFound}</p>`;
}

// GET /admin/fotos?posto=ID | ?local=ID | ?id=ID or a name (the lookup form).
export async function placePhotosHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>): Promise<Response> {
  const t = T[lang];
  const url = new URL(request.url);
  const title = modLabels(lang).place;
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(placePhotosPath(lang) + url.search)}`, 'cache-control': 'no-store' } });
  if (!canModerate(user.role)) {
    return page(lang, shell(lang, url.search, `<div class="page-msg">\n<h1>${title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`), 403, headers);
  }
  const raw = (url.searchParams.get('local') ?? url.searchParams.get('posto') ?? url.searchParams.get('id') ?? '').trim().slice(0, 100);
  const kind = url.searchParams.has('local') || (!url.searchParams.has('posto') && LOCATION_ID.test(raw)) ? 'local' : 'posto';
  const place = raw ? await getPlace(env, kind, raw) : null;
  const retry = place ? await retryPhoto(env, place, url.searchParams.get('foto')) : null;
  const body = [
    modNav(lang, 'place'),
    `<h1>${title}</h1>`,
    `<p>${t.intro}</p>`,
    lookupForm(lang, raw),
    raw && !place ? await lookupHits(lang, env, raw) : '',
    place ? placeBody(lang, place, {
      movidas: url.searchParams.get('movidas'), falhadas: url.searchParams.get('falhadas'), erro: url.searchParams.get('erro'),
      principal: url.searchParams.get('principal'), removida: url.searchParams.get('removida'), retry,
    }) : '',
  ].filter(Boolean).join('\n');
  return page(lang, shell(lang, url.search, body), 200, headers);
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

interface PlacePost {
  lang: Lang; form: FormData; user: SessionUser; kind: 'local' | 'posto'; id: string; okPlace: boolean;
  // The photos ticked, once each, lower case.
  ids: string[];
  back: (q: string) => Response;
}
// What the three POSTs share: our own page, a moderator, the place to go back to.
async function placePost(request: Request, env: { DB: unknown }): Promise<PlacePost | Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const [pk, id = ''] = String(form.get('place') ?? '').split(':');
  const kind = pk === 'local' ? 'local' : 'posto';
  const okPlace = kind === 'local' ? LOCATION_ID.test(id) : STATION_ID.test(id);
  const backTo = okPlace ? `${placePhotosPath(lang)}${placeQuery({ kind, id })}` : placePhotosPath(lang);
  const user = await currentUser(request, env as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backTo)}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const ids = [...new Set(form.getAll('photo').filter((x): x is string => typeof x === 'string' && UUID.test(x)).map((x) => x.toLowerCase()))];
  return { lang, form, user, kind, id, okPlace, ids, back: (q) => redirect(`${backTo}${okPlace ? '&' : '?'}${q}`) };
}

// The main photos that leave, and their successors: how many were published
// and whether a cache purge is pending when the change can go on, else the
// answer (the question, or what stopped it). A successor is chosen before
// anything moves or goes.
async function successors(
  env: PublishEnv, r: PlacePost, place: Place | null, lost: Leaving[], step: { action: string; label: string; danger: boolean },
  fetcher: Fetch, now: Date, headers: Record<string, string>,
): Promise<Response | { done: number; cachePending: boolean }> {
  if (!place || !lost.length) return { done: 0, cachePending: false };
  const pick = (l: Leaving) => {
    const v = r.form.get(`heir:${l.target}`);
    return v === 'none' ? 'none' : l.heirs.find((h) => h.id === v)?.id ?? null;
  };
  if (r.form.get('confirmed') !== '1' || lost.some((l) => l.heirs.length && !pick(l))) {
    const body = [modNav(r.lang, 'place'), `<h1>${modLabels(r.lang).place}</h1>`, stepPage(r.lang, place, step.action, step.label, step.danger, r.form, lost)].join('\n');
    return page(r.lang, shell(r.lang, placeQuery(place), body), 200, headers);
  }
  let doneCount = 0;
  let cachePending = false;
  for (const l of lost) {
    const heir = l.heirs.length ? pick(l) : 'none';
    if (!heir || heir === 'none') continue;
    try {
      // Only over the photo that leaves: a main photo another moderator
      // chose since the read stays, and nothing moves or goes (busy).
      const done = await chooseMain(env, l.target, heir, r.user.id, fetcher, now, { replaces: l.incumbent });
      if (done.stale) return r.back(doneCount ? 'principal=partial' : 'principal=busy');
      if (!done.targets.length) return r.back(doneCount ? 'principal=partial' : 'principal=photo');
      cachePending = cachePending || Boolean(done.cachePending);
      doneCount++;
    } catch {
      return r.back(doneCount ? 'principal=partial' : 'principal=publish');
    }
  }
  return { done: doneCount, cachePending };
}

// POST /admin/fotos/mover: move the chosen photos, one movePhoto each. The
// target comes from the form, but movePhoto checks it is the same place.
export async function movePlacePhotos(
  request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date(), headers: Record<string, string> = {},
): Promise<Response> {
  const r = await placePost(request, env);
  if (r instanceof Response) return r;
  const { form, back, ids } = r;
  const category = form.get('category');
  if (!r.okPlace || !isMovable(category)) return back('erro=bad');
  if (!ids.length) return back('erro=none');
  if (ids.length > PLACE_MOVE_MAX) return back('erro=many');
  const station = form.get('station');
  const socket = form.get('socket');
  const partRaw = form.get('part');
  const part = category === 'local' && isPart(partRaw) ? partRaw : undefined;
  const target = category === 'tomada' ? (typeof socket === 'string' ? socket : '')
    : category === 'local' ? undefined
    : typeof station === 'string' ? station : '';
  const place = await getPlace(env, r.kind, r.id);
  // A target of another place: movePhoto refuses it, so nobody is asked.
  const here = place && (category === 'local' ? place.location !== null
    : category === 'tomada' ? place.sockets.some((k) => k.evse_compact === target) : place.stations.some((s) => s.id === target));
  // What each photo will stand for where it goes (src/move.ts).
  const lost = here ? leaving(place, ids, (x) => mainTargets({
    station_id: category === 'tomada' ? place.sockets.find((k) => k.evse_compact === target)?.station_id ?? x.station_id
      : category === 'local' ? x.station_id : target ?? x.station_id,
    ...columnsFor(category, target ?? null, x.location_id ?? place.location?.id ?? null, part ?? 'overview'),
  })) : [];
  const ask = await successors(env, r, place, lost, { action: PLACE_MOVE_ACTION, label: T[r.lang].move, danger: false }, fetcher, now, headers);
  if (ask instanceof Response) return ask;
  let moved = 0;
  let failed = 0;
  // One after the other: each move tags Panoramax and may touch R2.
  for (const id of ids) {
    const m = await movePhoto(env, r.user, id, { category, target, part }, fetcher, now)
      .catch(() => ({ error: 'unavailable' as const, status: 503 }));
    if ('ok' in m) moved++; else failed++;
  }
  const main = ask.cachePending ? '&principal=cache' : failed && ask.done ? '&principal=ok' : '';
  return back(`movidas=${moved}&falhadas=${failed}${main}`);
}

// POST /admin/fotos/principal: make one photo the main one of its own target
// (its location, socket or station), read from D1 and never from the form;
// chooseMain refuses a plate, an entrance, signs and a dissolved location.
export async function promotePlaceMain(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  const r = await placePost(request, env);
  if (r instanceof Response) return r;
  if (!r.ids.length) return r.back('erro=none');
  if (r.ids.length > 1) return r.back('erro=one');
  const photo = await db(env).prepare(`SELECT id, station_id, kind, evse_compact, location_id, part, credit FROM photos WHERE id = ?`)
    .bind(r.ids[0]).first<PlacePhoto>();
  const target = photo ? ownTarget(photo) : null;
  if (!target) return r.back('principal=photo');
  try {
    const done = await chooseMain(env, target, r.ids[0], r.user.id, fetcher, now);
    if (done.stale) return r.back('principal=busy');
    if (!done.targets.length) return r.back('principal=photo');
    return r.back(done.cachePending ? 'principal=cache' : 'principal=ok');
  } catch {
    return r.back('principal=publish');
  }
}

// POST /admin/fotos/remover: remove one photo with a reason, the same path as
// DELETE /api/v1/photos/{id}.
export async function removePlacePhoto(
  request: Request, env: TakedownEnv, fetcher: Fetch = fetch, now = new Date(), headers: Record<string, string> = {},
): Promise<Response> {
  const r = await placePost(request, env);
  if (r instanceof Response) return r;
  if (!r.okPlace) return r.back('erro=bad');
  if (!r.ids.length) return r.back('erro=none');
  if (r.ids.length > 1) return r.back('erro=one');
  const id = r.ids[0];
  const reason = r.form.get('reason');
  if (!isReason(reason)) return r.back(`removida=reason&foto=${id}`);
  // Hidden too: deletePhoto hides the photo before Panoramax deletes it, so a
  // removal that failed there is repeated on a hidden one.
  const photo = await db(env).prepare(`SELECT station_id FROM photos WHERE id = ? AND status IN ('published', 'hidden')`).bind(id).first<{ station_id: string }>();
  const place = await getPlace(env, r.kind, r.id);
  if (!photo || !place?.stations.some((s) => s.id === photo.station_id)) return r.back('removida=photo');
  const ask = await successors(env, r, place, leaving(place, [id], () => null), { action: PLACE_REMOVE_ACTION, label: T[r.lang].remove, danger: true }, fetcher, now, headers);
  if (ask instanceof Response) return ask;
  const gone = await deletePhoto(env, r.user, id, { reason, note: r.form.get('note') ?? undefined }, fetcher as typeof fetch, now);
  if ('ok' in gone) return r.back(`removida=ok${ask.cachePending ? '&principal=cache' : ''}`);
  const main = ask.cachePending ? '&principal=cache' : ask.done ? '&principal=ok' : '';
  return r.back(`${gone.error === 'panoramax' ? `removida=panoramax&foto=${id}` : 'removida=photo'}${main}`);
}
