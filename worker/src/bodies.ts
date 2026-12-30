// The JSON shapes of stations, sockets and search results, shared by the REST
// API (src/index.ts) and the MCP server (src/mcp.ts), so both say the same
// thing about a station and its photos (Docs/api.md). One exception: the photos
// of a station's location come in the REST API only; MCP has get_location.
import { categoryOf } from './categories.ts';
import { BRAND, PANORAMAX_URL, PICTURES, SITE, photoPath, socketAnchor, stationPath } from './pages.ts';
import { locationBody, locationPath, type FoundLocation } from './locations.ts';
import { photoLink } from './photolinks.ts';
import { openQuestions } from './questions.ts';
import { LEADS, fromLead, fromManual, goneButInService, manualPending, osmInService, removedOnOsm, unconfirmed, underConstruction, type EvseMatch, type MainPhotoRow, type MainPhotos, type OwnPhoto, type PointRow, type SearchRow, type StationRow } from './types.ts';

// Where a station's data comes from, in the API's words.
const SOURCE: Record<string, 'nap' | 'osm' | 'community' | 'lead'> = { nap: 'nap', osm: 'osm', manual: 'community', lead: 'lead' };

// The photos of a station's location, for the station's own JSON: the same
// objects GET /api/v1/locations/{id} gives. Never mixed into the station's
// `photos`: apps that read both endpoints would show each one twice.
function locationPhotos(at: FoundLocation | null) {
  if (!at) return { photo: null, photos: [] };
  const { photo, photos } = locationBody(at);
  return { photo, photos };
}

// GET /api/v1/stations/{id}. `at` is the station's location with its photos
// (null when it has none to read); left out, as in the MCP server, `location`
// says only which one it is.
export function stationBody(found: { station: StationRow; points: PointRow[]; mains: MainPhotos; own?: OwnPhoto[] }, at?: FoundLocation | null) {
  const { station: s, points, mains, own = [] } = found;
  const questions = openQuestions(s.questions);
  const photo = (target: string | null) => {
    const m = target ? mains[target] : undefined;
    return m && target
      ? photoLink({ target, stationId: s.id, credit: m.credit, panoramaxId: m.panoramax_id, lat: s.lat, lon: s.lon, photoId: m.photo_id })
      : null;
  };
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    operator: { id: s.opc, name: s.operator },
    address: s.address,
    municipality: s.municipality,
    region: s.region,
    lat: s.lat,
    lon: s.lon,
    status: s.status,
    ...lifecycle(s),
    ...manualState(s),
    osm: s.osm_ref,
    // The hub, else the station area, the station belongs to (GET /api/v1/locations/{id}).
    location: s.location_id ? {
      id: s.location_id, name: s.location_name ?? null, page: SITE + locationPath('pt', s.location_id),
      ...(at !== undefined ? locationPhotos(at) : {}),
    } : null,
    photo: photo(s.id),
    // The same keys on every station; null or empty when its source has no such data.
    source: SOURCE[s.source] ?? 'nap',
    codes: fromManual(s) ? [] : s.codes ? s.codes.split(' ').filter(Boolean) : s.code ? [s.code] : [],
    reference: fromManual(s) ? s.codes : null,
    access: s.access ?? null,
    // What people can answer on site, as written, in Portuguese, with who to credit.
    questions: questions.map((q) => ({ text: q.text, hints: q.hints, credit: q.lead ? { ...LEADS } : null })),
    // Only the texts of those.
    notes: questions.flatMap((q) => q.text),
    // The map a lead comes from.
    sourceCredit: fromLead(s) ? { ...LEADS } : null,
    // Our other published photos, the ones that are not a main photo: no static
    // link, Panoramax's thumbnail and the credit page.
    photos: own.map((p) => ({
      id: p.id, kind: p.kind ?? 'photo', category: categoryOf(p), socket: p.evse_compact ?? null, credit: p.credit, license: 'CC-BY-SA-4.0',
      attribution: `© ${p.credit ?? BRAND}, CC BY-SA 4.0, via ${BRAND}`,
      page: SITE + photoPath('pt', p.id),
      thumb: `${PANORAMAX_URL}/api/pictures/${encodeURIComponent(p.panoramax_id)}/thumb.jpg`,
    })),
    points: points.map((p) => ({
      id: p.point_id,
      evse: p.evse_id,
      compact: p.evse_compact,
      connector: p.connector,
      kw: p.max_kw,
      dc: p.dc === 1,
      status: p.status,
      photo: photo(p.evse_compact),
    })),
    updatedAt: s.updated_at,
  };
}

