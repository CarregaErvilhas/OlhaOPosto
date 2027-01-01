// Comments on a station or a location (Docs/arquitetura.md, *Comentários*):
// free text from a signed-in account (OpenStreetMap), shown on the target's
// page and, a station's latest three, on the postos site through the public API.
//
// - A station of any source (NAP, OpenStreetMap, added by hand) takes them
//   while it has a public page. A comment may name one of its sockets
//   (point_id, as in station_checkins). A location takes them while active; a
//   dissolved one only shows those it has.
// - Merges, re-keys and redrawn locations move them (src/merge.ts,
//   src/locationaliases.ts); rejecting a manual station hides its own
//   (src/manualqueue.ts).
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
// D1 cost: the pages and the API read a target's published comments by index
// (comments_station, comments_location), through memo; the moderation list and
// the bell read only the open ones (partial index comments_open).

import { currentUser, page, sameOrigin, type AuthEnv, type SessionUser } from './auth.ts';
import { readCappedText } from './http.ts';
import { canModerate } from './moderation.ts';
import { dangerDrawer, modLabels, modNav, type InboxRow } from './modnav.ts';
import { memo, memoUrl } from './memo.ts';
import { locationPath } from './locations.ts';
import { BRAND, SITE, accountPath, esc, layout, socketAnchor, socketOptionLabel, stationPath, termsPath, type Lang } from './pages.ts';
import { awardAnswer, type PointsDb } from './points.ts';
import { openQuestions } from './questions.ts';
import { allowed, clientIp, type RateEnv } from './ratelimit.ts';
import { COMMENT_SCOPE, apiCaller } from './tokens.ts';
import { PUBLIC_SQL, isPublic, type PointRow } from './types.ts';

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
export const PAGE_COMMENTS = 50;   // on the page of a station or location
export const API_COMMENTS_MAX = 50;
const API_TTL = 300;
export const ADMIN_ROWS = 50;

export const COMMENT_SUBMIT = '/comentarios';
export const COMMENT_REPORT = '/comentarios/denunciar';
export const COMMENT_DELETE = '/conta/comentarios/apagar';
export const COMMENT_DECIDE = '/admin/comentarios/decidir';
export const COMMENT_ACCEPT = '/admin/comentarios/aceitar';
export const myCommentsPath = (lang: Lang) => (lang === 'pt' ? '/conta/comentarios' : '/en/account/comments');
export const commentsAdminPath = (lang: Lang) => (lang === 'pt' ? '/admin/comentarios' : '/en/admin/comments');
const anchor = '#comentarios';

// What a comment is about: a station or a location. The ids never say which
// on their own, so the kind always travels with them.
export interface CommentTarget { kind: 'station' | 'location'; id: string }
interface TargetRow { station_id: string | null; location_id: string | null }
// The table's CHECK keeps exactly one of the two columns filled.
const targetOf = (r: TargetRow): CommentTarget =>
  r.location_id !== null ? { kind: 'location', id: r.location_id } : { kind: 'station', id: r.station_id! };
const targetPath = (lang: Lang, t: CommentTarget) => (t.kind === 'location' ? locationPath(lang, t.id) : stationPath(lang, t.id));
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

export interface PublicComment {
  id: string; author: string; body: string; created_at: string;
  // The socket of the station it is about, when it names one.
  point_id?: string | null; evse_id?: string | null; evse_compact?: string | null;
}
export interface TargetComments { count: number; results: PublicComment[] }

const PUBLISHED_SQL = {
  station:
    `SELECT c.id, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.created_at, c.point_id, e.evse_id, e.evse_compact
       FROM comments c JOIN users u ON u.id = c.user_id
       LEFT JOIN evses e ON e.station_id = c.station_id AND e.point_id = c.point_id
      WHERE c.station_id = ? AND c.status = 'published'
      ORDER BY c.created_at DESC
      LIMIT ?`,
  location:
    `SELECT c.id, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.created_at
       FROM comments c JOIN users u ON u.id = c.user_id
      WHERE c.location_id = ? AND c.status = 'published'
      ORDER BY c.created_at DESC
      LIMIT ?`,
};
const COUNT_SQL = {
  station: `SELECT COUNT(*) AS n FROM comments WHERE station_id = ? AND status = 'published'`,
  location: `SELECT COUNT(*) AS n FROM comments WHERE location_id = ? AND status = 'published'`,
};

export async function targetComments(env: { DB: unknown }, target: CommentTarget, limit: number): Promise<TargetComments> {
  const [rows, count] = await Promise.all([
    db(env).prepare(PUBLISHED_SQL[target.kind]).bind(target.id, limit).all<PublicComment>(),
    db(env).prepare(COUNT_SQL[target.kind]).bind(target.id).first<{ n: number }>(),
  ]);
  return { count: Number(count?.n ?? 0), results: rows.results };
}

export const commentsMemoKey = (t: CommentTarget, limit: number) =>
  (t.kind === 'location' ? `comments/local/${t.id}/${limit}` : `comments/${t.id}/${limit}`);

// A target's comments cached per data centre, shared by the HTML page and API.
// Only in the sizes of MEMO_LIMITS, cut to what was asked: a purge knows them all.
export async function cachedComments(origin: string, env: { DB: unknown }, target: CommentTarget, limit: number): Promise<TargetComments> {
  const size = MEMO_LIMITS.find((l) => l >= limit) ?? API_COMMENTS_MAX;
  const got = await memo(origin, commentsMemoKey(target, size), API_TTL, () => targetComments(env, target, size));
  return { count: got.count, results: got.results.slice(0, limit) };
}

