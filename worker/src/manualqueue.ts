// The manual-stations queue (Docs/arquitetura.md, *Postos adicionados
// manualmente*): the stations people added by hand (src/addstation.ts) that a
// moderator has not decided on yet. Keeping one leaves it as a manual station;
// rejecting it hides it and refuses its pending photos; merging it into the
// NAP/OSM station that appeared meanwhile goes through the same statements as
// the other merges (src/merge.ts, src/aliases.ts).
import { currentUser, page, sameOrigin, type AuthEnv, type SessionUser } from './auth.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { canModerate, queuePath, rejectPhoto } from './moderation.ts';
import type { PhotoEnv } from './photos.ts';
import { ALIAS_ACTION } from './aliases.ts';
import { placeMemoUrls, placeUrls } from './placecache.ts';
import { publishMain, purgeUrls, type PublishEnv } from './publish.ts';
import { EXPORT_GEN_IF_CHANGED_SQL } from './exports.ts';
import { MANUAL_CHANGED_SQL } from './sites.ts';
import { boundingBox, distanceM, osmStationId, STATION_ID } from './types.ts';

// The slices of D1 used here, so this file typechecks with both the Worker's
// D1Database and the tests' stand-in.
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface QueueDb {
  prepare(sql: string): Stmt;
  batch(statements: Stmt[]): Promise<{ results?: unknown[]; meta?: { changes?: number } }[]>;
}
type Env = { DB: unknown };

export const manualQueuePath = (lang: Lang) => (lang === 'pt' ? '/admin/postos-manuais' : '/en/admin/manual-stations');
export const MANUAL_KEEP_ACTION = '/admin/postos-manuais/manter';
export const MANUAL_REJECT_ACTION = '/admin/postos-manuais/rejeitar';
// Near enough for a pin placed on a map, farther than the OSM merge's 60 m.
export const MANUAL_SUGGEST_M = 100;
const QUEUE_LIMIT = 100;
const MAX_REJECT_PHOTOS = 10;

export interface ManualStation {
  id: string;
  name: string | null;
  codes: string | null;
  lat: number;
  lon: number;
  added_at: string | null;
  added_by_name: string | null;
  pending_count: number;
  published_count: number;
  suggest: string | null;
}

