// The trip game's list (GET /api/v1/missions, Docs/arquitetura.md, *Cabo Solto*):
// every place worth a visit, for a photo or an answer. Which places and questions
// exist, their names and texts are decided here and nowhere else: the page, the
// Android app and the MCP servers only show them. Made with the map's points
// (src/sites.ts), from the rows that build already read.
import { isOpen, questionsOf, type Question } from './questions.ts';
import type { Site } from './sites.ts';
import { LEADS } from './types.ts';

// Changes with the shape: readers refuse one they do not know.
const VERSION = 1;

type Text = { pt: string; en: string };
export interface Ask {
  id: string;            // the station: the answer goes in its comments
  lat: number; lon: number;
  text: string[];
  lead?: true;           // credit the list's `credit` next to it
  hints?: number[];      // positions in the list's `hints`
}
export interface Place {
  id: string;
  lat: number; lon: number;
  name: string | Text;   // one text when it is the same in both languages
  photo?: true;          // it has none: one is wanted
  maybe?: true;          // there may be no charger there
  asks?: Ask[];
}

// A question on a station, and the point of the map that station is in.
export interface Asked { q: Question; station: { id: string; lat: number; lon: number }; place: string }

export function askedAt(station: { id: string; lat: number; lon: number; questions: string | null }, place: string): Asked[] {
  return questionsOf(station.questions).map((q) => ({ q, station, place }));
}

const same = (a: string, b: string) => a.localeCompare(b, 'pt', { sensitivity: 'base' }) === 0;

// Always something to read out: a place with no name of its own says its town.
function nameOf(label: string | null, city: string | null, maybe: boolean): string | Text {
  if (label && !(city && same(label, city))) return label;
  const [pt, en] = maybe ? ['Possível posto', 'Possible charger'] : ['Posto', 'Charger'];
  return city ? { pt: `${pt} em ${city}`, en: `${en} in ${city}` } : { pt, en };
}

const round5 = (x: number) => Math.round(x * 1e5) / 1e5;

// One visit answers a question about several stations, so it is asked once: at
// the station it names first, or at another one when that one is not listed. The
// map marks the same ones (src/sites.ts). By station id.
export function openAsks(asked: Asked[]): Asked[] {
  const once = new Map<string, Asked>();
  for (const a of asked) {
    if (!isOpen(a.q)) continue;
    const key = JSON.stringify([a.q.id, a.q.text]);
    const kept = once.get(key);
    if (!kept || (kept.station.id !== a.q.id && (a.station.id === a.q.id || a.station.id < kept.station.id))) once.set(key, a);
  }
  return [...once.values()].sort((a, b) => (a.station.id < b.station.id ? -1 : a.station.id > b.station.id ? 1 : 0));
}

// `sites`: the points of the map. `gone`: stations that left their source, on no
// map, but with a question («ainda existe?»): only to answer, there may be nothing.
export function missionList(
  sites: Iterable<Site>, gone: Iterable<Site>, asked: Asked[], cities: ReadonlyMap<string, string | null>, now: Date,
): string {
  const hints: Text[] = [];
  const hintAt = new Map<string, number>();
  const hintOf = (h: Text) => {
    const key = JSON.stringify([h.pt, h.en]);
    if (!hintAt.has(key)) hintAt.set(key, hints.push({ pt: h.pt, en: h.en }) - 1);
    return hintAt.get(key)!;
  };
  const asks = new Map<string, Ask[]>();
  for (const { q, station, place } of openAsks(asked)) {
    asks.set(place, [...(asks.get(place) ?? []), {
      id: station.id, lat: round5(station.lat), lon: round5(station.lon), text: q.text,
      ...(q.lead ? { lead: true } : {}), ...(q.hints.length ? { hints: q.hints.map(hintOf) } : {}),
    }]);
  }
  // Someone went to a place to confirm and there was nothing: no photo to take.
  const empty = new Set(asked.filter((a) => !isOpen(a.q)).map((a) => a.place));
  const places: Place[] = [];
  const put = (s: Site, photo: boolean, maybe: boolean) => {
    const here = asks.get(s[0]);
    if (!photo && !here) return;
    places.push({
      id: s[0], lat: s[1], lon: s[2], name: nameOf(s[5], cities.get(s[0])?.trim() || null, maybe),
      ...(photo ? { photo: true } : {}), ...(maybe ? { maybe: true } : {}), ...(here ? { asks: here } : {}),
    });
  };
  for (const s of sites) {
    const maybe = s[6] === 'unconfirmed';
    put(s, s[4] === 0 && !(maybe && empty.has(s[0])), maybe);
  }
  for (const s of gone) put(s, false, true);
  places.sort((a, b) => (a.id < b.id ? -1 : 1));
  return JSON.stringify({
    v: VERSION, generatedAt: now.toISOString(), credit: { name: LEADS.author, url: LEADS.url }, hints, places,
  });
}
