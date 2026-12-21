// «Categoria errada?» (Docs/arquitetura.md, *Categorias das fotos*): a
// visitor, with no account, says a published photo is in the wrong category
// and which one it should be. Anonymous like the removal form, and kept from
// abuse the same way: Turnstile, a per-IP request limit (FLAG_LIMIT, not
// stored), and one flag per photo: the first suggestion stays, and the same
// photo flagged again writes nothing. Nothing about who sent it is kept.
// Moderators see the flags in «Por tratar» and move the photo from there, or
// close the flag. A photo suggested for a socket needs one chosen, and a main
// photo its successor: those open the photo's place (/admin/fotos).

import { currentUser, page, sameOrigin } from './auth.ts';
import { CATEGORY, MOVABLE, categoryOf, categorySql, isMovable, type Movable } from './categories.ts';
import { BRAND, esc, layout, photoPath, privacyPath, stationPath, type Lang } from './pages.ts';
import { turnstileOk, type PhotoEnv } from './photos.ts';
import { allowed, clientIp, type RateEnv } from './ratelimit.ts';
import { canModerate, queuePath, STAGING_PREFIX } from './moderation.ts';
import { placePhotosPath, type InboxRow } from './modnav.ts';
import { movePhoto } from './move.ts';
import type { PublishEnv } from './publish.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt; batch(stmts: Stmt[]): Promise<unknown> };

export const FLAG_ACTION = 'category';            // Turnstile action
export const FLAG_SUBMIT = '/categoria-errada';  // POST, both languages
export const FLAG_CLOSE = '/admin/categoria-errada';
export const FLAG_MOVE = '/admin/categoria-errada/mover';
export const FLAG_LIMIT_ROWS = 50;
export const flagPath = (lang: Lang, id: string) =>
  `${lang === 'pt' ? '/categoria-errada' : '/en/wrong-category'}?foto=${encodeURIComponent(id)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FlagEnv = PhotoEnv & RateEnv;
const flagsOpen = (env: PhotoEnv) => Boolean(env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET);

interface FlagPhoto {
  id: string; station_id: string; station_name: string | null;
  kind: string | null; evse_compact: string | null; location_id: string | null;
}

async function publishedPhoto(env: { DB: unknown }, id: string): Promise<FlagPhoto | null> {
  if (!UUID.test(id)) return null;
  return db(env).prepare(
    `SELECT p.id, p.station_id, s.name AS station_name, p.kind, p.evse_compact, p.location_id
       FROM photos p JOIN stations s ON s.id = p.station_id
      WHERE p.id = ? AND p.status = 'published' AND p.origin = 'olhaoposto'`,
  ).bind(id.toLowerCase()).first<FlagPhoto>();
}

const T = {
  pt: {
    title: 'Categoria errada?',
    intro: 'Cada foto tem uma categoria: o posto, uma tomada, a chapa com os dados, ou o local. Se esta estiver na categoria errada, diz-nos qual devia ser e um moderador corrige-a.',
    now: 'Agora está em', should: 'Devia ser', send: 'Enviar',
    photo: (s: string) => `Foto de ${s}`,
    ok: 'Obrigado. Um moderador vai ver a foto.',
    privacy: 'Não pedimos conta nem contacto, e não guardamos quem enviou. Mais em',
    privacyLink: 'privacidade',
    closed: 'Este formulário não está aberto agora.',
    notFound: 'Não há nenhuma foto publicada com esse código.',
    errors: {
      bad: 'Escolhe uma categoria diferente da que a foto já tem.',
      limit: 'Demasiados pedidos seguidos. Espera um minuto.',
      turnstile: 'Não foi possível confirmar que és uma pessoa. Tenta outra vez.',
    } as Record<string, string>,
    // Moderation
    adminTitle: 'Categoria errada?',
    move: (c: string) => `Mudar para ${c}`,
    openSocket: 'Escolhe a tomada em «Gerir um sítio».',
    openMain: 'É a foto principal: muda-a em «Gerir um sítio», onde escolhes a substituta.',
    moved: 'Foto mudada de categoria.', moveFailed: 'Não foi possível mudar a foto. Nada mudou; abre o sítio e tenta lá.',
    suggests: (a: string, b: string) => `Está em ${a}; sugerem ${b}.`,
    open: 'Abrir o sítio para mover', close: 'Está certa: fechar',
    closedOk: 'Marca fechada.', station: 'Posto',
  },
  en: {
    title: 'Wrong category?',
    intro: 'Every photo has a category: the station, a socket, the plate with its data, or the location. If this one is in the wrong category, tell us which it should be and a moderator fixes it.',
    now: 'It is now in', should: 'It should be', send: 'Send',
    photo: (s: string) => `Photo of ${s}`,
    ok: 'Thank you. A moderator will look at the photo.',
    privacy: 'We ask for no account or contact, and do not keep who sent it. More in',
    privacyLink: 'privacy',
    closed: 'This form is not open right now.',
    notFound: 'There is no published photo with that code.',
    errors: {
      bad: 'Choose a category other than the one the photo has.',
      limit: 'Too many requests in a row. Wait a minute.',
      turnstile: 'We could not confirm you are a person. Try again.',
    } as Record<string, string>,
    adminTitle: 'Wrong category?',
    move: (c: string) => `Change to ${c}`,
    openSocket: 'Choose the socket in “Manage a place”.',
    openMain: 'It is the main photo: change it in “Manage a place”, where you choose its successor.',
    moved: 'Photo changed category.', moveFailed: 'The photo could not be changed. Nothing changed; open the place and try there.',
    suggests: (a: string, b: string) => `It is in ${a}; they suggest ${b}.`,
    open: 'Open the place to move it', close: 'It is right: close',
    closedOk: 'Flag closed.', station: 'Station',
  },
};

// GET /categoria-errada?foto=ID (/en/wrong-category): the form, with Turnstile.
export async function flagHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>): Promise<Response> {
  const t = T[lang];
  const url = new URL(request.url);
  const id = url.searchParams.get('foto') ?? '';
  const p = await publishedPhoto(env, id).catch(() => null);
  const q = { ok: url.searchParams.get('ok'), erro: url.searchParams.get('erro') };
  const parts = [`<h1>${t.title}</h1>`];
  if (q.ok) parts.push(`<p class="notice" role="status">${t.ok}</p>`);
  else if (q.erro && t.errors[q.erro]) parts.push(`<p class="notice" role="alert">${esc(t.errors[q.erro])}</p>`);
  if (!p) parts.push(`<p>${t.notFound}</p>`);
  else if (!q.ok) {
    const cur = categoryOf(p) as Movable;
    parts.push(
      `<p>${t.intro}</p>`,
      `<p><a href="${photoPath(lang, p.id)}">${esc(t.photo(p.station_name ?? p.station_id))}</a> · ${t.now} <strong>${CATEGORY[cur].name[lang]}</strong>.</p>`,
    );
    if (!flagsOpen(env)) parts.push(`<p>${t.closed}</p>`);
    else {
      const radios = MOVABLE.filter((c) => c !== cur).map((c, i) =>
        `<label class="choice"><input type="radio" name="categoria" value="${c}"${i === 0 ? ' required' : ''}> ${CATEGORY[c].name[lang]}</label>`).join('\n');
      parts.push(`<form method="post" action="${FLAG_SUBMIT}">
  <input type="hidden" name="lang" value="${lang}">
  <input type="hidden" name="foto" value="${esc(p.id)}">
  <fieldset><legend><strong>${t.should}</strong></legend>
  ${radios}
  </fieldset>
  <div class="cf-turnstile" data-sitekey="${esc(env.TURNSTILE_SITEKEY!)}" data-action="${FLAG_ACTION}" data-language="${lang === 'pt' ? 'pt-pt' : 'en'}" data-size="flexible"></div>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
  <p><button type="submit" class="button">${t.send}</button></p>
