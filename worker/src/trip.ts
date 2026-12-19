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
const QUESTIONS_TTL = 600;

// The open questions, or null when they can't be read.
const questionsFile = (fetcher: Fetch, timeout: number) => fetcher(CONFIRM_URL, {
  signal: AbortSignal.timeout(timeout), cf: { cacheTtl: QUESTIONS_TTL, cacheEverything: true },
} as RequestInit).then((r) => (r.ok ? r.json() : null))
  .then((body) => (Array.isArray((body as { rows?: unknown } | null)?.rows) ? body : null)).catch(() => null);

// Does one of these ids have an open question? Asked when a comment is sent,
// so it waits little; without the file nobody earns points for answering.
export async function hasQuestion(ids: string[], fetcher: Fetch): Promise<boolean> {
  const confirm = await questionsFile(fetcher, 2000);
  return missions(null, confirm).some((p) => p.asks.some((a: { id: string }) => ids.includes(a.id)));
}

// The MCP tool's answer, or null before the map's file exists (src/sites.ts).
// Without the questions file there is still a trip for photos, and it says so.
export async function planPhotoTrip(env: SitesEnv, a: TripRequest, fetcher: Fetch): Promise<Record<string, unknown> | null> {
  const bucket = env.PICTURES as { get(key: string): Promise<{ text(): Promise<string> } | null> } | undefined;
  const file = await bucket?.get(SITES_KEY);
  if (!file) return null;
  const [sites, confirm] = await Promise.all([file.text(), questionsFile(fetcher, 8000)]);
  const start = { lat: a.lat, lon: a.lon };
  const trip = plan(missions(JSON.parse(sites), confirm), {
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
