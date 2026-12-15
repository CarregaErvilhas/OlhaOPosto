// Targets that lost their main photo (Docs/arquitetura.md, *Links estáticos*).
//
// When a main photo is hidden or removed, its three keys leave `pictures` at
// once and the static link answers 404 (src/takedown.ts). The next main photo
// is never picked on its own: the next approved photo may be blurred badly,
// of the wrong socket or simply worse. The selection row stays, with lost_at
// set, and this file lists those targets with the other published photos of
// the same target, for a moderator or admin to promote one by hand. Nothing
// chosen, the link stays 404 until someone chooses (or a new photo of that
// target is approved, which fills it like any target without a main photo).
//
// Promoting goes through chooseMain (src/publish.ts), the same path as
// PUT /api/v1/selections/{target}: a station takes only photos of the station
// in general, a socket only photos of that socket.
//
// The list shows on its own page and at the foot of the moderation queue and
// of the removal panel, the two places where a main photo leaves.
//
// The same page lists the targets that never got a main photo although they
// have a published photo (missingTargets): a direct publish whose copy to the
// static link failed (before the galleries, the copy needed Panoramax's hd.jpg,
// not there yet right after the upload), or a claim abandoned halfway
// (src/publish.ts, CLAIM_TTL_MS). Those are filled
// in bulk, the first approved photo of each target, as an approval would have.

