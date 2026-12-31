// Locations (Docs/arquitetura.md, *Locais*): the hubs and station areas the
// NAP dashboard decides (Architecture Docs/hubs.md), imported by
// scripts/import-stations.ts. A location is read only here: the page
// /locais/{id} (/en/locations/{id}), GET /api/v1/locations/{id} and the MCP
// tool get_location share getLocation and locationBody.
import { BRAND, NAP_DASHBOARD, PANORAMAX_URL, PICTURES, SITE, esc, layout, lightboxMarkup, lightboxPicture, nap, osmEditUrl, photoList, photoPath, questionsCard, shownPicture, stationPath, tagRow, uploadPath, type Lang } from './pages.ts';
import { PARTS, PART_NAME, isPart } from './categories.ts';
import { isD1Error } from './data.ts';
import { openQuestions, type Question } from './questions.ts';
import { boundingBox, distanceM, isPublic, listed, LISTED_SQL, LOCATION_LISTED_SQL, locationQuery, PUBLIC_SQL, type NearQuery } from './types.ts';

export const LOCATION_ID = /^(HUB|EST)-[wr]\d{1,15}$/;

export interface LocationRow {
  id: string;
  level: 'hub' | 'estacao';
  name: string | null;
  kind: string | null;
  osm_element: string | null;
  hub_id: string | null;
  floor: string | null;
  address: string | null;
  municipality: string | null;
  lat: number;
  lon: number;
  stalls: number;
  status: 'active' | 'dissolved';
  updated_at: string;
}

export interface LocationStation {
  id: string;
  code: string | null;
  name: string | null;
  operator: string | null;
  municipality: string | null;
  status: string;
  access: string | null;
  area_id: string | null;
  sockets: number;
  has_photo: number;
  // The station's main photo (its static link), for the card on the page.
  photo_id: string | null;
  photo_credit: string | null;
  // What people can answer about it (openQuestions).
  questions: string | null;
}

// A published photo of the location («Local», src/categories.ts).
export interface LocationPhoto {
  id: string;
  part: string;
  credit: string | null;
  panoramax_id: string;
}

export interface FoundLocation {
  location: LocationRow;
  hub: LocationRow | null;          // a station area's hub
  areas: LocationRow[];             // a hub's station areas
  stations: LocationStation[];
  // The overview behind pictures.*/<id>.jpg, if there is one.
  main: { photo_id: string; credit: string | null; panoramax_id: string | null } | null;
  // The other published photos of the location, newest first.
  photos: LocationPhoto[];
  // A dissolved location: the ones that took over its stations (written by
  // the import when it dissolved it, migrations/0025).
  successors: LocationRow[];
  // A hub's station areas: the main photo and the other photos of each, so
  // one request gives a hub with all its photos (the postos site asks live).
  areaPhotos: Record<string, { main: FoundLocation['main']; photos: LocationPhoto[] }>;
}

// The location page shows this many of its photos.
const PHOTO_LIMIT = 24;

export const locationPath = (lang: Lang, id: string) =>
  (lang === 'pt' ? '/locais/' : '/en/locations/') + encodeURIComponent(id);

const COLS = 'id, level, name, kind, osm_element, hub_id, floor, address, municipality, lat, lon, stalls, status, updated_at';

// A location's main photo (its static link) and its other published photos.
const MAIN_SQL =
  `SELECT sel.photo_id, p.credit, p.panoramax_id
     FROM selections sel JOIN photos p ON p.id = sel.photo_id
    WHERE sel.target = ? AND sel.published_at IS NOT NULL AND sel.lost_at IS NULL AND p.status = 'published'`;
const PHOTOS_SQL =
  `SELECT id, part, credit, panoramax_id FROM photos
    WHERE location_id = ? AND status = 'published' AND origin = 'olhaoposto' AND panoramax_id IS NOT NULL
    ORDER BY approved_at DESC, id LIMIT ${PHOTO_LIMIT}`;

