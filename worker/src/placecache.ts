// The public JSON of one station and of one location, kept for a few minutes
// in each data centre (src/memo.ts). The postos site asks for them live when
// someone opens a station or a location there, so the photos show as soon as
// they are published, without waiting for its next data refresh; this keeps
// those visits from reading D1 every time.
//
// A change to a photo purges the copies of the places that show it, through
// the zone's purge API, which also clears Cache API entries in every data
// centre. Best effort: a failed purge is not queued, the copies expire on
// their own after PLACE_TTL. The gallery export goes too, so the postos data
// refresh sees the change.
import { HOME_RECENT_MEMO, MAIN_PHOTOS_MEMO, memoUrl } from './memo.ts';
import { SITE } from './pages.ts';
import { purgeUrls, type PublishEnv } from './publish.ts';

// Five minutes in this data centre's Cache API (purged on photo changes),
// while browsers revalidate on each visit (Cache-Control: public, no-cache).
export const PLACE_TTL = 300;

export const stationMemoKey = (id: string) => `station/${id}`;
export const locationMemoKey = (id: string) => `location/${id}`;
export const creditMemoKey = (id: string) => `credit/${id}`;

// The export of every published photo (src/index.ts), kept a day at the edge.
export const PHOTOS_EXPORT = `${SITE}/api/v1/photos.json`;
// Also a day at the edge (src/index.ts), but each new copy reads tens of
// thousands of rows: purged only when a photo leaves (src/takedown.ts), not
// on every approval, where a day late in the sitemap costs nothing.
export const SITEMAP = `${SITE}/sitemap.xml`;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
}
const db = (env: PublishEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

export interface Places {
  stations?: (string | null | undefined)[];
  locations?: (string | null | undefined)[];
  photos?: (string | null | undefined)[];
}

// The places whose JSON/HTML shows this photo: its credit page, its station,
// the station's location and station area, the photo's own location, and the
// hubs of those (a hub's JSON carries its station areas' photos).
export async function placesOfPhoto(env: PublishEnv, photoId: string): Promise<Places> {
  const r = await db(env).prepare(
    `SELECT p.station_id, p.location_id, s.location_id AS s_location, s.area_id AS s_area,
            (SELECT hub_id FROM locations WHERE id = p.location_id) AS p_hub,
            (SELECT hub_id FROM locations WHERE id = s.area_id) AS area_hub
       FROM photos p LEFT JOIN stations s ON s.id = p.station_id
      WHERE p.id = ?`,
  ).bind(photoId).first<{
    station_id: string | null; location_id: string | null; s_location: string | null; s_area: string | null;
    p_hub: string | null; area_hub: string | null;
  }>();
  if (!r) return {};
  return {
    photos: [photoId],
    stations: [r.station_id],
    locations: [r.location_id, r.s_location, r.s_area, r.p_hub, r.area_hub],
  };
}

// The cached memos of these places, without the full gallery export.
export function placeMemoUrls(...all: Places[]): string[] {
  const out = new Set<string>();
  for (const p of all) {
    for (const id of p.stations ?? []) if (id) out.add(memoUrl(SITE, stationMemoKey(id)));
    for (const id of p.locations ?? []) if (id) out.add(memoUrl(SITE, locationMemoKey(id)));
    for (const id of p.photos ?? []) if (id) out.add(memoUrl(SITE, creditMemoKey(id)));
  }
  return [...out];
}

// The cached place memos to purge after an approval, move or alias.
// /api/v1/photos.json is served from R2 and refreshed hourly by cron
// (src/exports.ts), so only takedowns purge it immediately (src/takedown.ts).
export const placeUrls = (...all: Places[]): string[] => placeMemoUrls(...all);

// What forgetPhoto purges: the places (and credit page), /api/v1/main-photos,
// and the home page's recent stations list, which an approval can change.
export const photoUrls = (...all: Places[]): string[] => [
  ...placeUrls(...all),
  memoUrl(SITE, MAIN_PHOTOS_MEMO),
  memoUrl(SITE, HOME_RECENT_MEMO),
];

// Purges the places of a photo (and any `also`), in one request. Never throws.
export async function forgetPhoto(env: PublishEnv, photoId: string, fetcher: Fetch, also: Places = {}): Promise<void> {
  try {
    await purgeUrls(env, photoUrls(await placesOfPhoto(env, photoId), also), fetcher);
  } catch {
    // The copies expire after PLACE_TTL.
  }
}