import { LOCATION_ID, locationPath } from './locations.ts';
import { currentUser, page, sameOrigin } from './auth.ts';
import { BRAND, accountPath, esc, layout, socketPath, stationPath, type Lang } from './pages.ts';
import type { PhotoEnv } from './photos.ts';
import { CLAIM_TTL_MS, chooseMain, publishMain, type PublishEnv } from './publish.ts';
import { canModerate, queuePath, STAGING_PREFIX } from './moderation.ts';
import { PUBLIC_SQL, STATION_ID } from './types.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
const db = (env: PhotoEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

export const lostPath = (lang: Lang) => (lang === 'pt' ? '/admin/sem-principal' : '/en/admin/no-main');
export const PROMOTE_ACTION = '/admin/principal';
export const FILL_ACTION = '/admin/principal/preencher';
// Where the promote form may send the moderator back to (never a free URL).
const BACK: Record<string, (lang: Lang) => string> = {
  // Arrows, not the functions themselves: moderation.ts imports this file,
  // so its exports are not there yet while this one is evaluated.
  lost: (lang) => lostPath(lang),
  queue: (lang) => queuePath(lang),
  takedowns: (lang) => (lang === 'pt' ? '/admin/remocoes' : '/en/admin/takedowns'),
};
const LOST_LIMIT = 50;
// Missing targets: only photos approved in the last days (the photos_approved_at
// index), and a few per bulk request, for the subrequest limit of a Worker.
const MISSING_DAYS = 90;
const FILL_BATCH = 10;
// Attempts per bulk request: a target that keeps failing (Panoramax never
// serves its hd.jpg) must not hold back the ones after it. A failure costs
// fewer subrequests than a fill, so 15 attempts stay within a request.
const FILL_ATTEMPTS = 15;
const PHOTOS_PER_TARGET = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const T = {
  pt: {
    title: 'Sem foto principal',
    intro: 'Postos e tomadas cuja foto principal foi ocultada ou removida. O link estático dá 404 até alguém escolher outra: a seguinte nunca passa a principal sozinha. Escolhe uma das outras fotos publicadas do mesmo alvo e carrega no botão; sem escolha, fica sem foto principal.',
    empty: 'Não há postos nem tomadas sem foto principal.',
    station: 'Posto',
    location: 'Local',
    socket: 'Tomada',
    since: 'Sem principal desde',
    sentBy: 'Enviada por',
    none: 'Não há outras fotos publicadas deste alvo. Fica sem foto principal até chegar e ser aprovada uma nova.',
    pick: 'Escolhe a nova foto principal',
    promote: 'Tornar principal',
    more: (n: number) => `Mostrados os ${n} mais antigos.`,
    done: 'Foto principal escolhida. O link estático já mostra a nova foto.',
    missingTitle: 'Nunca tiveram foto principal',
    missingIntro: 'Alvos com fotos publicadas nos últimos 90 dias mas sem foto principal: a cópia para o link estático falhou na publicação direta. O botão faz o que a aprovação teria feito: a primeira foto aprovada de cada alvo passa a principal.',
    waiting: 'À espera desde',
    socketsOnly: 'Só há fotos de tomadas deste posto. «Preencher» usa a primeira aprovada, como a aprovação teria feito.',
    fill: (n: number) => `Preencher os ${n} mais antigos`,
    filled: (n: number) => `${n} alvos preenchidos.`,
    errors: {
      bad: 'Pedido inválido: escolhe uma foto.',
      stale: 'Este alvo já tem foto principal.',
      fill: 'Nenhum alvo foi preenchido: a cópia falhou. Tenta outra vez mais tarde.',
      photo: 'Essa foto já não está publicada ou não é deste alvo.',
      publish: 'A cópia para o link estático falhou. Nada mudou; tenta outra vez.',
    } as Record<string, string>,
    forbidden: 'Esta página é só para moderadores e administradores.',
    back: 'Voltar à conta',
  },
  en: {
    title: 'Without a main photo',
    intro: 'Stations and sockets whose main photo was hidden or removed. The static link answers 404 until someone chooses another: the next one never becomes main on its own. Pick one of the other published photos of the same target and press the button; with no choice, it stays without a main photo.',
    empty: 'No station or socket is without a main photo.',
    station: 'Station',
    location: 'Location',
    socket: 'Socket',
    since: 'Without a main photo since',
    sentBy: 'Sent by',
    none: 'There is no other published photo of this target. It stays without a main photo until a new one arrives and is approved.',
    pick: 'Pick the new main photo',
    promote: 'Make main',
    more: (n: number) => `Showing the ${n} oldest.`,
    done: 'Main photo chosen. The static link shows the new photo already.',
    missingTitle: 'Never had a main photo',
    missingIntro: 'Targets with photos published in the last 90 days but no main photo: the copy to the static link failed on a direct publish. The button does what the approval would have done: the first approved photo of each target becomes main.',
    waiting: 'Waiting since',
    socketsOnly: 'There are only socket photos of this station. «Fill» uses the first approved, as the approval would have.',
    fill: (n: number) => `Fill the ${n} oldest`,
    filled: (n: number) => `${n} targets filled.`,
    errors: {
      bad: 'Invalid request: pick a photo.',
      stale: 'This target has a main photo already.',
      fill: 'No target was filled: the copy failed. Try again later.',
      photo: 'That photo is no longer published or is not of this target.',
      publish: 'Copying it to the static link failed. Nothing changed; try again.',
    } as Record<string, string>,
    forbidden: 'This page is only for moderators and admins.',
    back: 'Back to account',
  },
};

export interface Candidate {
  id: string;
  credit: string | null;
  approved_at: string | null;
  // false: the bulk fill may use it, «Tornar principal» may not (a socket
  // photo under its station, missingTargets).
  manual?: boolean;
}
export interface LostTarget {
  target: string;
  station_id: string;
  station_name: string | null;
  lost_at: string;
  photos: Candidate[];
}

// The targets that lost their main photo, oldest loss first, each with the
// other published photos it could take (newest approval first).
export async function lostTargets(env: PhotoEnv): Promise<LostTarget[]> {
  const { results: rows } = await db(env).prepare(
    // A dissolved location takes no new main photo (src/publish.ts): it
    // stays without one, and is not listed. Nor does a station that merged:
    // its photos are the new station's now.
    // A target under the retirement cleanup lease (src/credit.ts) has its
    // copies being deleted: choosing now would write under them. It comes
    // back to the list once the lease is released.
    `SELECT sel.target, sel.station_id, s.name AS station_name, sel.lost_at
       FROM selections sel LEFT JOIN stations s ON s.id = sel.station_id
       LEFT JOIN locations l ON l.id = sel.target
      WHERE sel.lost_at IS NOT NULL AND sel.credit_pending = 0
        AND (l.status IS NULL OR l.status <> 'dissolved')
        AND (s.status IS NULL OR s.status <> 'merged')
      ORDER BY sel.lost_at, sel.target
      LIMIT ${LOST_LIMIT}`,
  ).all<Omit<LostTarget, 'photos'>>();
  if (!rows.length) return [];
  // The same rule as chooseMain: the station target takes photos of the
  // station in general, a socket target only photos of that socket, a
  // location only overviews of that location (from any of its stations).
  // Scoped to the <=LOST_LIMIT targets from the first query so historical
  // lost targets beyond the page are never joined.
  const wanted = JSON.stringify(rows.map((r) => r.target));
  const { results: photos } = await db(env).prepare(
    `SELECT sel.target, p.id, p.credit, p.approved_at, p.created_at
       FROM json_each(?1) w
       CROSS JOIN selections sel ON sel.target = w.value AND sel.lost_at IS NOT NULL
       JOIN photos p ON p.station_id = sel.station_id AND p.status = 'published' AND p.origin = 'olhaoposto'
        AND p.kind = 'photo' AND p.id <> sel.photo_id AND p.location_id IS NULL
        AND ((sel.target = sel.station_id AND p.evse_compact IS NULL) OR p.evse_compact = sel.target)
     UNION ALL
     SELECT sel.target, p.id, p.credit, p.approved_at, p.created_at
       FROM json_each(?1) w
       CROSS JOIN selections sel ON sel.target = w.value AND sel.lost_at IS NOT NULL
       JOIN photos p ON p.location_id = sel.target AND p.status = 'published' AND p.origin = 'olhaoposto'
        AND p.part = 'overview' AND p.id <> sel.photo_id
      ORDER BY 4 DESC, 5 DESC`,
  ).bind(wanted).all<Candidate & { target: string }>();
  return rows.map((r) => ({
    ...r,
    photos: photos.filter((p) => p.target === r.target).slice(0, PHOTOS_PER_TARGET)
      .map(({ id, credit, approved_at }) => ({ id, credit, approved_at })),
  }));
}

// Targets that never had a main photo although a photo of theirs is
// published: no selections row, or only a claim abandoned before its copies
// (src/publish.ts, CLAIM_TTL_MS). A lost row is listed above instead. Each
// photo lists under the target mainTargets gives it first, the one
// «Tornar principal» accepts it for; a socket photo also lists under its
// station, as the approval would have filled both, but only for the bulk fill
// (`manual: false`): by hand a station takes only a photo of the station in
// general. Oldest approval first; `lost_at` holds it, «waiting since». Each
// target's photos come newest first, like the lost ones; the bulk fill takes
// the oldest.
export async function missingTargets(env: PhotoEnv, now = new Date()): Promise<(LostTarget & { first: string })[]> {
  const since = new Date(now.getTime() - MISSING_DAYS * 86_400_000).toISOString();
  const abandoned = new Date(now.getTime() - CLAIM_TTL_MS).toISOString();
  const { results } = await db(env).prepare(
    `WITH r AS MATERIALIZED (
       SELECT p.id, p.station_id, s.name AS station_name, p.credit, p.approved_at, p.location_id, p.evse_compact
         FROM photos p INDEXED BY photos_approved_at
         JOIN stations s ON s.id = p.station_id
          AND s.status IN ${PUBLIC_SQL}
         LEFT JOIN locations l ON l.id = p.location_id
        WHERE p.approved_at > ? AND +p.status = 'published' AND p.origin = 'olhaoposto' AND p.kind = 'photo'
          AND (COALESCE(p.location_id, '') = '' OR (p.part = 'overview' AND l.status = 'active'))
     ), t AS (
       SELECT COALESCE(NULLIF(location_id, ''), NULLIF(evse_compact, ''), station_id) AS target, 1 AS manual,
              id, station_id, station_name, credit, approved_at FROM r
       UNION ALL
       SELECT station_id, 0, id, station_id, station_name, credit, approved_at FROM r
        WHERE COALESCE(location_id, '') = '' AND COALESCE(evse_compact, '') <> ''
     )
     SELECT * FROM t
      WHERE NOT EXISTS (SELECT 1 FROM selections x WHERE x.target = t.target
        AND (x.published_at IS NOT NULL OR x.lost_at IS NOT NULL OR x.chosen_at >= ?))
      ORDER BY approved_at, id`,
  ).bind(since, abandoned).all<Omit<Candidate, 'manual'> & { target: string; station_id: string; station_name: string | null; manual: number }>();
  // Abandoned claims are listed however old their photo is (the
  // selections_unpublished index): past the window above they would
  // otherwise drop out with no main photo and no way back from here.
  const { results: claims } = await db(env).prepare(
    `SELECT x.target, x.station_id, s.name AS station_name, p.id, p.credit, p.approved_at,
            COALESCE(NULLIF(p.location_id, ''), NULLIF(p.evse_compact, ''), p.station_id) = x.target AS manual
       FROM selections x JOIN photos p ON p.id = x.photo_id AND p.status = 'published'
        AND p.origin = 'olhaoposto' AND p.kind = 'photo'
       JOIN stations s ON s.id = p.station_id
        AND s.status IN ${PUBLIC_SQL}
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE x.published_at IS NULL AND x.lost_at IS NULL AND x.chosen_at < ?
        AND (COALESCE(p.location_id, '') = '' OR (p.part = 'overview' AND l.status = 'active'))`,
  ).bind(abandoned).all<typeof results[number]>();
  const by = new Map<string, LostTarget & { first: string }>();
  // Both lists in one order, oldest approval first: a target's `first` and
  // «waiting since» come from its oldest photo, whichever list it is in.
  const all = [...results, ...claims].sort((a, b) =>
    (a.approved_at ?? '').localeCompare(b.approved_at ?? '') || a.id.localeCompare(b.id));
  for (const r of all) {
    const t = by.get(r.target);
    const photo = { id: r.id, credit: r.credit, approved_at: r.approved_at, manual: r.manual === 1 };
    if (t) { if (!t.photos.some((p) => p.id === r.id)) t.photos.unshift(photo); }
    else by.set(r.target, { target: r.target, station_id: r.station_id, station_name: r.station_name, lost_at: r.approved_at ?? '', first: r.id, photos: [photo] });
  }
  return [...by.values()].sort((a, b) => a.lost_at.localeCompare(b.lost_at) || a.target.localeCompare(b.target))
    .map((t) => ({ ...t, photos: t.photos.slice(0, PHOTOS_PER_TARGET) }));
}

function lostItem(lang: Lang, l: LostTarget, back: string, sinceLabel?: string): string {
  const t = T[lang];
  const socket = l.target !== l.station_id;
  const what = LOCATION_ID.test(l.target)
    ? `<p><strong>${t.location}:</strong> <a href="${locationPath(lang, l.target)}" target="_blank" rel="noopener">${esc(l.target)}</a></p>`
    : socket
    ? `<p><strong>${t.socket}:</strong> <a href="${socketPath(lang, l.target)}" target="_blank" rel="noopener">${esc(l.target)}</a> · <strong>${t.station}:</strong> <a href="${stationPath(lang, l.station_id)}" target="_blank" rel="noopener">${esc(l.station_name ?? l.station_id)}</a></p>`
    : `<p><strong>${t.station}:</strong> <a href="${stationPath(lang, l.station_id)}" target="_blank" rel="noopener">${esc(l.station_name ?? l.station_id)}</a> <span class="muted">${esc(l.station_id)}</span></p>`;
  const since = `<p><strong>${sinceLabel ?? t.since}:</strong> ${esc(l.lost_at.slice(0, 16).replace('T', ' '))} UTC</p>`;
  if (!l.photos.length) return `<article class="lost-item">\n${what}\n${since}\n<p class="muted">${t.none}</p>\n</article>`;
  const manual = l.photos.filter((p) => p.manual !== false);
  if (!manual.length) return `<article class="lost-item">\n${what}\n${since}\n<p class="muted">${t.socketsOnly}</p>\n</article>`;
  const choices = manual.map((p) => {
    const img = `${STAGING_PREFIX}${encodeURIComponent(p.id)}/`;
    return `<label class="lost-choice"><input type="radio" name="photo" value="${esc(p.id)}" required>` +
      `<img src="${img}thumb.jpg" alt="" loading="lazy">` +
      `<span>${t.sentBy} <span lang="">${esc(p.credit ?? '—')}</span>` +
      (p.approved_at ? ` · ${esc(p.approved_at.slice(0, 10))}` : '') +
      ` · <a href="${img}main.jpg" target="_blank" rel="noopener">1024 px</a></span></label>`;
  }).join('\n');
  return `<article class="lost-item">
${what}
${since}
<form method="post" action="${PROMOTE_ACTION}">
<input type="hidden" name="target" value="${esc(l.target)}">
<input type="hidden" name="lang" value="${lang}">
<input type="hidden" name="back" value="${esc(back)}">
<fieldset><legend>${t.pick}</legend>
<div class="lost-gallery">
${choices}
</div>
</fieldset>
<button type="submit" class="button">${t.promote}</button>
</form>
</article>`;
}

// The list with its message, for this page and the foot of the other two.
// `back` names the page the form returns to (a key of BACK).
export function lostSection(
  lang: Lang, items: LostTarget[], p: { back: string; heading?: boolean; ok?: string; error?: string },
): string {
  const t = T[lang];
  const ok = p.ok === 'ok' ? `<p class="notice" role="status">${t.done}</p>` : '';
  const err = p.error && t.errors[p.error] ? `<p class="notice" role="alert">${esc(t.errors[p.error])}</p>` : '';
  // On the other panels an empty list with nothing to say takes no room.
  if (p.heading && !items.length && !ok && !err) return '';
  const parts: string[] = [];
  if (p.heading) parts.push(`<h2 id="sem-principal">${t.title}</h2>`, `<p>${t.intro}</p>`);
  if (ok) parts.push(ok);
  if (err) parts.push(err);
  if (!items.length) parts.push(`<p>${t.empty}</p>`);
  else {
    parts.push(items.map((i) => lostItem(lang, i, p.back)).join('\n'));
    if (items.length >= LOST_LIMIT) parts.push(`<p class="muted">${t.more(LOST_LIMIT)}</p>`);
  }
  return parts.join('\n');
}

// The targets that never had a main photo, with the bulk fill; nothing when
// there are none.
export function missingSection(lang: Lang, items: LostTarget[], skip = 0): string {
  if (!items.length) return '';
  const t = T[lang];
  const n = Math.min(items.length, FILL_BATCH);
  const from = skip > 0 && skip < items.length ? `<input type="hidden" name="skip" value="${skip}">` : '';
  return [
    `<h2 id="nunca">${t.missingTitle} (${items.length})</h2>`,
    `<p>${t.missingIntro}</p>`,
    `<form method="post" action="${FILL_ACTION}"><input type="hidden" name="lang" value="${lang}">${from}<button type="submit" class="button">${t.fill(n)}</button></form>`,
    items.slice(0, LOST_LIMIT).map((i) => lostItem(lang, i, 'lost', t.waiting)).join('\n'),
    items.length > LOST_LIMIT ? `<p class="muted">${t.more(LOST_LIMIT)}</p>` : '',
  ].filter(Boolean).join('\n');
}

// The section for the queue and the removal panel, from the request's query.
export async function lostSectionFor(lang: Lang, env: PhotoEnv, request: Request, back: string): Promise<string> {
  const items = await lostTargets(env).catch(() => []);
  const q = new URL(request.url).searchParams.get('principal') ?? undefined;
  return lostSection(lang, items, { back, heading: true, ...(q === 'ok' ? { ok: q } : { error: q }) });
}

export function lostPage(lang: Lang, items: LostTarget[], p: { ok?: string; error?: string; filled?: number }, missing: LostTarget[] = [], skip = 0): string {
  const t = T[lang];
  const filled = p.filled ? `<p class="notice" role="status">${t.filled(p.filled)}</p>` : '';
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    noindex: true,
    switchTo: { pt: lostPath('pt'), en: lostPath('en') },
    body: [
      `<h1>${t.title}</h1>`,
      `<p>${t.intro}</p>`,
      filled,
      lostSection(lang, items, { back: 'lost', ...p }),
      missingSection(lang, missing, skip),
      `<p><a href="${accountPath(lang)}">${t.back}</a></p>`,
    ].join('\n'),
  });
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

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