// GET /api/v1/stations/{id}/comments and /api/v1/locations/{id}/comments
// (?limit=N), and the MCP tool get_comments: the published comments, newest
// first. The caller follows aliases first (src/index.ts).
export async function commentsBody(origin: string, env: { DB: unknown }, target: CommentTarget, limitRaw: string | null) {
  const n = Number(limitRaw ?? 20);
  const limit = Number.isInteger(n) && n >= 1 && n <= API_COMMENTS_MAX ? n : 20;
  const got = await cachedComments(origin, env, target, limit);
  return {
    ...(target.kind === 'location' ? { location: target.id } : { station: target.id }),
    count: got.count,
    url: `${SITE}${targetPath('pt', target)}${anchor}`,
    results: got.results.map((c) => ({
      id: c.id, author: c.author, text: c.body, created_at: c.created_at,
      // `id` and `evse` as in the station's `points`.
      ...(target.kind === 'station' ? { socket: c.point_id ? { id: c.point_id, evse: c.evse_id ?? null } : null } : {}),
    })),
  };
}

const MEMO_LIMITS = [3, 20, PAGE_COMMENTS];

// The same memos by URL, to purge in every data centre when comments move with
// a merge or a redrawn location (src/aliases.ts, src/locationaliases.ts).
export const commentUrls = (...targets: CommentTarget[]): string[] =>
  targets.flatMap((t) => MEMO_LIMITS.map((l) => memoUrl(SITE, commentsMemoKey(t, l))));

// The memo in this data centre, for the limits the postos site, the default
// API and the HTML page use; other data centres see the change within API_TTL.
async function purge(origin: string, target: CommentTarget) {
  if (typeof caches === 'undefined') return;
  await Promise.all(MEMO_LIMITS.map((l) => caches.default.delete(memoUrl(origin, commentsMemoKey(target, l))).catch(() => false)));
}

// --- texts ---

