// «Por tratar» (/admin/fila, /en/admin/queue): everything that waits for a
// moderator, in one list (Docs/arquitetura.md, *Moderação*). Removal requests
// come first, the rest from the oldest to the newest, each a line that opens in
// place with its own forms.
//
// This file only brings the lists together. What each item shows, and what its
// buttons do, stays in the module that owns it: the photos in
// src/moderation.ts, removals in src/takedown.ts, comments in src/comments.ts,
// main photos in src/mains.ts, visitors' flags in src/flags.ts, dissolved and
// redrawn locations in src/dissolved.ts and src/locationaliases.ts, stations in
// src/manualqueue.ts and src/aliases.ts. Their POSTs go back to the page each
// one had before; inboxReturn() brings the moderator to this one instead, with
// the filter they were on.
//
// The total is the number on the bell and on the menu (src/alerts.ts): what is
// still waiting, for everyone, not what is new for one person.
import { currentUser, page, sameOrigin, type AuthEnv } from './auth.ts';
import { missingNotes, missingRows, missingStationsWithPhotos, placeChoice, placeNote, type MissingStation, type PlaceChoice } from './aliases.ts';
import { isMovable, type Movable } from './categories.ts';
import { ADMIN_ROWS, commentNotes, commentRows, openComments, type OpenRow } from './comments.ts';
import { DISSOLVED_LIMIT, dissolvedNotes, dissolvedPhotos, dissolvedRows, type DissolvedPhoto } from './dissolved.ts';
import { FLAG_LIMIT_ROWS, flagNotes, flaggedPhotos, flaggedRows, type Flagged } from './flags.ts';
import { LOCATION_ID } from './locations.ts';
import { REDRAWN_LIMIT, redrawnLocations, redrawnNotes, redrawnRows, type Redrawn } from './locationaliases.ts';
import { LOST_LIMIT, canChoose, lostNotes, lostRows, lostTargets, missingSection, missingTargets, noneSection, type LostTarget } from './mains.ts';
import { QUEUE_LIMIT, manualNotes, manualRows, manualStations, type ManualStation } from './manualqueue.ts';
import { memo, memoDrop, memoGet, memoPut } from './memo.ts';
import { bulkFailures, canModerate, loadQueue, queueNotes, queueRows, queueScript, queueTools, type QueueData } from './moderation.ts';
import { INBOX_KINDS, inboxPath, modLabels, modNav, type InboxKind, type InboxRow } from './modnav.ts';
import { notSame, pairKey, writeLog } from './modlog.ts';
import { BRAND, accountPath, esc, layout, type Lang } from './pages.ts';
import type { PhotoEnv } from './photos.ts';
import { REPORTS_LIMIT, openTakedowns, takedownNotes, takedownRows, takedownsUnknown, type PanelItem, type TakedownEnv } from './takedown.ts';
import { STATION_ID } from './types.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type InboxEnv = TakedownEnv & AuthEnv;

export const NOT_SAME_ACTION = '/admin/nao-e-o-mesmo';

// The list of stations out of the NAP is the only one that reads more than
// what it shows (a few hundred rows), so it is kept for a few minutes. The
// total is kept too, for the bell; this page writes it again on every view.
const MISSING_MEMO = 'inbox-missing';
const TOTAL_MEMO = 'inbox-total';
const TTL = 300;
const PARTIAL_TTL = 60;

export interface Inbox {
  queue: QueueData;
  // null: Panoramax did not answer.
  takedowns: PanelItem[] | null;
  comments: OpenRow[];
  lost: LostTarget[];
  flagged: Flagged[];
  dissolved: DissolvedPhoto[];
  missing: MissingStation[];
  manual: ManualStation[];
  redrawn: Redrawn[];
}