</form>`);
    }
  }
  parts.push(`<p class="hint">${t.privacy} <a href="${privacyPath(lang)}">${t.privacyLink}</a>.</p>`);
  return page(lang, layout({
    lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true,
    switchTo: { pt: flagPath('pt', id), en: flagPath('en', id) },
    body: parts.join('\n'),
  }), 200, headers);
}

const redirect = (location: string, status = 303) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

// POST /categoria-errada: one flag per photo, the first suggestion kept.
export async function submitFlag(request: Request, env: FlagEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const id = String(form.get('foto') ?? '').slice(0, 64);
  const back = (q: string) => redirect(`${flagPath(lang, id)}&${q}`);
  if (!flagsOpen(env)) return back('erro=bad');
  if (!(await allowed(env.FLAG_LIMIT, clientIp(request)))) return back('erro=limit');
  const want = form.get('categoria');
  const p = await publishedPhoto(env, id);
  if (!p) return back('erro=bad');
  if (!isMovable(want) || want === categoryOf(p)) return back('erro=bad');
  if (!(await turnstileOk(env, fetcher, form.get('cf-turnstile-response'), clientIp(request), FLAG_ACTION))) {
    return back('erro=turnstile');
  }
  await db(env).prepare(
    `INSERT INTO photo_flags (photo_id, suggested, flagged_at) VALUES (?, ?, ?) ON CONFLICT (photo_id) DO NOTHING`,
  ).bind(p.id, want, now.toISOString()).run();
  return back('ok=1');
}

// --- Moderation: the flags in «Por tratar» ---

export interface Flagged {
  id: string; station_id: string; station_name: string | null; st_location: string | null;
  category: Movable; suggested: Movable; flagged_at: string; is_main: number;
}

// From photo_flags (a few rows), each photo by primary key. CROSS JOIN keeps
// SQLite from starting at `photos` and scanning the whole table. A photo
// already moved to the suggested category, or no longer published, drops out.
export const FLAGGED_SQL =
  `SELECT p.id, p.station_id, s.name AS station_name, s.location_id AS st_location,
          ${categorySql('p')} AS category, f.suggested, f.flagged_at,
          EXISTS (SELECT 1 FROM selections sel WHERE sel.photo_id = p.id AND sel.lost_at IS NULL) AS is_main
     FROM photo_flags f CROSS JOIN photos p ON p.id = f.photo_id JOIN stations s ON s.id = p.station_id
    WHERE p.status = 'published' AND ${categorySql('p')} <> f.suggested
    ORDER BY f.flagged_at
    LIMIT ${FLAG_LIMIT_ROWS}`;

export async function flaggedPhotos(env: { DB: unknown }): Promise<Flagged[]> {
  return (await db(env).prepare(FLAGGED_SQL).all<Flagged>()).results;
}

export function flaggedRows(lang: Lang, items: Flagged[]): InboxRow[] {
  const t = T[lang];
  return items.map((f) => {
    const img = `${STAGING_PREFIX}${encodeURIComponent(f.id)}/`;
    const place = `${placePhotosPath(lang)}?${f.st_location ? `local=${encodeURIComponent(f.st_location)}` : `posto=${encodeURIComponent(f.station_id)}`}`;
    const says = esc(t.suggests(CATEGORY[f.category].name[lang], CATEGORY[f.suggested].name[lang]));
    const elsewhere = f.is_main ? t.openMain : f.suggested === 'tomada' ? t.openSocket : '';
    const form = (action: string, label: string, cls: string) =>
      `<form method="post" action="${action}"><input type="hidden" name="photo" value="${esc(f.id)}"><input type="hidden" name="lang" value="${lang}"><button type="submit" class="${cls}">${label}</button></form>`;
    return {
      kind: 'fotos',
      tag: t.adminTitle,
      title: esc(f.station_name ?? f.station_id),
      meta: says,
      at: f.flagged_at,
      body: `<div class="queue-item">