const T = {
  pt: {
    heading: 'Comentários',
    intro: {
      station: 'O que é útil saber sobre este posto: acesso, horário, estado das tomadas, onde estacionar.',
      location: 'O que é útil saber sobre este local: como lá chegar, a entrada, o horário, onde estacionar. Para falar de um posto ou de uma tomada, comenta na página do posto.',
    },
    socketLabel: 'É sobre uma tomada? (opcional)', socketAny: 'Posto em geral', socket: 'Tomada',
    closed: 'Este local já não aceita comentários novos: comenta na página de um dos postos ou do local que o substituiu.',
    none: 'Ainda não há comentários.',
    more: (n: number) => `Há mais ${n} comentário${n === 1 ? '' : 's'} mais antigo${n === 1 ? '' : 's'}.`,
    write: 'O teu comentário', send: 'Comentar',
    rules: (terms: string) => `Até ${COMMENT_MAX} caracteres, texto simples. Enquanto não tiveres um comentário publicado, um moderador vê-o antes de aparecer. Regras nas <a href="${terms}#comentarios">condições</a>.`,
    signIn: 'Precisas de entrar com a conta do OpenStreetMap para comentar ou denunciar.',
    report: 'Denunciar', by: (a: string, d: string) => `${a} · ${d}`,
    posted: 'Comentário publicado.',
    pending: 'Recebido. Como esta conta ainda não tem comentários publicados, um moderador vê-o antes de aparecer. Podes acompanhá-lo em «Os meus comentários».',
    reported: 'Obrigado. Um moderador vai ver o comentário.',
    errors: {
      empty: `Escreve entre 1 e ${COMMENT_MAX} caracteres.`,
      limit: `Já fizeste ${COMMENTS_PER_DAY} comentários nas últimas 24 horas. Volta mais tarde.`,
      rate: 'Demasiados comentários seguidos. Tenta outra vez daqui a um minuto.',
      station: 'Este posto não aceita comentários.',
      local: 'Este local não aceita comentários.',
      socket: 'A tomada escolhida não é deste posto.',
    } as Record<string, string>,
    mineTitle: 'Os meus comentários',
    mineIntro: 'Todos os teus comentários, o mais recente primeiro. Apagar é definitivo.',
    mineNone: 'Ainda não fizeste nenhum comentário.',
    delete: 'Apagar', deleted: 'Comentário apagado.',
    status: { pending: 'À espera de moderação', published: 'Publicado', reported: 'Escondido: denunciado, à espera de moderação', hidden: 'Escondido por um moderador' } as Record<string, string>,
    adminTag: 'Comentário', recentIntro: 'Os mais recentes, para ver o que entrou sem passar pela fila. Os que esperam decisão estão em «Por tratar».', recentNone: 'Ainda não há comentários publicados.',
    hideWhat: 'O comentário deixa de aparecer no site.',
    approve: 'Publicar', keep: 'Manter (apaga as denúncias)', hide: 'Esconder',
    accept: 'Aceitar resposta', accepted: 'Resposta aceite',
    answerResult: {
      ok: 'Resposta aceite.',
      ja: 'Esta resposta já estava aceite.',
      sem: 'Não foi aceite: este posto não tem pergunta aberta, ou não foi possível confirmar.',
      local: 'Só respostas a postos podem ser aceites.',
      estado: 'O comentário tem de estar publicado para ser aceite.',
      nao: 'Comentário não encontrado.',
      erro: 'Não foi possível aceitar a resposta. Tenta outra vez.',
    } as Record<string, string>,
    firstOf: 'Primeiro comentário da conta', reports: (n: number) => `${n} denúncia${n === 1 ? '' : 's'}`,
    decided: 'Feito.', notDecided: 'O comentário continua escondido: o posto dele já não tem página.', target: { station: 'Posto', location: 'Local' }, noPage: 'já não tem página',
  },
  en: {
    heading: 'Comments',
    intro: {
      station: 'What is useful to know about this station: access, opening hours, state of the sockets, where to park.',
      location: 'What is useful to know about this location: how to get there, the entrance, opening hours, where to park. To talk about one station or socket, comment on the station’s page.',
    },
    socketLabel: 'Is it about a socket? (optional)', socketAny: 'Station in general', socket: 'Socket',
    closed: 'This location no longer takes new comments: comment on the page of one of the stations or of the location that replaced it.',
    none: 'No comments yet.',
    more: (n: number) => `There ${n === 1 ? 'is' : 'are'} ${n} older comment${n === 1 ? '' : 's'}.`,
    write: 'Your comment', send: 'Comment',
    rules: (terms: string) => `Up to ${COMMENT_MAX} characters, plain text. Until you have a published comment, a moderator sees it before it shows. Rules in the <a href="${terms}#comentarios">terms</a>.`,
    signIn: 'You need to sign in with your OpenStreetMap account to comment or report.',
    report: 'Report', by: (a: string, d: string) => `${a} · ${d}`,
    posted: 'Comment published.',
    pending: 'Received. As this account has no published comment yet, a moderator sees it before it shows. You can follow it in “My comments”.',
    reported: 'Thank you. A moderator will look at the comment.',
    errors: {
      empty: `Write between 1 and ${COMMENT_MAX} characters.`,
      limit: `You made ${COMMENTS_PER_DAY} comments in the last 24 hours. Come back later.`,
      rate: 'Too many comments in a row. Try again in a minute.',
      station: 'This station does not take comments.',
      local: 'This location does not take comments.',
      socket: 'The selected socket is not of this station.',
    } as Record<string, string>,
    mineTitle: 'My comments',
    mineIntro: 'All your comments, newest first. Deleting is final.',
    mineNone: 'You have not made any comment yet.',
    delete: 'Delete', deleted: 'Comment deleted.',
    status: { pending: 'Waiting for moderation', published: 'Published', reported: 'Hidden: reported, waiting for moderation', hidden: 'Hidden by a moderator' } as Record<string, string>,
    adminTag: 'Comment', recentIntro: 'The latest, to see what came in without going through the queue. Those waiting for a decision are in “To do”.', recentNone: 'No published comments yet.',
    hideWhat: 'The comment no longer shows on the site.',
    approve: 'Publish', keep: 'Keep (deletes the reports)', hide: 'Hide',
    accept: 'Accept answer', accepted: 'Answer accepted',
    answerResult: {
      ok: 'Answer accepted.',
      ja: 'This answer was already accepted.',
      sem: 'Not accepted: this station has no open question, or it could not be checked.',
      local: 'Only answers on stations can be accepted.',
      estado: 'The comment must be published to be accepted.',
      nao: 'Comment not found.',
      erro: 'Could not accept the answer. Try again.',
    } as Record<string, string>,
    firstOf: 'Account’s first comment', reports: (n: number) => `${n} report${n === 1 ? '' : 's'}`,
    decided: 'Done.', notDecided: 'The comment stays hidden: its station no longer has a page.', target: { station: 'Station', location: 'Location' }, noPage: 'no longer has a page',
  },
};

