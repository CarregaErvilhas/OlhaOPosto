/// <reference types="@cloudflare/workers-types" />
// Station aliases (re-keys): a station that left the NAP can be mapped to its
// replacement; the old id then answers 301 to the new station page
// (Docs/plan.md, *Mudanças de código (re-key)*). A station under construction
// that the import could not merge on its own is merged here by hand: the
// same statements as the import (src/merge.ts), photos included.

import { currentUser, page, sameOrigin, type AuthEnv, type SessionUser } from './auth.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
interface Env { DB: D1Database; }
import { canModerate } from './moderation.ts';
import { MERGE_SQL, mergeBinds, osmElements } from './merge.ts';
import { distanceM, unconfirmed } from './types.ts';
import { commentUrls } from './comments.ts';
import { feedbackUrls } from './feedback.ts';
import { placeUrls } from './placecache.ts';
import { purgeUrls, type PublishEnv } from './publish.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;



export async function getStationAlias(env: Env, oldId: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT new_id FROM station_aliases WHERE old_id = ?`,
  ).bind(oldId).first() as any;
  return (row?.new_id as string) ?? null;
}

export interface MissingStation {
  id: string;
  name: string | null;
  operator: string | null;
  photo_count: number;
  comment_count: number;
  alias: string | null;
  source: string;
  status: string;
  lifecycle?: string | null;
  // A NAP station that may be this one from OSM: same OSM element (its own or a charge_point's)
  // or one of its codes (at any distance), or less than SUGGEST_M away. For a lead, any
  // station that is not one to confirm: the works the feed says are beside it first.
  suggest: string | null;
}

export const SUGGEST_M = 60;
const WITH_PHOTOS = `EXISTS (SELECT 1 FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto' AND p.status IN ('pending', 'published', 'hidden'))`;

const COMMENTS = `SELECT COUNT(*) FROM comments c WHERE c.station_id = s.id AND c.status IN ('pending', 'published', 'reported')`;

type OsmRow = { id: string; source: string; osm_ref: string | null; osm_stalls: string | null; codes: string | null; near_osm: string | null; lat: number; lon: number };
type Nap = { id: string; source: string; lifecycle: string | null; code: string | null; osm_ref: string | null; lat: number; lon: number; updated_at: string };

const NAP_COLUMNS = `n.id, n.source, n.lifecycle, n.code, n.osm_ref, n.lat, n.lon, n.updated_at`;
// What something may merge into: for a lead any live station, for the rest only
// the NAP's (suggestions below).
const LIVE = `n.status = 'active' AND (n.source IN ('nap', 'osm') OR (n.source = 'manual' AND n.reviewed_at IS NOT NULL))`;
const fits = (r: OsmRow, n: Nap) => (r.source === 'lead' ? !unconfirmed(n) : n.source === 'nap');
const BY_ELEMENT = `SELECT ${NAP_COLUMNS} FROM stations n WHERE n.osm_ref IN (SELECT value FROM json_each(?1)) AND ${LIVE}`;
const BY_CODE = `SELECT ${NAP_COLUMNS} FROM stations n WHERE n.code IN (SELECT value FROM json_each(?1)) AND ${LIVE}`;
// One [lat min, lat max, lon min, lon max] per station from OSM; box is its
// place in the list. CROSS JOIN: the boxes drive, each on stations_lat_lon.
const BY_BOX = `SELECT b.key AS box, ${NAP_COLUMNS}
  FROM json_each(?1) b CROSS JOIN stations n
 WHERE n.lat BETWEEN json_extract(b.value, '$[0]') AND json_extract(b.value, '$[1]')
   AND n.lon BETWEEN json_extract(b.value, '$[2]') AND json_extract(b.value, '$[3]')
   AND ${LIVE}`;

// The NAP station each station from OSM probably became, if any: the same OSM
// element first, then one of its codes, then the nearest within SUGGEST_M.
// Element and codes at any distance: some NAP stations have wrong coordinates
// that only OSM has right. Three queries in one batch for the whole list, never
// per station: each trip to D1 takes tens of milliseconds and they add up. The
// lists go as one JSON parameter each, under D1's bound-parameter limit.
async function suggestions(env: Env, rows: OsmRow[]): Promise<Map<string, Nap>> {
  const out = new Map<string, Nap>();
  if (rows.length === 0) return out;
  const wanted = rows.map((r) => ({ r, elements: [...osmElements(r), ...(r.near_osm ? [r.near_osm] : [])], codes: (r.codes ?? '').split(' ').filter(Boolean) }));
  const d = 0.001;
  const lists: [string, unknown[]][] = [
    [BY_ELEMENT, [...new Set(wanted.flatMap((w) => w.elements))]],
    [BY_CODE, [...new Set(wanted.flatMap((w) => w.codes))]],
    [BY_BOX, rows.map((r) => [r.lat - d, r.lat + d, r.lon - d * 1.3, r.lon + d * 1.3])],
  ];
  const [byElement, byCode, byBox] = (await env.DB.batch(lists.map(([sql, list]) => env.DB.prepare(sql).bind(JSON.stringify(list)))))
    .map((x) => x.results as unknown as (Nap & { box?: number })[]);
  const elementOf = Map.groupBy(byElement, (n) => n.osm_ref);
  const codeOf = Map.groupBy(byCode, (n) => n.code);
  const boxOf = Map.groupBy(byBox, (n) => n.box);
  wanted.forEach(({ r, elements, codes }, i) => {
    const distance = (n: Nap) => distanceM(r.lat, r.lon, n.lat, n.lon);
    const score = (n: Nap) => (n.osm_ref && elements.includes(n.osm_ref) ? 2 : 0) + (n.code && codes.includes(n.code) ? 1 : 0);
    const found = [
      ...elements.flatMap((e) => elementOf.get(e) ?? []),
      ...codes.flatMap((c) => codeOf.get(c) ?? []),
      ...(boxOf.get(i) ?? []).filter((n) => distance(n) <= SUGGEST_M),
    ].filter((n) => fits(r, n));
    const best = found.sort((a, b) => score(b) - score(a) || distance(a) - distance(b))[0];
    if (best) out.set(r.id, best);
  });
  return out;
}

// Stations gone from the NAP with photos, and stations under construction
// with photos that the import did not merge: gone from OSM, or with a NAP
// station that looks like them. With `since` (the alert bell), only those
// that changed or got a photo after it, or whose suggested NAP station did: the
// import does not touch the row that waits when its NAP station shows up.
export async function missingStationsWithPhotos(env: Env, since?: string): Promise<MissingStation[]> {
  const query = db(env).prepare(
    `SELECT s.id, s.name, s.operator, s.source, s.status, s.lifecycle, s.osm_ref, s.osm_stalls, s.codes, s.near_osm, s.lat, s.lon,
            (${COMMENTS}) AS comment_count,
            (SELECT COUNT(*) FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto' AND p.status IN ('pending', 'published', 'hidden')) AS photo_count,
            a.new_id AS alias${since === undefined ? '' : `,
            (s.updated_at > ?1 OR EXISTS (SELECT 1 FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto'
               AND p.status IN ('pending', 'published', 'hidden') AND p.created_at > ?1)) AS fresh`}
       FROM stations s
       LEFT JOIN station_aliases a ON a.old_id = s.id
      WHERE (s.status = 'missing_from_nap' OR (s.source = 'osm' AND s.status IN ('active', 'missing_from_osm'))
             OR (s.source = 'manual' AND s.status = 'active' AND s.reviewed_at IS NOT NULL)
             OR (s.source = 'lead' AND s.status IN ('active', 'missing_from_list')))
        AND (${WITH_PHOTOS} OR (s.source <> 'nap' AND (s.near_osm IS NOT NULL OR (${COMMENTS}) > 0)))
      ORDER BY s.id`,
  );
  const { results } = await (since === undefined ? query : query.bind(since)).all<Omit<MissingStation, 'suggest'> & OsmRow & { fresh?: number }>();
  const suggested = await suggestions(env, results.filter((r) => r.source !== 'nap'));
  const out: MissingStation[] = [];
  for (const r of results) {
    const target = suggested.get(r.id);
    const suggest = target?.id ?? null;
    if (since !== undefined && !r.fresh && !(target && target.updated_at > since)) continue;
    // Nothing in the NAP looks like it yet: nothing to do.
    if (r.source !== 'nap' && r.status === 'active' && !suggest) continue;
    // Nothing to keep and nothing like it.
    if (r.source !== 'nap' && !suggest && !r.photo_count && !r.comment_count) continue;
    out.push({ id: r.id, name: r.name, operator: r.operator, photo_count: r.photo_count, comment_count: r.comment_count, alias: r.alias, source: r.source, status: r.status, lifecycle: r.lifecycle, suggest });
  }
  return out;
}

export const ALIAS_ACTION = '/admin/rekey';
export const aliasPath = (lang: Lang) => (lang === 'pt' ? '/admin/postos-fora-do-nap' : '/en/admin/stations-missing');
// Aliases kept for compatibility with alternate names.
export const aliasesPath = aliasPath;
export const rekeyPath = aliasPath;
export const missingStationsPath = aliasPath;

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: Env) => env.DB as unknown as { prepare(sql: string): Stmt };

const T = {
  pt: {
    title: 'Postos fora do NAP',
    intro: 'Postos que deixaram de aparecer no NAP mas ainda têm fotos, e postos do OpenStreetMap ou adicionados manualmente com fotos que podem ser um posto do NAP e que o import não juntou sozinho. Também os postos por confirmar (CNF-…) com fotos, comentários ou uma obra ao lado, que podem ser qualquer outro posto. Escreve o código do posto novo: o link antigo passa a responder 301, e as fotos, os comentários e as avaliações passam para o posto novo.',
    building: 'Em construção (OSM)',
    buildingGone: 'Fora da lista de obras do OSM',
    unconfirmed: 'Por confirmar',
    unconfirmedGone: 'Saiu da lista por confirmar',
    comments: 'Comentários',
    mergeAny: 'Juntar ao posto',
    osmOnly: 'Ao serviço, só no OSM',
    osmOnlyGone: 'Saiu do OSM',
    manual: 'Adicionado por uma pessoa',
    suggest: 'Sugestão',
    merge: 'Juntar ao posto do NAP',
    empty: 'Nenhum posto fora do NAP com fotos.',
    station: 'Posto',
    photos: 'Fotos',
    alias: 'Alias actual',
    newCode: 'Código novo',
    save: 'Criar alias',
    forbidden: 'Esta página é só para moderadores e administradores.',
    back: 'Voltar à conta',
    ok: 'Alias criado.',
    merged: 'Posto juntado: o link antigo responde 301 e as fotos, os comentários e as avaliações passaram para o posto novo.',
    errors: { forbidden: 'Não podes criar aliases.', bad: 'Pedido inválido.', missing: 'Posto novo não encontrado ou não está activo.', stale: 'Já existe um alias para este posto.', chain: 'O posto novo também já tem um alias: usa o código de destino dele.', self: 'O código novo tem de ser diferente.' } as Record<string, string>,
  },
  en: {
    title: 'Stations missing from the NAP',
    intro: 'Stations that left the NAP but still have photos, and stations from OpenStreetMap or added by hand with photos that may be a NAP station and that the import did not merge on its own. Also the stations to confirm (CNF-…) with photos, comments or works beside them, which may be any other station. Write the new station code: the old link answers 301, and the photos, comments and ratings move to the new station.',
    building: 'Under construction (OSM)',
    buildingGone: 'Off the OSM works list',
    unconfirmed: 'To confirm',
    unconfirmedGone: 'Off the to-confirm list',
    comments: 'Comments',
    mergeAny: 'Merge into the station',
    osmOnly: 'In service, only on OSM',
    osmOnlyGone: 'Off OSM',
    manual: 'Added by a person',
    suggest: 'Suggestion',
    merge: 'Merge into the NAP station',
    empty: 'No missing stations with photos.',
    station: 'Station',
    photos: 'Photos',
    alias: 'Current alias',
    newCode: 'New code',
    save: 'Create alias',
    forbidden: 'This page is only for moderators and administrators.',
    back: 'Back to account',
    ok: 'Alias created.',
    merged: 'Station merged: the old link answers 301 and the photos, comments and ratings moved to the new station.',
    errors: { forbidden: 'You cannot create aliases.', bad: 'Invalid request.', missing: 'New station not found or not active.', stale: 'An alias already exists for this station.', chain: 'The new station already has an alias too: use its destination code.', self: 'The new code must be different.' } as Record<string, string>,
  },
};

function forbiddenPage(lang: Lang): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    noindex: true,
    body: `<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
  });
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });

export async function aliasesHtml(lang: Lang, request: Request, env: Env & AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(aliasPath(lang))}`);
  if (!canModerate(user.role)) return page(lang, forbiddenPage(lang), 403, headers);
  const rows = await missingStationsWithPhotos(env);
  const url = new URL(request.url);
  const ok = url.searchParams.get('ok');
  const error = url.searchParams.get('erro') ?? undefined;
  const t = T[lang];
  const parts: string[] = [`<h1>${t.title}</h1>`, `<p>${t.intro}</p>`];
  if (ok) parts.push(`<p class="notice" role="status">${ok === 'merged' ? t.merged : t.ok}</p>`);
  const err = error ? t.errors[error] : undefined;
  if (err) parts.push(`<p class="notice" role="alert">${esc(err)}</p>`);
  if (rows.length === 0) parts.push(`<p>${t.empty}</p>`);
  else {
    const items = rows.map((r) => {
      const alias = r.alias ? `<span>${esc(r.alias)}</span>` : '—';
      const gone = r.status !== 'active';
      const label = unconfirmed(r) ? (gone ? t.unconfirmedGone : t.unconfirmed) : r.lifecycle === 'operating' ? (gone ? t.osmOnlyGone : t.osmOnly) : (gone ? t.buildingGone : t.building);
      const mark = r.source === 'osm' || r.source === 'lead' ? ` <span class="chip">${label}</span>` : r.source === 'manual' ? ` <span class="chip">${t.manual}</span>` : '';
      const suggest = r.suggest ? ` · ${t.suggest}: <a href="${stationPath(lang, r.suggest)}">${esc(r.suggest)}</a>` : '';
      return `<article class="alias-item">
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, r.id)}">${esc(r.id)}</a>${r.name ? ` · ${esc(r.name)}` : ''}${r.operator ? ` · ${esc(r.operator)}` : ''}${mark}</p>
<p>${t.photos}: ${r.photo_count} · ${t.comments}: ${r.comment_count} · ${t.alias}: ${alias}${suggest}</p>
<form method="post" action="${ALIAS_ACTION}" class="alias-form">
<input type="hidden" name="old" value="${esc(r.id)}">
<input type="hidden" name="lang" value="${lang}">
<label>${t.newCode} <input name="new" required maxlength="64"${r.suggest ? ` value="${esc(r.suggest)}"` : ''}></label>
<button type="submit" class="button secondary">${r.source === 'nap' ? t.save : r.source === 'lead' ? t.mergeAny : t.merge}</button>
</form>
</article>`;
    });
    parts.push(items.join('\n'));
  }
  parts.push(`<p><a href="${accountPath(lang)}">${t.back}</a></p>`);
  return page(lang, layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    noindex: true,
    switchTo: { pt: aliasPath('pt'), en: aliasPath('en') },
    body: parts.join('\n'),
  }), 200, headers);
}

