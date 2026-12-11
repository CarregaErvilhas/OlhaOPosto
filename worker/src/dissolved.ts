// «Local» photos of dissolved locations (Docs/arquitetura.md, *Locais*).
//
// When the network model stops grouping a location, the import marks it
// `dissolved` and writes down which locations took over (location_successors).
// Its «Local» photos still point at it: they show here, at the foot of the
// moderation queue, for a moderator to move each one, either to the location
// its station is in now (same part) or, when the station is in none, to a
// photo of the station. Nothing moves on its own: a location that comes back
// (a model built without the OSM places dissolves every hub for a run) leaves
// the list by itself, since the list is a query and not a queue.
//
// The static link of the dissolved location keeps its last main photo:
// moving that photo does not take it away (src/move.ts), and nothing becomes
// a dissolved location's main photo (src/publish.ts).

import { currentUser, sameOrigin } from './auth.ts';
import { PART_NAME, isPart } from './categories.ts';
import { locationPath } from './locations.ts';
import { esc, stationPath, type Lang } from './pages.ts';
import type { PhotoEnv } from './photos.ts';
import type { PublishEnv } from './publish.ts';
import { canModerate, queuePath, STAGING_PREFIX } from './moderation.ts';
import { movePhoto } from './move.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
const db = (env: PhotoEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

export const DISSOLVED_ACTION = '/admin/local-desfeito';
export const DISSOLVED_LIMIT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DissolvedPhoto {
  id: string;
  status: string;
  part: string | null;
  credit: string | null;
  station_id: string;
  station_name: string | null;
  location_id: string;
  location_name: string | null;
  // Where its station is now: the hub, else the station area, or none.
  st_location: string | null;
  st_location_name: string | null;
}

// Pending and published «Local» photos whose location is dissolved, oldest
// first. From the photos side: the photos_location partial index holds only
// «Local» photos, a handful of rows, and each finds its location by primary
// key. CROSS JOIN keeps SQLite from starting at `locations` (some 1 600
// rows), and the + on p.status from the photos_status_created index (every
// published photo): D1 Free counts rows read on every queue view.
export const DISSOLVED_SQL =
  `SELECT p.id, p.status, p.part, p.credit, p.station_id, s.name AS station_name,
          p.location_id, l.name AS location_name, s.location_id AS st_location, nl.name AS st_location_name
     FROM photos p CROSS JOIN locations l
     JOIN stations s ON s.id = p.station_id
     LEFT JOIN locations nl ON nl.id = s.location_id
    WHERE p.location_id IS NOT NULL AND l.id = p.location_id AND l.status = 'dissolved'
      AND +p.status IN ('pending', 'published') AND p.origin = 'olhaoposto'
    ORDER BY p.created_at, p.id
    LIMIT ${DISSOLVED_LIMIT}`;

export async function dissolvedPhotos(env: PhotoEnv): Promise<DissolvedPhoto[]> {
  const { results } = await db(env).prepare(DISSOLVED_SQL).all<DissolvedPhoto>();
  return results;
}

const T = {
  pt: {
    title: 'Fotos de locais desfeitos',
    intro: 'Fotos «Local» de locais que o modelo da rede deixou de juntar. O link estático do local desfeito continua a mostrar a última foto principal. Passa cada foto para o local onde o posto está agora (com a mesma parte) ou, se o posto já não estiver em nenhum local, para foto do posto.',
    was: 'Era de',
    station: 'Posto',
    part: 'Parte',
    pending: 'por aprovar',
    sentBy: 'Enviada por',
    toLocal: (n: string) => `Passar para ${n}`,
    toStation: 'Passar a foto do posto',
    nowNone: 'O posto já não está em nenhum local.',
    more: (n: number) => `Mostradas as ${n} mais antigas.`,
    done: 'Foto movida.',
    errors: {
      bad: 'Pedido inválido.',
      stale: 'Essa foto já não é de um local desfeito.',
      move: 'Não foi possível mover a foto. Nada mudou; tenta outra vez.',
    } as Record<string, string>,
  },
  en: {
    title: 'Photos of dissolved locations',
    intro: '«Location» photos of locations the network model no longer groups. The dissolved location’s static link keeps its last main photo. Move each photo to the location its station is in now (same part) or, when the station is in none, to a photo of the station.',
    was: 'Was of',
    station: 'Station',
    part: 'Part',
    pending: 'not approved yet',
    sentBy: 'Sent by',
    toLocal: (n: string) => `Move to ${n}`,
    toStation: 'Make it a station photo',
    nowNone: 'The station is in no location now.',
    more: (n: number) => `Showing the ${n} oldest.`,
    done: 'Photo moved.',
    errors: {
      bad: 'Invalid request.',
      stale: 'That photo is no longer of a dissolved location.',
      move: 'The photo could not be moved. Nothing changed; try again.',
    } as Record<string, string>,
  },
};

function item(lang: Lang, d: DissolvedPhoto): string {
  const t = T[lang];
  const img = `${STAGING_PREFIX}${encodeURIComponent(d.id)}/`;
  const part = isPart(d.part) ? PART_NAME[d.part][lang] : '';
  const target = d.st_location
    ? `<button type="submit" name="to" value="local" class="button">${esc(t.toLocal(d.st_location_name ?? d.st_location))}</button>`
    : `<p class="muted">${t.nowNone}</p>\n<button type="submit" name="to" value="posto" class="button">${t.toStation}</button>`;
  return `<article class="lost-item">
<p><strong>${t.was}:</strong> <a href="${locationPath(lang, d.location_id)}" target="_blank" rel="noopener">${esc(d.location_name ?? d.location_id)}</a>` +
    `${part ? ` · <strong>${t.part}:</strong> ${esc(part)}` : ''}${d.status === 'pending' ? ` · <span class="chip warn">${t.pending}</span>` : ''}</p>
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, d.station_id)}" target="_blank" rel="noopener">${esc(d.station_name ?? d.station_id)}</a> <span class="muted">${esc(d.station_id)}</span></p>
<p><a href="${img}main.jpg" target="_blank" rel="noopener"><img src="${img}thumb.jpg" alt="" loading="lazy" width="160"></a> ${t.sentBy} <span lang="">${esc(d.credit ?? '—')}</span></p>
<form method="post" action="${DISSOLVED_ACTION}">
<input type="hidden" name="photo" value="${esc(d.id)}">
<input type="hidden" name="lang" value="${lang}">
${target}
</form>
</article>`;
}

// The section at the foot of the queue; nothing at all when the list is
// empty and there is nothing to say.
export function dissolvedSection(lang: Lang, items: DissolvedPhoto[], q: string | null): string {
  const t = T[lang];
  const msg = q === 'ok' ? `<p class="notice" role="status">${t.done}</p>`
    : q && t.errors[q] ? `<p class="notice" role="alert">${esc(t.errors[q])}</p>` : '';
  if (!items.length && !msg) return '';
  return [
    `<h2 id="locais-desfeitos">${t.title}</h2>`,
    `<p>${t.intro}</p>`,
    msg,
    ...items.map((d) => item(lang, d)),
    items.length >= DISSOLVED_LIMIT ? `<p class="muted">${t.more(DISSOLVED_LIMIT)}</p>` : '',
  ].filter(Boolean).join('\n');
}

export async function dissolvedSectionFor(lang: Lang, env: PhotoEnv, request: Request): Promise<string> {
  const items = await dissolvedPhotos(env).catch(() => []);
  return dissolvedSection(lang, items, new URL(request.url).searchParams.get('desfeito'));
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

// POST /admin/local-desfeito: move one photo out of its dissolved location,
// to its station's location now («Local», the same part) or to the station.
// Moderators and admins only. The target is read here, never from the form.
export async function moveDissolved(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${queuePath(lang)}?desfeito=${q}#locais-desfeitos`);
  const user = await currentUser(request, env as unknown as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = form.get('photo');
  const to = form.get('to');
  if (typeof id !== 'string' || !UUID.test(id) || (to !== 'local' && to !== 'posto')) return back('bad');
  const p = await db(env as unknown as PhotoEnv).prepare(
      `SELECT p.id, p.part, s.location_id AS st_location FROM photos p JOIN stations s ON s.id = p.station_id
         JOIN locations l ON l.id = p.location_id AND l.status = 'dissolved'
        WHERE p.id = ? AND p.status IN ('pending', 'published') AND p.origin = 'olhaoposto'`,
    ).bind(id.toLowerCase()).first<DissolvedPhoto>();
  if (!p) return back('stale');
  // «Local» only where the station is now; «Posto» only when it is in none.
  if ((to === 'local') !== !!p.st_location) return back('stale');
  // Pinned to what was read above: the move commits only while the location is
  // still dissolved and the station is still where it was (src/move.ts).
  const guard = { station: p.st_location };
  const r = to === 'local'
    ? await movePhoto(env, user, p.id, { category: 'local', target: p.st_location, part: isPart(p.part) ? p.part : 'overview' }, fetcher, now, guard)
    : await movePhoto(env, user, p.id, { category: 'posto' }, fetcher, now, guard);
  return back('ok' in r ? 'ok' : 'move');
}
