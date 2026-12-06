// «Categoria errada?» (Docs/arquitetura.md, *Categorias das fotos*): a
// visitor, with no account, says a published photo is in the wrong category
// and which one it should be. Anonymous like the removal form, and kept from
// abuse the same way: Turnstile, a per-IP request limit (FLAG_LIMIT, not
// stored), and one flag per photo: the first suggestion stays, and the same
// photo flagged again writes nothing. Nothing about who sent it is kept.
// Moderators see the flags at the foot of the queue, open the photo's place
// (/admin/fotos) to move it, or close the flag.

import { currentUser, page, sameOrigin } from './auth.ts';
import { CATEGORY, MOVABLE, categoryOf, categorySql, isMovable, type Movable } from './categories.ts';
import { BRAND, esc, layout, photoPath, privacyPath, stationPath, type Lang } from './pages.ts';
import { turnstileOk, type PhotoEnv } from './photos.ts';
import { allowed, clientIp, type RateEnv } from './ratelimit.ts';
import { canModerate, queuePath, STAGING_PREFIX } from './moderation.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt };

export const FLAG_ACTION = 'category';            // Turnstile action
export const FLAG_SUBMIT = '/categoria-errada';  // POST, both languages
export const FLAG_CLOSE = '/admin/categoria-errada';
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
    adminTitle: 'Categoria errada? (visitantes)',
    adminIntro: 'Fotos publicadas que um visitante diz estarem na categoria errada, a mais antiga primeiro. Abre o sítio para a mover, ou fecha a marca se a categoria está certa.',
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
    adminTitle: 'Wrong category? (visitors)',
    adminIntro: 'Published photos a visitor says are in the wrong category, oldest first. Open the place to move it, or close the flag if the category is right.',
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

// --- Moderation: the flags at the foot of the queue ---

export interface Flagged {
  id: string; station_id: string; station_name: string | null; st_location: string | null;
  category: Movable; suggested: Movable; flagged_at: string;
}

// From photo_flags (a few rows), each photo by primary key. CROSS JOIN keeps
// SQLite from starting at `photos` and scanning the whole table. A photo
// already moved to the suggested category, or no longer published, drops out.
export const FLAGGED_SQL =
  `SELECT p.id, p.station_id, s.name AS station_name, s.location_id AS st_location,
          ${categorySql('p')} AS category, f.suggested, f.flagged_at
     FROM photo_flags f CROSS JOIN photos p ON p.id = f.photo_id JOIN stations s ON s.id = p.station_id
    WHERE p.status = 'published' AND ${categorySql('p')} <> f.suggested
    ORDER BY f.flagged_at
    LIMIT ${FLAG_LIMIT_ROWS}`;

export async function flaggedPhotos(env: { DB: unknown }): Promise<Flagged[]> {
  return (await db(env).prepare(FLAGGED_SQL).all<Flagged>()).results;
}

export function flaggedSection(lang: Lang, items: Flagged[], q: string | null): string {
  const t = T[lang];
  const msg = q === 'ok' ? `<p class="notice" role="status">${t.closedOk}</p>` : '';
  if (!items.length && !msg) return '';
  return [
    `<h2 id="categoria-errada">${t.adminTitle}</h2>`,
    `<p>${t.adminIntro}</p>`,
    msg,
    ...items.map((f) => {
      const img = `${STAGING_PREFIX}${encodeURIComponent(f.id)}/`;
      const place = `${lang === 'pt' ? '/admin/fotos' : '/en/admin/photos'}?${f.st_location ? `local=${encodeURIComponent(f.st_location)}` : `posto=${encodeURIComponent(f.station_id)}`}`;
      return `<article class="lost-item">
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, f.station_id)}" target="_blank" rel="noopener">${esc(f.station_name ?? f.station_id)}</a> <span class="muted">${esc(f.station_id)}</span></p>
<p><a href="${img}main.jpg" target="_blank" rel="noopener"><img src="${img}thumb.jpg" alt="" loading="lazy" width="160"></a> ${esc(t.suggests(CATEGORY[f.category].name[lang], CATEGORY[f.suggested].name[lang]))}</p>
<p><a class="button secondary" href="${place}" target="_blank" rel="noopener">${t.open}</a></p>
<form method="post" action="${FLAG_CLOSE}"><input type="hidden" name="photo" value="${esc(f.id)}"><input type="hidden" name="lang" value="${lang}"><button type="submit" class="button secondary">${t.close}</button></form>
</article>`;
    }),
  ].filter(Boolean).join('\n');
}

export async function flaggedSectionFor(lang: Lang, env: PhotoEnv, request: Request): Promise<string> {
  const items = await flaggedPhotos(env).catch(() => []);
  return flaggedSection(lang, items, new URL(request.url).searchParams.get('categoria-errada'));
}

// POST /admin/categoria-errada: close a flag (the category is right).
export async function closeFlag(request: Request, env: PhotoEnv): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = form.get('photo');
  if (typeof id === 'string' && UUID.test(id)) {
    await db(env).prepare('DELETE FROM photo_flags WHERE photo_id = ?').bind(id.toLowerCase()).run();
  }
  return redirect(`${queuePath(lang)}?categoria-errada=ok#categoria-errada`);
}
