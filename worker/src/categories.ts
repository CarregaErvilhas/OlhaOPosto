// What a photo shows (Docs/arquitetura.md, *Categorias das fotos*): a fixed
// list, like the refusal reasons in src/reasons.ts. The name, icon and colour
// are the same in the upload page, the galleries, moderation, the API and the
// MCP.
//
// The category is not stored: it follows from the columns that already say
// where a photo goes. A photo with a location (location_id) is a photo of the
// hub or station area; a rating plate is kind = 'plate'; a photo with a
// socket code (evse_compact) is a socket photo; the rest is the station in
// general.
// One fact in one place, so nothing can disagree, and a new category needs
// no table rebuild.
import type { Lang } from './pages.ts';

export const CATEGORIES = ['local', 'posto', 'tomada', 'chapa'] as const;
export type Category = (typeof CATEGORIES)[number];
// The ones a photo can be sent or moved to, in the order of the upload cards
// and the queue's shortcuts (1 Posto … 4 Local).
export const MOVABLE = ['posto', 'tomada', 'chapa', 'local'] as const satisfies readonly Category[];
export type Movable = (typeof MOVABLE)[number];

// What a «Local» photo shows. Only the overview can be the location's main
// photo; the entrance and the signs help find the chargers.
export const PARTS = ['overview', 'entrance', 'signs'] as const;
export type Part = (typeof PARTS)[number];
export const isPart = (v: unknown): v is Part => typeof v === 'string' && (PARTS as readonly string[]).includes(v);
export const PART_NAME: Record<Part, Record<Lang, string>> = {
  overview: { pt: 'Vista geral', en: 'Overview' },
  entrance: { pt: 'Entrada', en: 'Entrance' },
  signs: { pt: 'Sinalética', en: 'Signs' },
};
export const PART_HINT: Record<Part, Record<Lang, string>> = {
  overview: { pt: 'O sítio todo, como quem chega o vê. Pode passar a foto principal do local.', en: 'The whole place, as you see it arriving. It can become the location’s main photo.' },
  entrance: { pt: 'Por onde se entra para chegar aos carregadores.', en: 'Where you go in to reach the chargers.' },
  signs: { pt: 'As placas que levam aos carregadores.', en: 'The signs that lead to the chargers.' },
};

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

// The icons, inline (24 × 24): the pages load no icon font or sprite. Colour
// defaults to currentColor so CSS classes (.cat-local, .cat-posto, .cat-tomada,
// .cat-chapa) adapt to light and dark themes without inline style attributes.
const ICON_PATHS: Record<Category, string> = {
  local: '<path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  posto: '<rect x="5" y="3" width="9" height="18" rx="1.5"/><path d="M8 7h3M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-2-2"/>',
  tomada: '<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>',
  chapa: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h10M7 12h10M7 15h5"/>',
};

export const categoryIcon = (c: Category, colour = 'currentColor') =>
  `<svg class="cat-icon cat-${c}" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="${colour}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[c]}</svg>`;

// The columns that place a photo.
export interface Placement {
  kind?: string | null;
  evse_compact?: string | null;
  location_id?: string | null;
  part?: string | null;
}

// The category of a photo row, from the columns that place it.
export function categoryOf(p: Placement): Category {
  if (p.location_id) return 'local';
  if (p.kind === 'plate') return 'chapa';
  return p.evse_compact ? 'tomada' : 'posto';
}

// categoryOf in SQL, for filtering and counting in D1. Keep the two in step
// (test/queue-categories.test.ts checks them against each other).
export const categorySql = (p: string) =>
  `CASE WHEN COALESCE(${p}.location_id, '') <> '' THEN 'local' WHEN ${p}.kind = 'plate' THEN 'chapa' ` +
  `WHEN COALESCE(${p}.evse_compact, '') <> '' THEN 'tomada' ELSE 'posto' END`;

// The columns a category writes. chapa: kind 'plate' on the station; posto:
// kind 'photo'; tomada: kind 'photo' with the socket's code; local: kind
// 'photo' with the location and the part. Every other column is cleared, so
// a photo moved out of a category leaves nothing of it behind.
export function columnsFor(
  category: Movable, socket: string | null, location: string | null = null, part: Part | null = null,
): { kind: 'photo' | 'plate'; evse_compact: string | null; location_id: string | null; part: Part | null } {
  if (category === 'chapa') return { kind: 'plate', evse_compact: null, location_id: null, part: null };
  if (category === 'local') return { kind: 'photo', evse_compact: null, location_id: location, part: part ?? 'overview' };
  return { kind: 'photo', evse_compact: category === 'tomada' ? socket : null, location_id: null, part: null };
}

// The targets a published photo of this placement can be the main photo of,
// as publishMain claims them (src/publish.ts): a socket photo also stands for
// its station; a location photo, only the overview, for its location; a
// plate for nothing.
export function mainTargets(p: Placement & { station_id: string }): string[] {
  const c = categoryOf(p);
  if (c === 'chapa') return [];
  if (c === 'local') return p.part === 'overview' ? [p.location_id!] : [];
  return c === 'tomada' ? [p.evse_compact!, p.station_id] : [p.station_id];
}

// A selections target that is a location (HUB-w…, EST-w…), not a station or
// a socket. Station-scoped reads of `selections` leave these out: the row's
// station_id is only the station the photo was taken at.
export const notLocationTarget = (alias: string) => `${alias}.target NOT LIKE 'HUB-%' AND ${alias}.target NOT LIKE 'EST-%'`;