// Compatibility aliases for function names.
export const aliasHtml = aliasesHtml;
export const rekeyHtml = aliasesHtml;
export const missingStationsHtml = aliasesHtml;

export async function rekey(
  request: Request, env: Env & AuthEnv & Pick<PublishEnv, 'CF_ZONE_ID' | 'CF_CACHE_PURGE_TOKEN'>, now = new Date(), fetcher: Fetch = fetch,
): Promise<Response> {
  if (!sameOrigin(request)) return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  let form: FormData;
  try { form = await request.formData(); } catch { return new Response('bad request', { status: 400, headers: { 'cache-control': 'no-store' } }); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  // The manual-stations queue (src/manualqueue.ts) posts here too; it gets its
  // own page back, without importing this module's page path back and forth.
  const manualBack = form.get('back') === 'manual';
  const backPath = manualBack ? (lang === 'pt' ? '/admin/postos-manuais' : '/en/admin/manual-stations') : aliasPath(lang);
  const back = (q: string) => redirect(`${backPath}?${q}`, 303);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backPath)}`, 303);
  if (!canModerate(user.role)) return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  const oldId = form.get('old');
  const newId = form.get('new');
  if (typeof oldId !== 'string' || typeof newId !== 'string') return back('erro=bad');
  const old = oldId.trim();
  const nw = newId.trim();
  if (!old || !nw) return back('erro=bad');
  if (old === nw) return back('erro=self');

  // old must exist and be missing from the NAP, come from OSM or from the map
  // of leads, or have been added by hand.
  const oldRow = await db(env).prepare(`SELECT source, status, reviewed_at FROM stations WHERE id = ?`)
    .bind(old).first<{ source: string; status: string; reviewed_at: string | null }>();
  const building = oldRow?.source === 'osm' && (oldRow.status === 'active' || oldRow.status === 'missing_from_osm');
  // A kept manual station left its queue: a stale merge form there must not
  // undo that decision. From this page it merges like any other.
  const manual = oldRow?.source === 'manual' && oldRow.status === 'active';
  if (manual && manualBack && oldRow.reviewed_at) return back('erro=stale');
  const lead = oldRow?.source === 'lead' && (oldRow.status === 'active' || oldRow.status === 'missing_from_list');
  if (!oldRow || (oldRow.status !== 'missing_from_nap' && !building && !manual && !lead)) return back('erro=bad');

  const newRow = await db(env).prepare(`SELECT source, status, reviewed_at, lifecycle FROM stations WHERE id = ?`)
    .bind(nw).first<{ source: string; status: string; reviewed_at: string | null; lifecycle: string | null }>();
  // Nor into a place to confirm, whatever its source: there may be nothing there.
  if (!newRow || unconfirmed(newRow)) return back('erro=missing');
  const usable = (source: string, status: string, reviewed: string | null) => building
    // One from OSM merges into an active NAP station, or into another from OSM
    // (the same place mapped again).
    ? (source === 'nap' || source === 'osm') && status === 'active'
    // A manual station merges into whatever replaced it: an active NAP
    // station, or one from OSM (under construction, in service, or gone from
    // OSM too). Never another manual one.
    : manual
      ? (source === 'nap' && status === 'active')
        || (source === 'osm' && (status === 'active' || status === 'missing_from_osm'))
      // A NAP re-key (or a missing one), or a lead: never into an unreviewed
      // manual station, which can still be rejected and leave the redirect at a
      // 404. A lead may also be one from OSM that left it.
      : (status === 'active' || status === 'missing_from_nap' || (lead && status === 'missing_from_osm')) && !(source === 'manual' && !reviewed);
  if (!usable(newRow.source, newRow.status, newRow.reviewed_at)) return back('erro=missing');

  const existing = await getStationAlias(env, old);
  if (existing) return back('erro=stale');
  // Aliases stay one hop. The new station must not be an alias itself (B→A
  // after A→B is a 301 loop), and the ones that pointed at the old station
  // move on to the new one with it (A→B, then B→C, leaves A→C).
  if (await getStationAlias(env, nw)) return back('erro=chain');
  const repoint = env.DB.prepare(`UPDATE station_aliases SET new_id = ? WHERE new_id = ?`).bind(nw, old);
  // The checks above are reads outside the batch: two opposite re-keys (A→B
  // and B→A) sent together both pass them, and the second would move A's
  // photos back and leave A→A. The batch checks again: if either station has
  // gained an alias meanwhile, this row breaks new_id NOT NULL and the whole
  // batch rolls back (erro=stale below).
  const guard = env.DB.prepare(
    `INSERT INTO station_aliases (old_id, new_id, created_by, created_at)
       SELECT ?1, NULL, NULL, ?3 WHERE EXISTS (SELECT 1 FROM station_aliases WHERE old_id IN (?1, ?2))`,
  ).bind(old, nw, now.toISOString());
  const at = now.toISOString();
  // The checks above are reads outside the batch: another moderator may reject
  // the manual station between them and this. The batch checks its state again
  // (a NULL new_id breaks NOT NULL, and everything rolls back). The import may
  // also have made the new one a place to confirm.
  const stateGuard = env.DB.prepare(
    `INSERT INTO station_aliases (old_id, new_id, created_by, created_at)
       SELECT ?1, NULL, NULL, ?2
        WHERE NOT EXISTS (SELECT 1 FROM stations WHERE id = ?1 AND (
          status = 'missing_from_nap' OR (source = 'osm' AND status IN ('active', 'missing_from_osm'))
          OR (source = 'lead' AND status IN ('active', 'missing_from_list'))
          OR (source = 'manual' AND status = 'active' AND (reviewed_at IS NULL OR ?3 = 0))))
           OR EXISTS (SELECT 1 FROM stations WHERE id = ?4 AND lifecycle = 'unconfirmed')`,
  ).bind(old, at, manualBack ? 1 : 0, nw);

  // One transaction: the alias, the photos, the comments and (for OSM construction stations) status move together.
  try {
    await env.DB.batch([stateGuard, guard, ...MERGE_SQL.map((q) => env.DB.prepare(q).bind(...mergeBinds(q, [old, nw, user.id, at]))), repoint]);
  } catch {
    return back('erro=stale');
  }
  await purgeUrls(env as PublishEnv, [...placeUrls({ stations: [old, nw] }), ...commentUrls({ kind: 'station', id: old }, { kind: 'station', id: nw }), ...feedbackUrls(old, nw)], fetcher).catch(() => false);
  return back(building || manual || lead ? 'ok=merged' : 'ok=1');
}

// Compatibility aliases.
export const createAlias = rekey;
export const setAlias = rekey;
export const aliasAction = rekey;