export async function lostHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(lostPath(lang))}`);
  if (!canModerate(user.role)) return page(lang, forbiddenPage(lang), 403, headers);
  const [items, missing] = await Promise.all([lostTargets(env), missingTargets(env)]);
  const q = new URL(request.url).searchParams.get('principal') ?? undefined;
  const filled = /^filled-(\d+)$/.exec(q ?? '');
  const p = q === 'ok' ? { ok: q } : filled ? { filled: Number(filled[1]) } : { error: q };
  const skip = Number(new URL(request.url).searchParams.get('pular') ?? 0) || 0;
  return page(lang, lostPage(lang, items, p, missing, skip), 200, headers);
}

// POST /admin/principal: promote one published photo to main of a target
// that lost its own. Moderators and admins only.
export async function promoteMain(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const backKey = form.get('back');
  const backPath = (BACK[typeof backKey === 'string' && Object.hasOwn(BACK, backKey) ? backKey : 'lost'])(lang);
  const back = (q: string) => redirect(`${backPath}?principal=${q}#sem-principal`, 303);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(backPath)}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const target = form.get('target');
  const photo = form.get('photo');
  if (typeof target !== 'string' || !STATION_ID.test(target) || typeof photo !== 'string' || !UUID.test(photo)) return back('bad');
  // Only a target without a live main photo (lost, or never had one), claimed
  // before the copies: a second moderator on the same target, or one that was
  // filled meanwhile, is told so instead of replacing it.
  try {
    const done = await chooseMain(env, target, photo.toLowerCase(), user.id, fetcher, now, { reserve: true });
    return back(done.stale ? 'stale' : done.targets.length ? 'ok' : 'photo');
  } catch {
    return back('publish');
  }
}