export const day = (lang: Lang, iso: string) =>
  new Date(iso).toLocaleDateString(lang === 'pt' ? 'pt-PT' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Lisbon' });

// --- the section on the page ---

export interface SectionOptions {
  // ?comentario=, the result of a post.
  msg?: string | null;
  // A station's sockets, to say which one the comment is about, and the one
  // asked for with ?tomada= (its point id or compact EVSE code).
  points?: PointRow[];
  socket?: string | null;
  // A dissolved location: what it has shows, nothing new goes in.
  closed?: boolean;
}

function socketPart(lang: Lang, c: PublicComment): string {
  if (!c.point_id) return '';
  const code = `${T[lang].socket} <code>${esc(c.evse_id ?? c.point_id)}</code>`;
  return ` · ${c.evse_compact ? `<a href="${esc(socketAnchor(c.evse_compact))}">${code}</a>` : code}`;
}

// The section on a station's or location's page. The page is public and
// cached, so it is the same for everyone: the form posts and the Worker sends
// anyone not signed in to the OSM sign-in. ?comentario= after a post is a fresh URL.
export function commentsSection(lang: Lang, target: CommentTarget, got: TargetComments, opts: SectionOptions = {}): string {
  const { msg = null, points = [], socket = null, closed = false } = opts;
  if (closed && !got.count) return '';
  const t = T[lang];
  const notice = msg === 'ok' ? t.posted : msg === 'pendente' ? t.pending : msg === 'denuncia' ? t.reported : null;
  const err = msg && Object.hasOwn(t.errors, msg) ? t.errors[msg] : null;
  const items = got.results.map((c) => `<li class="comment" id="c-${esc(c.id)}">
        <p class="comment-meta"><span lang="">${esc(c.author)}</span> · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time>${socketPart(lang, c)}</p>
        <p class="comment-body" lang="">${esc(c.body)}</p>
        <form method="post" action="${COMMENT_REPORT}" class="comment-report"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><button type="submit" class="link-button">${t.report}</button></form>
      </li>`);
  const older = got.count - got.results.length;
  const chosen = socket ? points.find((p) => p.point_id === socket || p.evse_compact === socket)?.point_id : undefined;
  const socketSelect = points.length
    ? `
      <label for="comentario-tomada">${t.socketLabel}</label>
      <select id="comentario-tomada" name="tomada">
        <option value="">${t.socketAny}</option>
        ${points.map((p) => `<option value="${esc(p.point_id)}"${p.point_id === chosen ? ' selected' : ''}>${esc(socketOptionLabel(lang, p))}</option>`).join('\n        ')}
      </select>`
    : '';
  const form = closed
    ? `<p class="hint">${t.closed}</p>`
    : `<form method="post" action="${COMMENT_SUBMIT}" class="comment-form">
      <input type="hidden" name="lang" value="${lang}">
      <input type="hidden" name="${target.kind === 'location' ? 'local' : 'posto'}" value="${esc(target.id)}">
      <p class="hint">${t.intro[target.kind]}</p>${socketSelect}
      <label for="comentario-texto">${t.write}</label>
      <textarea id="comentario-texto" name="texto" rows="4" maxlength="${COMMENT_MAX}" required></textarea>
      <p class="hint">${t.rules(termsPath(lang))} ${t.signIn}</p>
      <p><button type="submit" class="button">${t.send}</button></p>
    </form>`;
  return `<section class="card comments" id="comentarios" aria-labelledby="comentarios-h">
    <h2 id="comentarios-h">${t.heading}${got.count ? ` <span class="muted">(${got.count})</span>` : ''}</h2>
    ${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}${err ? `<p class="notice" role="alert">${esc(err)}</p>` : ''}
    ${items.length ? `<ol class="comment-list" role="list">\n      ${items.join('\n      ')}\n    </ol>` : `<p class="muted">${t.none}</p>`}
    ${older > 0 ? `<p class="hint">${t.more(older)}</p>` : ''}
    ${form}
  </section>`;
}

// --- writing ---

const redirect = (location: string) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) => new Response(body, { status, headers: { 'cache-control': 'no-store' } });
const backTo = (lang: Lang, target: CommentTarget, q: string) => `${targetPath(lang, target)}?comentario=${q}${anchor}`;
const loginTo = (next: string) => redirect(`/auth/osm/login?next=${encodeURIComponent(next)}`);

async function formOf(request: Request): Promise<FormData | null> {
  try { return await request.formData(); } catch { return null; }
}

// Where a new comment goes. A station with a public page or an active
// location; one that merged or was redrawn while the form was open sends it to
// the one that took its place, where its other comments went. Station aliases
// stay one hop (src/aliases.ts and the import repoint them), and so do the
// locations' (src/locationaliases.ts); older chains are followed up to
// MAX_REDRAWN. Null when there is no such target, or it takes no comments.
export const MAX_REDRAWN = 5;
const OPEN_TARGET_SQL = {
  station:
    `SELECT s.id FROM stations s
      WHERE s.id = COALESCE((SELECT new_id FROM station_aliases WHERE old_id = ?1), ?1)
        AND s.status IN ${PUBLIC_SQL}`,
  location:
    `WITH RECURSIVE hops (id, n) AS (
       SELECT ?1, 0
       UNION ALL
       SELECT a.new_id, h.n + 1 FROM hops h CROSS JOIN location_aliases a ON a.old_id = h.id WHERE h.n < ${MAX_REDRAWN}
     )
     SELECT l.id FROM hops CROSS JOIN locations l ON l.id = hops.id
      WHERE l.status = 'active' ORDER BY hops.n LIMIT 1`,
};
async function openTarget(env: { DB: unknown }, t: CommentTarget): Promise<CommentTarget | null> {
  const r = await db(env).prepare(OPEN_TARGET_SQL[t.kind]).bind(t.id).first<{ id: string }>();
  return r ? { kind: t.kind, id: r.id } : null;
}

// The check above is a read: a merge (hourly, from the import) or a rejection
// may land before the write, and a comment on a station without a page would
// be lost. The INSERT checks the target again, and decides there whether the
// account publishes directly (?6: its role does; otherwise a published
// comment), so hiding its last one meanwhile counts. With ?8, a time, not when the
// account has said the same there since: two requests at once are one comment.
const STATUS_SQL =
  `CASE WHEN ?6 OR EXISTS (SELECT 1 FROM comments WHERE user_id = ?4 AND status = 'published') THEN 'published' ELSE 'pending' END`;
const INSERT_SQL = {
  station:
    `INSERT INTO comments (id, station_id, point_id, user_id, body, status, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ${STATUS_SQL}, ?7
      WHERE EXISTS (SELECT 1 FROM stations WHERE id = ?2 AND status IN ${PUBLIC_SQL})
        AND NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?2)
        AND (SELECT COUNT(*) FROM comments WHERE user_id = ?4 AND created_at > ?9) < ?10
        AND (?8 IS NULL OR NOT EXISTS (
          SELECT 1 FROM comments WHERE user_id = ?4 AND created_at > ?8 AND body = ?5 AND station_id = ?2 AND status IN ('pending', 'published')))
     RETURNING status`,
  location:
    `INSERT INTO comments (id, location_id, point_id, user_id, body, status, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ${STATUS_SQL}, ?7
      WHERE EXISTS (SELECT 1 FROM locations WHERE id = ?2 AND status = 'active')
        AND (SELECT COUNT(*) FROM comments WHERE user_id = ?4 AND created_at > ?8) < ?9
     RETURNING status`,
};

