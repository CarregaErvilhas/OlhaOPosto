// Comments on a station (Docs/arquitetura.md, *Comentários*): free text from
// a signed-in account (OpenStreetMap), shown on the station page and, the
// latest three, on the postos site through the public API.
//
// - An account's first comment waits for a moderator; once one is approved
//   (or the account is trusted or above) the next ones publish at once.
// - At most COMMENT_MAX characters and COMMENTS_PER_DAY a day per account.
//   Plain text: escaped, links never clickable, line breaks kept by CSS.
// - «Denunciar» needs an account, one per account and comment. REPORTS_TO_HIDE
//   reports from different accounts hide it ('reported') until a moderator
//   keeps it or hides it for good; a moderator's own report hides it at once.
// - The author deletes their own on «Os meus comentários»: the text goes at
//   once ('deleted'), the row a day later (purgeDeleted, from the cron), so
//   deleting never frees a place in the daily cap. Deleting the account
//   deletes them (ON DELETE CASCADE).
//
// D1 cost: the station page and the API read a station's published comments
// by index (comments_station), the API through memo; the moderation list and
// the bell read only the open ones (partial index comments_open).

import { currentUser, page, sameOrigin, type AuthEnv } from './auth.ts';
import { canModerate } from './moderation.ts';
import { memo, memoUrl } from './memo.ts';
import { BRAND, SITE, accountPath, esc, layout, stationPath, termsPath, type Lang } from './pages.ts';

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt };

export const COMMENT_MAX = 1000;
export const COMMENTS_PER_DAY = 10;
export const REPORTS_PER_DAY = 20;
export const REPORTS_TO_HIDE = 3;
export const STATION_COMMENTS = 50;   // on the station page
export const API_COMMENTS_MAX = 50;
const API_TTL = 300;
const ADMIN_ROWS = 50;

export const COMMENT_SUBMIT = '/comentarios';
export const COMMENT_REPORT = '/comentarios/denunciar';
export const COMMENT_DELETE = '/conta/comentarios/apagar';
export const COMMENT_DECIDE = '/admin/comentarios/decidir';
export const myCommentsPath = (lang: Lang) => (lang === 'pt' ? '/conta/comentarios' : '/en/account/comments');
export const commentsAdminPath = (lang: Lang) => (lang === 'pt' ? '/admin/comentarios' : '/en/admin/comments');
const anchor = '#comentarios';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --- text ---

// Line breaks as \n, no control characters, at most one blank line in a row,
// trimmed. Null when empty or over COMMENT_MAX (counted in code points).
export function cleanBody(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .split('\n').map((l) => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!s || [...s].length > COMMENT_MAX) return null;
  return s;
}

// --- reading ---

export interface PublicComment { id: string; author: string; body: string; created_at: string }

const PUBLISHED_SQL =
  `SELECT c.id, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.created_at
     FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.station_id = ? AND c.status = 'published'
    ORDER BY c.created_at DESC
    LIMIT ?`;
const COUNT_SQL = `SELECT COUNT(*) AS n FROM comments WHERE station_id = ? AND status = 'published'`;

export async function stationComments(env: { DB: unknown }, stationId: string, limit: number): Promise<{ count: number; results: PublicComment[] }> {
  const [rows, count] = await Promise.all([
    db(env).prepare(PUBLISHED_SQL).bind(stationId, limit).all<PublicComment>(),
    db(env).prepare(COUNT_SQL).bind(stationId).first<{ n: number }>(),
  ]);
  return { count: Number(count?.n ?? 0), results: rows.results };
}

export const commentsMemoKey = (stationId: string, limit: number) => `comments/${stationId}/${limit}`;

// Station comments cached per data centre, shared by the HTML page and API.
export function cachedStationComments(
  origin: string, env: { DB: unknown }, stationId: string, limit: number,
): Promise<{ count: number; results: PublicComment[] }> {
  return memo(origin, commentsMemoKey(stationId, limit), API_TTL, () => stationComments(env, stationId, limit));
}

