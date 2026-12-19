// «Planear uma volta»: from a start, a way of travelling and a time, a round
// trip past the places that need a photo or an answer. The engine and the form
// are the group's (volta.js, volta-ui.js and volta.css, from brand/), the same
// as on Postos PT; this is the frame. It all runs in the browser, over
// GET /api/v1/sites and the questions file of Postos PT: no D1, no route here
// learns where anyone starts.
import { NOMINATIM } from './homemap.ts';
import { BRAND, layout, tripPath, type Lang } from './pages.ts';

// Where data/confirmar.json is (CONFIRM_URL in volta.js).
export const QUESTIONS = 'https://postos.ocarroeletrico.com';

// The questions file, and Nominatim for a start typed as a town or address
// (public/nominatim.js).
export const tripCsp = (base: string) => base.replace("connect-src 'self'", `connect-src 'self' ${QUESTIONS} ${NOMINATIM}`);

const T = {
  pt: {
    title: 'Planear uma volta',
    desc: `Diz de onde sais, como vais e quanto tempo tens: o ${BRAND} escolhe postos de carregamento a que falta uma foto ou uma resposta.`,
    intro: 'Escolhemos postos perto de ti a que falta uma foto ou uma resposta. Vais, vês e contas.',
    noscript: 'Esta página precisa de JavaScript.',
  },
  en: {
    title: 'Plan a trip',
    desc: `Say where you start, how you are going and how long you have: ${BRAND} picks charging stations that need a photo or an answer.`,
    intro: 'We pick stations near you that need a photo or an answer. You go, look and tell us.',
    noscript: 'This page needs JavaScript.',
  },
} as const;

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
    installDefer: true,
    body: `<div class="page-msg">
<h1>${t.title}</h1>
<p>${t.intro}</p>
<div id="volta"></div>
<noscript><p>${t.noscript}</p></noscript>
</div>`,
  });
}