const T = {
  pt: {
    title: 'Postos adicionados manualmente',
    intro: 'Postos que alguém adicionou ao site porque não os encontrou no NAP nem no OpenStreetMap. Mantém o posto, recusa-o (as fotos por aprovar dele também são recusadas) ou junta-o ao posto do NAP ou do OSM que entretanto apareceu. Enquanto espera, o posto já funciona como qualquer outro.',
    empty: 'Não há postos adicionados manualmente à espera.',
    station: 'Posto',
    ref: 'Referência',
    noRef: 'sem referência',
    coords: 'Coordenadas',
    addedBy: 'Adicionado por',
    photos: 'Fotos',
    photosSummary: (pending: number, published: number) => {
      const parts: string[] = [];
      if (pending > 0) parts.push(pending === 1 ? '1 por aprovar' : `${pending} por aprovar`);
      if (published > 0) parts.push(published === 1 ? '1 publicada' : `${published} publicadas`);
      return parts.length ? parts.join(', ') : '0';
    },
    managePhotos: 'Gerir fotos',
    capped: (n: number) => `A mostrar os primeiros ${n} postos à espera.`,
    suggest: 'Sugestão',
    keep: 'Manter como manual',
    reject: 'Rejeitar',
    rejectOpen: 'Rejeitar o posto e as fotos por aprovar…',
    rejectNote: 'As fotos por aprovar são recusadas e os comentários ficam escondidos. Só se o posto não tiver fotos publicadas.',
    merge: 'Juntar a outro posto',
    mergeLabel: 'Código do posto de destino',
    mergeButton: 'Juntar',
    open: 'Ver o posto',
    forbidden: 'Esta página é só para moderadores e administradores.',
    back: 'Voltar à conta',
    ok: { kept: 'Posto mantido como manual.', rejected: 'Posto recusado.', merged: 'Posto juntado.' } as Record<string, string>,
    rejectedPhotos: (n: number) => `Posto recusado (${n === 1 ? '1 foto por aprovar recusada' : `${n} fotos por aprovar recusadas`}).`,
    keepMainFailed: 'O posto ficou mantido, mas não foi possível publicar a foto principal agora. Podes escolhê-la manualmente:',
    rejectFailed: (n: number) => `${n === 1 ? '1 foto não pôde ser recusada e continua' : `${n} fotos não puderam ser recusadas e continuam`} na fila.`,
    rejectLeft: (n: number) => `${n === 1 ? '1 foto por aprovar ficou' : `${n} fotos por aprovar ficaram`} na fila.`,
    toQueue: 'Ir à fila de moderação',
    errors: {
      forbidden: 'Não podes moderar postos manuais.',
      bad: 'Pedido inválido.',
      stale: 'Este posto já foi decidido por outra pessoa.',
      photos: 'Este posto tem fotos publicadas: remove-as antes de o rejeitar.',
      missing: 'Posto de destino não encontrado, ou não pode receber esta fusão.',
      self: 'O código novo tem de ser diferente.',
      chain: 'O posto de destino também já tem um alias: usa o código de destino dele.',
    } as Record<string, string>,
  },
  en: {
    title: 'Manually added stations',
    intro: 'Stations someone added to the site because they found them neither in the NAP nor in OpenStreetMap. Keep the station, reject it (its pending photos are rejected too) or merge it into the NAP or OSM station that appeared meanwhile. While it waits, the station already works like any other.',
    empty: 'No manually added stations waiting.',
    station: 'Station',
    ref: 'Reference',
    noRef: 'no reference',
    coords: 'Coordinates',
    addedBy: 'Added by',
    photos: 'Photos',
    photosSummary: (pending: number, published: number) => {
      const parts: string[] = [];
      if (pending > 0) parts.push(`${pending} pending`);
      if (published > 0) parts.push(`${published} published`);
      return parts.length ? parts.join(', ') : '0';
    },
    managePhotos: 'Manage photos',
    capped: (n: number) => `Showing the first ${n} waiting stations.`,
    suggest: 'Suggestion',
    keep: 'Keep as manual',
    reject: 'Reject',
    rejectOpen: 'Reject the station and its pending photos…',
    rejectNote: 'Its pending photos are rejected and its comments are hidden. Only if it has no published photos.',
    merge: 'Merge into another station',
    mergeLabel: 'Target station code',
    mergeButton: 'Merge',
    open: 'See the station',
    forbidden: 'This page is only for moderators and administrators.',
    back: 'Back to account',
    ok: { kept: 'Station kept as manual.', rejected: 'Station rejected.', merged: 'Station merged.' } as Record<string, string>,
    rejectedPhotos: (n: number) => `Station rejected (${n === 1 ? '1 pending photo rejected' : `${n} pending photos rejected`}).`,
    keepMainFailed: 'The station was kept, but its main photo could not be published right now. You can choose it manually:',
    rejectFailed: (n: number) => `${n === 1 ? '1 photo could not be rejected and stays' : `${n} photos could not be rejected and stay`} in the queue.`,
    rejectLeft: (n: number) => `${n === 1 ? '1 pending photo stayed' : `${n} pending photos stayed`} in the queue.`,
    toQueue: 'Go to the moderation queue',
    errors: {
      forbidden: 'You cannot moderate manual stations.',
      bad: 'Invalid request.',
      stale: 'This station was already decided by someone else.',
      photos: 'This station has published photos: remove them before rejecting it.',
      missing: 'Target station not found, or it cannot take this merge.',
      self: 'The new code must be different.',
      chain: 'The target station is an alias too: use its destination code.',
    } as Record<string, string>,
  },
};

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });

const db = (env: Env) => env.DB as QueueDb;

// The stations waiting, with their pending and published photos counted and who
// added them (the partial index stations_manual_pending).
async function waitingStations(env: Env): Promise<Omit<ManualStation, 'suggest'>[]> {
  const { results } = await db(env).prepare(
    `SELECT s.id, s.name, s.codes, s.lat, s.lon, s.added_at,
            COALESCE(u.pseudonym, u.osm_name) AS added_by_name,
            (SELECT COUNT(*) FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto'
               AND p.status = 'pending') AS pending_count,
            (SELECT COUNT(*) FROM photos p WHERE p.station_id = s.id AND p.origin = 'olhaoposto'
               AND p.status IN ('published', 'hidden')) AS published_count
       FROM stations s LEFT JOIN users u ON u.id = s.added_by
      WHERE s.source = 'manual' AND s.status = 'active' AND s.reviewed_at IS NULL
      ORDER BY s.added_at, s.id LIMIT ${QUEUE_LIMIT}`,
  ).all<Omit<ManualStation, 'suggest'>>();
  return results;
}