// GET /api/v1/stations/{id}/comments?limit=N: the station's published
// comments, newest first. The caller follows aliases first (src/index.ts).
export async function commentsBody(origin: string, env: { DB: unknown }, stationId: string, limitRaw: string | null) {
  const n = Number(limitRaw ?? 20);
  const limit = Number.isInteger(n) && n >= 1 && n <= API_COMMENTS_MAX ? n : 20;
  const got = await cachedStationComments(origin, env, stationId, limit);
  return {
    station: stationId,
    count: got.count,
    url: `${SITE}${stationPath('pt', stationId)}${anchor}`,
    results: got.results.map((c) => ({ id: c.id, author: c.author, text: c.body, created_at: c.created_at })),
  };
}

// The memo in this data centre, for the limits the postos site, the default
// API and the station HTML page use; other data centres see the change within API_TTL.
async function purge(origin: string, stationId: string) {
  if (typeof caches === 'undefined') return;
  await Promise.all([3, 20, STATION_COMMENTS].map((l) => caches.default.delete(memoUrl(origin, commentsMemoKey(stationId, l))).catch(() => false)));
}

// --- texts ---

const T = {
  pt: {
    heading: 'Comentários',
    intro: 'O que é útil saber sobre este posto: acesso, horário, estado das tomadas, onde estacionar.',
    none: 'Ainda não há comentários.',
    more: (n: number) => `Há mais ${n} comentário${n === 1 ? '' : 's'} mais antigo${n === 1 ? '' : 's'}.`,
    write: 'O teu comentário', send: 'Comentar',
    rules: (terms: string) => `Até ${COMMENT_MAX} caracteres, texto simples. O primeiro comentário de cada conta é visto por um moderador antes de aparecer. Regras nas <a href="${terms}#comentarios">condições</a>.`,
    signIn: 'Precisas de entrar com a conta do OpenStreetMap para comentar ou denunciar.',
    report: 'Denunciar', by: (a: string, d: string) => `${a} · ${d}`,
    posted: 'Comentário publicado.',
    pending: 'Recebido. Como é o primeiro comentário desta conta, um moderador vê-o antes de aparecer. Podes acompanhá-lo em «Os meus comentários».',
    reported: 'Obrigado. Um moderador vai ver o comentário.',
    errors: {
      empty: `Escreve entre 1 e ${COMMENT_MAX} caracteres.`,
      limit: `Já fizeste ${COMMENTS_PER_DAY} comentários nas últimas 24 horas. Volta mais tarde.`,
      station: 'Este posto não aceita comentários.',
    } as Record<string, string>,
    mineTitle: 'Os meus comentários',
    mineIntro: 'Todos os teus comentários, o mais recente primeiro. Apagar é definitivo.',
    mineNone: 'Ainda não fizeste nenhum comentário.',
    delete: 'Apagar', deleted: 'Comentário apagado.',
    status: { pending: 'À espera de moderação', published: 'Publicado', reported: 'Escondido: denunciado, à espera de moderação', hidden: 'Escondido por um moderador' } as Record<string, string>,
    adminTitle: 'Comentários', adminIntro: 'Primeiros comentários de cada conta, à espera de aprovação, e comentários escondidos por denúncias, o mais antigo primeiro.',
    adminNone: 'Nada à espera.', recentTitle: 'Últimos publicados', recentIntro: 'Para ver o que entrou sem passar pela fila. «Esconder» é definitivo.',
    approve: 'Publicar', keep: 'Manter (apaga as denúncias)', hide: 'Esconder',
    firstOf: 'Primeiro comentário da conta', reports: (n: number) => `${n} denúncia${n === 1 ? '' : 's'}`,
    decided: 'Feito.', station: 'Posto',
  },
  en: {
    heading: 'Comments',
    intro: 'What is useful to know about this station: access, opening hours, state of the sockets, where to park.',
    none: 'No comments yet.',
    more: (n: number) => `There ${n === 1 ? 'is' : 'are'} ${n} older comment${n === 1 ? '' : 's'}.`,
    write: 'Your comment', send: 'Comment',
    rules: (terms: string) => `Up to ${COMMENT_MAX} characters, plain text. Each account’s first comment is seen by a moderator before it shows. Rules in the <a href="${terms}#comentarios">terms</a>.`,
    signIn: 'You need to sign in with your OpenStreetMap account to comment or report.',
    report: 'Report', by: (a: string, d: string) => `${a} · ${d}`,
    posted: 'Comment published.',
    pending: 'Received. As it is this account’s first comment, a moderator sees it before it shows. You can follow it in “My comments”.',
    reported: 'Thank you. A moderator will look at the comment.',
    errors: {
      empty: `Write between 1 and ${COMMENT_MAX} characters.`,
      limit: `You made ${COMMENTS_PER_DAY} comments in the last 24 hours. Come back later.`,
      station: 'This station does not take comments.',
    } as Record<string, string>,
    mineTitle: 'My comments',
    mineIntro: 'All your comments, newest first. Deleting is final.',
    mineNone: 'You have not made any comment yet.',
    delete: 'Delete', deleted: 'Comment deleted.',
    status: { pending: 'Waiting for moderation', published: 'Published', reported: 'Hidden: reported, waiting for moderation', hidden: 'Hidden by a moderator' } as Record<string, string>,
    adminTitle: 'Comments', adminIntro: 'Each account’s first comment, waiting for approval, and comments hidden by reports, oldest first.',
    adminNone: 'Nothing waiting.', recentTitle: 'Latest published', recentIntro: 'To see what came in without going through the queue. “Hide” is final.',
    approve: 'Publish', keep: 'Keep (deletes the reports)', hide: 'Hide',
    firstOf: 'Account’s first comment', reports: (n: number) => `${n} report${n === 1 ? '' : 's'}`,
    decided: 'Done.', station: 'Station',
  },
};

