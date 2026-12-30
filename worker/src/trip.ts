// «Cabo Solto — Caça aos Postos»: MCP tool plan_photo_trip.
// The web UI lives at https://cabosolto.ocarroeletrico.com/ (CarregaErvilhas/CaboSolto);
// this Worker imports only the pure engine (cabosolto/volta.js) over its own list
// of missions in R2 (src/missions.ts), with no D1. That list decides which places
// and questions there are and what they say: nothing here filters or renames them.
import { LIMITS, plan, readMissions, tripAnswer } from '../../cabosolto/volta.js';
import { tripPath, type Lang } from './pages.ts';
import { MISSIONS_KEY, type SitesEnv } from './sites.ts';

export interface TripRequest {
  lat: number; lon: number; mode: 'foot' | 'micro' | 'car'; minutes?: number; km?: number; max_stops?: number; skip?: string[]; lang?: Lang;
}
// The list changes at most once an hour.
const TTL_MS = 60 * 60_000;
// After a failed refresh, how long the old list (or none) stands before asking again.
const RETRY_MS = 60_000;

let places: ReturnType<typeof readMissions> | null = null; // the last good list
let until = 0;
let pending: Promise<void> | null = null;

// For the tests: start again with nothing in memory.
export const forget = () => { places = null; until = 0; pending = null; };

async function refresh(env: SitesEnv): Promise<void> {
  try {
    const file = await (env.PICTURES as R2Bucket | undefined)?.get(MISSIONS_KEY);
    if (!file) throw new Error('no list yet');
    const list = readMissions(JSON.parse(await file.text()));
    if (!list.length) throw new Error('empty list'); // there is always a charger without a photo
    places = list;
    until = Date.now() + TTL_MS;
  } catch (e) {
    // The last good list stands in.
    console.error('trip:', e instanceof Error ? e.message : e);
    until = Date.now() + RETRY_MS;
  }
}

async function load(env: SitesEnv) {
  if (Date.now() >= until) await (pending ??= refresh(env).finally(() => { pending = null; }));
  return places;
}

// The MCP tool's answer, or null before there is a list (src/sites.ts).
export async function planPhotoTrip(env: SitesEnv, a: TripRequest): Promise<Record<string, unknown> | null> {
  const list = await load(env);
  if (!list) return null;
  const start = { lat: a.lat, lon: a.lon };
  const trip = plan(list, {
    start, mode: a.mode, minutes: a.minutes, km: a.km, stops: a.max_stops ?? LIMITS.stops, skip: a.skip ?? [],
  });
  const lang = a.lang ?? 'pt';
  return {
    ...tripAnswer(trip, { start, mode: a.mode, lang, page: tripPath(lang) }),
    // It stopped at the most stops a trip can have, not at the time or distance.
    ...(trip.stops.length >= LIMITS.stops ? { stop_limit_reached: true } : {}),
  };
}