// GET /api/v1/evses/{evse}
export function evseBody(e: EvseMatch) {
  const at = { stationId: e.station_id, lat: e.lat, lon: e.lon };
  return {
    evse: e.evse_id,
    compact: e.evse_compact,
    station: {
      id: e.station_id, name: e.name, operator: { id: e.opc, name: e.operator },
      photo: e.station_photo ? photoLink({ ...at, target: e.station_id, credit: e.station_credit, panoramaxId: e.station_pano }) : null,
    },
    point: { id: e.point_id, connector: e.connector, kw: e.max_kw, dc: e.dc === 1, status: e.status },
    photo: e.socket_photo ? photoLink({ ...at, target: e.evse_compact, credit: e.socket_credit, panoramaxId: e.socket_pano }) : null,
    updatedAt: e.updated_at,
  };
}

// One result of GET /api/v1/stations?q= or ?lat=&lon=
export const searchBody = (r: SearchRow) => ({
  id: r.id,
  name: r.name,
  operator: { id: r.opc, name: r.operator },
  address: r.address,
  municipality: r.municipality,
  region: r.region,
  lat: r.lat,
  lon: r.lon,
  status: r.status,
  ...lifecycle(r),
  ...manualState(r),
});

// On stations only OSM has: `lifecycle: "construction"` (being built, they do
// not charge) or `"operating"` (in service, but the NAP does not publish them:
// no price, no live status), and on those to confirm `"unconfirmed"` (there may
// be no charger). Absent on NAP stations, which get
// `inServiceOnOsm: true` when they left the NAP and OSM still maps them as in service.
// `removedOnOsm: true` alone on one OSM says was taken away, whatever it was before.
const lifecycle = (s: { source?: string | null; status?: string; lifecycle?: string | null; removed_on_osm?: number | null }) =>
  removedOnOsm(s) ? { removedOnOsm: true as const }
    : unconfirmed(s) ? { lifecycle: 'unconfirmed' as const }
    : osmInService(s) ? { lifecycle: 'operating' as const }
    : underConstruction(s) ? { lifecycle: 'construction' as const }
      : goneButInService(s) ? { inServiceOnOsm: true as const } : {};

// On manually added stations (MAN-…): `manual: "pending"` until a moderator
// keeps it, then `"reviewed"`.
const manualState = (s: { source?: string | null; status?: string; reviewed_at?: string | null }) =>
  fromManual(s) ? { manual: (manualPending(s) ? 'pending' : 'reviewed') as 'pending' | 'reviewed' } : {};

// One entry of GET /api/v1/main-photos
export function mainPhotoBody(r: MainPhotoRow) {
  const base = `${PICTURES}/${encodeURIComponent(r.target)}`;
  const anchor = r.target === r.station_id ? '' : socketAnchor(r.target);
  return {
    target: r.target,
    station: { id: r.station_id, code: r.code },
    credit: r.credit,
    thumb: `${base}.thumb.jpg`,
    main: `${base}.jpg`,
    full: `${base}.full.jpg`,
    page: `${SITE}${stationPath('pt', r.station_id)}${anchor}`,
    panoramax: r.panoramax_id,
    // The photo behind the link now (it changes when the main photo does).
    photoId: r.photo_id,
    publishedAt: r.published_at,
  };
}
