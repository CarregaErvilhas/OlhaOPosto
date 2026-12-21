// Locations redrawn in OSM (Docs/arquitetura.md, *Locais*). A new OSM element
// means a new id: the import dissolves the old location and its stations go
// to the new one. When every station of a dissolved location went to one
// location of the same level, it is probably the same place drawn again; a
// moderator confirms it in «Por tratar», or says it is not (src/inbox.ts). Then the old id answers 301
// (location_aliases, as station_aliases for stations), its «Local» photos
// (with their parts) and its comments move to the new one, which takes its main
// photo when it has none. The old static link keeps its last photo: the link
// never changes.

import { currentUser, sameOrigin } from './auth.ts';
import { LOCATION_ID, locationPath } from './locations.ts';
import { esc, type Lang } from './pages.ts';
import type { PhotoEnv } from './photos.ts';
import { chooseMain, purgeUrls, type PublishEnv } from './publish.ts';
import { commentUrls } from './comments.ts';
import { placeUrls } from './placecache.ts';
import { EXPORT_GEN_SQL } from './exports.ts';
import { RELOCATE_PENDING_SQL } from './relocate.ts';
import { canModerate } from './moderation.ts';
import { dangerDrawer, type InboxRow } from './modnav.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt };

export const REDRAWN_ACTION = '/admin/local-alias';
const changesPath = (lang: Lang) => (lang === 'pt' ? '/admin/locais-mudados' : '/en/admin/changed-locations');

// Only read for a dissolved location: an active one never has an alias, so
// the location pages pay nothing for this.
export async function getLocationAlias(env: { DB: unknown }, oldId: string): Promise<string | null> {
  const r = await db(env).prepare('SELECT new_id FROM location_aliases WHERE old_id = ?').bind(oldId).first<{ new_id: string }>();
  return r?.new_id ?? null;
}

export interface Redrawn {
  old_id: string;
  old_name: string | null;
  new_id: string;
  new_name: string | null;
  level: string;
}

// Dissolved locations whose stations all went to one active location of the
// same level, with no alias yet. location_successors only has rows for
// dissolved locations, a handful, and CROSS JOIN keeps SQLite from scanning
// all of `locations` first.
const REDRAWN_FROM = `
     FROM location_successors s
     CROSS JOIN locations d ON d.id = s.location_id AND d.status = 'dissolved'
    WHERE NOT EXISTS (SELECT 1 FROM location_aliases a WHERE a.old_id = s.location_id)`;
const REDRAWN_PAIRS =
  `SELECT d.id AS old_id, d.name AS old_name, n.id AS new_id, n.name AS new_name, d.level
     FROM (SELECT s.location_id, MIN(s.successor_id) AS successor_id ${REDRAWN_FROM}
            GROUP BY s.location_id HAVING COUNT(*) = 1) x
     JOIN locations d ON d.id = x.location_id
     JOIN locations n ON n.id = x.successor_id AND n.status = 'active' AND n.level = d.level
    WHERE NOT EXISTS (
      SELECT 1 FROM moderation_log m
       WHERE m.kind = 'redrawn' AND m.subject = d.id AND m.detail = n.id AND m.decision = 'not_same'
    )`;
export const REDRAWN_LIMIT = 100;
export const REDRAWN_SQL = `${REDRAWN_PAIRS}
    ORDER BY d.id
    LIMIT ${REDRAWN_LIMIT}`;

export async function redrawnLocations(env: { DB: unknown }): Promise<Redrawn[]> {
  return (await db(env).prepare(REDRAWN_SQL).all<Redrawn>()).results;
}

const T = {
  pt: {
    title: 'Local redesenhado',
    meta: 'Parece o mesmo sítio, desenhado de novo no OSM',
    what: 'O ID antigo passa a redirecionar para o novo e as fotos mudam de local.',
    intro: 'Os postos deste local desfeito foram todos para um só local do mesmo nível: provavelmente o mesmo sítio, desenhado de novo no OSM. Ao confirmar, o ID antigo passa a redirecionar para o novo, as fotos «Local» (com a mesma parte) e os comentários passam para o novo, e o novo fica com a foto principal se ainda não tiver. O link estático antigo continua com a última foto.',
    confirm: 'É o mesmo local',
    done: 'Alias criado.',
    errors: {
      bad: 'Pedido inválido.',
      stale: 'Esse local já não é um candidato (já tem alias, voltou ao modelo ou os postos mudaram).',
    } as Record<string, string>,
  },
  en: {
    title: 'Redrawn location',
    meta: 'It looks like the same place, drawn again in OSM',
    what: 'The old id starts redirecting to the new one and the photos change location.',
    intro: 'The stations of this dissolved location all went to one location of the same level: probably the same place, drawn again in OSM. Confirming makes the old id redirect to the new one, moves the “Location” photos (with the same part) and the comments to the new one, and gives the new one the main photo if it has none. The old static link keeps its last photo.',
    confirm: 'It is the same location',
    done: 'Alias created.',
    errors: {
      bad: 'Invalid request.',
      stale: 'That location is no longer a candidate (it has an alias, came back to the model, or its stations changed).',
    } as Record<string, string>,
  },
};