export const day = (lang: Lang, iso: string) =>
  new Date(iso).toLocaleDateString(lang === 'pt' ? 'pt-PT' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Lisbon' });

// --- station page ---

// The section on the station page. The page is public and cached, so it is
// the same for everyone: the form posts and the Worker sends anyone not
// signed in to the OSM sign-in. ?comentario= after a post is a fresh URL.
export function commentsSection(lang: Lang, stationId: string, got: { count: number; results: PublicComment[] }, msg: string | null = null): string {
  const t = T[lang];
  const notice = msg === 'ok' ? t.posted : msg === 'pendente' ? t.pending : msg === 'denuncia' ? t.reported : null;
  const err = msg && t.errors[msg];
  const items = got.results.map((c) => `<li class="comment" id="c-${esc(c.id)}">
        <p class="comment-meta"><span lang="">${esc(c.author)}</span> · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time></p>
        <p class="comment-body" lang="">${esc(c.body)}</p>
        <form method="post" action="${COMMENT_REPORT}" class="comment-report"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><button type="submit" class="link-button">${t.report}</button></form>
      </li>`);
  const older = got.count - got.results.length;
  return `<section class="card comments" id="comentarios" aria-labelledby="comentarios-h">
    <h2 id="comentarios-h">${t.heading}${got.count ? ` <span class="muted">(${got.count})</span>` : ''}</h2>
    ${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}${err ? `<p class="notice" role="alert">${esc(err)}</p>` : ''}
    ${items.length ? `<ol class="comment-list" role="list">\n      ${items.join('\n      ')}\n    </ol>` : `<p class="muted">${t.none}</p>`}
    ${older > 0 ? `<p class="hint">${t.more(older)}</p>` : ''}
    <form method="post" action="${COMMENT_SUBMIT}" class="comment-form">
      <input type="hidden" name="lang" value="${lang}">
      <input type="hidden" name="posto" value="${esc(stationId)}">
      <p class="hint">${t.intro}</p>
      <label for="comentario-texto">${t.write}</label>
      <textarea id="comentario-texto" name="texto" rows="4" maxlength="${COMMENT_MAX}" required></textarea>
      <p class="hint">${t.rules(termsPath(lang))} ${t.signIn}</p>
      <p><button type="submit" class="button">${t.send}</button></p>
    </form>
  </section>`;
}

// --- writing ---

const redirect = (location: string) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) => new Response(body, { status, headers: { 'cache-control': 'no-store' } });
const backTo = (lang: Lang, stationId: string, q: string) => `${stationPath(lang, stationId)}?comentario=${q}${anchor}`;
const loginTo = (next: string) => redirect(`/auth/osm/login?next=${encodeURIComponent(next)}`);