// POST /admin/principal/preencher: the oldest missing targets each take their
// first approved photo, through publishMain, as the approval would have done
// (a socket photo also fills its station, if that has none). Moderators and
// admins only.
export async function fillMissing(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(lostPath(lang))}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const missing = await missingTargets(env, now);
  // `skip`: the targets that failed on the previous clicks stay at the head
  // of the list; the next click starts after them (the page carries the
  // count), and starts over once past the end.
  const asked = Number(form.get('skip') ?? 0);
  const start = Number.isInteger(asked) && asked > 0 && asked < missing.length ? asked : 0;
  let filled = 0;
  // Targets this click leaves in the list: a copy that failed, or a photo
  // publishMain turned down without an error.
  let failed = 0;
  let attempts = 0;
  for (const m of missing.slice(start)) {
    if (filled >= FILL_BATCH || attempts >= FILL_ATTEMPTS) break;
    attempts++;
    try {
      if ((await publishMain(env, m.first, user.id, fetcher, now)).length) filled++;
      else failed++;
    } catch (err) {
      failed++;
      console.error(`fill main photo of ${m.target} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const q = filled || !missing.length ? `filled-${filled}` : 'fill';
  const next = start + failed;
  return redirect(`${lostPath(lang)}?principal=${q}${next ? `&pular=${next}` : ''}#nunca`, 303);
}