export async function getLocation(env: { DB: D1Database }, id: string): Promise<FoundLocation | null> {
  if (!LOCATION_ID.test(id)) return null;
  // One round trip: the location, its hub or its areas, its stations (with
  // their main photos), its main photo and its other photos. A hub's stations are the ones whose
  // location is the hub; a station area's, the ones in that area (also when
  // the area sits in a hub). The photos read the photos_location index; the
  // successors, a primary key prefix (none unless it was dissolved).
  const [loc, related, stations, main, photos, successors] = await env.DB.batch([
    env.DB.prepare(`SELECT ${COLS} FROM locations WHERE id = ?`).bind(id),
    env.DB.prepare(
      `SELECT ${COLS} FROM locations
        WHERE (hub_id = ?1 AND status = 'active') OR id = (SELECT hub_id FROM locations WHERE id = ?1)
        ORDER BY name, id`,
    ).bind(id),
    env.DB.prepare(
      `SELECT s.id, s.code, s.name, s.operator, s.municipality, s.status, s.access, s.area_id, s.questions,
              (SELECT COUNT(*) FROM evses e WHERE e.station_id = s.id AND e.status = 'active') AS sockets,
              sel.photo_id IS NOT NULL AS has_photo, sel.photo_id, p.credit AS photo_credit
         FROM stations s
         LEFT JOIN selections sel ON sel.target = s.id AND sel.published_at IS NOT NULL AND sel.lost_at IS NULL
         LEFT JOIN photos p ON p.id = sel.photo_id
        WHERE s.location_id = ?1 OR s.area_id = ?1
        ORDER BY s.operator, s.id`,
    ).bind(id),
    env.DB.prepare(MAIN_SQL).bind(id),
    env.DB.prepare(PHOTOS_SQL).bind(id),
    env.DB.prepare(
      `SELECT ${COLS.split(', ').map((c) => `l.${c}`).join(', ')}
         FROM location_successors ls JOIN locations l ON l.id = ls.successor_id
        WHERE ls.location_id = ? ORDER BY l.name, l.id`,
    ).bind(id),
  ]);
  const l = (loc.results as LocationRow[])[0];
  if (!l) return null;
  const rel = related.results as LocationRow[];
  // The stations only for customers are in no list, so not here either, nor the
  // areas with no others: the map counts the same ones (src/sites.ts). A
  // location with only those keeps them: its page is for who has the link.
  const open = (stations.results as LocationStation[]).filter(isPublic);
  const some = open.some(listed);
  const shown = some ? open.filter(listed) : open;
  const closed = (a: LocationRow) => some && open.some((s) => s.area_id === a.id) && !shown.some((s) => s.area_id === a.id);
  const areas = l.level === 'hub' ? rel.filter((r) => r.hub_id === l.id && !closed(r)) : [];
  const mainOf = (rows: unknown[]) => (rows as NonNullable<FoundLocation['main']>[])[0] ?? null;
  const others = (rows: unknown[], m: FoundLocation['main']) => (rows as LocationPhoto[]).filter((p) => p.id !== m?.photo_id);
  const own = mainOf(main.results);
  return {
    location: l,
    hub: rel.find((r) => r.id === l.hub_id) ?? null,
    areas,
    stations: shown,
    main: own,
    photos: others(photos.results, own),
    successors: successors.results as LocationRow[],
    areaPhotos: await areaPhotos(env, areas.map((a) => a.id), mainOf, others),
  };
}

// The photos of a hub's station areas: a second round trip, only for a hub
// with areas (the same two queries as above, on the same indexes, per area).
async function areaPhotos(
  env: { DB: D1Database }, ids: string[],
  mainOf: (rows: unknown[]) => FoundLocation['main'],
  others: (rows: unknown[], m: FoundLocation['main']) => LocationPhoto[],
): Promise<FoundLocation['areaPhotos']> {
  if (!ids.length) return {};
  const got = await env.DB.batch(ids.flatMap((id) => [
    env.DB.prepare(MAIN_SQL).bind(id),
    env.DB.prepare(PHOTOS_SQL).bind(id),
  ]));
  const out: FoundLocation['areaPhotos'] = {};
  ids.forEach((id, i) => {
    const m = mainOf(got[2 * i].results);
    out[id] = { main: m, photos: others(got[2 * i + 1].results, m) };
  });
  return out;
}

// A location found by the word search (/pesquisa): what its result line shows.
export interface LocationHit {
  id: string;
  level: 'hub' | 'estacao';
  name: string | null;
  address: string | null;
  municipality: string | null;
  hub_id: string | null;
  hub_name: string | null;
  lat: number;
  lon: number;
}

// A location with a station near a point, and the nearest of them: how far a
// location is depends on its chargers, not on the middle of a large hub.
export interface NearLocation extends LocationHit {
  nearest: { id: string; lat: number; lon: number };
  distance_m: number;
}