<a href="${img}main.jpg" target="_blank" rel="noopener"><img src="${img}thumb.jpg" alt="" loading="lazy"></a>
<div>
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, f.station_id)}" target="_blank" rel="noopener">${esc(f.station_name ?? f.station_id)}</a> <span class="muted">${esc(f.station_id)}</span></p>
<p>${says}</p>
${elsewhere ? `<p class="notice">${elsewhere}</p>` : ''}
<div class="queue-actions">${elsewhere ? '' : form(FLAG_MOVE, t.move(CATEGORY[f.suggested].name[lang]), 'button')}<a class="button${elsewhere ? '' : ' secondary'}" href="${place}">${t.open}</a>${form(FLAG_CLOSE, t.close, 'button secondary')}</div>
</div>
</div>`,
    };
  });
}

export function flagNotes(lang: Lang, q: URLSearchParams): string[] {
  const t = T[lang];
  const v = q.get('categoria-errada');
  return v === 'ok' ? [`<p class="notice ok" role="status">${t.closedOk}</p>`]
    : v === 'movida' ? [`<p class="notice ok" role="status">${t.moved}</p>`]
    : v === 'erro' ? [`<p class="notice" role="alert">${t.moveFailed}</p>`] : [];
}

// POST /admin/categoria-errada/mover: move the photo to the suggested
// category, on its own station or its station's location. The category comes
// from the flag, never from the form. The flag leaves the list by itself.
export async function moveFlagged(request: Request, env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env as unknown as PhotoEnv).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const back = (v: string) => redirect(`${queuePath(lang)}?categoria-errada=${v}`);
  const id = form.get('photo');
  if (typeof id !== 'string' || !UUID.test(id)) return back('erro');
  const f = await db(env).prepare(
    `SELECT f.suggested, EXISTS (SELECT 1 FROM selections sel WHERE sel.photo_id = f.photo_id AND sel.lost_at IS NULL) AS is_main
       FROM photo_flags f WHERE f.photo_id = ?`,
  ).bind(id.toLowerCase()).first<{ suggested: string; is_main: number }>();
  if (!f || f.is_main || f.suggested === 'tomada') return back('erro');
  // The read above answers fast; movePhoto checks it again in the write, so a
  // photo made main meanwhile is not moved without a successor.
  const r = await movePhoto(env, user, id.toLowerCase(), { category: f.suggested }, fetcher, now, undefined, { notMain: true });
  return back('ok' in r || r.error === 'unchanged' ? 'movida' : 'erro');
}

// POST /admin/categoria-errada: close a flag (the category is right).
export async function closeFlag(request: Request, env: PhotoEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = form.get('photo');
  if (typeof id === 'string' && UUID.test(id)) {
    const pid = id.toLowerCase();
    // Same transaction: records the exact flag this request closed, and a
    // failed write keeps the flag open instead of losing its history.
    await db(env).batch([
      db(env).prepare(
        `INSERT INTO moderation_log (kind, subject, place, decision, detail, decided_by, decided_at)
         SELECT 'flag', f.photo_id, p.station_id, 'right', f.suggested, ?, ?
           FROM photo_flags f LEFT JOIN photos p ON p.id = f.photo_id
          WHERE f.photo_id = ?`,
      ).bind(user.id, now.toISOString(), pid),
      db(env).prepare(`DELETE FROM photo_flags WHERE photo_id = ?`).bind(pid),
    ]);
  }
  return redirect(`${queuePath(lang)}?categoria-errada=ok#categoria-errada`);
}
