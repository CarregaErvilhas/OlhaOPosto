// «Caça aos Postos»: from a start, a way of travelling and a time, a round
// trip past the places that need a photo or an answer. The engine and the form
// are the group's (volta.js, volta-ui.js and volta.css, from brand/), the same
// as on Postos PT; this is the frame. It all runs in the browser, over
// GET /api/v1/sites and the questions file of Postos PT: no D1, no route here
// learns where anyone starts. The MCP tool plan_photo_trip runs the same engine
// here instead, over the same two files, and keeps nothing.
import { CONFIRM_URL, LIMITS, missions, plan, tripAnswer } from '../../brand/volta.js';
import { NOMINATIM } from './homemap.ts';
import { BRAND, SITE, layout, rankingPath, tripPath, type Lang } from './pages.ts';
import { SITES_KEY, type SitesEnv } from './sites.ts';

// Where data/confirmar.json is (CONFIRM_URL in volta.js).
export const QUESTIONS = 'https://postos.ocarroeletrico.com';

// The questions file, and Nominatim for a start typed as a town or address
// (public/nominatim.js).
export const tripCsp = (base: string) => base.replace("connect-src 'self'", `connect-src 'self' ${QUESTIONS} ${NOMINATIM}`);

const T = {
  pt: {
    title: 'Caça aos Postos',
    head: 'Caça às fotos: um jogo ao ar livre',
    desc: 'Para quem gosta de geocaching e de passear: escolhe o tempo que tens e vai fotografar os postos de carregamento que ainda ninguém fotografou.',
    howH: 'Como se joga',
    how: [
      'Se gostas de geocaching, já sabes jogar. O mapa dá-te as paragens, tu encontras o posto, e o troféu é a primeira foto dele.',
      'Para enviar a foto, entras com uma conta gratuita do OpenStreetMap. A primeira foto de um posto é a que vale mais pontos, e os pontos dão medalhas e lugar no',
    ],
    ranking: 'ranking',
    answers: 'Responder a uma dúvida também dá pontos, menos do que uma foto.',
    chatH: 'Jogar com o teu assistente',
    chat: 'Preferes jogar a conversar? Junta o ohmigo, grátis para uso pessoal, ao teu assistente de IA (Claude, ChatGPT ou Grok) e pede-lhe uma volta. Ele diz-te a próxima paragem e o que falta lá, uma de cada vez.',
    chatGo: 'Instalar o ohmigo',
    ohmigo: 'https://ohmigo.ocarroeletrico.com/#instalar',
    intro: 'Escolhemos postos perto de ti a que falta uma foto ou uma resposta. Vais, vês e contas.',
    noscript: 'Esta página precisa de JavaScript.',
  },
  en: {
    title: 'Caça aos Postos',
    head: 'Photo hunt: an outdoor game',
    desc: 'For people who like geocaching and a good walk: pick how long you have and go and photograph the charging stations nobody has photographed yet.',
    howH: 'How to play',
    how: [
      'If you like geocaching, you already know how to play. The map gives you the stops, you find the station, and the trophy is its first photo.',
      'To send the photo, sign in with a free OpenStreetMap account. The first photo of a station is worth the most points, and points earn medals and a place in the',
    ],
    ranking: 'ranking',
    answers: 'Answering a question earns points too, fewer than a photo.',
    chatH: 'Play with your assistant',
    chat: 'Rather play by chatting? Add ohmigo, free for personal use, to your AI assistant (Claude, ChatGPT or Grok) and ask it for a trip. It tells you the next stop and what is needed there, one at a time.',
    chatGo: 'Install ohmigo',
    ohmigo: 'https://ohmigo.ocarroeletrico.com/en#instalar',
    intro: 'We pick stations near you that need a photo or an answer. You go, look and tell us.',
    noscript: 'This page needs JavaScript.',
  },
} as const;