// The id a typed location code names (hub-W123 -> HUB-w123), or null.
export function locationIdOf(raw: string): string | null {
  const m = /^(hub|est)-([wr])(\d{1,15})$/i.exec(raw.trim());
  return m ? `${m[1].toUpperCase()}-${m[2].toLowerCase()}${m[3]}` : null;
}

// Active locations whose id, name, address, town or OSM element match every
// word typed, best match first (FTS5 bm25 on locations_fts, migration 0037).
// Like the station search, it reads the index entries that match plus one
// locations row per result, and a station area's hub by primary key. An OSM
// element written in full is a primary key lookup instead.
export async function searchLocations(env: { DB: D1Database }, raw: string, limit: number): Promise<LocationHit[]> {
  const q = locationQuery(raw);
  if (!q) return [];
  // Twice the limit: the areas left out below must not cut the list short of
  // it, nor hide that there are more (the page says «Primeiros 10» then).
  const fetch = limit * 2;
  const cols = `l.id, l.level, l.name, l.address, l.municipality, l.hub_id, l.lat, l.lon,
         (SELECT h.name FROM locations h WHERE h.id = l.hub_id) AS hub_name`;
  try {
    const stmt = 'ids' in q
      ? env.DB.prepare(
        `SELECT ${cols}
           FROM locations l
          WHERE l.id IN (SELECT value FROM json_each(?)) AND l.status = 'active' AND ${LOCATION_LISTED_SQL}
          ORDER BY l.id
          LIMIT ?`,
      ).bind(JSON.stringify(q.ids), fetch)
      : env.DB.prepare(
        `SELECT ${cols}
           FROM locations_fts f JOIN locations l ON l.rowid = f.rowid
          WHERE locations_fts MATCH ? AND l.status = 'active' AND ${LOCATION_LISTED_SQL}
          ORDER BY f.rank
          LIMIT ?`,
      ).bind(q.match, fetch);
    const rows = (await stmt.all<LocationHit>()).results;
    // A station area inside a hub listed above it would repeat the hub (their
    // names are often the same): the hub's page lists its zones. Only a hub
    // already kept counts, so the cut below never drops both.
    const kept: LocationHit[] = [];
    const ids = new Set<string>();
    for (const r of rows) {
      if (r.hub_id && ids.has(r.hub_id)) continue;
      kept.push(r);
      ids.add(r.id);
    }
    return kept.slice(0, limit);
  } catch (err) {
    // As in searchStations: an outage or the quota is a 503, a syntax quirk
    // no results.
    if (isD1Error(err)) throw err;
    return [];
  }
}

// Active locations with a public station within q.radius metres, nearest
// first. Read from the stations (stations_lat_lon, as nearStations) and each
// one's location by primary key: `locations` has no index by position, and
// needs none. A hub's areas are on the hub's own page, so only the top level
// is listed here.
export async function nearLocations(env: { DB: D1Database }, q: NearQuery, limit: number): Promise<NearLocation[]> {
  const b = boundingBox(q);
  const { results } = await env.DB.prepare(
    `SELECT l.id, l.level, l.name, l.address, l.municipality, l.hub_id, NULL AS hub_name, l.lat, l.lon,
            s.id AS station_id, s.lat AS station_lat, s.lon AS station_lon, s.municipality AS station_municipality
       FROM stations s JOIN locations l ON l.id = s.location_id
      WHERE s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ?
        AND s.status IN ${PUBLIC_SQL} AND ${LISTED_SQL} AND l.status = 'active'`,
  ).bind(b.minLat, b.maxLat, b.minLon, b.maxLon)
    .all<LocationHit & { station_id: string; station_lat: number; station_lon: number; station_municipality: string | null }>();
  const found = new Map<string, NearLocation>();
  for (const { station_id, station_lat, station_lon, station_municipality, ...l } of results) {
    const distance_m = Math.round(distanceM(q.lat, q.lon, station_lat, station_lon));
    const before = found.get(l.id);
    if (distance_m > q.radius || (before && before.distance_m <= distance_m)) continue;
    found.set(l.id, {
      ...l, municipality: l.municipality ?? station_municipality,
      nearest: { id: station_id, lat: station_lat, lon: station_lon }, distance_m,
    });
  }
  return [...found.values()]
    .sort((x, y) => x.distance_m - y.distance_m || x.id.localeCompare(y.id))
    .slice(0, limit);
}

