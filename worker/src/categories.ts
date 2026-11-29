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
}

export const CATEGORY: Record<Category, CategoryInfo> = {
  local: {
    target: 'location', main: true, icon: 'map-pin', colour: '#2563eb',
    name: { pt: 'Local', en: 'Location' },
    hint: { pt: 'O sítio todo: a vista geral, a entrada ou a sinalética.', en: 'The whole place: the overview, the entrance or the signs.' },
  },
  posto: {
    target: 'station', main: true, icon: 'charger', colour: '#059669',
    name: { pt: 'Posto', en: 'Station' },
    hint: { pt: 'O carregador inteiro, com o lugar à frente.', en: 'The whole charger, with the bay in front.' },
  },
  tomada: {
    target: 'socket', main: true, icon: 'plug', colour: '#d97706',
    name: { pt: 'Tomada', en: 'Socket' },
    hint: { pt: 'Uma tomada ou cabo, com o autocolante do código.', en: 'One socket or cable, with its code sticker.' },
  },
  chapa: {
    target: 'station', main: false, icon: 'tag', colour: '#7c3aed',
    name: { pt: 'Chapa', en: 'Plate' },
    hint: { pt: 'A chapa de características: modelo, número de série, V, A e kW.', en: 'The rating plate: model, serial number, V, A and kW.' },
  },
};

// The category of a photo row, from the columns that place it.
export function categoryOf(p: { kind?: string | null; evse_compact?: string | null }): Category {
  if (p.kind === 'plate') return 'chapa';
  return p.evse_compact ? 'tomada' : 'posto';
}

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