export async function loadInbox(
  env: InboxEnv, origin: string, category: Movable | null = null, fetcher: Fetch = fetch, now = new Date(), cards = true,
): Promise<Inbox> {
  const photos = env as unknown as PhotoEnv;
  const stations = env as unknown as Parameters<typeof missingStationsWithPhotos>[0];
  const [queue, takedowns, comments, lost, flagged, dissolved, missing, manual, redrawn] = await Promise.all([
    loadQueue(photos, category, cards),
    openTakedowns(env, fetcher, now),
    openComments(env),
    lostTargets(photos),
    flaggedPhotos(env),
    dissolvedPhotos(photos),
    memo(origin, MISSING_MEMO, TTL, () => missingStationsWithPhotos(stations)),
    manualStations(env),
    redrawnLocations(env),
  ]);
  // The pairs a moderator said are not the same: read now, never from the memo.
  const [notStation, notLocation] = await Promise.all([
    notSame(env, 'missing', missing.map((r) => r.id)),
    notSame(env, 'redrawn', redrawn.map((r) => r.old_id)),
  ]);
  return {
    queue, takedowns, comments, lost, flagged, dissolved, manual,
    missing: missing.filter((r) => !notStation.has(pairKey(r.id, r.suggest))),
    redrawn: redrawn.filter((r) => !notLocation.has(pairKey(r.old_id, r.new_id))),
  };
}

export function inboxCounts(d: Inbox): Record<InboxKind, number> {
  return {
    remocoes: d.takedowns?.length ?? 0,
    // Every waiting photo, also past the ones the page shows.
    fotos: Object.values(d.queue.counts).reduce((a, b) => a + (b ?? 0), 0) + d.flagged.length + d.dissolved.length,
    comentarios: d.comments.length,
    // A target with no other photo is not waiting for anyone.
    principal: d.lost.filter(canChoose).length,
    postos: d.missing.length + d.manual.length + d.redrawn.length,
  };
}
// True when any source in this kind hit its display limit: the true count may
// be higher, so chips show "N+" instead of a misleading exact number.
export function inboxCapped(d: Inbox): Record<InboxKind, boolean> {
  return {
    remocoes: d.takedowns !== null && d.takedowns.length >= REPORTS_LIMIT,
    fotos: d.flagged.length >= FLAG_LIMIT_ROWS || d.dissolved.length >= DISSOLVED_LIMIT,
    comentarios: d.comments.length >= ADMIN_ROWS,
    principal: d.lost.length >= LOST_LIMIT,
    postos: d.manual.length >= QUEUE_LIMIT || d.redrawn.length >= REDRAWN_LIMIT,
  };
}
const sum = (c: Record<InboxKind, number>) => INBOX_KINDS.reduce((n, k) => n + c[k], 0);

export interface InboxTotal {
  total: number;
  // True when Panoramax did not answer or a list hit its display limit: the
  // real total may be higher.
  partial?: boolean;
}

function totalOf(d: Inbox): InboxTotal {
  const total = sum(inboxCounts(d));
  const capped = inboxCapped(d);
  const partial = d.takedowns === null || INBOX_KINDS.some((k) => capped[k]);
  return partial ? { total, partial: true } : { total };
}

export async function inboxTotal(env: InboxEnv, origin: string, now = new Date(), fetcher: Fetch = fetch): Promise<InboxTotal> {
  const hit = await memoGet<InboxTotal | number>(origin, TOTAL_MEMO);
  // Ignore legacy numeric cache entries so partial state is recomputed.
  if (hit && typeof hit === 'object') return hit;
  const d = await loadInbox(env, origin, null, fetcher, now, false);
  const res = totalOf(d);
  // Shorter memo while Panoramax is silent: shields D1 Free from repeated bell
  // hits during an outage, and recovers quickly once Panoramax answers again.
  await memoPut(origin, TOTAL_MEMO, d.takedowns === null ? PARTIAL_TTL : TTL, res);
  return res;
}