type Candidate = { id: string; source: string; lat: number; lon: number };
type BoxHit = Candidate & { box: number };
type CodeHit = Candidate & { code: string };

const refTokens = (codes: string | null) => [...new Set(
  (codes ?? '').split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean)
    .flatMap((c) => [c, c.toUpperCase(), osmStationId(c)].filter((v): v is string => Boolean(v))),
)];

// The NAP/OSM station each manual one probably became, if any: the same at any
// distance by MOBI.E code or station id, else the nearest within MANUAL_SUGGEST_M.
// Three batched queries for the whole list, never one per station.
async function suggestions(env: Env, rows: ManualStation[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (rows.length === 0) return out;
  const boxes = rows.map((r) => {
    const b = boundingBox({ lat: r.lat, lon: r.lon, radius: MANUAL_SUGGEST_M });
    return [b.minLat, b.maxLat, b.minLon, b.maxLon];
  });
  const tokens = [...new Set(rows.flatMap((r) => refTokens(r.codes)))];
  const [byBox, byCode, byId] = (await db(env).batch([
    db(env).prepare(
      `SELECT b.key AS box, n.id, n.source, n.lat, n.lon
         FROM json_each(?1) b CROSS JOIN stations n
        WHERE n.lat BETWEEN json_extract(b.value, '$[0]') AND json_extract(b.value, '$[1]')
          AND n.lon BETWEEN json_extract(b.value, '$[2]') AND json_extract(b.value, '$[3]')
          AND ((n.source = 'nap' AND n.status = 'active') OR (n.source = 'osm' AND n.status IN ('active', 'missing_from_osm') AND n.lifecycle IS NOT 'unconfirmed'))`,
    ).bind(JSON.stringify(boxes)),
    db(env).prepare(
      `SELECT n.code AS code, n.id, n.source, n.lat, n.lon
         FROM json_each(?1) c JOIN stations n ON n.code = c.value
        WHERE n.source = 'nap' AND n.status = 'active'`,
    ).bind(JSON.stringify(tokens)),
    db(env).prepare(
      `SELECT n.id AS code, n.id, n.source, n.lat, n.lon
         FROM json_each(?1) c JOIN stations n ON n.id = c.value
        WHERE (n.source = 'nap' AND n.status = 'active')
           OR (n.source = 'osm' AND n.status IN ('active', 'missing_from_osm') AND n.lifecycle IS NOT 'unconfirmed')`,
    ).bind(JSON.stringify(tokens)),
  ])).map((r) => r.results as unknown as (BoxHit & CodeHit)[]);
  const boxOf = Map.groupBy(byBox, (n) => n.box);
  const codeOf = Map.groupBy([...byCode, ...byId], (n) => n.code);
  rows.forEach((r, i) => {
    const distance = (n: Candidate) => distanceM(r.lat, r.lon, n.lat, n.lon);
    const mine = refTokens(r.codes);
    const found = [
      ...mine.flatMap((c) => codeOf.get(c) ?? []).map((n) => ({ n, code: true })),
      ...(boxOf.get(i) ?? []).filter((n) => distance(n) <= MANUAL_SUGGEST_M).map((n) => ({ n, code: false })),
    ];
    const best = found
      .sort((a, b) => Number(b.code) - Number(a.code) || distance(a.n) - distance(b.n))[0];
    if (best) out.set(r.id, best.n.id);
  });
  return out;
}

export async function manualQueueHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(manualQueuePath(lang))}`);
  const t = T[lang];
  if (!canModerate(user.role)) {
    return page(lang, layout({
      lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true,
      body: `<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
    }), 403, headers);
  }
  const rows = (await waitingStations(env)).map((r) => ({ ...r, suggest: null })) as ManualStation[];
  const suggested = await suggestions(env, rows);
  for (const r of rows) r.suggest = suggested.get(r.id) ?? null;
  const url = new URL(request.url);
  const ok = url.searchParams.get('ok');
  const error = url.searchParams.get('erro');
  const small = (v: string | null) => (/^\d{1,3}$/.test(v ?? '') ? Number(v) : 0);
  const fotos = small(url.searchParams.get('fotos'));
  const failed = small(url.searchParams.get('falhou'));
  const left = small(url.searchParams.get('faltam'));
  const mainFailed = url.searchParams.get('sem_link') === '1';
  const failedStation = url.searchParams.get('posto');
  const failedPhotosLink = failedStation && STATION_ID.test(failedStation)
    ? ` <a href="${lang === 'pt' ? '/admin/fotos' : '/en/admin/photos'}?posto=${encodeURIComponent(failedStation)}">${t.managePhotos} (${esc(failedStation)})</a>`
    : '';
  const toQueue = `<a href="${queuePath(lang)}">${t.toQueue}</a>`;
  const okText = ok === 'rejected' && fotos > 0 ? t.rejectedPhotos(fotos) : (ok ? t.ok[ok] : undefined);
  const notes = [
    okText ? `<p class="notice" role="status">${okText}</p>` : '',
    mainFailed ? `<p class="notice" role="alert">${t.keepMainFailed}${failedPhotosLink}</p>` : '',
    error && t.errors[error] ? `<p class="notice" role="alert">${esc(t.errors[error])}</p>` : '',
    failed > 0 ? `<p class="notice" role="alert">${t.rejectFailed(failed)} ${toQueue}</p>` : '',
    left > 0 ? `<p class="notice" role="alert">${t.rejectLeft(left)} ${toQueue}</p>` : '',
  ].join('');
  const items = rows.map((r) => {
    const suggest = r.suggest
      ? ` · ${t.suggest}: <a href="${stationPath(lang, r.suggest)}">${esc(r.suggest)}</a>`
      : '';
    const stationName = r.name ? (lang === 'en' ? ` · <span lang="pt-PT">${esc(r.name)}</span>` : ` · ${esc(r.name)}`) : '';
    const osmMap = `https://www.openstreetmap.org/?mlat=${r.lat}&amp;mlon=${r.lon}#map=19/${r.lat}/${r.lon}`;
    const photosAdmin = `${lang === 'pt' ? '/admin/fotos' : '/en/admin/photos'}?posto=${encodeURIComponent(r.id)}`;
    const rejectBlock = r.published_count > 0
      ? `<p class="hint">${t.errors.photos} <a href="${photosAdmin}">${t.managePhotos}</a></p>`
      : `<details>
<summary>${t.rejectOpen}</summary>
<p class="hint">${t.rejectNote}</p>
<form method="post" action="${MANUAL_REJECT_ACTION}">
<input type="hidden" name="lang" value="${lang}"><input type="hidden" name="id" value="${esc(r.id)}">
<button type="submit" class="button secondary">${t.reject}</button>
</form>
</details>`;
    return `<article class="alias-item">
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, r.id)}">${esc(r.id)}</a>${stationName}</p>
<p class="meta">${t.ref}: ${r.codes ? esc(r.codes) : t.noRef} · ${t.coords}: <a href="${osmMap}" target="_blank" rel="noopener">${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</a> · ${t.photos}: ${t.photosSummary(r.pending_count, r.published_count)}${r.added_at ? ` · ${t.addedBy}: ${r.added_by_name ? `<span lang="">${esc(r.added_by_name)}</span>` : '—'} (${esc(r.added_at.slice(0, 10))})` : ''}${suggest}</p>
<p><a href="${stationPath(lang, r.id)}">${t.open}</a>${r.published_count > 0 ? ` · <a href="${photosAdmin}">${t.managePhotos}</a>` : ''}</p>
<div class="zone-tools">
<form method="post" action="${MANUAL_KEEP_ACTION}">
<input type="hidden" name="lang" value="${lang}"><input type="hidden" name="id" value="${esc(r.id)}">
<button type="submit" class="button secondary">${t.keep}</button>
</form>
${rejectBlock}
</div>
<form method="post" action="${ALIAS_ACTION}" class="alias-form">
<input type="hidden" name="old" value="${esc(r.id)}">
<input type="hidden" name="lang" value="${lang}">
<input type="hidden" name="back" value="manual">
<label>${t.mergeLabel} <input name="new" required maxlength="64"${r.suggest ? ` value="${esc(r.suggest)}"` : ''}></label>
<button type="submit" class="button secondary">${t.mergeButton}</button>
</form>
</article>`;
  }).join('\n');
  const capped = rows.length >= QUEUE_LIMIT ? `<p class="hint">${t.capped(QUEUE_LIMIT)}</p>\n` : '';
  return page(lang, layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    noindex: true,
    switchTo: { pt: manualQueuePath('pt'), en: manualQueuePath('en') },
    body: `<h1>${t.title}</h1>\n<p>${t.intro}</p>\n${notes}\n${capped}${rows.length ? items : `<p>${t.empty}</p>`}\n<p><a href="${accountPath(lang)}">${t.back}</a></p>`,
  }), 200, headers);
}

