// What a photo shows (Docs/arquitetura.md, *Categorias das fotos*): a fixed
// list, like the refusal reasons in src/reasons.ts. The name, icon and colour
// are the same in the upload page, the galleries, moderation, the API and the
// MCP.
//
// The category is not stored: it follows from the columns that already say
// where a photo goes. A rating plate is kind = 'plate'; a photo with a socket
// code (evse_compact) is a socket photo; the rest is the station in general.
// One fact in one place, so nothing can disagree, and a new category needs
// no table rebuild.
import type { Lang } from './pages.ts';

// `local`, a photo of the hub or station area as a whole, comes with the
// location static links (Docs/plan.md); until then nothing has it.
export const CATEGORIES = ['local', 'posto', 'tomada', 'chapa'] as const;
export type Category = (typeof CATEGORIES)[number];
// The ones a photo can be sent or moved to today.
export const MOVABLE = ['posto', 'tomada', 'chapa'] as const satisfies readonly Category[];
export type Movable = (typeof MOVABLE)[number];

export const isCategory = (v: unknown): v is Category => typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);
export const isMovable = (v: unknown): v is Movable => typeof v === 'string' && (MOVABLE as readonly string[]).includes(v);

export interface CategoryInfo {
  // What the target is: a location (hub or station area), a station, or a
  // socket by its EVSE code.
  target: 'location' | 'station' | 'socket';
  // Whether it can be the main photo behind a static link. For a location,
  // only the overview can (the `part`, with the location links).
  main: boolean;
  icon: string;
  colour: string;
  name: Record<Lang, string>;
  // One line for the upload cards: what to photograph.
  hint: Record<Lang, string>;
  // What happens to the photo once published, for the upload page and the
  // moderation queue's «O que muda».
  effect: Record<Lang, string>;
}

export const CATEGORY: Record<Category, CategoryInfo> = {
  local: {
    target: 'location', main: true, icon: 'map-pin', colour: '#2563eb',
    name: { pt: 'Local', en: 'Location' },
    hint: { pt: 'O sítio todo: a vista geral, a entrada ou a sinalética.', en: 'The whole place: the overview, the entrance or the signs.' },
    effect: { pt: 'Só a vista geral pode passar a foto principal do local.', en: 'Only the overview can become the location’s main photo.' },
  },
  posto: {
    target: 'station', main: true, icon: 'charger', colour: '#059669',
    name: { pt: 'Posto', en: 'Station' },
    hint: { pt: 'O carregador inteiro, com o lugar à frente.', en: 'The whole charger, with the bay in front.' },
    effect: { pt: 'Pode passar a foto principal do posto, a do link estático.', en: 'It can become the station’s main photo, the one behind its static link.' },
  },
  tomada: {
    target: 'socket', main: true, icon: 'plug', colour: '#d97706',
    name: { pt: 'Tomada', en: 'Socket' },
    hint: { pt: 'Uma tomada ou cabo, com o autocolante do código.', en: 'One socket or cable, with its code sticker.' },
    effect: { pt: 'Pode passar a foto principal da tomada e, se o posto ainda não tiver, também a do posto.', en: 'It can become the socket’s main photo and, if the station has none yet, the station’s too.' },
  },
  chapa: {
    target: 'station', main: false, icon: 'tag', colour: '#7c3aed',
    name: { pt: 'Chapa', en: 'Plate' },
    hint: { pt: 'A chapa de características: modelo, número de série, V, A e kW.', en: 'The rating plate: model, serial number, V, A and kW.' },
    effect: { pt: 'Nunca passa a foto principal: fica na galeria das chapas do posto.', en: 'Never a main photo: it goes to the station’s rating plates gallery.' },
  },
};

// The icons, inline (24 × 24): the pages load no icon font or sprite. The
// colour goes in the SVG's stroke attribute, which the CSP allows (a style
// attribute it would block).
const ICON_PATHS: Record<Category, string> = {
  local: '<path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  posto: '<rect x="5" y="3" width="9" height="18" rx="1.5"/><path d="M8 7h3M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-2-2"/>',
  tomada: '<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>',
  chapa: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h10M7 12h10M7 15h5"/>',
};

export const categoryIcon = (c: Category, colour = 'currentColor') =>
  `<svg class="cat-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="${colour}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[c]}</svg>`;

// The category of a photo row, from the columns that place it.
export function categoryOf(p: { kind?: string | null; evse_compact?: string | null }): Category {
  if (p.kind === 'plate') return 'chapa';
  return p.evse_compact ? 'tomada' : 'posto';
}

// categoryOf in SQL, for filtering and counting in D1. Keep the two in step
// (test/categories.test.ts checks them against each other).
export const categorySql = (p: string) =>
  `CASE WHEN ${p}.kind = 'plate' THEN 'chapa' WHEN COALESCE(${p}.evse_compact, '') <> '' THEN 'tomada' ELSE 'posto' END`;

// The columns a category writes: chapa is kind 'plate' on the station, with
// no socket; posto, kind 'photo' with no socket; tomada, kind 'photo' with
// the socket's code.
export function columnsFor(category: Movable, socket: string | null): { kind: 'photo' | 'plate'; evse_compact: string | null } {
  if (category === 'chapa') return { kind: 'plate', evse_compact: null };
  return { kind: 'photo', evse_compact: category === 'tomada' ? socket : null };
}

// The targets a published photo of this placement can be the main photo of,
// as publishMain claims them (src/publish.ts): a socket photo also stands for
// its station, a plate for nothing.
export function mainTargets(p: { kind?: string | null; evse_compact?: string | null; station_id: string }): string[] {
  const c = categoryOf(p);
  if (c === 'chapa') return [];
  return c === 'tomada' ? [p.evse_compact!, p.station_id] : [p.station_id];
}