// What search engines read: a free game, played outdoors.
const jsonld = (lang: Lang) => JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: T[lang].title,
  alternateName: T[lang].head,
  description: T[lang].desc,
  url: SITE + tripPath(lang),
  inLanguage: lang === 'pt' ? 'pt-PT' : 'en',
  applicationCategory: 'GameApplication',
  operatingSystem: 'Any',
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  keywords: lang === 'pt'
    ? 'jogo ao ar livre, geocaching, caça ao tesouro, peddy-paper, passeio a pé, fotografia, carros elétricos, #caçaaospostos'
    : 'outdoor game, geocaching, scavenger hunt, treasure hunt, photo walk, electric cars, #caçaaospostos',
  publisher: { '@type': 'Organization', name: 'O Carro Elétrico', url: 'https://ocarroeletrico.com' },
}).replace(/</g, '\\u003c');

export function tripPage(lang: Lang): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.desc,
    path: tripPath(lang),
    alternates: { pt: tripPath('pt'), en: tripPath('en') },
    css: '/volta.css',
    module: '/trip.js',
    jsonld: jsonld(lang),
    installDefer: true,
    body: `<div class="page-msg">
<h1>${t.title}</h1>
<p>${t.intro}</p>
<div id="volta"></div>
<h2>${t.howH}</h2>
<p>${t.how[0]}</p>
<p>${t.how[1]} <a href="${rankingPath(lang)}">${t.ranking}</a>. ${t.answers}</p>
<h2>${t.chatH}</h2>
<p>${t.chat} <a href="${t.ohmigo}">${t.chatGo}</a></p>
<noscript><p>${t.noscript}</p></noscript>
</div>`,
  });
}

export interface TripRequest {
  lat: number; lon: number; mode: 'foot' | 'micro' | 'car'; minutes?: number; km?: number; max_stops?: number; skip?: string[]; lang?: Lang;
}
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const QUESTIONS_TTL = 600; // seconds Cloudflare's edge cache may keep it
const QUESTIONS_TIMEOUT = 8000;
const QUESTION_ASK_TIMEOUT = 2000;
// Both files change a few times a day at most.
const TTL_MS = 60 * 60_000;
// After a failed refresh, how long the old file (or none) stands before asking
// again: a site that is down must not cost every call the whole timeout.
const RETRY_MS = 60_000;

type SitesBucket = { get(key: string): Promise<{ text(): Promise<string> } | null> } | undefined;

let cachedSites: unknown = null; // last good sites file
let sitesUntil = 0;
let sitesPending: Promise<void> | null = null;
let cachedConfirm: unknown = null; // last good questions file
let askIds = new Set<string>();
let confirmUntil = 0;
let confirmPending: Promise<void> | null = null;
// A forget() while a refresh is in flight must not put its result back.
let generation = 0;

// For the tests: start again with nothing in memory.
export const forget = () => {
  generation++;
  cachedSites = null; sitesUntil = 0; sitesPending = null;
  cachedConfirm = null; askIds = new Set(); confirmUntil = 0; confirmPending = null;
};

// The questions file, with Cloudflare's edge cache in front. Throws on HTTP
// or JSON errors: the caller keeps the last good one.
const questionsFile = (fetcher: Fetch, timeout: number) => fetcher(CONFIRM_URL, {
  signal: AbortSignal.timeout(timeout), cf: { cacheTtl: QUESTIONS_TTL, cacheEverything: true },
} as RequestInit).then((r) => {
  if (!r.ok) throw new Error(`questions: HTTP ${r.status}`);
  return r.json();
});

// null when a row is not what missions() reads: a broken file, like one that
// didn't load.
function build(sites: unknown, confirm: unknown): ReturnType<typeof missions> | null {
  try { return missions(sites, confirm); } catch (e) { console.error('trip:', e instanceof Error ? e.message : e); return null; }
}

// The ids of the open questions, or null when the file is not what missions()
// reads (a broken file, like one that didn't load).
function readConfirm(body: unknown): Set<string> | null {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { rows?: unknown }).rows)) return null;
  try {
    const ids = new Set<string>();
    for (const p of missions(null, body)) for (const a of p.asks) if (typeof a.id === 'string') ids.add(a.id);
    return ids;
  } catch { return null; }
}

// The map's file, or null when it is not the list expected: every charger
// there is, so none is an error; rows that can't be read are left out, and all
// of them bad is a broken file.
function readSites(body: unknown): unknown | null {
  const list = (body as { sites?: unknown } | null)?.sites;
  if (!Array.isArray(list) || list.length === 0) return null;
  return build(body, null) ? body : null;
}