// One result of GET /api/v1/locations?q= or ?lat=&lon=
export const locationHitBody = (l: LocationHit) => ({
  id: l.id,
  level: l.level === 'hub' ? 'hub' : 'stationArea',
  name: l.name,
  address: l.address,
  municipality: l.municipality,
  hub: l.hub_id ? { id: l.hub_id, name: l.hub_name } : null,
  lat: l.lat,
  lon: l.lon,
  page: SITE + locationPath('pt', l.id),
});

// GET /api/v1/locations/{id}, and the MCP tool get_location.
export function locationBody(f: FoundLocation) {
  const l = f.location;
  const station = (s: LocationStation) => ({
    id: s.id, code: s.code, name: s.name, operator: s.operator, municipality: s.municipality,
    status: s.status, sockets: s.sockets, hasPhoto: s.has_photo === 1, page: SITE + stationPath('pt', s.id),
  });
  const area = (a: LocationRow) => ({ id: a.id, name: a.name, floor: a.floor, page: SITE + locationPath('pt', a.id) });
  // The overview behind the static link pictures.*/<id>.jpg (.thumb, .full).
  // photoId tells a new main photo from the old one under the same link.
  const mainBody = (id: string, m: FoundLocation['main']) => (m ? {
    target: id,
    photoId: m.photo_id,
    credit: m.credit ?? BRAND,
    license: 'CC-BY-SA-4.0',
    attribution: `© ${m.credit ?? BRAND}, CC BY-SA 4.0, via ${BRAND}`,
    sizes: {
      thumb: { url: `${PICTURES}/${id}.thumb.jpg` }, main: { url: `${PICTURES}/${id}.jpg` }, full: { url: `${PICTURES}/${id}.full.jpg` },
    },
    creditPage: SITE + photoPath('pt', m.photo_id),
  } : null);
  // Its other published photos (the overview, the entrance, the signs).
  const photosBody = (list: LocationPhoto[]) => list.map((p) => ({
    id: p.id, category: 'local', part: p.part, credit: p.credit ?? BRAND, license: 'CC-BY-SA-4.0',
    attribution: `© ${p.credit ?? BRAND}, CC BY-SA 4.0, via ${BRAND}`,
    page: SITE + photoPath('pt', p.id),
    thumb: `${PANORAMAX_URL}/api/pictures/${encodeURIComponent(p.panoramax_id)}/thumb.jpg`,
  }));
  return {
    id: l.id,
    level: l.level === 'hub' ? 'hub' : 'stationArea',
    name: l.name,
    kind: l.kind,
    address: l.address,
    municipality: l.municipality ?? f.stations.find((s) => s.municipality)?.municipality ?? null,
    floor: l.floor,
    lat: l.lat,
    lon: l.lon,
    status: l.status,
    // A dissolved location: the locations its stations are in now.
    successors: f.successors.map((x) => ({ ...area(x), level: x.level === 'hub' ? 'hub' : 'stationArea', status: x.status })),
    osm: l.osm_element,
    // Charging bays OSM maps there that the NAP does not publish.
    stallsNotInNap: l.stalls,
    hub: f.hub ? area(f.hub) : null,
    stationAreas: f.areas.map((a) => ({
      ...area(a), stations: f.stations.filter((s) => s.area_id === a.id).map((s) => s.id),
      photo: mainBody(a.id, f.areaPhotos[a.id]?.main ?? null), photos: photosBody(f.areaPhotos[a.id]?.photos ?? []),
    })),
    stations: f.stations.map(station),
    // The stations with a question still open, each asked once (as on its page).
    answerAt: [...new Set(questionsAt(f.stations).map((q) => q.id))],
    photo: mainBody(l.id, f.main),
    photos: photosBody(f.photos),
    page: SITE + locationPath('pt', l.id),
    updatedAt: l.updated_at,
  };
}