// What became of a new comment. `target`: where it went, or would have gone.
export type Posted =
  | { id: string; status: 'published' | 'pending'; target: CommentTarget }
  | { error: 'target' | 'empty' | 'socket' | 'limit'; target: CommentTarget };

// Everything after who is writing, the same for the page's form and the API: the
// target, the text, the daily cap, and whether a moderator sees it first. `once`:
// the same text again on the same station within a day is not another comment.
async function postComment(
  env: { DB: unknown }, origin: string, user: SessionUser, asked: CommentTarget, text: unknown, socket: string, now: Date, once = false,
): Promise<Posted> {
  const target = await openTarget(env, asked);
  if (!target) return { error: 'target', target: asked };
  const body = cleanBody(text);
  if (!body) return { error: 'empty', target };
  let pointId: string | null = null;
  if (socket) {
    const has = await db(env).prepare(`SELECT 1 AS ok FROM evses WHERE station_id = ? AND point_id = ?`)
      .bind(target.id, socket).first<{ ok: number }>();
    if (has) pointId = socket;
    else if (target.id === asked.id) return { error: 'socket', target };
    // On a station that merged meanwhile the socket may have another id: the
    // one there with the same EVSE code, or else no socket, as the merge does
    // with the older comments (src/merge.ts).
    else {
      pointId = (await db(env).prepare(
        `SELECT CASE WHEN COUNT(*) = 1 THEN MIN(n.point_id) END AS point_id
           FROM evses o CROSS JOIN evses n ON n.station_id = ?2 AND n.evse_compact = o.evse_compact
          WHERE o.station_id = ?1 AND o.point_id = ?3`,
      ).bind(asked.id, target.id, socket).first<{ point_id: string | null }>())?.point_id ?? null;
    }
  }
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const mine = await db(env).prepare(
    `SELECT COUNT(*) AS today FROM comments WHERE user_id = ? AND created_at > ?`,
  ).bind(user.id, since).first<{ today: number }>();
  if (Number(mine?.today ?? 0) >= COMMENTS_PER_DAY) return { error: 'limit', target };
  const id = crypto.randomUUID();
  const done = await db(env).prepare(INSERT_SQL[target.kind])
    .bind(
      id, target.id, pointId, user.id, body, user.role !== 'contributor' ? 1 : 0, now.toISOString(),
      ...(target.kind === 'station' ? [once ? since : null, since, COMMENTS_PER_DAY] : [since, COMMENTS_PER_DAY]),
    )
    .first<{ status: string }>();
  if (!done) {
    const after = await db(env).prepare(
      `SELECT COUNT(*) AS today FROM comments WHERE user_id = ? AND created_at > ?`,
    ).bind(user.id, since).first<{ today: number }>();
    return Number(after?.today ?? 0) >= COMMENTS_PER_DAY
      ? { error: 'limit', target }
      : { error: 'target', target };
  }
  const status = done.status === 'published' ? 'published' : 'pending';
  if (status === 'published') await purge(origin, target);
  return { id, status, target };
}

// POST /comentarios: `posto` (and `tomada`, one of its sockets) or `local`.
// A comment never earns answer points here: only a moderator accepting it as
// an answer does (acceptCommentAnswer).
export async function submitComment(request: Request, env: AuthEnv & RateEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const field = (name: string) => String(form.get(name) ?? '').trim().slice(0, 128);
  const [station, location] = [field('posto'), field('local')];
  if (Boolean(station) === Boolean(location)) return noStore('bad request', 400);
  const asked: CommentTarget = location ? { kind: 'location', id: location } : { kind: 'station', id: station };
  const socket = asked.kind === 'station' ? field('tomada') : '';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(`${targetPath(lang, asked)}${socket ? `?tomada=${encodeURIComponent(socket)}` : ''}${anchor}`);
  if (!(await allowed(env.FEEDBACK_LIMIT, commentKey(clientIp(request)))) || !(await allowed(env.FEEDBACK_LIMIT, commentKey(user.id)))) {
    return redirect(backTo(lang, asked, 'rate'));
  }
  const r = await postComment(env, new URL(request.url).origin, user, asked, form.get('texto'), socket, now);
  if (!('error' in r)) return redirect(backTo(lang, r.target, r.status === 'published' ? 'ok' : 'pendente'));
  return redirect(backTo(lang, r.target, r.error !== 'target' ? r.error : asked.kind === 'location' ? 'local' : 'station'));
}