async function refreshSites(env: SitesEnv): Promise<void> {
  const gen = generation;
  let ok = false;
  try {
    const bucket = env.PICTURES as SitesBucket;
    const file = await bucket?.get(SITES_KEY);
    if (!file) throw new Error('sites: no file');
    const body = JSON.parse(await file.text());
    const usable = readSites(body);
    if (!usable) throw new Error('sites: not the list expected');
    if (gen !== generation) return;
    cachedSites = usable;
    ok = true;
  } catch (e) {
    if (gen !== generation) return;
    console.error('trip:', e instanceof Error ? e.message : e);
  }
  if (gen === generation) sitesUntil = Date.now() + (ok ? TTL_MS : RETRY_MS);
}

async function loadSites(env: SitesEnv): Promise<unknown | null> {
  // sitesUntil also covers a failed refresh: the last good list (or none if
  // there never was one) stands until the retry is due.
  if (Date.now() < sitesUntil) return cachedSites;
  if (!sitesPending) {
    let task: Promise<void>;
    task = refreshSites(env).finally(() => { if (sitesPending === task) sitesPending = null; });
    sitesPending = task;
  }
  await sitesPending;
  return cachedSites;
}

// Wait for a shared refresh without cancelling it when this caller's deadline
// expires first.
async function waitAtMost(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([p, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function refreshConfirm(fetcher: Fetch): Promise<void> {
  const gen = generation;
  let ok = false;
  try {
    const body = await questionsFile(fetcher, QUESTIONS_TIMEOUT);
    const ids = readConfirm(body);
    if (!ids) throw new Error('questions: not the file expected');
    if (gen !== generation) return;
    cachedConfirm = body;
    askIds = ids;
    ok = true;
  } catch (e) {
    if (gen !== generation) return;
    console.error('trip:', e instanceof Error ? e.message : e);
  }
  if (gen === generation) confirmUntil = Date.now() + (ok ? TTL_MS : RETRY_MS);
}

async function loadConfirm(fetcher: Fetch, timeout: number): Promise<unknown | null> {
  // confirmUntil also covers a failed refresh: the last good questions (or
  // none) stand until the retry is due.
  if (Date.now() < confirmUntil) return cachedConfirm;
  if (!confirmPending) {
    let task: Promise<void>;
    task = refreshConfirm(fetcher).finally(() => { if (confirmPending === task) confirmPending = null; });
    confirmPending = task;
  }
  await waitAtMost(confirmPending, timeout);
  return cachedConfirm;
}

// Does one of these ids have an open question? Asked when a moderator accepts
// an answer, so it waits little (2 s on a refresh); without the file no answer
// is accepted or earns points.
export async function hasQuestion(ids: string[], fetcher: Fetch): Promise<boolean> {
  try {
    await loadConfirm(fetcher, QUESTION_ASK_TIMEOUT);
    return ids.some((id) => askIds.has(id));
  } catch { return false; }
}

// The MCP tool's answer, or null before the map's file exists (src/sites.ts).
// Without the questions file there is still a trip for photos, and it says so.
export async function planPhotoTrip(env: SitesEnv, a: TripRequest, fetcher: Fetch): Promise<Record<string, unknown> | null> {
  const [sites, confirm] = await Promise.all([loadSites(env), loadConfirm(fetcher, QUESTIONS_TIMEOUT)]);
  if (!sites) return null;
  const places = build(sites, confirm) ?? build(sites, null);
  if (!places) return null;
  const start = { lat: a.lat, lon: a.lon };
  const trip = plan(places, {
    start, mode: a.mode, minutes: a.minutes, km: a.km, stops: a.max_stops ?? LIMITS.stops, skip: a.skip ?? [],
  });
  const lang = a.lang ?? 'pt';
  return {
    ...tripAnswer(trip, { start, mode: a.mode, lang, page: SITE + tripPath(lang) }),
    ...(confirm ? {} : { questions_unavailable: true }),
    // It stopped at the most stops a trip can have, not at the time or distance.
    ...(trip.stops.length >= LIMITS.stops ? { stop_limit_reached: true } : {}),
  };
}