const L = {
  pt: {
    hub: 'Hub', area: 'Estação de carregamento', dissolved: 'Já não é um local',
    dissolvedNotice: 'O modelo da rede deixou de juntar estes postos num local. A página fica, para os links continuarem a funcionar.',
    replacedBy: 'O modelo da rede deixou de juntar estes postos aqui. A página fica, para os links continuarem a funcionar. Agora estão em:',
    stations: (n: number) => (n === 1 ? '1 posto' : `${n} postos`),
    zones: 'Zonas', chargers: 'Postos', loose: 'Outros postos no local',
    stationAlt: (id: string) => `Foto principal do posto ${id}`, inHub: 'Faz parte de', floor: (f: string) => `piso ${f}`,
    sockets: (n: number) => (n === 1 ? '1 tomada' : `${n} tomadas`), noPhoto: 'sem foto',
    stalls: (n: number) => `Mais ${n} ${n === 1 ? 'lugar' : 'lugares'} de carregamento que o NAP não publica (OpenStreetMap).`,
    about: 'Os locais vêm do OpenStreetMap: uma estação é a área à volta dos carregadores, um hub é o lugar (centro comercial, área de serviço…) com várias estações ou postos. Quem os decide é o postos, no modelo da rede.',
    osmTitle: 'No OpenStreetMap', osmView: 'Ver no OpenStreetMap', alsoNap: 'Ver no postos (estado e preços)', alsoPano: 'A foto principal no mapa do Panoramax',
    dataTitle: 'Dados', dataJson: 'JSON deste local', unnamed: 'Local sem nome',
    heading: (n: string, photos: boolean) => `${n}: ${photos ? 'fotos dos ' : ''}postos de carregamento`,
    desc: (n: string, k: number) => `${n}: ${k} postos de carregamento juntos. Fotos e links estáticos no ${BRAND}.`,
    noLocation: (id: string) => `Não há nenhum local com o código ${id}.`,
    photos: 'Fotos do local', photoBy: 'Foto de', mainAlt: (n: string) => `Vista geral de ${n}`,
    partAlt: (part: string, n: string) => `${part}, ${n}`, link: 'Link estático:',
    noOverview: 'Ainda não há uma vista geral deste local.', send: 'Enviar uma foto do local', sendArea: 'Enviar uma foto desta zona',
    find: 'Como encontrar os carregadores', missing: 'Fotos que faltam:',
    moderate: 'Moderar as fotos deste local',
    osmAddTitle: 'Acrescentar a vista geral ao OSM',
    osmAddIntro: 'Copia a etiqueta e cola-a na área do local, no editor. À mão: não há bots nem edições automáticas.',
    osmTag: 'Etiqueta', copyTag: 'Copiar etiqueta', copied: 'Etiqueta copiada.',
    copyFailed: 'Não deu para copiar. A etiqueta está selecionada: copia-a à mão.',
    osmEditElement: 'Abrir a área no editor iD', osmEditPlace: 'Abrir o sítio no editor iD',
  },
  en: {
    hub: 'Hub', area: 'Charging station', dissolved: 'No longer a location',
    dissolvedNotice: 'The network model no longer groups these chargers into a location. The page stays, so links keep working.',
    replacedBy: 'The network model no longer groups these chargers here. The page stays, so links keep working. They are now in:',
    stations: (n: number) => (n === 1 ? '1 charger' : `${n} chargers`),
    zones: 'Zones', chargers: 'Chargers', loose: 'Other chargers here',
    stationAlt: (id: string) => `Main photo of the charger ${id}`, inHub: 'Part of', floor: (f: string) => `level ${f}`,
    sockets: (n: number) => (n === 1 ? '1 socket' : `${n} sockets`), noPhoto: 'no photo',
    stalls: (n: number) => `Plus ${n} charging ${n === 1 ? 'bay' : 'bays'} the NAP does not publish (OpenStreetMap).`,
    about: 'Locations come from OpenStreetMap: a charging station is the area around the chargers, a hub is the place (shopping centre, service area…) with several stations or chargers. The postos site decides them, in the network model.',
    osmTitle: 'On OpenStreetMap', osmView: 'View on OpenStreetMap', alsoNap: 'See it on postos (status and prices)', alsoPano: 'The main photo on the Panoramax map',
    dataTitle: 'Data', dataJson: 'JSON for this location', unnamed: 'Unnamed location',
    heading: (n: string, photos: boolean) => `${n}: ${photos ? 'photos of the ' : ''}EV chargers`,
    desc: (n: string, k: number) => `${n}: ${k} charging stations together. Photos and static links on ${BRAND}.`,
    noLocation: (id: string) => `There is no location with the code ${id}.`,
    photos: 'Photos of the location', photoBy: 'Photo by', mainAlt: (n: string) => `Overview of ${n}`,
    partAlt: (part: string, n: string) => `${part}, ${n}`, link: 'Static link:',
    noOverview: 'There is no overview of this location yet.', send: 'Send a photo of the location', sendArea: 'Send a photo of this zone',
    find: 'How to find the chargers', missing: 'Photos still missing:',
    moderate: 'Moderate the photos of this location',
    osmAddTitle: 'Add the overview to OSM',
    osmAddIntro: 'Copy the tag and paste it on the location’s area in the editor. By hand: no bots and no automatic edits.',
    osmTag: 'Tag', copyTag: 'Copy tag', copied: 'Tag copied.',
    copyFailed: 'Could not copy. The tag is selected: copy it by hand.',
    osmEditElement: 'Open the area in the iD editor', osmEditPlace: 'Open the place in the iD editor',
  },
};