const T = {
  pt: {
    intro: 'Tudo o que espera por uma decisão. Os pedidos de remoção vêm primeiro; o resto, do mais antigo para o mais recente.',
    filter: 'Filtrar por tipo', all: 'Tudo',
    kinds: { remocoes: 'Remoções', fotos: 'Fotos', comentarios: 'Comentários', principal: 'Foto principal', postos: 'Postos e locais' } as Record<InboxKind, string>,
    empty: 'Nada por tratar.', emptyKind: 'Nada por tratar aqui.', emptyHint: 'Quando chegar alguma coisa, o sino avisa.',
    ago: (n: number, unit: 'd' | 'h') => (unit === 'd' ? (n === 1 ? 'há 1 dia' : `há ${n} dias`) : n < 1 ? 'há menos de 1 h' : `há ${n} h`),
    notStation: 'Não é o mesmo posto', leaveStation: 'Fica como está', notLocation: 'Não é o mesmo local',
    notSameHint: 'Sai desta lista. Volta se aparecer outra sugestão.',
    noted: 'Anotado: saiu da lista.', notedError: 'Pedido inválido. Nada mudou.',
    forbidden: 'Esta página é só para moderadores e administradores.', back: 'Voltar à conta',
  },
  en: {
    intro: 'Everything that waits for a decision. Removal requests come first; the rest, from the oldest to the newest.',
    filter: 'Filter by type', all: 'All',
    kinds: { remocoes: 'Removals', fotos: 'Photos', comentarios: 'Comments', principal: 'Main photo', postos: 'Stations and locations' } as Record<InboxKind, string>,
    empty: 'Nothing to do.', emptyKind: 'Nothing to do here.', emptyHint: 'When something arrives, the bell tells you.',
    ago: (n: number, unit: 'd' | 'h') => (unit === 'd' ? (n === 1 ? '1 day ago' : `${n} days ago`) : n < 1 ? 'less than 1 h ago' : `${n} h ago`),
    notStation: 'Not the same station', leaveStation: 'Leave it as it is', notLocation: 'Not the same location',
    notSameHint: 'It leaves this list. It comes back if there is another suggestion.',
    noted: 'Noted: it left the list.', notedError: 'Invalid request. Nothing changed.',
    forbidden: 'This page is only for moderators and admins.', back: 'Back to account',
  },
};

function ago(lang: Lang, at: string | null, now: Date): string {
  const ms = at ? now.getTime() - Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return '';
  const h = Math.max(0, Math.floor(ms / 3_600_000));
  return h >= 48 ? T[lang].ago(Math.floor(h / 24), 'd') : T[lang].ago(h, 'h');
}

function notSameForm(lang: Lang, kind: 'missing' | 'redrawn', subject: string, detail: string | null): string {
  const t = T[lang];
  const label = kind === 'redrawn' ? t.notLocation : detail ? t.notStation : t.leaveStation;
  return `<form method="post" action="${NOT_SAME_ACTION}">
<input type="hidden" name="kind" value="${kind}"><input type="hidden" name="subject" value="${esc(subject)}">
<input type="hidden" name="detail" value="${esc(detail ?? '')}"><input type="hidden" name="lang" value="${lang}">
<button type="submit" class="button secondary" title="${esc(t.notSameHint)}">${label}</button>
</form>`;
}

export function inboxRows(lang: Lang, d: Inbox, now: Date, failed?: ReturnType<typeof bulkFailures>): InboxRow[] {
  const rest = [
    ...queueRows(lang, d.queue, failed),
    ...flaggedRows(lang, d.flagged),
    ...dissolvedRows(lang, d.dissolved),
    ...commentRows(lang, d.comments),
    ...lostRows(lang, d.lost),
    ...manualRows(lang, d.manual),
    ...missingRows(lang, d.missing, (r) => notSameForm(lang, 'missing', r.id, r.suggest)),
    ...redrawnRows(lang, d.redrawn, (r) => notSameForm(lang, 'redrawn', r.old_id, r.new_id)),
  ];
  // Oldest first; what has no date of its own goes last.
  rest.sort((a, b) => (a.at === null ? 1 : b.at === null ? -1 : Date.parse(a.at) - Date.parse(b.at)) || 0);
  return [...takedownRows(lang, d.takedowns ?? [], now), ...rest];
}