// POST /api/v1/stations/{id}/comments { text }: how the Android app answers a
// question, with a token that may (src/tokens.ts). The same as the form, but for
// a repeat: a phone that lost the answer on the way sends the text again, and
// gets the comment it had already made.
const commentKey = (who: string | null) => who && `comment:${who}`;
const MAX_JSON = 16 * 1024; // COMMENT_MAX characters, escaped
const API_ERRORS = {
  target: [404, 'bad_target'], empty: [400, 'bad_text'], socket: [400, 'bad_target'], limit: [429, 'daily_limit'],
} as const;
export async function commentByApi(request: Request, env: AuthEnv & RateEnv, id: string, now = new Date()): Promise<Response> {
  const answer = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
  // Before anything is read: a token that is no good costs a query too.
  if (!(await allowed(env.FEEDBACK_LIMIT, commentKey(clientIp(request))))) return answer(429, { error: 'too_fast' });
  const caller = await apiCaller(request, env, COMMENT_SCOPE, now);
  if ('error' in caller) return answer(caller.status, { error: caller.error });
  const { user } = caller;
  if (!(await allowed(env.FEEDBACK_LIMIT, commentKey(user.id)))) return answer(429, { error: 'too_fast' });
  let sent: unknown;
  try {
    const raw = await readCappedText(request, MAX_JSON);
    if (raw === null) return answer(413, { error: 'payload_too_large' });
    sent = JSON.parse(raw);
  } catch { return answer(400, { error: 'bad_body' }); }
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) return answer(400, { error: 'bad_body' });
  const { text } = sent as { text?: unknown };
  const asked: CommentTarget = { kind: 'station', id };
  const body = cleanBody(text);
  if (!body) return answer(400, { error: 'bad_text' });
  try {
    const repeated = async () => {
      const c = await db(env).prepare(
        `SELECT id, status, station_id FROM comments
          WHERE user_id = ?1 AND created_at > ?2 AND body = ?3 AND status IN ('pending', 'published')
            AND station_id = COALESCE((SELECT new_id FROM station_aliases WHERE old_id = ?4), ?4)
          LIMIT 1`,
      ).bind(user.id, new Date(now.getTime() - 24 * 3600 * 1000).toISOString(), body, id)
        .first<{ id: string; status: string; station_id: string }>();
      return c && answer(200, { id: c.id, status: c.status, station: c.station_id });
    };
    const before = await repeated();
    if (before) return before;
    const r = await postComment(env, new URL(request.url).origin, user, asked, body, '', now, true);
    if (!('error' in r)) return answer(201, { id: r.id, status: r.status, station: r.target.id });
    // The same one may have got there first, sent twice at once.
    const meanwhile = await repeated();
    if (meanwhile) return meanwhile;
    const [status, error] = API_ERRORS[r.error];
    return answer(status, { error });
  } catch (e) {
    // The database refused: its daily limit, most likely. Nothing was kept.
    console.error('comment:', e instanceof Error ? e.message : e);
    return answer(503, { error: 'unavailable' });
  }
}

