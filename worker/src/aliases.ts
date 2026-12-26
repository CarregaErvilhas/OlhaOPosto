/// <reference types="@cloudflare/workers-types" />
// Station aliases (re-keys): a station that left the NAP can be mapped to its
// replacement; the old id then answers 301 to the new station page
// (Docs/plan.md, *Mudanças de código (re-key)*). A station under construction
// that the import could not merge on its own is merged here by hand: the
// same statements as the import (src/merge.ts), photos included.

import { currentUser, sameOrigin, type AuthEnv } from './auth.ts';
import { esc, stationPath, type Lang } from './pages.ts';
interface Env { DB: D1Database; }
import { canModerate } from './moderation.ts';
import type { InboxRow } from './modnav.ts';
import { LOCATION_ID, locationIdOf, locationPath } from './locations.ts';
import { MERGE_SQL, mergeBinds, osmElements } from './merge.ts';
import { STATION_ID, distanceM, removedOnOsm, unconfirmed } from './types.ts';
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
  // OSM says it was taken away, and the station of the same operator that is
  // on that spot now, if any. Not a `suggest`: it is probably another machine.
  removed?: boolean;
  inPlace?: { id: string; m: number } | null;
}

export const SUGGEST_M = 60;
// Chargers side by side are 3 to 5 m apart; the nearest one wins.
const IN_PLACE_M = 10;
const WITH_PHOTOS = `EXISTS (SELECT 1 FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto' AND p.status IN ('pending', 'published', 'hidden'))`;

const COMMENTS = `SELECT COUNT(*) FROM comments c WHERE c.station_id = s.id AND c.status IN ('pending', 'published', 'reported')`;

type OsmRow = { id: string; source: string; osm_ref: string | null; osm_stalls: string | null; codes: string | null; near_osm: string | null; lat: number; lon: number; operator: string | null };
type Nap = { id: string; source: string; lifecycle: string | null; code: string | null; osm_ref: string | null; lat: number; lon: number; operator: string | null };

const NAP_COLUMNS = `n.id, n.source, n.lifecycle, n.code, n.osm_ref, n.lat, n.lon, n.operator`;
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

// The live station of the same operator on the spot of each removed one. One
// query for the whole list, and none when no station was removed.
async function inPlaceOf(env: Env, rows: OsmRow[]): Promise<Map<string, { id: string; m: number }>> {
  const out = new Map<string, { id: string; m: number }>();
  if (rows.length === 0) return out;
  const d = 0.0002;
  const { results } = await env.DB.prepare(BY_BOX).bind(JSON.stringify(rows.map((r) => [r.lat - d, r.lat + d, r.lon - d, r.lon + d])))
    .all<Nap & { box: number }>();
  for (const n of results) {
    const r = rows[n.box];
    const m = distanceM(r.lat, r.lon, n.lat, n.lon);
    if (n.id === r.id || unconfirmed(n) || !n.operator || n.operator !== r.operator || m > IN_PLACE_M) continue;
    const best = out.get(r.id);
    if (!best || m < best.m) out.set(r.id, { id: n.id, m });
  }
  return out;
}