function line(lang: Lang, r: InboxRow, open: boolean, bulk: boolean, now: Date): string {
  return `<li class="inbox-row${r.urgent ? ' urgent' : ''}">${bulk && r.pick ? r.pick : ''}<details${open ? ' open' : ''}>
<summary><span class="inbox-tag">${r.tag}</span> <span class="inbox-what"><strong>${r.title}</strong> <span class="muted">${r.meta}</span></span> <span class="inbox-when">${r.due ?? ago(lang, r.at, now)}</span></summary>
<div class="inbox-body">
${r.body}
</div>
</details></li>`;
}

export interface InboxView {
  kind: InboxKind | null;
  category?: Movable | null;
  q?: URLSearchParams;
  // At the foot of the «Foto principal» filter.
  foot?: string;
  // A location's code typed where a station's goes (src/aliases.ts).
  choice?: PlaceChoice | null;
}

export function inboxPage(lang: Lang, d: Inbox, v: InboxView, now = new Date()): string {
  const t = T[lang];
  const q = v.q ?? new URLSearchParams();
  const title = modLabels(lang).inbox;
  const counts = inboxCounts(d);
  const capped = inboxCapped(d);
  const failed = bulkFailures(q.get('falhou'));
  const rows = inboxRows(lang, d, now, failed).filter((r) => !v.kind || r.kind === v.kind);
  const bulk = v.kind === 'fotos';
  const from = q.get('de') ?? 'fila';
  // Where to come back to (inboxReturn).
  const returning = (html: string) => html.replace(/action="(\/admin\/[^"?]+)"/g, `action="$1?v=${v.kind ?? 'tudo'}"`);
  const notes = [
    v.choice ? returning(placeNote(lang, v.choice)) : '',
    ...(from === 'remocoes' ? takedownNotes(lang, q) : from === 'nap' ? missingNotes(lang, q) : from === 'manual' ? manualNotes(lang, q)
      : queueNotes(lang, q, new Set(d.queue.rows.map((r) => r.id)))),
    ...commentNotes(lang, q), ...lostNotes(lang, q), ...flagNotes(lang, q), ...dissolvedNotes(lang, q), ...redrawnNotes(lang, q),
    q.get('visto') === '1' ? `<p class="notice ok" role="status">${t.noted}</p>` : q.get('visto') === '0' ? `<p class="notice" role="alert">${t.notedError}</p>` : '',
  ].filter(Boolean);
  const chip = (kind: InboxKind | null, label: string, n: string) =>
    `<a class="chip${kind === v.kind ? ' ok' : ''}" href="${inboxPath(lang)}${kind ? `?tipo=${kind}` : ''}"${kind === v.kind ? ' aria-current="page"' : ''}>${label} (${n})</a>`;
  // With Panoramax silent or a list at its limit, the true count may be higher.
  const unknown = d.takedowns === null;
  const anyMore = unknown || INBOX_KINDS.some((k) => capped[k]);
  const fmt = (k: InboxKind) => (k === 'remocoes' && unknown ? '?' : `${counts[k]}${capped[k] ? '+' : ''}`);
  const list = returning([
    bulk ? queueTools(lang, v.category ?? null, d.queue) : '',
    // The first line open: after a decision the next one is ready.
    rows.length ? `<ul class="inbox" role="list" aria-label="${title}">\n${rows.map((r, i) => line(lang, r, i === 0, bulk, now)).join('\n')}\n</ul>`
      : unknown && (!v.kind || v.kind === 'remocoes') ? '' : `<div class="inbox-empty"><h2>${v.kind ? t.emptyKind : t.empty}</h2><p class="muted">${t.emptyHint}</p></div>`,
    v.foot ?? '',
  ].filter(Boolean).join('\n'));
  const waiting = d.queue.rows.length > 0 && (!v.kind || v.kind === 'fotos');
  return layout({
    lang,
    title: `${title} · ${BRAND}`,
    description: title,
    noindex: true,
    switchTo: { pt: `${inboxPath('pt')}${v.kind ? `?tipo=${v.kind}` : ''}`, en: `${inboxPath('en')}${v.kind ? `?tipo=${v.kind}` : ''}` },
    module: waiting ? '/moderation.js' : undefined,
    body: [
      modNav(lang, 'inbox'),
      `<h1>${title}</h1>`,
      `<p>${t.intro}</p>`,
      ...notes,
      `<nav class="chips" aria-label="${t.filter}">${chip(null, t.all, `${sum(counts)}${anyMore ? '+' : ''}`)}${INBOX_KINDS.map((k) => chip(k, t.kinds[k], fmt(k))).join('')}</nav>`,
      unknown ? takedownsUnknown(lang) : '',
      waiting ? queueScript(lang) : '',
      list,
    ].filter(Boolean).join('\n'),
  });
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });
const kindOf = (v: string | null): InboxKind | null => ((INBOX_KINDS as readonly string[]).includes(v ?? '') ? v as InboxKind : null);