export const locationMessages = (lang: Lang) => L[lang];

const OSM_ELEMENT = /^(node|way|relation)\/\d+$/;

function title(l: LocationRow, t: (typeof L)['pt']): string {
  return l.name ?? ([l.address, l.municipality].filter(Boolean).join(', ') || t.unnamed);
}

// What a dissolved location's page says: the locations that took over, when
// the import knew them.
function dissolvedNotice(lang: Lang, f: FoundLocation): string {
  const t = L[lang];
  if (!f.successors.length) return `<p class="notice">${t.dissolvedNotice}</p>\n`;
  const items = f.successors.map((x) => `<li><a href="${locationPath(lang, x.id)}">${x.name ? nap(lang, x.name) : esc(title(x, t))}</a>` +
    ` <span class="hint">(${x.level === 'hub' ? t.hub : t.area}${x.status === 'dissolved' ? `, ${t.dissolved.toLowerCase()}` : ''})</span></li>`).join('\n');
  return `<div class="notice">\n<p>${t.replacedBy}</p>\n<ul role="list">\n${items}\n</ul>\n</div>\n`;
}

// What is asked about its stations: a question about several of them once, to
// answer at the one it names when that one has it here, else at another that does.
function questionsAt(stations: LocationStation[]): Question[] {
  const once = new Map<string, Question>();
  for (const s of stations) {
    for (const q of openQuestions(s.questions)) {
      const key = JSON.stringify([q.id, q.text]);
      if (!once.has(key) || s.id === q.id) once.set(key, { ...q, id: s.id });
    }
  }
  return [...once.values()];
}