// POST /comentarios/denunciar
export async function reportComment(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const id = String(form.get('comentario') ?? '');
  if (!UUID.test(id)) return noStore('bad request', 400);
  const c = await db(env).prepare(`SELECT station_id, location_id, user_id, status FROM comments WHERE id = ?`).bind(id.toLowerCase())
    .first<TargetRow & { user_id: string; status: string }>();
  if (!c) return noStore('not found', 404);
  const target = targetOf(c);
  const here = `${targetPath(lang, target)}${anchor}`;
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(here);
  if (c.status === 'published' && user.id !== c.user_id) {
    let hidden: TargetRow | null;
    if (canModerate(user.role)) {
      hidden = await decideOne(env, id.toLowerCase(), 'hidden', user.id, now);
    } else {
      const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
      const recent = await db(env).prepare(
        `SELECT COUNT(*) AS n FROM comment_reports WHERE user_id = ? AND reported_at > ?`,
      ).bind(user.id, since).first<{ n: number }>();
      if (Number(recent?.n ?? 0) >= REPORTS_PER_DAY) return redirect(backTo(lang, target, 'denuncia'));
      await db(env).prepare(
        `INSERT INTO comment_reports (comment_id, user_id, reported_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      ).bind(id.toLowerCase(), user.id, now.toISOString()).run();
      hidden = await db(env).prepare(
        `UPDATE comments SET status = 'reported'
          WHERE id = ?1 AND status = 'published'
            AND (SELECT COUNT(*) FROM comment_reports WHERE comment_id = ?1) >= ${REPORTS_TO_HIDE}
          RETURNING station_id, location_id`,
      ).bind(id.toLowerCase()).first<TargetRow>();
    }
    await purge(new URL(request.url).origin, hidden ? targetOf(hidden) : target);
  }
  return redirect(backTo(lang, target, 'denuncia'));
}

// Returns where the comment was when it was decided (a merge or a redraw may have
// moved it since it was read), whose cached copies go; null when nothing changed.
async function decideOne(
  env: { DB: unknown }, id: string, to: 'published' | 'hidden', by: string, now: Date,
): Promise<TargetRow | null> {
  // A point awarded at submit by the old Worker is not an accepted answer:
  // remove it when a pending comment is published, so only acceptance awards.
  if (to === 'published') {
    await db(env).prepare(
      `DELETE FROM points WHERE reason = 'answer' AND comment_id = ?
         AND EXISTS (SELECT 1 FROM comments WHERE id = ? AND status = 'pending')`,
    ).bind(id, id).run();
  }
  // Never published on a station without a page: rejecting one hides its
  // comments, and a form open since before must not undo that.
  const done = await db(env).prepare(
    `UPDATE comments SET status = ?1, decided_by = ?2, decided_at = ?3
      WHERE id = ?4 AND (?1 = 'hidden' OR station_id IS NULL
        OR EXISTS (SELECT 1 FROM stations s WHERE s.id = comments.station_id AND s.status IN ${PUBLIC_SQL}))
      RETURNING station_id, location_id`,
  ).bind(to, by, now.toISOString(), id).first<TargetRow>();
  if (to === 'published' && done) {
    await db(env).prepare('DELETE FROM comment_reports WHERE comment_id = ?').bind(id).run();
  }
  return done;
}

// --- lists of comments on any target («Os meus comentários», moderation) ---

interface ListedTarget extends TargetRow {
  target_name: string | null; station_status: string | null; point_id: string | null; evse_id: string | null;
}
// Each join is a primary key lookup per comment listed.
const TARGET_COLS = `c.station_id, c.location_id, COALESCE(s.name, l.name) AS target_name, s.status AS station_status, c.point_id, e.evse_id`;
const TARGET_JOINS = `LEFT JOIN stations s ON s.id = c.station_id
       LEFT JOIN locations l ON l.id = c.location_id
       LEFT JOIN evses e ON e.station_id = c.station_id AND e.point_id = c.point_id`;

// «Posto: X · Tomada Y», linked to the comments on the target's page. A
// rejected manual station has no page to link to.
function targetLine(lang: Lang, c: ListedTarget, attrs = ''): string {
  const t = T[lang];
  const target = targetOf(c);
  const name = esc(c.target_name ?? target.id);
  const open = target.kind === 'location' || (c.station_status !== null && isPublic({ status: c.station_status }));
  return `<strong>${t.target[target.kind]}:</strong> ${open ? `<a href="${targetPath(lang, target)}${anchor}"${attrs}>${name}</a>` : `${name} (${t.noPage})`}`
    + (c.point_id ? ` · ${t.socket} <code>${esc(c.evse_id ?? c.point_id)}</code>` : '');
}

// --- «Os meus comentários» ---

interface MineRow extends ListedTarget { id: string; body: string; status: string; created_at: string }

export async function myCommentsHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(myCommentsPath(lang))}`, 'cache-control': 'no-store' } });
  const t = T[lang];
  const { results } = await db(env).prepare(
    `SELECT c.id, ${TARGET_COLS}, c.body, c.status, c.created_at
       FROM comments c ${TARGET_JOINS}
      WHERE c.user_id = ? AND c.status <> 'deleted' ORDER BY c.created_at DESC LIMIT 500`,
  ).bind(user.id).all<MineRow>();
  const ok = new URL(request.url).searchParams.get('apagado');
  const parts = [`<h1>${t.mineTitle}</h1>`, `<p>${t.mineIntro}</p>`];
  if (ok) parts.push(`<p class="notice" role="status">${t.deleted}</p>`);
  if (!results.length) parts.push(`<p class="muted">${t.mineNone}</p>`);
  for (const c of results) {
    parts.push(`<article class="lost-item comment">
<p class="comment-meta">${targetLine(lang, c)} · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time> · <strong>${esc(t.status[c.status] ?? c.status)}</strong></p>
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
      `UPDATE comments SET status = 'deleted', body = '' WHERE id = ? AND user_id = ? AND status <> 'deleted' RETURNING station_id, location_id`,
    ).bind(id.toLowerCase(), user.id).first<TargetRow>();
    if (c) {
      await db(env).prepare('DELETE FROM comment_reports WHERE comment_id = ?').bind(id.toLowerCase()).run();
      await purge(new URL(request.url).origin, targetOf(c));
    }
  }
  return redirect(`${myCommentsPath(lang)}?apagado=1`);
}

// --- moderation ---

export interface OpenRow extends ListedTarget {
  id: string; author: string; body: string;
  status: string; created_at: string; reports: number;
  answer_accepted_at: string | null;
}

// Only the open ones, by the partial index comments_open.
export const OPEN_SQL =
  `SELECT c.id, ${TARGET_COLS}, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.status, c.created_at,
          (SELECT COUNT(*) FROM comment_reports r WHERE r.comment_id = c.id) AS reports, c.answer_accepted_at
     FROM comments c JOIN users u ON u.id = c.user_id
       ${TARGET_JOINS}
    WHERE c.status IN ('pending', 'reported')
    ORDER BY c.created_at
    LIMIT ${ADMIN_ROWS}`;
export const RECENT_SQL =
  `SELECT c.id, ${TARGET_COLS}, COALESCE(u.pseudonym, u.osm_name) AS author, c.body, c.status, c.created_at, 0 AS reports, c.answer_accepted_at
     FROM comments c JOIN users u ON u.id = c.user_id
       ${TARGET_JOINS}
    WHERE c.status = 'published'
    ORDER BY c.created_at DESC
    LIMIT ${ADMIN_ROWS}`;

function adminItem(lang: Lang, c: OpenRow): string {
  const t = T[lang];
  const button = (to: string, label: string, cls: string) =>
    `<form method="post" action="${COMMENT_DECIDE}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><input type="hidden" name="para" value="${to}"><button type="submit" class="${cls}">${label}</button></form>`;
  const accept = c.status === 'published' && c.station_id !== null
    ? c.answer_accepted_at
      ? `<strong>${t.accepted}</strong>`
      : `<form method="post" action="${COMMENT_ACCEPT}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="comentario" value="${esc(c.id)}"><button type="submit" class="button secondary">${t.accept}</button></form>`
    : '';
  const what = c.status === 'pending' ? t.firstOf : c.status === 'reported' ? t.reports(Number(c.reports)) : '';
  return `<article class="lost-item comment">
<p class="comment-meta">${targetLine(lang, c, ' target="_blank" rel="noopener"')} · <span lang="">${esc(c.author)}</span> · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time>${what ? ` · <strong>${what}</strong>` : ''}</p>
<p class="comment-body" lang="">${esc(c.body)}</p>
<div class="actions">${c.status === 'published' ? accept : button('published', c.status === 'pending' ? t.approve : t.keep, 'button')}${dangerDrawer(lang, t.hide, t.hideWhat, button('hidden', t.hide, 'button danger'))}</div>
</article>`;
}

// The comments waiting for a decision, as lines of «Por tratar».
export async function openComments(env: { DB: unknown }): Promise<OpenRow[]> {
  return (await db(env).prepare(OPEN_SQL).all<OpenRow>()).results;
}
export function commentRows(lang: Lang, rows: OpenRow[]): InboxRow[] {
  const t = T[lang];
  return rows.map((c) => ({
    kind: 'comentarios', tag: t.adminTag, title: `<span lang="">${esc(c.author)}</span>`, at: c.created_at,
    meta: `${c.status === 'pending' ? t.firstOf : t.reports(Number(c.reports))} · ${esc(c.target_name ?? targetOf(c).id)}`,
    body: adminItem(lang, c),
  }));
}

export function commentNotes(lang: Lang, q: URLSearchParams): string[] {
  const t = T[lang];
  const done = q.get('feito');
  const answer = q.get('resposta') ?? '';
  return [
    done === '0' ? `<p class="notice" role="alert">${t.notDecided}</p>` : done ? `<p class="notice ok" role="status">${t.decided}</p>` : '',
    Object.hasOwn(t.answerResult, answer)
      ? `<p class="notice${answer === 'ok' ? ' ok' : ''}" role="${answer === 'ok' || answer === 'ja' ? 'status' : 'alert'}">${esc(t.answerResult[answer])}</p>` : '',
  ].filter(Boolean);
}

// /admin/comentarios: the latest published ones, in «Administração».
export async function commentsAdminHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(commentsAdminPath(lang))}`, 'cache-control': 'no-store' } });
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const t = T[lang];
  const recent = await db(env).prepare(RECENT_SQL).all<OpenRow>();
  const title = modLabels(lang).tabs.comments;
  const parts = [
    modNav(lang, 'comments'),
    `<h1>${title}</h1>`,
    ...commentNotes(lang, new URL(request.url).searchParams),
    `<p>${t.recentIntro}</p>`,
    recent.results.length ? recent.results.map((c) => adminItem(lang, c)).join('\n') : `<p class="muted">${t.recentNone}</p>`,
  ];
  return page(lang, layout({
    lang, title: `${title} · ${BRAND}`, description: title, noindex: true,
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
  const c = await db(env).prepare('SELECT station_id, location_id FROM comments WHERE id = ?').bind(id.toLowerCase()).first<TargetRow>();
  let applied = true;
  if (c) {
    const done = await decideOne(env, id.toLowerCase(), to, user.id, now);
    applied = done !== null;
    await purge(new URL(request.url).origin, targetOf(done ?? c));
  }
  return redirect(`${commentsAdminPath(lang)}?feito=${applied ? 1 : 0}`);
}

// Is something still asked about this station? Also on the old ids that alias to
// it: the questions of a station merged by hand follow it only in the next import.
async function hasQuestion(env: { DB: unknown }, stationId: string): Promise<boolean> {
  const { results } = await db(env).prepare(
    `WITH target(id) AS (
       SELECT COALESCE((SELECT new_id FROM station_aliases WHERE old_id = ?1), ?1)
     )
     SELECT questions FROM stations WHERE id IN (
       SELECT id FROM target
       UNION
       SELECT old_id FROM station_aliases WHERE new_id = (SELECT id FROM target))`,
  ).bind(stationId).all<{ questions: string | null }>();
  return results.some((r) => openQuestions(r.questions).length > 0);
}

// POST /admin/comentarios/aceitar: a moderator accepts a published comment on
// a station as the answer to an open question. Only now does it earn its point.
export async function acceptCommentAnswer(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(commentsAdminPath(lang));
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = String(form.get('comentario') ?? '');
  if (!UUID.test(id)) return noStore('bad request', 400);
  const cid = id.toLowerCase();
  const back = (r: string) => redirect(`${commentsAdminPath(lang)}?resposta=${r}`);
  const c = await db(env).prepare(
    'SELECT station_id, location_id, status, answer_accepted_at FROM comments WHERE id = ?',
  ).bind(cid).first<{ station_id: string | null; location_id: string | null; status: string; answer_accepted_at: string | null }>();
  if (!c) return back('nao');
  if (c.station_id === null || c.location_id !== null) return back('local');
  if (c.status !== 'published') return back('estado');
  if (c.answer_accepted_at !== null) return back('ja');
  if (!(await hasQuestion(env, c.station_id))) return back('sem');
  try {
    await awardAnswer(env.DB as unknown as PointsDb, cid, now);
  } catch (e) {
    console.error('accept answer:', e instanceof Error ? e.message : e);
    return back('erro');
  }
  const done = await db(env).prepare(
    `UPDATE comments SET answer_accepted_at = ?1, answer_accepted_by = ?2
      WHERE id = ?3 AND status = 'published' AND station_id IS NOT NULL AND answer_accepted_at IS NULL
      RETURNING id`,
  ).bind(now.toISOString(), user.id, cid).first<{ id: string }>();
  return back(done ? 'ok' : 'ja');
}

// From the cron: deleted comments leave once they no longer count for the
// daily cap. Few rows (comments_user does not cover status, but the deleted
// ones are what an account deleted in a day at most).
export async function purgeDeleted(env: { DB: unknown }, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  await db(env).prepare(`DELETE FROM comments WHERE status = 'deleted' AND created_at < ?`).bind(before).run();
}