async function formOf(request: Request): Promise<FormData | null> {
  try { return await request.formData(); } catch { return null; }
}

// Comments only on NAP stations: one under construction merges away.
async function commentableStation(env: { DB: unknown }, id: string): Promise<boolean> {
  return Boolean(await db(env).prepare(`SELECT 1 AS ok FROM stations WHERE id = ? AND source = 'nap' AND status IN ('active', 'missing_from_nap')`)
    .bind(id).first<{ ok: number }>());
}

// POST /comentarios
export async function submitComment(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const stationId = String(form.get('posto') ?? '').slice(0, 64);
  if (!stationId) return noStore('bad request', 400);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(`${stationPath(lang, stationId)}${anchor}`);
  if (!(await commentableStation(env, stationId))) return redirect(backTo(lang, stationId, 'station'));
  const body = cleanBody(form.get('texto'));
  if (!body) return redirect(backTo(lang, stationId, 'empty'));
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const mine = await db(env).prepare(
    `SELECT (SELECT COUNT(*) FROM comments WHERE user_id = ?1 AND created_at > ?2) AS today,
            EXISTS (SELECT 1 FROM comments WHERE user_id = ?1 AND status = 'published') AS approved`,
  ).bind(user.id, since).first<{ today: number; approved: number }>();
  if (Number(mine?.today ?? 0) >= COMMENTS_PER_DAY) return redirect(backTo(lang, stationId, 'limit'));
  const trusted = user.role !== 'contributor' || Boolean(mine?.approved);
  await db(env).prepare(
    `INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), stationId, user.id, body, trusted ? 'published' : 'pending', now.toISOString()).run();
  if (trusted) await purge(new URL(request.url).origin, stationId);
  return redirect(backTo(lang, stationId, trusted ? 'ok' : 'pendente'));
}

// POST /comentarios/denunciar
export async function reportComment(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const id = String(form.get('comentario') ?? '');
  if (!UUID.test(id)) return noStore('bad request', 400);
  const c = await db(env).prepare(`SELECT station_id, user_id, status FROM comments WHERE id = ?`).bind(id.toLowerCase())
    .first<{ station_id: string; user_id: string; status: string }>();
  if (!c) return noStore('not found', 404);
  const here = `${stationPath(lang, c.station_id)}${anchor}`;
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(here);
  if (c.status === 'published' && user.id !== c.user_id) {
    if (canModerate(user.role)) {
      await decideOne(env, id.toLowerCase(), 'hidden', user.id, now);
    } else {
      const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
      const recent = await db(env).prepare(
        `SELECT COUNT(*) AS n FROM comment_reports WHERE user_id = ? AND reported_at > ?`,
      ).bind(user.id, since).first<{ n: number }>();
      if (Number(recent?.n ?? 0) >= REPORTS_PER_DAY) return redirect(backTo(lang, c.station_id, 'denuncia'));
      await db(env).prepare(
        `INSERT INTO comment_reports (comment_id, user_id, reported_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      ).bind(id.toLowerCase(), user.id, now.toISOString()).run();
      await db(env).prepare(
        `UPDATE comments SET status = 'reported'
          WHERE id = ?1 AND status = 'published'
            AND (SELECT COUNT(*) FROM comment_reports WHERE comment_id = ?1) >= ${REPORTS_TO_HIDE}`,
      ).bind(id.toLowerCase()).run();
    }
    await purge(new URL(request.url).origin, c.station_id);
  }
  return redirect(backTo(lang, c.station_id, 'denuncia'));
}

