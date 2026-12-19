// «Planear uma volta»: from a start, a way of travelling and a time, a round
// trip past the places that need a photo or an answer. The engine and the form
// are the group's (volta.js, volta-ui.js and volta.css, from brand/), the same
// as on Postos PT; this is the frame. It all runs in the browser, over
// GET /api/v1/sites and the questions file of Postos PT: no D1, no route here
// learns where anyone starts.
import { NOMINATIM } from './homemap.ts';
import { BRAND, SITE, layout, rankingPath, tripPath, type Lang } from './pages.ts';

// Where data/confirmar.json is (CONFIRM_URL in volta.js).
export const QUESTIONS = 'https://postos.ocarroeletrico.com';

// The questions file, and Nominatim for a start typed as a town or address
// (public/nominatim.js).
export const tripCsp = (base: string) => base.replace("connect-src 'self'", `connect-src 'self' ${QUESTIONS} ${NOMINATIM}`);

const T = {
  pt: {
    title: 'Planear uma volta',
    head: 'Caça às fotos: um jogo ao ar livre',
    desc: 'Para quem gosta de geocaching e de passear: escolhe o tempo que tens e vai fotografar os postos de carregamento que ainda ninguém fotografou.',
    howH: 'Como se joga',
    how: [
      'Se gostas de geocaching, já sabes jogar. O mapa dá-te as paragens, tu encontras o posto, e o troféu é a primeira foto dele.',
      'Para enviar a foto, entras com uma conta gratuita do OpenStreetMap. A primeira foto de um posto é a que vale mais pontos, e os pontos dão medalhas e lugar no',
    ],
    ranking: 'ranking',
    intro: 'Escolhemos postos perto de ti a que falta uma foto ou uma resposta. Vais, vês e contas.',
    noscript: 'Esta página precisa de JavaScript.',
  },
  en: {
    title: 'Plan a trip',
    head: 'Photo hunt: an outdoor game',
    desc: 'For people who like geocaching and a good walk: pick how long you have and go and photograph the charging stations nobody has photographed yet.',
    howH: 'How to play',
    how: [
      'If you like geocaching, you already know how to play. The map gives you the stops, you find the station, and the trophy is its first photo.',
      'To send the photo, sign in with a free OpenStreetMap account. The first photo of a station is worth the most points, and points earn medals and a place in the',
    ],
    ranking: 'ranking',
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
    ? 'jogo ao ar livre, geocaching, caça ao tesouro, peddy-paper, passeio a pé, fotografia, carros elétricos'
    : 'outdoor game, geocaching, scavenger hunt, treasure hunt, photo walk, electric cars',
  publisher: { '@type': 'Organization', name: 'O Carro Elétrico', url: 'https://ocarroeletrico.com' },
}).replace(/</g, '\\u003c');

export function tripPage(lang: Lang): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.head} · ${BRAND}`,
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
<p>${t.how[1]} <a href="${rankingPath(lang)}">${t.ranking}</a>.</p>
<noscript><p>${t.noscript}</p></noscript>
</div>`,
  });
}