// Stations gone from the NAP with photos, and stations under construction
// with photos that the import did not merge: gone from OSM, or with a NAP
// station that looks like them.
export async function missingStationsWithPhotos(env: Env): Promise<MissingStation[]> {
  const { results } = await db(env).prepare(
    `SELECT s.id, s.name, s.operator, s.source, s.status, s.lifecycle, s.osm_ref, s.osm_stalls, s.codes, s.near_osm, s.lat, s.lon, s.removed_on_osm,
            (${COMMENTS}) AS comment_count,
            (SELECT COUNT(*) FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto' AND p.status IN ('pending', 'published', 'hidden')) AS photo_count,
            a.new_id AS alias
       FROM stations s
       LEFT JOIN station_aliases a ON a.old_id = s.id
      WHERE (s.status = 'missing_from_nap' OR (s.source = 'osm' AND s.status IN ('active', 'missing_from_osm'))
             OR (s.source = 'manual' AND s.status = 'active' AND s.reviewed_at IS NOT NULL)
             OR (s.source = 'lead' AND s.status IN ('active', 'missing_from_list')))
        AND (${WITH_PHOTOS} OR (s.source <> 'nap' AND (s.near_osm IS NOT NULL OR (${COMMENTS}) > 0)))
      ORDER BY s.id`,
  ).all<Omit<MissingStation, 'suggest'> & OsmRow & { removed_on_osm: number | null }>();
  const [suggested, inPlace] = await Promise.all([
    // Not for a removed one: what is beside it now is probably another machine.
    suggestions(env, results.filter((r) => r.source !== 'nap' && !removedOnOsm(r))),
    inPlaceOf(env, results.filter(removedOnOsm)),
  ]);
  const out: MissingStation[] = [];
  for (const r of results) {
    const suggest = suggested.get(r.id)?.id ?? null;
    // Nothing in the NAP looks like it yet: nothing to do.
    if (r.source !== 'nap' && r.status === 'active' && !suggest) continue;
    // Nothing to keep and nothing like it.
    if (r.source !== 'nap' && !suggest && !r.photo_count && !r.comment_count) continue;
    out.push({ id: r.id, name: r.name, operator: r.operator, photo_count: r.photo_count, comment_count: r.comment_count, alias: r.alias, source: r.source, status: r.status, lifecycle: r.lifecycle, suggest, removed: removedOnOsm(r), inPlace: inPlace.get(r.id) ?? null });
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
    tag: 'Fora do NAP',
    meta: (n: number, s: string | null) => `${n === 1 ? 'Tem 1 foto' : `Tem ${n} fotos`}${s ? ` · pode ser ${s}` : ''}`,
    intro: 'Este posto não está no NAP e pode ser um que lá está. Escreve o código do posto certo: o link antigo passa a responder 301, e as fotos, os comentários e as avaliações passam para ele. Confirma pelas fotos antes.',
    removed: 'Removido, segundo o OSM',
    removedMeta: 'removido, segundo o OSM',
    removedIntro: 'O OpenStreetMap diz que este posto foi removido do local. Carrega em «Fica como está»: sai desta lista, e a página e as fotos ficam como histórico. Só escreve um código novo se as fotos mostrarem uma máquina que ainda lá está e que apenas mudou de código.',
    inPlace: (link: string, m: number) => `No mesmo sítio está agora ${link} (${m < 1 ? 'a menos de 1 m' : `a ${m} m`}), do mesmo operador. Pode ser outra máquina: compara com as fotos.`,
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
    station: 'Posto',
    photos: 'Fotos',
    alias: 'Alias atual',
    newCode: 'Código novo',
    save: 'Criar alias',
    place: (link: string) => `${link} é um local, não um posto. Escolhe o posto desse local que a foto mostra:`,
    placeEmpty: (link: string) => `${link} é um local, não um posto, e não tem nenhum posto que possa receber esta fusão. Escreve o código de um posto.`,
    placeInto: (id: string) => `Juntar a ${id}`,
    sockets: (n: number) => (n === 1 ? '1 tomada' : `${n} tomadas`),
    upTo: 'até',
    ok: 'Alias criado.',
    merged: 'Posto juntado: o link antigo responde 301 e as fotos, os comentários e as avaliações passaram para o posto novo.',
    errors: { forbidden: 'Não podes criar aliases.', bad: 'Pedido inválido.', missing: 'Posto novo não encontrado ou não está ativo.', stale: 'Já existe um alias para este posto.', chain: 'O posto novo também já tem um alias: usa o código de destino dele.', self: 'O código novo tem de ser diferente.' } as Record<string, string>,
  },
  en: {
    tag: 'Not in the NAP',
    meta: (n: number, s: string | null) => `${n === 1 ? 'Has 1 photo' : `Has ${n} photos`}${s ? ` · it may be ${s}` : ''}`,
    intro: 'This station is not in the NAP and may be one that is. Write the right station’s code: the old link answers 301, and the photos, comments and ratings move to it. Check the photos first.',
    removed: 'Removed, says OSM',
    removedMeta: 'removed, says OSM',
    removedIntro: 'OpenStreetMap says this station was taken away. Choose “Leave it as it is”: it leaves this list, and the page and photos stay as a record. Only write a new code if the photos show a machine that is still there and only changed its code.',
    inPlace: (link: string, m: number) => `On the same spot there is now ${link} (${m < 1 ? 'less than 1 m away' : `${m} m away`}), of the same operator. It may be another machine: compare it with the photos.`,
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
    station: 'Station',
    photos: 'Photos',
    alias: 'Current alias',
    newCode: 'New code',
    save: 'Create alias',
    place: (link: string) => `${link} is a location, not a station. Choose the station there that the photo shows:`,
    placeEmpty: (link: string) => `${link} is a location, not a station, and has no station that can take this merge. Write a station’s code.`,
    placeInto: (id: string) => `Merge into ${id}`,
    sockets: (n: number) => (n === 1 ? '1 socket' : `${n} sockets`),
    upTo: 'up to',
    ok: 'Alias created.',
    merged: 'Station merged: the old link answers 301 and the photos, comments and ratings moved to the new station.',
    errors: { forbidden: 'You cannot create aliases.', bad: 'Invalid request.', missing: 'New station not found or not active.', stale: 'An alias already exists for this station.', chain: 'The new station already has an alias too: use its destination code.', self: 'The new code must be different.' } as Record<string, string>,
  },
};

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });

// `no` is the form for «Não é o mesmo» (src/inbox.ts).
export function missingRows(lang: Lang, rows: MissingStation[], no: (r: MissingStation) => string): InboxRow[] {
  const t = T[lang];
  return rows.map((r) => {
    const alias = r.alias ? `<span>${esc(r.alias)}</span>` : '—';
    const gone = r.status !== 'active';
    const label = unconfirmed(r) ? (gone ? t.unconfirmedGone : t.unconfirmed) : r.lifecycle === 'operating' ? (gone ? t.osmOnlyGone : t.osmOnly) : (gone ? t.buildingGone : t.building);
    const mark = r.removed ? ` <span class="chip">${t.removed}</span>` : r.source === 'osm' || r.source === 'lead' ? ` <span class="chip">${label}</span>` : r.source === 'manual' ? ` <span class="chip">${t.manual}</span>` : '';
    const suggest = r.suggest ? ` · ${t.suggest}: <a href="${stationPath(lang, r.suggest)}">${esc(r.suggest)}</a>` : '';
    return {
      kind: 'postos', tag: t.tag, title: esc(r.name ?? r.id), meta: esc(t.meta(r.photo_count, r.suggest) + (r.removed ? ` · ${t.removedMeta}` : '')), at: null,
      body: `<article class="alias-item">
<p>${r.removed ? t.removedIntro : t.intro}</p>
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, r.id)}">${esc(r.id)}</a>${r.name ? ` · ${esc(r.name)}` : ''}${r.operator ? ` · ${esc(r.operator)}` : ''}${mark}</p>
<p>${t.photos}: ${r.photo_count} · ${t.comments}: ${r.comment_count} · ${t.alias}: ${alias}${suggest}</p>${r.removed && r.inPlace ? `\n<p>${t.inPlace(`<a href="${stationPath(lang, r.inPlace.id)}">${esc(r.inPlace.id)}</a>`, Math.round(r.inPlace.m))}</p>` : ''}
<form method="post" action="${ALIAS_ACTION}" class="alias-form">
<input type="hidden" name="old" value="${esc(r.id)}">
<input type="hidden" name="lang" value="${lang}">
<label>${t.newCode} <input name="new" required maxlength="64"${r.suggest ? ` value="${esc(r.suggest)}"` : ''}></label>
<button type="submit" class="button">${r.source === 'nap' ? t.save : r.source === 'lead' ? t.mergeAny : t.merge}</button>
</form>
${no(r)}
</article>`,
    };
  });
}

export function missingNotes(lang: Lang, q: URLSearchParams): string[] {
  const t = T[lang];
  const ok = q.get('ok');
  const err = q.get('erro') ?? '';
  return [
    ok ? `<p class="notice ok" role="status">${ok === 'merged' ? t.merged : t.ok}</p>` : '',
    Object.hasOwn(t.errors, err) ? `<p class="notice" role="alert">${esc(t.errors[err])}</p>` : '',
  ].filter(Boolean);
}

type OldRow = { source: string; status: string; reviewed_at: string | null };
type NewRow = OldRow & { lifecycle: string | null };

// What the old station is, or null when it cannot be merged from here: it must
// be missing from the NAP, come from OSM or from the map of leads, or have been
// added by hand.
function mergeKind(r: OldRow | null) {
  if (!r) return null;
  const building = r.source === 'osm' && (r.status === 'active' || r.status === 'missing_from_osm');
  const manual = r.source === 'manual' && r.status === 'active';
  const lead = r.source === 'lead' && (r.status === 'active' || r.status === 'missing_from_list');
  return r.status === 'missing_from_nap' || building || manual || lead ? { building, manual, lead } : null;
}

// Whether that station may merge into this one.
function canTake({ building, manual, lead }: NonNullable<ReturnType<typeof mergeKind>>, n: NewRow): boolean {
  // Nor into a place to confirm, whatever its source: there may be nothing there.
  if (unconfirmed(n)) return false;
  // One from OSM merges into an active NAP station, or into another from OSM
  // (the same place mapped again).
  if (building) return (n.source === 'nap' || n.source === 'osm') && n.status === 'active';
  // A manual station merges into whatever replaced it: an active NAP
  // station, or one from OSM (under construction, in service, or gone from
  // OSM too). Never another manual one.
  if (manual) {
    return (n.source === 'nap' && n.status === 'active')
      || (n.source === 'osm' && (n.status === 'active' || n.status === 'missing_from_osm'));
  }
  // A NAP re-key (or a missing one), or a lead: never into an unreviewed
  // manual station, which can still be rejected and leave the redirect at a
  // 404. A lead may also be one from OSM that left it.
  return (n.status === 'active' || n.status === 'missing_from_nap' || (lead && n.status === 'missing_from_osm')) && !(n.source === 'manual' && !n.reviewed_at);
}