async function decideOne(env: { DB: unknown }, id: string, to: 'published' | 'hidden', by: string, now: Date) {
  await db(env).prepare(`UPDATE comments SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?`)
    .bind(to, by, now.toISOString(), id).run();
  if (to === 'published') await db(env).prepare('DELETE FROM comment_reports WHERE comment_id = ?').bind(id).run();
}

// --- «Os meus comentários» ---

interface MineRow { id: string; station_id: string; station_name: string | null; body: string; status: string; created_at: string }

export async function myCommentsHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(myCommentsPath(lang))}`, 'cache-control': 'no-store' } });
  const t = T[lang];
  const { results } = await db(env).prepare(
    `SELECT c.id, c.station_id, s.name AS station_name, c.body, c.status, c.created_at
       FROM comments c JOIN stations s ON s.id = c.station_id
      WHERE c.user_id = ? AND c.status <> 'deleted' ORDER BY c.created_at DESC LIMIT 500`,
  ).bind(user.id).all<MineRow>();
  const ok = new URL(request.url).searchParams.get('apagado');
  const parts = [`<h1>${t.mineTitle}</h1>`, `<p>${t.mineIntro}</p>`];
  if (ok) parts.push(`<p class="notice" role="status">${t.deleted}</p>`);
  if (!results.length) parts.push(`<p class="muted">${t.mineNone}</p>`);
  for (const c of results) {
    parts.push(`<article class="lost-item comment">
<p class="comment-meta"><a href="${stationPath(lang, c.station_id)}${anchor}">${esc(c.station_name ?? c.station_id)}</a> · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time> · <strong>${esc(t.status[c.status] ?? c.status)}</strong></p>
<p class="comment-body" lang="">${esc(c.body)}</p>
<form method="post" action="${COMMENT_DELETE}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><button type="submit" class="button secondary">${t.delete}</button></form>
</article>`);
  }
  parts.push(`<p><a href="${accountPath(lang)}">${lang === 'pt' ? 'Voltar à conta' : 'Back to the account'}</a></p>`);
  return page(lang, layout({
    lang, title: `${t.mineTitle} · ${BRAND}`, description: t.mineTitle, noindex: true,
    switchTo: { pt: myCommentsPath('pt'), en: myCommentsPath('en') }, body: parts.join('\n'),
  }), 200, headers);
}

// POST /conta/comentarios/apagar: only the author's own.
export async function deleteComment(request: Request, env: AuthEnv): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(myCommentsPath(lang));
  const id = String(form.get('comentario') ?? '');
  if (UUID.test(id)) {
    const c = await db(env).prepare(
      `UPDATE comments SET status = 'deleted', body = '' WHERE id = ? AND user_id = ? AND status <> 'deleted' RETURNING station_id`,
    ).bind(id.toLowerCase(), user.id).first<{ station_id: string }>();
    if (c) {
      await db(env).prepare('DELETE FROM comment_reports WHERE comment_id = ?').bind(id.toLowerCase()).run();
      await purge(new URL(request.url).origin, c.station_id);
    }
  }
  return redirect(`${myCommentsPath(lang)}?apagado=1`);
}

// --- moderation ---

interface OpenRow {
  id: string; station_id: string; station_name: string | null; author: string; body: string;
  status: string; created_at: string; reports: number;
}

// Only the open ones, by the partial index comments_open.
export const OPEN_SQL =
  `SELECT c.id, c.station_id, s.name AS station_name, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.status, c.created_at,
          (SELECT COUNT(*) FROM comment_reports r WHERE r.comment_id = c.id) AS reports
     FROM comments c JOIN users u ON u.id = c.user_id JOIN stations s ON s.id = c.station_id
    WHERE c.status IN ('pending', 'reported')
    ORDER BY c.created_at
    LIMIT ${ADMIN_ROWS}`;
export const RECENT_SQL =
  `SELECT c.id, c.station_id, s.name AS station_name, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.status, c.created_at, 0 AS reports
     FROM comments c JOIN users u ON u.id = c.user_id JOIN stations s ON s.id = c.station_id
    WHERE c.status = 'published'
    ORDER BY c.created_at DESC
    LIMIT ${ADMIN_ROWS}`;

function adminItem(lang: Lang, c: OpenRow): string {
  const t = T[lang];
  const button = (to: string, label: string) =>
    `<form method="post" action="${COMMENT_DECIDE}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><input type="hidden" name="para" value="${to}"><button type="submit" class="button secondary">${label}</button></form>`;
  const what = c.status === 'pending' ? t.firstOf : c.status === 'reported' ? t.reports(Number(c.reports)) : '';
  return `<article class="lost-item comment">
<p class="comment-meta"><strong>${t.station}:</strong> <a href="${stationPath(lang, c.station_id)}${anchor}" target="_blank" rel="noopener">${esc(c.station_name ?? c.station_id)}</a> · <span lang="">${esc(c.author)}</span> · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time>${what ? ` · <strong>${what}</strong>` : ''}</p>
<p class="comment-body" lang="">${esc(c.body)}</p>
<div class="actions">${c.status === 'published' ? '' : button('published', c.status === 'pending' ? t.approve : t.keep)}${button('hidden', t.hide)}</div>
</article>`;
}