// Names, addresses and operators come from OSM and the NAP: nap() escapes them
// and marks them pt-PT on the English page.
// `comments` is the section already rendered (src/comments.ts).
export function locationPage(lang: Lang, f: FoundLocation, comments = ''): string {
  const t = L[lang];
  const l = f.location;
  const name = title(l, t);
  const cc = `<a href="https://creativecommons.org/licenses/by-sa/4.0/deed.${lang === 'pt' ? 'pt' : 'en'}" rel="license noopener" target="_blank">CC BY-SA 4.0</a>`;
  // Each station as a card with its main photo (its static link), so the
  // page shows what is there even before anyone sends a photo of the place.
  // The station's photo never stands in for the location's overview.
  const stationCard = (s: LocationStation) => {
    const href = stationPath(lang, s.id);
    const img = s.photo_id
      ? `<a href="${href}"><img src="${shownPicture(s.id, '.thumb', s.photo_id)}" alt="${esc(t.stationAlt(s.id))}" width="400" height="300" loading="lazy"></a>`
      : `<div class="no-photo" aria-hidden="true">${t.noPhoto}</div>`;
    const credit = s.photo_id
      ? `\n            <span>${t.photoBy} <a href="${photoPath(lang, s.photo_id)}"><span lang="">${esc(s.photo_credit ?? BRAND)}</span></a> · ${cc}</span>`
      : '';
    return `<li>
          <figure class="external-photo station-card">
            ${img}
            <figcaption><a href="${href}"><code>${esc(s.id)}</code></a>
            <span class="station-name">${[s.name && s.name !== s.id ? nap(lang, s.name) : '', s.operator ? nap(lang, s.operator) : ''].filter(Boolean).join(' · ')}</span>
            <span>${t.sockets(s.sockets)}</span>${credit}</figcaption>
          </figure>
        </li>`;
  };
  const list = (xs: LocationStation[]) => `<ul class="external-list stations" role="list">\n        ${xs.map(stationCard).join('\n        ')}\n      </ul>`;
  // The upload page with this location chosen (src/upload.ts). Only where a
  // photo can go: an active location with a station to be taken next to.
  const sendLink = (id: string, text: string, xs: LocationStation[]) => (l.status === 'active' && xs.length
    ? `<p><a href="${uploadPath(lang)}?local=${encodeURIComponent(id)}">${text}</a></p>`
    : '');
  let zones = '';
  // A dissolved hub has no zones and no stations left: no empty heading.
  // «Zonas» only when the hub has station areas; otherwise its stations are
  // just its stations.
  if (l.level === 'hub' && f.areas.length) {
    const inAreas = new Set(f.areas.map((a) => a.id));
    const loose = f.stations.filter((s) => !s.area_id || !inAreas.has(s.area_id));
    zones = `<h2>${t.zones}</h2>\n` + f.areas.map((a) => {
      const xs = f.stations.filter((s) => s.area_id === a.id);
      // Inside a mall every zone tends to carry the mall's name: then who runs it tells them apart.
      const ops = [...new Set(xs.map((s) => s.operator).filter((o): o is string => !!o))].join(' · ');
      const label = a.name && a.name !== l.name ? a.name : ops || a.name;
      return `<h3><a href="${locationPath(lang, a.id)}">${label ? nap(lang, label) : esc(a.id)}</a>` +
        `${a.floor ? ` (${t.floor(esc(a.floor))})` : ''}</h3>\n${sendLink(a.id, t.sendArea, xs)}${list(xs)}`;
    }).join('\n') + (loose.length ? `\n<h3>${t.loose}</h3>\n${list(loose)}` : '');
  } else if (f.stations.length) {
    zones = `<h2>${t.chargers}</h2>\n${list(f.stations)}`;
  }
  const osm = l.osm_element && OSM_ELEMENT.test(l.osm_element)
    ? `<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/${esc(l.osm_element)}">${t.osmView}</a>`
    : `<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${l.lat}&amp;mlon=${l.lon}#map=18/${l.lat}/${l.lon}">${t.osmView}</a>`;
  // The overview's tag for the location's own element (the area, not a
  // station), by hand, as on a station page. Not for a dissolved location:
  // its area is no longer one.
  const edit = osmEditUrl({ evse_compact: null, osm_ref: l.osm_element, lat: l.lat, lon: l.lon });
  const osmAdd = f.main?.panoramax_id && l.status === 'active'
    ? `
      <h3>${t.osmAddTitle}</h3>
      <p>${t.osmAddIntro}</p>
      <div class="label">${t.osmTag}</div>
      ${tagRow('osm-tag', `panoramax=${f.main.panoramax_id}`, t.copyTag)}
      <p id="copy-status" class="sr-only" role="status" data-copied="${esc(t.copied)}" data-failed="${esc(t.copyFailed)}"></p>
      <p><a class="button" target="_blank" rel="noopener" href="${esc(edit.url)}">${edit.element ? t.osmEditElement : t.osmEditPlace}</a></p>`
    : '';
  const first = f.stations.find((s) => s.code && s.status === 'active');
  // As on a station page: the Panoramax viewer opens on a photo, so it only
  // gets a link once there is a main one.
  const also = [
    first
      ? `<li><a target="_blank" rel="noopener" href="${NAP_DASHBOARD}/?q=${encodeURIComponent(l.name ?? first.code ?? '')}">${t.alsoNap}</a></li>`
      : '',
    f.main?.panoramax_id
      ? `<li><a target="_blank" rel="noopener" href="${PANORAMAX_URL}/viewer?focus=map&amp;map=19/${l.lat}/${l.lon}&amp;pic=${encodeURIComponent(f.main.panoramax_id)}&amp;lang=${lang}">${t.alsoPano}</a></li>`
      : '',
  ].filter(Boolean);
  // The overview (static link), the other photos, and a way to send one.
  const send = sendLink(l.id, t.send, f.stations);
  const mainPhoto = f.main
    ? `<figure class="main-photo">
      <a href="${shownPicture(l.id, '.full', f.main.photo_id)}" target="_blank" rel="noopener"><img src="${shownPicture(l.id, '', f.main.photo_id)}" alt="${esc(t.mainAlt(name))}" width="1024" height="768" fetchpriority="high" data-lb-src="${lightboxPicture(l.id, f.main)}" data-lb-credit="${esc(f.main.credit ?? BRAND)}" data-lb-page="${photoPath(lang, f.main.photo_id)}" data-lb-report="${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(f.main.photo_id)}"></a>
      <figcaption>${t.photoBy} <a href="${photoPath(lang, f.main.photo_id)}"><span lang="">${esc(f.main.credit ?? BRAND)}</span></a> · ${cc}</figcaption>
    </figure>
    <p class="hint">${t.link} <code>${esc(PICTURES.replace('https://', ''))}/${esc(l.id)}.jpg</code></p>`
    : `<p class="hint">${t.noOverview}</p>`;
  const gallery = (list: LocationPhoto[]) => (list.length
    ? photoList(lang, list, (p) => t.partAlt(isPart(p.part) ? PART_NAME[p.part][lang] : '', name))
    : '');
  // The overview on top; the entrance and the signs apart, as how to get
  // to the chargers. Then the parts nobody sent yet (the main photo is an
  // overview), only where photos can still be sent.
  const ofPart = (part: string) => f.photos.filter((p) => (isPart(p.part) ? p.part : 'overview') === part);
  const findPhotos = [...ofPart('entrance'), ...ofPart('signs')];
  const findSection = findPhotos.length
    ? `<h3>${t.find}</h3>\n    ${gallery(findPhotos)}`
    : '';
  const missing = PARTS.filter((part) => (part === 'overview' ? !f.main && !ofPart(part).length : !ofPart(part).length));
  const missingLine = send && missing.length
    ? `<p class="hint">${t.missing} ${missing.map((part) => PART_NAME[part][lang]).join(', ')}.</p>`
    : '';
  // For moderators only: site.js shows it after GET /api/v1/me, so the
  // cached page stays the same for everyone (as on the station page).
  const modLink = l.status === 'active'
    ? `<p class="mod-link" hidden><a href="${lang === 'pt' ? '/admin/fotos' : '/en/admin/photos'}?local=${encodeURIComponent(l.id)}">${t.moderate}</a></p>`
    : '';
  const photoSection = `<section class="location-photos">
    <h2>${t.photos}</h2>
    ${mainPhoto}
    ${gallery(ofPart('overview'))}
    ${findSection}
    ${missingLine}
    ${send}
    ${modLink}
  </section>`;
  const place = [l.name ? l.address : null, l.municipality ?? f.stations.find((s) => s.municipality)?.municipality].filter(Boolean).join(', ');
  const body = `<p class="operator">${l.level === 'hub' ? t.hub : t.area}</p>
<div class="title-row">
  <div>
    <h1>${l.name ? nap(lang, name) : esc(name)}</h1>
    ${place ? `<p class="subtitle">${nap(lang, place)}</p>` : ''}
  </div>
  <div class="chips">
    ${l.status === 'dissolved' ? `<span class="chip warn">${t.dissolved}</span>` : ''}
    <span class="chip">${t.stations(f.stations.length)}</span>
    ${l.floor ? `<span class="chip">${t.floor(esc(l.floor))}</span>` : ''}
  </div>
</div>
${l.status === 'dissolved' ? dissolvedNotice(lang, f) : ''}<div class="columns">
  <section>
    ${photoSection}
    ${f.hub ? `<p>${t.inHub} <a href="${locationPath(lang, f.hub.id)}">${f.hub.name ? nap(lang, f.hub.name) : esc(f.hub.id)}</a>.</p>` : ''}
    ${zones}
    ${l.stalls ? `<p class="hint">${t.stalls(l.stalls)}</p>` : ''}
    <p class="hint">${t.about}</p>
  </section>
  <div class="side">
    <section class="card">
      <h2>${t.osmTitle}</h2>
      ${l.osm_element ? `<p><code>${esc(l.osm_element)}</code></p>` : ''}
      ${osm}${osmAdd}
    </section>
    ${also.length ? `<section class="card">
      <ul class="also" role="list">
        ${also.join('\n        ')}
      </ul>
    </section>` : ''}
    <section class="card">
      <h2>${t.dataTitle}</h2>
      <a target="_blank" rel="noopener" href="/api/v1/locations/${encodeURIComponent(l.id)}">${t.dataJson}</a>
    </section>
  </div>
</div>${questionsCard(lang, questionsAt(f.stations), 'station')}${comments ? `\n${comments}` : ''}
${lightboxMarkup(lang)}`;
  // Only the photos this page shows: a zone's own are on the zone's page.
  const hasPhotos = !!f.main || f.photos.length > 0 || f.stations.some((s) => s.photo_id);
  return layout({
    lang,
    title: `${t.heading(name, hasPhotos)} · ${BRAND}`,
    description: t.desc(name, f.stations.length),
    path: locationPath(lang, l.id),
    alternates: { pt: locationPath('pt', l.id), en: locationPath('en', l.id) },
    noindex: l.status === 'dissolved',
    body,
    script: true,
    // The overview as the link preview, as a station's page does with its main photo.
    image: f.main ? { url: shownPicture(l.id, '', f.main.photo_id), alt: `${t.mainAlt(name)} · © ${f.main.credit ?? BRAND}, CC BY-SA 4.0` } : undefined,
  });
}