export async function inboxHtml(
  lang: Lang, request: Request, env: InboxEnv, headers: Record<string, string>, fetcher: Fetch = fetch, now = new Date(),
): Promise<Response> {
  const url = new URL(request.url);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(inboxPath(lang) + url.search)}`);
  const t = T[lang];
  if (!canModerate(user.role)) {
    const title = modLabels(lang).inbox;
    return page(lang, layout({
      lang, title: `${title} · ${BRAND}`, description: title, noindex: true,
      body: `<div class="page-msg">\n<h1>${title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
    }), 403, headers);
  }
  const kind = kindOf(url.searchParams.get('tipo'));
  const wanted = url.searchParams.get('categoria');
  const category = kind === 'fotos' && isMovable(wanted) ? wanted : null;
  const d = await loadInbox(env, url.origin, category, fetcher, now);
  await memoPut(url.origin, TOTAL_MEMO, d.takedowns === null ? PARTIAL_TTL : TTL, totalOf(d));
  // Reads every photo of the last 90 days: only under its own filter.
  const foot = kind === 'principal'
    ? [
      noneSection(lang, d.lost),
      missingSection(lang, await missingTargets(env as unknown as PhotoEnv, now), Number(url.searchParams.get('pular') ?? 0) || 0),
    ].filter(Boolean).join('\n')
    : '';
  const choice = await placeChoice(env, url.searchParams);
  return page(lang, inboxPage(lang, d, { kind, category, q: url.searchParams, foot, choice }, now), 200, headers);
}

// POST /admin/nao-e-o-mesmo: a suggested pair is not the same place, or a
// station that left the NAP stays as it is. The item leaves the list until the
// suggestion changes; nothing else changes.
export async function markNotSame(request: Request, env: InboxEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(inboxPath(lang))}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const v = kindOf(new URL(request.url).searchParams.get('v'));
  const back = (ok: boolean) => redirect(`${inboxPath(lang)}?${v ? `tipo=${v}&` : ''}visto=${ok ? 1 : 0}`, 303);
  const kind = form.get('kind');
  const subject = form.get('subject');
  const detail = form.get('detail');
  if ((kind !== 'missing' && kind !== 'redrawn') || typeof subject !== 'string' || typeof detail !== 'string') return back(false);
  const shape = kind === 'redrawn' ? LOCATION_ID : STATION_ID;
  if (!shape.test(subject) || (detail ? !shape.test(detail) : kind === 'redrawn')) return back(false);
  const D = env.DB as unknown as { prepare(q: string): { bind(...v: unknown[]): { first<X>(): Promise<X | null> } } };
  const known = await D.prepare(`SELECT 1 AS x FROM ${kind === 'redrawn' ? 'locations' : 'stations'} WHERE id = ?`).bind(subject).first<{ x: number }>();
  if (!known) return back(false);
  await writeLog(env, { kind, subject, place: subject, decision: 'not_same', detail: detail || null }, user.id, now);
  return back(true);
}