export async function commentsAdminHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(commentsAdminPath(lang))}`, 'cache-control': 'no-store' } });
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const t = T[lang];
  const [open, recent] = await Promise.all([
    db(env).prepare(OPEN_SQL).all<OpenRow>(),
    db(env).prepare(RECENT_SQL).all<OpenRow>(),
  ]);
  const done = new URL(request.url).searchParams.get('feito');
  const parts = [
    `<h1>${t.adminTitle}</h1>`,
    done ? `<p class="notice" role="status">${t.decided}</p>` : '',
    `<p>${t.adminIntro}</p>`,
    open.results.length ? open.results.map((c) => adminItem(lang, c)).join('\n') : `<p class="muted">${t.adminNone}</p>`,
    `<h2>${t.recentTitle}</h2>`, `<p>${t.recentIntro}</p>`,
    recent.results.map((c) => adminItem(lang, c)).join('\n'),
  ];
  return page(lang, layout({
    lang, title: `${t.adminTitle} · ${BRAND}`, description: t.adminTitle, noindex: true,
    switchTo: { pt: commentsAdminPath('pt'), en: commentsAdminPath('en') }, body: parts.filter(Boolean).join('\n'),
  }), 200, headers);
}

// POST /admin/comentarios/decidir: publish (or keep), or hide for good.
export async function decideComment(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(commentsAdminPath(lang));
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = String(form.get('comentario') ?? '');
  const to = form.get('para');
  if (!UUID.test(id) || (to !== 'published' && to !== 'hidden')) return noStore('bad request', 400);
  const c = await db(env).prepare('SELECT station_id FROM comments WHERE id = ?').bind(id.toLowerCase()).first<{ station_id: string }>();
  if (c) {
    await decideOne(env, id.toLowerCase(), to, user.id, now);
    await purge(new URL(request.url).origin, c.station_id);
  }
  return redirect(`${commentsAdminPath(lang)}?feito=1`);
}

// From the cron: deleted comments leave once they no longer count for the
// daily cap. Few rows (comments_user does not cover status, but the deleted
// ones are what an account deleted in a day at most).
export async function purgeDeleted(env: { DB: unknown }, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  await db(env).prepare(`DELETE FROM comments WHERE status = 'deleted' AND created_at < ?`).bind(before).run();
}