// `no` is the form for «Não é o mesmo» (src/inbox.ts).
export function redrawnRows(lang: Lang, items: Redrawn[], no: (r: Redrawn) => string): InboxRow[] {
  const t = T[lang];
  return items.map((r) => ({
    kind: 'postos', tag: t.title, title: esc(r.old_name ?? r.old_id), meta: t.meta, at: null,
    body: `<p>${t.intro}</p>
<p><a href="${locationPath(lang, r.old_id)}">${esc(r.old_name ?? r.old_id)}</a> <span class="muted">${esc(r.old_id)}</span> → <a href="${locationPath(lang, r.new_id)}">${esc(r.new_name ?? r.new_id)}</a> <span class="muted">${esc(r.new_id)}</span></p>
<div class="queue-actions">${dangerDrawer(lang, t.confirm, t.what, `<form method="post" action="${REDRAWN_ACTION}">
<input type="hidden" name="old" value="${esc(r.old_id)}">
<input type="hidden" name="new" value="${esc(r.new_id)}">
<input type="hidden" name="lang" value="${lang}">
<button type="submit" class="button">${t.confirm}</button>
</form>`)}${no(r)}</div>`,
  }));
}

export function redrawnNotes(lang: Lang, q: URLSearchParams): string[] {
  const t = T[lang];
  const v = q.get('alias') ?? '';
  return v === 'ok' ? [`<p class="notice ok" role="status">${t.done}</p>`]
    : Object.hasOwn(t.errors, v) ? [`<p class="notice" role="alert">${esc(t.errors[v])}</p>`] : [];
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

// POST /admin/local-alias: confirm a redrawn location. Moderators and admins
// only; the pair must still be a candidate, checked here, not taken from the form.
export async function confirmRedrawn(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${changesPath(lang)}?alias=${q}#redesenhados`);
  const user = await currentUser(request, env as unknown as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(changesPath(lang))}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const oldId = form.get('old');
  const newId = form.get('new');
  if (typeof oldId !== 'string' || typeof newId !== 'string' || !LOCATION_ID.test(oldId) || !LOCATION_ID.test(newId)) return back('bad');
  const ok = (await redrawnLocations(env)).some((r) => r.old_id === oldId && r.new_id === newId);
  if (!ok) return back('stale');
  const at = now.toISOString();
  const D = env.DB as D1Database;
  // One transaction: the alias, the photos and the comments move together.
  try {
    await D.batch([
      // The check above is a read: the import or another moderator may have
      // dissolved or redirected the new location since. Checked again here: a
      // pair that is no longer a candidate leaves new_id NULL, which breaks its
      // NOT NULL and rolls everything back.
      D.prepare(
        // merged_into keeps ?2 for the history when a later merge moves new_id on.
        `INSERT INTO location_aliases (old_id, new_id, created_by, created_at, merged_into)
         SELECT ?1, (SELECT new_id FROM (${REDRAWN_PAIRS}) WHERE old_id = ?1 AND new_id = ?2), ?3, ?4, ?2`,
      ).bind(oldId, newId, user.id, at),
      // Aliases stay one hop, as the stations' do: an older id goes where its
      // photos and comments go now, even if the import revives the one between.
      D.prepare('UPDATE location_aliases SET new_id = ?1 WHERE new_id = ?2').bind(newId, oldId),
      D.prepare('UPDATE photos SET location_id = ? WHERE location_id = ?').bind(newId, oldId),
      D.prepare('UPDATE comments SET location_id = ? WHERE location_id = ?').bind(newId, oldId),
      // The location's gallery on Panoramax (src/galleries.ts) goes with its
      // photos when the new location has none; otherwise the cron moves each
      // photo into the new one's (src/relocate.ts).
      D.prepare(
        `UPDATE galleries SET ref = ?1 WHERE kind = 'location' AND ref = ?2
           AND NOT EXISTS (SELECT 1 FROM galleries g WHERE g.kind = 'location' AND g.ref = ?1)`,
      ).bind(newId, oldId),
      D.prepare(RELOCATE_PENDING_SQL),
      D.prepare(EXPORT_GEN_SQL),
    ]);
  } catch {
    return back('stale');
  }
  // The old main photo becomes the new location's, if it has none.
  const main = await db(env).prepare(
    `SELECT o.photo_id FROM selections o WHERE o.target = ? AND o.lost_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM selections n WHERE n.target = ? AND n.lost_at IS NULL)`,
  ).bind(oldId, newId).first<{ photo_id: string }>();
  // Claimed (reserve), so a main photo a moderator chose for the new location
  // after the read above is never written over: this one then just stays out.
  if (main) await chooseMain(env, newId, main.photo_id, user.id, fetcher, now, { reserve: true }).catch(() => null);
  // Last, after the D1 work: the old location's cached JSON would answer 200
  // for minutes; the photos moved, so the new one's, their hubs' (a hub's
  // JSON carries its station areas' photos) and the export go too
  // (src/placecache.ts). Best effort, it expires on its own.
  const hubs = await db(env).prepare(`SELECT hub_id FROM locations WHERE id IN (?, ?) AND hub_id IS NOT NULL`)
    .bind(oldId, newId).all<{ hub_id: string }>().then((r) => r.results.map((h) => h.hub_id)).catch((): string[] => []);
  await purgeUrls(env, [...placeUrls({ locations: [oldId, newId, ...hubs] }), ...commentUrls({ kind: 'location', id: oldId }, { kind: 'location', id: newId })], fetcher).catch(() => false);
  return back('ok');
}