// The pages this one took over, and the messages each one's POST sends back.
const OLD: Record<string, { kind: InboxKind; from?: string }> = {
  '/admin/fila': { kind: 'fotos', from: 'fila' }, '/en/admin/queue': { kind: 'fotos', from: 'fila' },
  '/admin/remocoes': { kind: 'remocoes', from: 'remocoes' }, '/en/admin/takedowns': { kind: 'remocoes', from: 'remocoes' },
  '/admin/sem-principal': { kind: 'principal' }, '/en/admin/no-main': { kind: 'principal' },
  '/admin/comentarios': { kind: 'comentarios' }, '/en/admin/comments': { kind: 'comentarios' },
  '/admin/postos-manuais': { kind: 'postos', from: 'manual' }, '/en/admin/manual-stations': { kind: 'postos', from: 'manual' },
  '/admin/postos-fora-do-nap': { kind: 'postos', from: 'nap' }, '/en/admin/stations-missing': { kind: 'postos', from: 'nap' },
  '/admin/locais-mudados': { kind: 'postos' }, '/en/admin/changed-locations': { kind: 'postos' },
};
const ALIASES: Record<string, string> = {
  '/admin/aliases': '/admin/postos-fora-do-nap', '/admin/rekeys': '/admin/postos-fora-do-nap', '/admin/rekey': '/admin/postos-fora-do-nap',
  '/en/admin/aliases': '/en/admin/stations-missing', '/en/admin/rekeys': '/en/admin/stations-missing', '/en/admin/rekey': '/en/admin/stations-missing',
};
const GONE = new Set([
  '/admin/remocoes', '/en/admin/takedowns', '/admin/sem-principal', '/en/admin/no-main',
  '/admin/postos-manuais', '/en/admin/manual-stations', '/admin/postos-fora-do-nap', '/en/admin/stations-missing',
]);

function inboxUrl(pathname: string, params: URLSearchParams, kind: InboxKind | null, from?: string): string {
  const q = new URLSearchParams();
  if (kind) q.set('tipo', kind);
  if (from && params.size) q.set('de', from);
  for (const [k, v] of params) if (k !== 'tipo' && k !== 'de') q.append(k, v);
  return `${inboxPath(pathname.startsWith('/en/') ? 'en' : 'pt')}${q.size ? `?${q}` : ''}`;
}

// GET of a page that is now a filter of this one: old links and bookmarks.
export function movedToInbox(url: URL): string | null {
  const path = ALIASES[url.pathname] ?? url.pathname;
  return GONE.has(path) ? inboxUrl(path, url.searchParams, OLD[path].kind, OLD[path].from) : null;
}

// The answer to a POST sent from this page (?v= says from which filter): back
// here, on that filter, with the message.
export async function inboxReturn(url: URL, res: Response): Promise<Response> {
  const v = url.searchParams.get('v');
  if (v !== 'tudo' && !kindOf(v)) return res;
  const location = res.headers.get('location');
  if (!location || res.status < 300 || res.status > 399) return res;
  const to = new URL(location, url.origin);
  const old = Object.hasOwn(OLD, to.pathname) ? OLD[to.pathname] : null;
  if (!old) return res;
  if (old.kind === 'postos') await memoDrop(url.origin, MISSING_MEMO);
  return redirect(inboxUrl(to.pathname, to.searchParams, kindOf(v), old.from), 303);
}