// The station row a moderator may decide on: still manual and undecided.
const WAITING = `source = 'manual' AND status = 'active' AND reviewed_at IS NULL`;

async function moderatorAndStation(
  request: Request, env: Env & AuthEnv & PhotoEnv,
): Promise<{ user: SessionUser; lang: Lang; id: string } | { response: Response }> {
  if (!sameOrigin(request)) return { response: new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } }) };
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { response: new Response('bad request', { status: 400, headers: { 'cache-control': 'no-store' } }) };
  }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${manualQueuePath(lang)}?${q}`, 303);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return { response: redirect(`/auth/osm/login?next=${encodeURIComponent(manualQueuePath(lang))}`, 303) };
  if (!canModerate(user.role)) return { response: new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } }) };
  const id = form.get('id');
  if (typeof id !== 'string' || !id) return { response: back('erro=bad') };
  return { user, lang, id };
}

// POST /admin/postos-manuais/manter: it stays a manual station, out of the queue.
// If it already has an approved general photo, publish the oldest one as its
// main photo right away (otherwise purge the cached station JSON).
export async function keepManualStation(
  request: Request, env: Env & AuthEnv & PhotoEnv, now = new Date(), fetcher: typeof fetch = fetch,
): Promise<Response> {
  const got = await moderatorAndStation(request, env);
  if ('response' in got) return got.response;
  const at = now.toISOString();
  const [r] = await db(env).batch([
    db(env).prepare(
      `UPDATE stations SET reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND ${WAITING}`,
    ).bind(got.user.id, at, at, got.id),
    // A kept manual station enters /sitemap.xml (src/data.ts, listStations).
    // Bump export_gen too so an overlapping sitemap build fails its generation
    // guard and cannot clear sitemap_dirty before the kept station is included.
    db(env).prepare(
      `INSERT INTO import_state (key, value)
        SELECT 'sitemap_dirty', '1' WHERE changes() > 0
            ON CONFLICT (key) DO UPDATE SET value = '1'`,
    ),
    db(env).prepare(EXPORT_GEN_IF_CHANGED_SQL),
  ]);
  if (!r?.meta?.changes) return redirect(`${manualQueuePath(got.lang)}?erro=stale`, 303);
  const first = await db(env).prepare(
    `SELECT id FROM photos
      WHERE station_id = ? AND origin = 'olhaoposto' AND status = 'published'
        AND kind = 'photo' AND evse_compact IS NULL AND location_id IS NULL AND panoramax_id IS NOT NULL
      ORDER BY approved_at, id LIMIT 1`,
  ).bind(got.id).first<{ id: string }>();
  let mainFailed = false;
  if (first) {
    try {
      const targets = await publishMain(env as PublishEnv, first.id, got.user.id, fetcher, now);
      if (!targets.includes(got.id)) {
        const live = await db(env).prepare(
          `SELECT 1 AS ok FROM selections WHERE target = ? AND published_at IS NOT NULL AND lost_at IS NULL`,
        ).bind(got.id).first<{ ok: number }>();
        if (!live) mainFailed = true;
      }
    } catch {
      mainFailed = true;
    }
  } else {
    await purgeUrls(env as PublishEnv, placeMemoUrls({ stations: [got.id] }), fetcher).catch(() => false);
  }
  const q = new URLSearchParams({ ok: 'kept' });
  if (mainFailed) {
    q.set('sem_link', '1');
    q.set('posto', got.id);
  }
  return redirect(`${manualQueuePath(got.lang)}?${q}`, 303);
}

// POST /admin/postos-manuais/rejeitar: the station turns rejected (no public
// page) and its pending photos are refused with the queue's own refusal path.
// A photo that cannot be refused stays pending, and the page says how many.
export async function rejectManualStation(
  request: Request, env: Env & AuthEnv & PhotoEnv, fetcher: typeof fetch = fetch, now = new Date(),
): Promise<Response> {
  const got = await moderatorAndStation(request, env);
  if ('response' in got) return got.response;
  // A published (or hidden) photo would be left on a station with no page:
  // remove it first, from its moderation page.
  const shown = await db(env).prepare(
    `SELECT COUNT(*) AS n FROM photos WHERE station_id = ? AND status IN ('published', 'hidden')`,
  ).bind(got.id).first<{ n: number }>();
  if ((shown?.n ?? 0) > 0) return redirect(`${manualQueuePath(got.lang)}?erro=photos`, 303);
  const at = now.toISOString();
  // First the station (compare-and-set, like every moderation decision): two
  // moderators cannot both act on it, and nothing is refused after a stale one.
  const [r] = await db(env).batch([
    db(env).prepare(
      // The count above is a read outside this statement: an approval that
      // finishes between them must not leave a published photo on a station
      // without a page, so the check is repeated here.
      `UPDATE stations SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ? AND ${WAITING}
          AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.station_id = stations.id AND p.status IN ('published', 'hidden'))`,
    ).bind(got.user.id, at, at, got.id),
    // The map loses its point: the hourly cron rebuilds it (src/sites.ts).
    db(env).prepare(MANUAL_CHANGED_SQL),
    // Its comments have no page left either: out of the moderation list, and
    // the author sees them as hidden (src/comments.ts).
    db(env).prepare(
      `UPDATE comments SET status = 'hidden', decided_by = ?2, decided_at = ?3
        WHERE station_id = ?1 AND status IN ('pending', 'published', 'reported')
          AND EXISTS (SELECT 1 FROM stations WHERE id = ?1 AND status = 'rejected')`,
    ).bind(got.id, got.user.id, at),
  ]);
  if (!r?.meta?.changes) {
    const still = await db(env).prepare(
      `SELECT COUNT(*) AS n FROM photos WHERE station_id = ? AND status IN ('published', 'hidden')`,
    ).bind(got.id).first<{ n: number }>();
    return redirect(`${manualQueuePath(got.lang)}?erro=${(still?.n ?? 0) > 0 ? 'photos' : 'stale'}`, 303);
  }
  await purgeUrls(env as PublishEnv, placeUrls({ stations: [got.id] }), fetcher).catch(() => false);
  // Then its pending photos, best effort: one that cannot be refused stays in
  // the queue, and the page says how many.
  const note = got.lang === 'en' ? 'The manually added station was rejected.' : 'O posto adicionado manualmente foi recusado.';
  const total = (await db(env).prepare(
    `SELECT COUNT(*) AS n FROM photos WHERE station_id = ? AND status = 'pending'`,
  ).bind(got.id).first<{ n: number }>())?.n ?? 0;
  const { results: pending } = await db(env).prepare(
    `SELECT id FROM photos WHERE station_id = ? AND status = 'pending' ORDER BY created_at LIMIT ${MAX_REJECT_PHOTOS}`,
  ).bind(got.id).all<{ id: string }>();
  let refused = 0;
  for (const p of pending) {
    const done = await rejectPhoto(env, fetcher, p.id, got.user.id, now, 'other', note)
      .catch(() => 'stale' as const);
    if (done === true) refused++;
  }
  const failed = pending.length - refused;
  // What is still pending: the ones that failed here and the ones past the cap.
  const left = total - refused - failed;
  const q = new URLSearchParams({ ok: 'rejected', fotos: String(refused) });
  if (failed > 0) q.set('falhou', String(failed));
  if (left > 0) q.set('faltam', String(left));
  return redirect(`${manualQueuePath(got.lang)}?${q}`, 303);
}