export interface PlaceChoice {
  old: string;
  place: string;
  manual: boolean;   // from the manual-stations form: the answer goes back there
  stations: { id: string; name: string | null; operator: string | null; sockets: number; kw: number | null; ac: number; dc: number }[];
}

// Someone typed the code of a location (EST-…, HUB-…) where a station's goes:
// the stations there that the old one may merge into (?erro=local, from
// rekey). Null when the address does not ask for it or names no such pair.
export async function placeChoice(env: { DB: unknown }, q: URLSearchParams): Promise<PlaceChoice | null> {
  const old = q.get('juntar') ?? '';
  const place = q.get('local') ?? '';
  if (q.get('erro') !== 'local' || !STATION_ID.test(old) || !LOCATION_ID.test(place)) return null;
  const D = env.DB as D1Database;
  const [was, there] = await D.batch([
    D.prepare(
      `SELECT source, status, reviewed_at FROM stations
        WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?1)`,
    ).bind(old),
    D.prepare(
      `SELECT s.id, s.name, s.operator, s.source, s.status, s.reviewed_at, s.lifecycle,
              COUNT(e.point_id) AS sockets, MAX(e.max_kw) AS kw, COALESCE(MAX(e.dc = 0), 0) AS ac, COALESCE(MAX(e.dc), 0) AS dc
         FROM stations s LEFT JOIN evses e ON e.station_id = s.id AND e.status = 'active'
        WHERE (s.location_id = ?1 OR s.area_id = ?1)
          AND NOT EXISTS (SELECT 1 FROM station_aliases a WHERE a.old_id = s.id)
        GROUP BY s.id ORDER BY s.operator, s.id`,
    ).bind(place),
  ]);
  const kind = mergeKind((was.results as unknown as OldRow[])[0] ?? null);
  if (!kind) return null;
  const stations = (there.results as unknown as (PlaceChoice['stations'][number] & NewRow)[])
    .filter((n) => n.id !== old && canTake(kind, n));
  return { old, place, manual: q.get('de') === 'manual', stations };
}

export function placeNote(lang: Lang, c: PlaceChoice): string {
  const t = T[lang];
  const link = `<a href="${locationPath(lang, c.place)}">${esc(c.place)}</a>`;
  if (c.stations.length === 0) return `<p class="notice" role="alert">${t.placeEmpty(link)}</p>`;
  const kw = (v: number) => `${t.upTo} ${v.toLocaleString(lang === 'pt' ? 'pt-PT' : 'en-GB', { maximumFractionDigits: 1 })} kW`;
  const items = c.stations.map((s) => {
    const what = [s.name, s.operator, s.sockets ? t.sockets(s.sockets) : null, s.kw ? kw(s.kw) : null, [s.ac ? 'AC' : '', s.dc ? 'DC' : ''].filter(Boolean).join(' + ')]
      .filter((x): x is string => Boolean(x)).map(esc).join(' · ');
    return `<li><span><a href="${stationPath(lang, s.id)}">${esc(s.id)}</a>${what ? ` · ${what}` : ''}</span>
<form method="post" action="${ALIAS_ACTION}">
<input type="hidden" name="old" value="${esc(c.old)}"><input type="hidden" name="new" value="${esc(s.id)}">
<input type="hidden" name="lang" value="${lang}">${c.manual ? '<input type="hidden" name="back" value="manual">' : ''}
<button type="submit" class="button secondary">${t.placeInto(esc(s.id))}</button>
</form></li>`;
  });
  return `<div class="notice merge-choice" role="alert">
<p><strong>${esc(c.old)}:</strong> ${t.place(link)}</p>
<ul role="list">
${items.join('\n')}
</ul>
</div>`;
}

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

  const oldRow = await db(env).prepare(`SELECT source, status, reviewed_at FROM stations WHERE id = ?`)
    .bind(old).first<OldRow>();
  const kind = mergeKind(oldRow);
  // A kept manual station left its queue: a stale merge form there must not
  // undo that decision. From this page it merges like any other.
  if (kind?.manual && manualBack && oldRow?.reviewed_at) return back('erro=stale');
  if (!kind) return back('erro=bad');

  // A location's code: the page answers with the stations there (placeChoice),
  // unless the old one already has an alias and could not merge into any.
  const place = locationIdOf(nw);
  if (place) return back((await getStationAlias(env, old)) ? 'erro=stale' : `erro=local&${new URLSearchParams({ juntar: old, local: place })}`);

  const newRow = await db(env).prepare(`SELECT source, status, reviewed_at, lifecycle FROM stations WHERE id = ?`)
    .bind(nw).first<NewRow>();
  if (!newRow || !canTake(kind, newRow)) return back('erro=missing');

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
  return back(kind.building || kind.manual || kind.lead ? 'ok=merged' : 'ok=1');
}

// Compatibility aliases.
export const createAlias = rekey;
export const setAlias = rekey;
export const aliasAction = rekey;
