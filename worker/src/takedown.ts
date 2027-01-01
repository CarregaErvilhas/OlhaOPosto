// Removal requests, on top of Panoramax's own reports (Docs/arquitetura.md,
// *Pedidos de remoção*).
//
// Panoramax already has reports: anyone can POST /api/reports, and for the
// issues in AUTO_HIDE a database trigger makes the picture owner-only at once
// (the report starts as `open_autofix`). What Panoramax does not know about
// is our copies: the static links in pictures.*, the edge cache in front of
// both hosts, and the photo's row in D1. This file keeps those in step:
//
//   - /report: a form with Turnstile (Panoramax's POST has none). It turns
//     a code or link into the Panoramax picture, files the report, and hides
//     our copies straight away. No contact is asked: the service account is
//     not a Panoramax admin, so it could never read or delete it.
//   - reconcile(): run by the cron and by the panel. It retries any hide
//     that half-failed (a failed R2 delete or purge would otherwise leave a
//     static link up for weeks), and hides our copies of every picture with
//     an open auto-hide report that did not come from this form. The WAF
//     rule and the viewer's Report button send everyone here, so that second
//     part is only a safety net.
//   - /admin/remocoes: the open reports on our pictures. The service account
//     owns every picture, which is enough to read and close their reports.
//     Remove deletes the picture from its gallery (the report goes with it,
//     ON DELETE CASCADE); keep closes the report, makes the picture public again and
//     refills the static links that are still empty.
//
// The report is filed without our token on purpose: Panoramax checks
// "reporter" before "owner", and a reporter cannot close a report as ignored.

import { reasonForReport, type Reason as RefusalReason } from './reasons.ts';
import { currentUser, page, sameOrigin, type SessionUser } from './auth.ts';
import { BLURRING, bounded, holdPhoto, isBlurring, releaseHold, removeFromPanoramax, stagedKeys, type GalleryPhoto } from './galleries.ts';
import { BRAND, PANORAMAX_URL, PICTURES, SITE, esc, layout, privacyPath, stationPath, type Lang } from './pages.ts';
import { PHOTO_ID } from './photopage.ts';
import { turnstileOk, type PhotoEnv } from './photos.ts';
import { pictureUrls, publishMain, purgeUrls, queuePurge, type PublishEnv } from './publish.ts';
import { retireLive } from './credit.ts';
import { canModerate, STAGING_PREFIX } from './moderation.ts';
import { blurPath, dangerDrawer, type InboxRow } from './modnav.ts';
import { noteDecision } from './modlog.ts';
import { allowed, clientIp, type RateLimiter } from './ratelimit.ts';
import { HOME_RECENT_MEMO, MAIN_PHOTOS_MEMO, memoUrl } from './memo.ts';
import { PHOTOS_EXPORT, SITEMAP, placeUrls, placesOfPhoto } from './placecache.ts';
import { EXPORT_GEN_IF_CHANGED_SQL, EXPORT_GEN_SQL, clearSitemapDirty, invalidateExports, isSitemapDirty, readExportGen, type ExportsEnv } from './exports.ts';
import { compactCode, STATION_ID } from './types.ts';
import { warn } from './tasks.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface TakedownEnv extends PublishEnv {
  TAKEDOWN_LIMIT?: RateLimiter;    // per IP, the public form's POST
  // Sent with the report so the zone's WAF rule lets it through; without the
  // rule anyone could hide every photo with a script (Docs/cloudflare.md).
  PANORAMAX_REPORT_KEY?: string;
}

export const TAKEDOWN_ACTION = 'takedown';   // Turnstile action, checked on siteverify
export const REPORT_HEADER = 'x-olhaoposto-report';
export const takedownFormPath = (lang: Lang) => (lang === 'pt' ? '/report' : '/en/report');
export const takedownsPath = (lang: Lang) => (lang === 'pt' ? '/admin/remocoes' : '/en/admin/takedowns');
export const TAKEDOWN_DECIDE = '/admin/remocao';
export const DEADLINE_H = 72;
// Aggregate blast-radius backstop: at most this many automatic hides per UTC
// day across all callers. Above it, reports are still filed on Panoramax for
// moderator review, without automatic hiding.
export const AUTO_HIDE_DAILY_CAP = 20;
const TAKEDOWN_HIDES_KEY = 'takedown_hides';
// Lists of photos by id, cached by the Worker for a day (src/photoapi.ts, the sitemap).
export const EXPORT_URLS = [`${SITE}/api/v1/photos.json`, `${SITE}/sitemap.xml`];

// The Panoramax issues its trigger hides at once (migration report_visibility).
export const AUTO_HIDE = ['blur_missing', 'inappropriate', 'privacy', 'copyright'];
const REASONS = ['face', 'plate', 'property', 'copyright', 'other'] as const;
type Reason = typeof REASONS[number];
// Every reason maps to an auto-hide issue, so the form's promise holds; the
// reason itself goes at the start of the comment for the moderator.
const ISSUE: Record<Reason, string> = {
  face: 'blur_missing', plate: 'blur_missing', property: 'privacy', copyright: 'copyright', other: 'inappropriate',
};
const MAX_ASKED = 300;
const MAX_DETAILS = 2000;

export interface Report {
  id: string;
  issue: string;
  status: string;
  picture_id?: string | null;
  sequence_id?: string | null;
  ts_opened: string;
  reporter_comments?: string | null;
}

// The slices of D1 and R2 used here, so the tests typecheck under Node.
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface Db {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<{ meta?: { changes?: number } }[]>;
}
const db = (env: PhotoEnv) => env.DB as unknown as Db;
interface Buckets {
  delete(keys: string[]): Promise<void>;
}

const T = {
  pt: {
    title: 'Pedir a remoção de uma foto',
    intro: `Se uma foto do ${BRAND} mostra a tua cara, a matrícula do teu carro, a tua casa ou outra coisa tua que não queres ali, pede aqui que a retiremos. Não precisas de conta nem de deixar contacto. A foto fica oculta logo que o pedido chega e um moderador decide em ${DEADLINE_H} horas se a apaga de vez, a desfoca ou a mantém.`,
    asked: 'Que foto?',
    askedHint: 'O código do posto ou da tomada (por exemplo EZC-AMD-00051), ou o link da foto, da página do posto ou do Panoramax.',
    reason: 'Porquê?',
    reasons: {
      face: 'Mostra a minha cara ou a de outra pessoa',
      plate: 'Mostra uma matrícula',
      property: 'Mostra a minha casa ou propriedade',
      copyright: 'É uma foto minha, publicada sem autorização',
      other: 'Outro motivo',
    } as Record<Reason, string>,
    details: 'Detalhes (opcional)',
    detailsHint: 'O que está na foto e onde, para o moderador encontrar. Não escrevas aqui o teu nome nem contactos.',
    send: 'Pedir remoção',
    privacy: 'O que guardamos com este pedido está na',
    privacyLink: 'política de privacidade',
    closed: 'O formulário ainda não está disponível. Escreve para info@ocarroeletrico.com com o link da foto e o motivo.',
    ok: `Pedido recebido. A foto já está oculta; pode levar alguns minutos a desaparecer de todos os sítios. Um moderador decide em ${DEADLINE_H} horas se a apaga de vez, a desfoca ou a mantém.`,
    already: 'Essa foto já está oculta, à espera da decisão de um moderador.',
    queued: `Pedido recebido. A foto fica à espera de revisão de um moderador (o limite diário de ocultação automática foi atingido). Um moderador decide em ${DEADLINE_H} horas se a apaga de vez, a desfoca ou a mantém.`,
    errors: {
      turnstile: 'A verificação de segurança falhou ou ainda não terminou. Espera uns segundos e volta a enviar.',
      bad: 'Falta dizer que foto é e porquê.',
      limit: 'Demasiados pedidos seguidos. Tenta outra vez daqui a um minuto.',
      notfound: 'Não encontrámos nenhuma foto publicada com esse código ou link. Confirma-o, ou escreve para info@ocarroeletrico.com.',
      blurring: 'Esta foto está oculta neste momento, enquanto um moderador a troca por uma versão desfocada. Se daqui a uns minutos ainda mostrar o que não queres, volta a pedir.',
      panoramax: 'Não conseguimos registar o pedido agora. Tenta outra vez daqui a pouco, ou escreve para info@ocarroeletrico.com.',
    } as Record<string, string>,
    // Admin panel
    adminTitle: 'Remoção',
    removeWhat: 'A foto é apagada do Panoramax e do armazenamento privado.',
    station: 'Posto',
    issueLabel: 'Motivo',
    comments: 'Comentário',
    received: 'Recebida em',
    due: (h: number) => (h >= 0 ? `Faltam ${h} h` : `Atrasada ${-h} h`),
    hidden: 'Oculta',
    visible: 'Ainda visível',
    pending: 'Os links estáticos ainda não foram limpos; o sistema tenta outra vez a cada 6 horas.',
    notOurs: 'Não corresponde a nenhuma foto do olh\'o\'posto. Vê-a no Panoramax.',
    sequence: 'Denúncia de uma sequência inteira, não de uma foto: o painel não a trata. Vê-a no visualizador e trata-a pela API do Panoramax com o token da conta de serviço.',
    issues: {
      blur_missing: 'Falta desfocar pessoas ou veículos', blur_excess: 'Desfocagem a mais', inappropriate: 'Conteúdo impróprio',
      privacy: 'Privacidade', picture_low_quality: 'Má qualidade', mislocated: 'Localização errada',
      copyright: 'Direitos de autor', other: 'Outro',
    } as Record<string, string>,
    remove: 'Remover',
    keep: 'Manter',
    blur: 'Desfocar',
    view: 'Ver no Panoramax',
    done: { remove: 'Foto removida.', keep: 'Denúncia fechada; a foto fica publicada.' } as Record<string, string>,
    adminErrors: {
      stale: 'Esta denúncia já foi decidida.',
      panoramax: 'O Panoramax não respondeu. Nada mudou; tenta outra vez.',
      list: 'O Panoramax não respondeu: não sabemos se há pedidos de remoção à espera. O resto da lista está completo.',
      closed: 'A ligação ao Panoramax não está configurada.',
      bad: 'Pedido inválido.',
      publish: 'Foto mantida, mas a cópia para o link estático falhou.',
      blurring: 'Outro moderador desfocou esta foto e ela está a ser trocada. Nada mudou; espera um minuto.',
    } as Record<string, string>,
  },
  en: {
    title: 'Ask for a photo to be removed',
    intro: `If a photo on ${BRAND} shows your face, your car's number plate, your home or anything else of yours you do not want there, ask us here to take it down. You need no account and leave no contact. The photo is hidden as soon as the request arrives, and a moderator decides within ${DEADLINE_H} hours whether to delete it for good, blur it or keep it.`,
    asked: 'Which photo?',
    askedHint: 'The station or socket code (for example EZC-AMD-00051), or the link to the photo, the station page or Panoramax.',
    reason: 'Why?',
    reasons: {
      face: 'It shows my face or someone else\'s',
      plate: 'It shows a number plate',
      property: 'It shows my home or property',
      copyright: 'It is my photo, published without my permission',
      other: 'Another reason',
    } as Record<Reason, string>,
    details: 'Details (optional)',
    detailsHint: 'What is in the photo and where, so the moderator can find it. Do not write your name or contacts here.',
    send: 'Ask for removal',
    privacy: 'What we keep with this request is in the',
    privacyLink: 'privacy policy',
    closed: 'The form is not available yet. Write to info@ocarroeletrico.com with the photo link and the reason.',
    ok: `Request received. The photo is hidden already; it can take a few minutes to disappear everywhere. A moderator decides within ${DEADLINE_H} hours whether to delete it for good, blur it or keep it.`,
    already: 'That photo is hidden already, waiting for a moderator\'s decision.',
    queued: `Request received. The photo is waiting for a moderator to review it (the daily automatic-hiding limit was reached). A moderator decides within ${DEADLINE_H} hours whether to delete it for good, blur it or keep it.`,
    errors: {
      turnstile: 'The security check failed or has not finished yet. Wait a few seconds and send again.',
      bad: 'Say which photo it is and why.',
      limit: 'Too many requests in a row. Try again in a minute.',
      notfound: 'We found no published photo with that code or link. Check it, or write to info@ocarroeletrico.com.',
      blurring: 'This photo is hidden right now, while a moderator replaces it with a blurred version. If in a few minutes it still shows what you do not want, ask again.',
      panoramax: 'We could not record the request just now. Try again shortly, or write to info@ocarroeletrico.com.',
    } as Record<string, string>,
    adminTitle: 'Removal',
    removeWhat: 'The photo is deleted from Panoramax and from the private storage.',
    station: 'Station',
    issueLabel: 'Reason',
    comments: 'Comment',
    received: 'Received on',
    due: (h: number) => (h >= 0 ? `${h} h left` : `${-h} h overdue`),
    hidden: 'Hidden',
    visible: 'Still visible',
    pending: 'The static links are not cleared yet; the system tries again every 6 hours.',
    notOurs: 'It matches no olh\'o\'posto photo. See it on Panoramax.',
    sequence: 'A report on a whole sequence, not a photo: this panel cannot handle it. See it in the viewer and handle it through the Panoramax API with the service account token.',
    issues: {
      blur_missing: 'People or vehicles not blurred', blur_excess: 'Too much blurring', inappropriate: 'Inappropriate content',
      privacy: 'Privacy', picture_low_quality: 'Low quality', mislocated: 'Wrong location',
      copyright: 'Copyright', other: 'Other',
    } as Record<string, string>,
    remove: 'Remove',
    keep: 'Keep',
    blur: 'Blur',
    view: 'See on Panoramax',
    done: { remove: 'Photo removed.', keep: 'Report closed; the photo stays published.' } as Record<string, string>,
    adminErrors: {
      stale: 'This report was already decided.',
      panoramax: 'Panoramax did not answer. Nothing changed; try again.',
      list: 'Panoramax did not answer: we do not know if removal requests are waiting. The rest of the list is complete.',
      closed: 'The Panoramax connection is not configured.',
      bad: 'Invalid request.',
      publish: 'Photo kept, but copying it to the static link failed.',
      blurring: 'Another moderator blurred this photo and it is being replaced. Nothing changed; wait a minute.',
    } as Record<string, string>,
  },
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const SITE_HOST = new URL(SITE).hostname;
const PANO_HOST = new URL(PANORAMAX_URL).hostname;
const PICTURES_HOST = new URL(PICTURES).hostname;

// What the person typed, as either a static link target or a Panoramax
// picture id (or one of our photo ids). Links from our pages, pictures.* and
// Panoramax are understood; anything else is tried as a code.
export function parseAsked(raw: string): { target?: string; picture?: string } {
  const s = raw.trim();
  let url: URL | null = null;
  try { if (/^https?:\/\//i.test(s)) url = new URL(s); } catch { url = null; }
  if (url) {
    let path: string;
    try { path = decodeURIComponent(url.pathname); } catch { return {}; }
    const host = url.hostname.toLowerCase();
    if (host === PANO_HOST) {
      const pic = url.searchParams.get('pic') ?? path.match(UUID)?.[0];
      return pic && UUID.test(pic) ? { picture: pic.toLowerCase() } : {};
    }
    if (host === PICTURES_HOST) {
      const m = path.match(/^\/([^/]+?)(?:\.thumb|\.full)?\.jpg$/);
      return m && STATION_ID.test(m[1]) ? { target: m[1] } : {};
    }
    if (host !== SITE_HOST) return {};
    const photo = path.match(/^\/(?:en\/)?p\/([^/]+)$/);
    if (photo && PHOTO_ID.test(photo[1])) return { picture: photo[1].toLowerCase() };
    const socket = url.hash.match(/^#t-(.+)$/);
    if (socket) {
      try {
        const dec = decodeURIComponent(socket[1]);
        if (STATION_ID.test(dec)) return { target: dec };
      } catch { /* ignore bad escape */ }
    }
    const loc = path.match(/^\/(?:locais|en\/locations)\/([^/]+)$/);
    if (loc && STATION_ID.test(loc[1])) return { target: loc[1] };
    const st = path.match(/^\/(?:postos|en\/stations|tomadas|en\/sockets)\/([^/]+)$/);
    if (st) {
      const code = path.includes('tomadas') || path.includes('sockets') ? compactCode(st[1]) : st[1];
      return code && STATION_ID.test(code) ? { target: code } : {};
    }
    return {};
  }
  const uuid = s.match(new RegExp(`^${UUID.source}$`, 'i'));
  if (uuid) return { picture: s.toLowerCase() };
  if (STATION_ID.test(s)) return { target: s };
  const compact = compactCode(s);
  return compact ? { target: compact } : {};
}

interface Found { id: string; panoramax_id: string | null; status: string }

// The published photo behind what was typed, or one already hidden by an
// earlier request (hiding marks its selection lost, so look at the photo itself).
async function resolvePhoto(env: PhotoEnv, asked: { target?: string; picture?: string }): Promise<Found | null> {
  if (asked.picture) {
    return db(env).prepare(
      `SELECT id, panoramax_id, status FROM photos
        WHERE id = ?1 AND status IN ('published', 'hidden') AND origin = 'olhaoposto'
       UNION ALL
       SELECT id, panoramax_id, status FROM photos
        WHERE panoramax_id = ?1 AND panoramax_id IS NOT NULL AND status IN ('published', 'hidden') AND origin = 'olhaoposto'
       LIMIT 1`,
    ).bind(asked.picture).first<Found>();
  }
  if (!asked.target) return null;
  // Most codes are upper case; Tesla's are lower case hex (see searchHtml).
  const targets = [...new Set([asked.target, asked.target.toUpperCase()])];
  for (const target of targets) {
    const row = await db(env).prepare(
      `SELECT p.id, p.panoramax_id, p.status FROM selections sel JOIN photos p ON p.id = sel.photo_id
        WHERE sel.target = ? AND sel.lost_at IS NULL AND sel.published_at IS NOT NULL AND p.status = 'published' LIMIT 1`,
    ).bind(target).first<Found>();
    if (row) return row;
  }
  // A station code also matches its sockets' photos: a socket photo is often
  // the station's main photo too (src/publish.ts). Only reached when the
  // target has no published main photo left.
  for (const target of targets) {
    const row = await db(env).prepare(
      `SELECT id, panoramax_id, status FROM photos
        WHERE status = 'hidden' AND origin = 'olhaoposto' AND (location_id = ?1 OR evse_compact = ?1 OR station_id = ?1) LIMIT 1`,
    ).bind(target).first<Found>();
    if (row) return row;
  }
  return null;
}

const panoBase = (env: PublishEnv) => env.PANORAMAX_URL ?? PANORAMAX_URL;
const authed = (env: PublishEnv) => ({ authorization: `Bearer ${env.PANORAMAX_TOKEN}`, 'user-agent': 'OlhaOPosto' });
const json = { 'content-type': 'application/json' };

// Open reports on the service account's pictures (and any it filed). Null
// when Panoramax cannot be read: the caller must not take that as "none".
// At most this many, newest first: a list this long may be cut short.
export const REPORTS_LIMIT = 100;
export async function openReports(env: PublishEnv, fetcher: Fetch): Promise<Report[] | null> {
  if (!env.PANORAMAX_TOKEN) return null;
  const filter = encodeURIComponent(`status IN ('open', 'open_autofix', 'waiting')`);
  const r = await fetcher(`${panoBase(env)}/api/users/me/reports?limit=${REPORTS_LIMIT}&filter=${filter}`, {
    headers: authed(env), signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!r?.ok) return null;
  const body = await r.json().catch(() => null) as { reports?: Report[] } | null;
  return Array.isArray(body?.reports) ? body.reports : null;
}

// Hides our copies of a photo. Safe to repeat. The selection rows without
// lost_at are the "still to clear" marker: they turn lost only once the R2
// deletes and the purge worked, and reconcile() retries while any are left.
// A lost row stays, so the admin pages can list the target as without a
// main photo until a moderator chooses the next one (src/mains.ts).
export async function hideCopies(env: TakedownEnv, photoId: string, fetcher: Fetch, now = new Date()): Promise<string[]> {
  const failed: string[] = [];
  const photo = await db(env).prepare(`SELECT panoramax_id FROM photos WHERE id = ?`)
    .bind(photoId).first<{ panoramax_id: string | null }>();
  // D1 first: every read filters on `published`, so pages and the API stop
  // showing it on their next cache miss. Mark sitemap_dirty (only when this
  // call actually hid the photo) and bump export_gen in the same batch so any
  // in-flight R2 export/sitemap build aborts instead of restoring this photo.
  const [hideRes] = await db(env).batch([
    db(env).prepare(`UPDATE photos SET status = 'hidden' WHERE id = ? AND status = 'published'`).bind(photoId),
    db(env).prepare(
      `INSERT INTO import_state (key, value) SELECT 'sitemap_dirty', '1' WHERE changes() = 1
         ON CONFLICT (key) DO UPDATE SET value = '1'`,
    ),
    db(env).prepare(EXPORT_GEN_SQL),
  ]);
  // > 0, not === 1: D1 counts the published-photo trigger's write too.
  const hid = (hideRes?.meta?.changes ?? 0) > 0;
  const gen = await readExportGen(env.DB as unknown as D1Database);
  const needSitemap = hid || await isSitemapDirty(env.DB as unknown as D1Database);

  // Panoramax: the picture, as the report trigger does (and keep undoes).
  if (photo?.panoramax_id) {
    const r = env.PANORAMAX_TOKEN
      ? await fetcher(`${panoBase(env)}/api/pictures/${encodeURIComponent(photo.panoramax_id)}`, {
        method: 'PATCH', headers: { ...authed(env), ...json }, body: JSON.stringify({ visibility: 'owner-only' }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null)
      : null;
    // 404: the picture is already gone on Panoramax, so do not block clearing
    // our selection rows forever on retries.
    if (!r || (!r.ok && r.status !== 404)) failed.push('panoramax');
  }

  const { results } = await db(env).prepare(`SELECT target FROM selections WHERE photo_id = ? AND lost_at IS NULL`)
    .bind(photoId).all<{ target: string }>();
  const purge: string[] = [];
  try {
    for (const { target } of results) {
      const urls = pictureUrls(target);
      if (env.PICTURES) await (env.PICTURES as Buckets).delete(urls.map((u) => decodeURIComponent(u.slice(u.lastIndexOf('/') + 1))));
      purge.push(...urls);
    }
  } catch {
    failed.push('pictures');
  }
  if (photo?.panoramax_id) {
    // The zone caches Panoramax's public image responses too. The public host,
    // not panoBase: the pages link the images there (src/pages.ts), so those
    // are the URLs the zone holds, whatever host the API calls go to.
    const pic = `${PANORAMAX_URL}/api/pictures/${encodeURIComponent(photo.panoramax_id)}`;
    purge.push(`${pic}/hd.jpg`, `${pic}/sd.jpg`, `${pic}/thumb.jpg`);
  }
  // A main photo is also in the Worker's copy of /api/v1/main-photos (src/memo.ts).
  if (results.length) purge.push(memoUrl(SITE, MAIN_PHOTOS_MEMO));
  // Delete precomputed R2 export snapshots older than `gen` (stored in the
  // private STAGING bucket) so a hidden/removed photo disappears immediately
  // without deleting a clean snapshot already built in generation >= gen.
  // Recorded separately as 'exports' so private snapshot cleanup never blocks
  // marking a main-photo selection as lost once its public copies are cleared.
  try {
    await invalidateExports(env as unknown as ExportsEnv, needSitemap, gen);
    if (needSitemap) await clearSitemapDirty(env.DB as unknown as D1Database, gen);
  } catch {
    failed.push('exports');
  }
  // And the cached memos of the places that show it (src/placecache.ts),
  // the gallery export, the home page's recent list and sitemap when this
  // call hid it (or a previous sitemap invalidation failed).
  purge.push(
    PHOTOS_EXPORT,
    ...placeUrls(await placesOfPhoto(env, photoId).catch(() => ({}))),
    memoUrl(SITE, HOME_RECENT_MEMO),
    ...(needSitemap ? [SITEMAP] : []),
  );
  if (!(await purgeUrls(env, purge, fetcher))) {
    failed.push('purge');
    // SITEMAP is only included once (when hid or retrying a failed R2 delete),
    // so queue it for drainPurgeQueue to retry if Cloudflare's purge API failed.
    if (needSitemap && env.CF_ZONE_ID && env.CF_CACHE_PURGE_TOKEN) {
      await queuePurge(env, [SITEMAP], now).catch(() => {});
    }
  } else if (!failed.includes('pictures') && !failed.includes('panoramax') && results.length) {
    // Every live row of this photo, also one chosen again while the copies
    // were being deleted (a Keep that republished it): its files are gone
    // too, and a lost row is what lands in «Sem foto principal».
    await db(env).prepare(`UPDATE selections SET lost_at = ?, published_at = NULL WHERE photo_id = ? AND lost_at IS NULL`)
      .bind(now.toISOString(), photoId).run();
  }
  return failed;
}

export interface Removal {
  reason: RefusalReason | null;
  note?: string | null;
  // A moderator's own decision (it also lands in the decisions history); a
  // removal by the author or by a report leaves this out.
  decidedBy?: string | null;
}

// Removes a photo for good: our copies first (static links, cache, a lost
// main photo goes to «Sem foto principal»), then its picture on Panoramax
// (only that picture from its gallery; the whole one-photo set of a photo
// sent before the galleries, src/galleries.ts), then the row and the staging
// files. The one path for a removal request, a
// moderator and the author (DELETE /api/v1/photos/{id}). 'panoramax' means
// Panoramax did not answer: nothing more was done, and repeating is safe.
// Points need nothing here: the ranking only adds up published photos.
export async function removePhoto(
  env: TakedownEnv, photo: { id: string; status: string },
  fetcher: Fetch, now: Date, removal: Removal,
): Promise<'ok' | 'panoramax'> {
  // A pending photo has nothing public to hide.
  if (photo.status !== 'pending') await hideCopies(env, photo.id, fetcher, now).catch(warn(`takedown: hide copies of ${photo.id}`));
  const where = await db(env).prepare(
    `SELECT id, station_id, evse_compact, kind, location_id, part, credit, taken_at, created_at, status, panoramax_set, panoramax_id
       FROM photos WHERE id = ?`,
  ).bind(photo.id).first<GalleryPhoto & { status: string; panoramax_set: string | null; panoramax_id: string | null }>();
  // 404s count as gone, which is what we want.
  if (where && !(await removeFromPanoramax(env, fetcher, { ...where, status: photo.status }))) return 'panoramax';
  const by = removal.decidedBy ?? null;
  await db(env).prepare(
    `UPDATE photos SET status = 'removed', refusal_reason = ?1, refusal_note = ?2, refused_by = ?3,
            approved_by = COALESCE(?3, approved_by), approved_at = CASE WHEN ?3 IS NULL THEN approved_at ELSE ?4 END
      WHERE id = ?5 AND status IN ('pending', 'published', 'hidden')`,
  ).bind(removal.reason, removal.note ?? null, by, now.toISOString(), photo.id).run();
  if (env.STAGING) await env.STAGING.delete(stagedKeys(photo.id)).catch(warn(`takedown: delete staged ${photo.id}`));
  // The exports list photos by id: do not leave a removed one in the edge cache.
  await purgeUrls(env, EXPORT_URLS, fetcher).catch(() => false);
  return 'ok';
}

const hides = (r: Report) =>
  Boolean(r.picture_id) && (r.status === 'open' || r.status === 'open_autofix') && AUTO_HIDE.includes(r.issue);

// Keeps our copies in step with Panoramax: hides every photo with an open
// auto-hide report, and retries hides that left static links behind.
// At most this many photos hidden per run (the cron runs every 6 hours, and
// the moderators' takedowns page runs it too): each hideCopies is a Panoramax
// PATCH, an R2 delete and a purge, out of the invocation's 50 subrequests that
// the later cron tasks share. The rest wait for the next run: the photos that
// stay hidden or removed with a live selection are found again by the query
// below, and the open reports are read again.
export const RECONCILE_BATCH = 10;
// The run starts from a different point each 6-hour slot (a UUID pivot, for
// the photos; an offset, for the reports): photos that keep failing can't
// hold back the others, however many there are.
const SLOT_MS = 6 * 3_600_000;
const pivot = (now: Date) =>
  (Math.imul(Math.floor(now.getTime() / SLOT_MS), 2654435761) >>> 0).toString(16).padStart(8, '0');
const rotate = <T>(xs: T[], now: Date) => {
  const start = xs.length ? Math.floor(now.getTime() / SLOT_MS) % xs.length : 0;
  return [...xs.slice(start), ...xs.slice(0, start)];
};

export async function reconcile(env: TakedownEnv, fetcher: Fetch, reports?: Report[] | null, now = new Date()): Promise<void> {
  const list = reports === undefined ? await openReports(env, fetcher) : reports;
  const from = pivot(now);
  const stuck = (cmp: string) => db(env).prepare(
    `SELECT DISTINCT p.id FROM photos p CROSS JOIN selections s ON s.photo_id = p.id
      WHERE p.status IN ('hidden', 'removed') AND s.lost_at IS NULL AND p.id ${cmp} ?
      ORDER BY p.id LIMIT ?`,
  ).bind(from, RECONCILE_BATCH).all<{ id: string }>();
  const after = (await stuck('>=')).results;
  const before = after.length < RECONCILE_BATCH ? (await stuck('<')).results : [];
  const unfinished = [...after, ...before].map((r) => r.id).slice(0, RECONCILE_BATCH);
  // New auto-hides never take every slot: photos already hidden or removed
  // whose copies are still out keep at least half, and the reports get what
  // they leave.
  const reportSlots = Math.max(RECONCILE_BATCH / 2, RECONCILE_BATCH - unfinished.length);
  const ids = new Set<string>();
  for (const r of rotate((list ?? []).filter(hides), now)) {
    if (ids.size >= reportSlots) break;
    const row = await db(env).prepare(
      `SELECT id FROM photos WHERE panoramax_id = ? AND panoramax_id IS NOT NULL AND status = 'published'`,
    ).bind(r.picture_id!.toLowerCase()).first<{ id: string }>();
    if (row) ids.add(row.id);
  }
  for (const id of unfinished) if (ids.size < RECONCILE_BATCH) ids.add(id);
  let failures = 0;
  for (const id of ids) if ((await hideCopies(env, id, fetcher).catch(() => ['threw'])).length) failures++;
  if (failures) console.warn(`reconcile: hiding the copies failed for ${failures} of ${ids.size} photos; next run retries`);
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

// Closed until hiding can work end to end: without the purge a deleted static
// link keeps being served from the edge for up to 30 days, without the
// Panoramax token our copies cannot be found or hidden, and without the report
// key the zone's WAF blocks POST /api/reports.
export const takedownOpen = (env: TakedownEnv) =>
  Boolean(
    env.TURNSTILE_SITEKEY &&
    env.TURNSTILE_SECRET &&
    env.CF_ZONE_ID &&
    env.CF_CACHE_PURGE_TOKEN &&
    env.PANORAMAX_TOKEN &&
    env.PANORAMAX_REPORT_KEY,
  );

export function takedownPage(lang: Lang, p: { open: boolean; sitekey?: string; asked?: string; ok?: string; error?: string }): string {
  const t = T[lang];
  const parts: string[] = [`<h1>${t.title}</h1>`, `<p>${t.intro}</p>`];
  if (p.ok) parts.push(`<p class="notice" role="status">${p.ok === '2' ? t.already : p.ok === '3' ? t.queued : t.ok}</p>`);
  const err = p.error ? t.errors[p.error] : undefined;
  if (err) parts.push(`<p class="notice" role="alert">${esc(err)}</p>`);
  if (!p.open || !p.sitekey) {
    parts.push(`<p class="notice">${t.closed}</p>`);
  } else {
    const radios = REASONS.map((r, i) =>
      `<p class="check"><input type="radio" id="r-${r}" name="motivo" value="${r}"${i === 0 ? ' required' : ''}> <label for="r-${r}">${t.reasons[r]}</label></p>`).join('\n  ');
    parts.push(`<form method="post" action="${takedownFormPath('pt')}" class="card takedown">
  <input type="hidden" name="lang" value="${lang}">
  <p><label for="alvo"><strong>${t.asked}</strong></label><br>
  <input id="alvo" name="alvo" required maxlength="${MAX_ASKED}" value="${esc(p.asked ?? '')}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="alvo-hint"></p>
  <p id="alvo-hint" class="hint">${t.askedHint}</p>
  <fieldset>
  <legend><strong>${t.reason}</strong></legend>
  ${radios}
  </fieldset>
  <p><label for="detalhes"><strong>${t.details}</strong></label><br>
  <textarea id="detalhes" name="detalhes" rows="4" maxlength="${MAX_DETAILS}" aria-describedby="detalhes-hint"></textarea></p>
  <p id="detalhes-hint" class="hint">${t.detailsHint}</p>
  <div class="cf-turnstile" data-sitekey="${esc(p.sitekey)}" data-action="${TAKEDOWN_ACTION}" data-language="${lang === 'pt' ? 'pt-pt' : 'en'}" data-size="flexible"></div>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
  <p><button type="submit" class="button">${t.send}</button></p>
</form>`);
  }
  parts.push(`<p class="hint">${t.privacy} <a href="${privacyPath(lang)}">${t.privacyLink}</a>.</p>`);
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    path: takedownFormPath(lang),
    alternates: { pt: takedownFormPath('pt'), en: takedownFormPath('en') },
    body: parts.join('\n'),
  });
}

export function takedownHtml(lang: Lang, request: Request, env: TakedownEnv, headers: Record<string, string>): Response {
  const url = new URL(request.url);
  const open = takedownOpen(env);
  return page(lang, takedownPage(lang, {
    open,
    sitekey: open ? env.TURNSTILE_SITEKEY : undefined,
    asked: (url.searchParams.get('alvo') ?? '').slice(0, MAX_ASKED),
    ok: url.searchParams.get('ok') ?? undefined,
    error: url.searchParams.get('erro') ?? undefined,
  }), 200, headers);
}

// Atomically claims one slot of the global UTC-day auto-hide budget in
// import_state (format: "YYYY-MM-DD:<count>"). Only resets when the stored
// day strictly precedes the requested day, so a late request from an earlier
// UTC day can never overwrite a newer day's counter.
async function claimAutoHide(env: TakedownEnv, now: Date): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const row = await db(env).prepare(
    `INSERT INTO import_state (key, value) VALUES (?1, ?2 || ':1')
     ON CONFLICT (key) DO UPDATE SET value = CASE
       WHEN substr(value, 1, 10) = ?2 THEN ?2 || ':' || (CAST(substr(value, 12) AS INTEGER) + 1)
       ELSE ?2 || ':1'
     END
     WHERE substr(value, 1, 10) < ?2
        OR (substr(value, 1, 10) = ?2 AND CAST(substr(value, 12) AS INTEGER) < ?3)
     RETURNING value`,
  ).bind(TAKEDOWN_HIDES_KEY, day, AUTO_HIDE_DAILY_CAP).first<{ value: string }>();
  return row !== null;
}

// Best-effort refund when Panoramax refuses the report after a slot was claimed.
async function refundAutoHide(env: TakedownEnv, now: Date): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  await db(env).prepare(
    `UPDATE import_state
        SET value = ?2 || ':' || MAX(0, CAST(substr(value, 12) AS INTEGER) - 1)
      WHERE key = ?1 AND substr(value, 1, 10) = ?2`,
  ).bind(TAKEDOWN_HIDES_KEY, day).run().catch(() => {});
}

// POST /report (both languages; the form says which page to go back to).
export async function submitTakedown(request: Request, env: TakedownEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${takedownFormPath(lang)}?${q}`, 303);
  if (!takedownOpen(env)) return back('erro=bad');
  if (!(await allowed(env.TAKEDOWN_LIMIT, clientIp(request), { failClosed: true }))) return back('erro=limit');
  const str = (k: string, max: number) => {
    const v = form.get(k);
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
  };
  const asked = str('alvo', MAX_ASKED);
  const reason = str('motivo', 16) as Reason;
  if (!asked || !REASONS.includes(reason)) return back('erro=bad');
  // The plain-form widget posts its token as cf-turnstile-response.
  if (!(await turnstileOk(env, fetcher, form.get('cf-turnstile-response'), clientIp(request), TAKEDOWN_ACTION))) {
    return back('erro=turnstile');
  }
  const found = await resolvePhoto(env, parseAsked(asked));
  if (!found?.panoramax_id) return back('erro=notfound');
  // Being blurred: its picture is about to be deleted, and a request filed on it
  // would go with it. Said so, also when it is hidden for that, since no
  // moderator will be deciding on it.
  const hold = await holdPhoto(env, found.id, { sent: true });
  if (!hold) return back('erro=blurring');
  const { fetcher: ask, unsure } = bounded(fetcher);
  try {
    return await fileRequest(env, found.id, { asked, reason, details: str('detalhes', MAX_DETAILS) }, ask, unsure, now, back);
  } finally {
    if (!unsure()) await releaseHold(env, hold);
  }
}

// The report on Panoramax and our copies hidden, under the hold of submitTakedown.
async function fileRequest(
  env: TakedownEnv, id: string, { asked, reason, details }: { asked: string; reason: Reason; details: string }, fetcher: Fetch,
  unsure: () => boolean, now: Date, back: (q: string) => Response,
): Promise<Response> {
  // Read again: a blurring that ended just before may have given it a new id.
  const found = await resolvePhoto(env, { picture: id });
  if (!found?.panoramax_id) return back('erro=notfound');
  if (found.status === 'hidden') return back('ok=2');

  const autoHide = await claimAutoHide(env, now);
  if (!autoHide) {
    console.warn(`takedown: daily auto-hide cap (${AUTO_HIDE_DAILY_CAP}) reached; filing report for moderator review of ${found.id}`);
  }

  // Anonymous on purpose (see the top of this file). When the global daily
  // auto-hide cap is reached, file with issue 'other' (not in AUTO_HIDE) so
  // neither Panoramax's trigger nor reconcile() hides the picture before a
  // moderator reviews it.
  const r = await fetcher(`${panoBase(env)}/api/reports`, {
    method: 'POST',
    headers: {
      ...json, 'user-agent': 'OlhaOPosto',
      ...(env.PANORAMAX_REPORT_KEY ? { [REPORT_HEADER]: env.PANORAMAX_REPORT_KEY } : {}),
    },
    body: JSON.stringify({
      issue: autoHide ? ISSUE[reason] : 'other',
      picture_id: found.panoramax_id,
      reporter_comments: `[${reason}]${autoHide ? '' : ' [auto-hide limit]'} ${asked}${details ? `\n${details}` : ''}`,
    }),
  }).catch(() => null);
  if (!r?.ok) {
    // Refund only on a confirmed rejection from Panoramax; a thrown / lost
    // response (r === null) or gateway timeout/error (unsure()) is an
    // uncertain completion where Panoramax may already have recorded the
    // auto-hide report.
    if (autoHide && r && !unsure()) await refundAutoHide(env, now);
    return back('erro=panoramax');
  }
  if (!autoHide) return back('ok=3');
  // What fails here, reconcile() retries on the next cron run.
  await hideCopies(env, found.id, fetcher, now).catch(warn(`takedown: hide copies of ${found.id}`));
  return back('ok=1');
}

// --- Admin panel ---

export interface PanelItem {
  report: Report;
  photo: { id: string; station_id: string; station_name: string | null; evse_compact: string | null; status: string; uncleared: number } | null;
}

// What the open requests on a photo say, for the page that blurs it (src/blur.ts).
export function reportList(lang: Lang, reports: Report[]): string {
  const t = T[lang];
  return `<ul class="plain-list">${reports.map((r) =>
    `<li><strong>${esc(Object.hasOwn(t.issues, r.issue) ? t.issues[r.issue] : r.issue)}</strong>${r.reporter_comments ? `: <span lang="">${esc(r.reporter_comments)}</span>` : ''}</li>`).join('')}</ul>`;
}

const hoursLeft = (openedAt: string, now: Date) =>
  Math.floor((Date.parse(openedAt) + DEADLINE_H * 3_600_000 - now.getTime()) / 3_600_000);

export function takedownItem(lang: Lang, { report: r, photo }: PanelItem, now: Date): string {
  const t = T[lang];
  const left = hoursLeft(r.ts_opened, now);
  const button = (action: string, label: string, cls: string) =>
    `<form method="post" action="${TAKEDOWN_DECIDE}">` +
    `<input type="hidden" name="denuncia" value="${esc(r.id)}">` +
    `<input type="hidden" name="action" value="${action}">` +
    `<input type="hidden" name="lang" value="${lang}">` +
    `<button type="submit" class="${cls}">${label}</button></form>`;
  const viewer = r.picture_id
    ? `<a href="${PANORAMAX_URL}/viewer?pic=${encodeURIComponent(r.picture_id)}" target="_blank" rel="noopener">${t.view}</a>`
    : '';
  const img = photo ? `${STAGING_PREFIX}${encodeURIComponent(photo.id)}/` : '';
  let state: string;
  if (!r.picture_id) state = `<p class="notice">${t.sequence}</p>`;
  else if (!photo) state = `<p class="notice">${t.notOurs} ${viewer}</p>`;
  else {
    state = `<p><strong>${t.station}:</strong> <a href="${stationPath(lang, photo.station_id)}" target="_blank" rel="noopener">${esc(photo.station_name ?? photo.station_id)}</a> <span class="muted">${esc(photo.station_id)}${photo.evse_compact ? ` · ${esc(photo.evse_compact)}` : ''}</span> · ${photo.status === 'published' ? t.visible : t.hidden} · ${viewer}</p>` +
      (photo.uncleared && photo.status !== 'published' ? `<p class="notice">${t.pending}</p>` : '');
  }
  const actions = photo ? button('keep', t.keep, 'button secondary') + `<a class="button secondary" href="${blurPath(lang, photo.id)}">${t.blur}</a>` + dangerDrawer(lang, t.remove, t.removeWhat, button('remove', t.remove, 'button danger')) : '';
  return `<article class="queue-item">
${photo ? `<a href="${img}main.jpg" target="_blank" rel="noopener"><img src="${img}thumb.jpg" alt="" loading="lazy"></a>` : '<div></div>'}
<div>
<p><strong>${t.issueLabel}:</strong> ${esc(t.issues[r.issue] ?? r.issue)}</p>
${r.reporter_comments ? `<p><strong>${t.comments}:</strong> <span lang="">${esc(r.reporter_comments)}</span></p>` : ''}
${state}
<p><strong>${t.received}:</strong> ${esc(r.ts_opened.slice(0, 16).replace('T', ' '))} UTC · ${left < 0 ? `<strong>${t.due(left)}</strong>` : t.due(left)}</p>
${actions ? `<div class="queue-actions">${actions}</div>` : ''}
</div>
</article>`;
}

// The open requests as lines of «Por tratar», with the hours left to decide.
export function takedownRows(lang: Lang, items: PanelItem[], now: Date): InboxRow[] {
  const t = T[lang];
  return items.map((i) => {
    const left = hoursLeft(i.report.ts_opened, now);
    return {
      kind: 'remocoes', tag: t.adminTitle, urgent: true, at: i.report.ts_opened, due: t.due(left),
      title: esc(i.photo?.station_name ?? i.photo?.station_id ?? 'Panoramax'),
      meta: `${esc(Object.hasOwn(t.issues, i.report.issue) ? t.issues[i.report.issue] : i.report.issue)}${i.photo ? ` · ${i.photo.status === 'published' ? t.visible : t.hidden}` : ''}`,
      body: takedownItem(lang, i, now),
    };
  });
}

export function takedownNotes(lang: Lang, q: URLSearchParams): string[] {
  const t = T[lang];
  const ok = q.get('ok') ?? '';
  const err = q.get('erro') ?? '';
  return [
    Object.hasOwn(t.done, ok) ? `<p class="notice ok" role="status">${t.done[ok]}</p>` : '',
    Object.hasOwn(t.adminErrors, err) ? `<p class="notice" role="alert">${esc(t.adminErrors[err])}</p>` : '',
  ].filter(Boolean);
}
// Panoramax could not be read: never the same as «nothing waiting».
export const takedownsUnknown = (lang: Lang) => `<p class="notice" role="alert">${T[lang].adminErrors.list}</p>`;

async function photoFor(env: PhotoEnv, pictureId: string): Promise<PanelItem['photo']> {
  return db(env).prepare(
    `SELECT p.id, p.station_id, s.name AS station_name, p.evse_compact, p.status,
            (SELECT COUNT(*) FROM selections sel WHERE sel.photo_id = p.id AND sel.lost_at IS NULL) AS uncleared
       FROM photos p LEFT JOIN stations s ON s.id = p.station_id
      WHERE p.panoramax_id = ? AND p.panoramax_id IS NOT NULL AND p.status IN ('published', 'hidden')`,
  ).bind(pictureId.toLowerCase()).first<NonNullable<PanelItem['photo']>>();
}

// The open requests with their photos, oldest first; null when Panoramax cannot
// be read. A report whose auto-hide has not reached our copies yet (one that
// did not come from our form) runs reconcile() first, so the page shows what is
// true now. Any other view leaves it to the cron: it costs external requests.
export async function openTakedowns(env: TakedownEnv, fetcher: Fetch, now: Date): Promise<PanelItem[] | null> {
  const reports = await openReports(env, fetcher);
  if (!reports) return null;
  const sorted = [...reports].sort((a, b) => a.ts_opened.localeCompare(b.ts_opened));
  const read = () => Promise.all(sorted.map(async (report) => ({ report, photo: report.picture_id ? await photoFor(env, report.picture_id) : null })));
  const items = await read();
  if (!items.some((i) => i.photo?.status === 'published' && hides(i.report))) return items;
  await reconcile(env, fetcher, reports, now).catch(warn('takedown panel: reconcile'));
  return read();
}

// POST /admin/remocao: remove or keep.
export async function decideTakedown(request: Request, env: TakedownEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try { form = await request.formData(); } catch { return noStore('bad request', 400); }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${takedownsPath(lang)}?${q}`, 303);
  const user: SessionUser | null = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(takedownsPath(lang))}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const id = form.get('denuncia');
  const action = form.get('action');
  if (typeof id !== 'string' || !UUID.test(id) || (action !== 'remove' && action !== 'keep')) return back('erro=bad');
  if (!env.PANORAMAX_TOKEN) return back('erro=closed');

  const base = panoBase(env);
  const got = await fetcher(`${base}/api/reports/${encodeURIComponent(id)}`, { headers: authed(env) }).catch(() => null);
  if (got?.status === 404) return back('erro=stale');   // gone with its picture
  if (!got?.ok) return back('erro=panoramax');
  const report = await got.json().catch(() => null) as Report | null;
  if (!report) return back('erro=panoramax');
  if (!['open', 'open_autofix', 'waiting'].includes(report.status)) return back('erro=stale');
  if (!report.picture_id) return back('erro=bad');
  const photo = await db(env).prepare(
    `SELECT id, station_id, panoramax_set, status FROM photos WHERE panoramax_id = ? AND panoramax_id IS NOT NULL AND status IN ('published', 'hidden')`,
  ).bind(report.picture_id.toLowerCase()).first<{ id: string; station_id: string; panoramax_set: string | null; status: string }>();
  if (!photo) return back('erro=stale');

  // Panoramax already changed before this runs, so a failed log cannot undo it
  // and must not tell the moderator the decision failed (noteDecision warns).
  if (action === 'remove') {
    const r = await removePhoto(env, photo, fetcher, now, { reason: reasonForReport(report.issue) });
    if (r === 'ok') await noteDecision(env, { kind: 'takedown', subject: photo.id, place: photo.station_id, decision: 'removed', detail: report.issue }, user.id, now);
    return back(r === 'ok' ? 'ok=remove' : 'erro=panoramax');
  }

  // A moderator blurred it and the original is still being replaced: showing
  // the picture again would bring the original back (src/blur.ts). Nor may a
  // blurring start before this ends.
  const hold = await holdPhoto(env, photo.id);
  if (!hold) return back('erro=blurring');
  const { fetcher: ask, unsure } = bounded(fetcher);
  try {
    return await keepPhoto(env, photo, report, user, ask, now, back);
  } finally {
    if (!unsure()) await releaseHold(env, hold);
  }
}

// The «Keep» of decideTakedown, under its hold.
async function keepPhoto(
  env: TakedownEnv, photo: { id: string; station_id: string }, report: Report, user: SessionUser, fetcher: Fetch, now: Date,
  back: (q: string) => Response,
): Promise<Response> {
  const base = panoBase(env);
  // keep: close every open report on this picture first, or the next
  // reconcile() would hide it again; then make it public. Without the list
  // (Panoramax slow or down) another report that hides it may still be open:
  // nothing is closed or published.
  const open = await openReports(env, fetcher);
  if (!open) return back('erro=panoramax');
  for (const r of open.filter((x) => x.picture_id?.toLowerCase() === report.picture_id!.toLowerCase())) {
    const res = await fetcher(`${base}/api/reports/${encodeURIComponent(r.id)}`, {
      method: 'PATCH', headers: { ...authed(env), ...json },
      body: JSON.stringify({ status: 'closed_ignored', resolver_comments: `olh'o'posto: kept by a moderator` }),
    }).catch(() => null);
    if (!res?.ok) return back('erro=panoramax');
  }
  const vis = await fetcher(`${base}/api/pictures/${encodeURIComponent(report.picture_id!)}`, {
    method: 'PATCH', headers: { ...authed(env), ...json }, body: JSON.stringify({ visibility: 'anyone' }),
  }).catch(() => null);
  if (!vis?.ok) return back('erro=panoramax');
  const [res] = await db(env).batch([
    db(env).prepare(
      `UPDATE photos SET status = 'published' WHERE id = ?1 AND status = 'hidden'
          AND NOT EXISTS (SELECT 1 FROM import_state WHERE key = ?2 || ?1)`,
    ).bind(photo.id, BLURRING),
    // A merge or alias may have moved this photo while it was hidden; schedule
    // relocatePhotos and advance export_gen in the same transaction (only when
    // status actually changed) so galleries, photos.json and sitemap refresh.
    db(env).prepare(
      `INSERT INTO import_state (key, value)
        SELECT 'relocate_pending', '1' WHERE changes() = 1
            ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
    ),
    db(env).prepare(EXPORT_GEN_IF_CHANGED_SQL),
  ]);
  // > 0, not === 1: D1 counts the published-photo trigger's write too.
  const shown = (res?.meta?.changes ?? 0) > 0;
  if (!shown && await isBlurring(env, photo.id)) return back('erro=blurring');
  await noteDecision(env, { kind: 'takedown', subject: photo.id, place: photo.station_id, decision: 'kept', detail: report.issue }, user.id, now);
  if (shown) {
    // A hide that half-failed leaves selection rows (lost_at NULL) whose files
    // may or may not be gone. Each goes out under the publishers' cleanup
    // lease (retireLive, src/credit.ts): lost, its files deleted, then free,
    // so publishMain writes every link of this photo again. A lost row is
    // skipped by later hides and by reconcile, so it must never keep files:
    // when the delete fails, the lease stays and the credit cron finishes it.
    const { results: live } = await db(env).prepare(
      `SELECT target, photo_id, chosen_at FROM selections WHERE photo_id = ? AND lost_at IS NULL`,
    ).bind(photo.id).all<{ target: string; photo_id: string; chosen_at: string }>();
    let clean = true;
    for (const row of live) {
      if (!(await retireLive(env, row, fetcher, now).catch(() => false))) clean = false;
    }
    try {
      // Only targets still without a main photo are filled: new or lost rows.
      await publishMain(env, photo.id, user.id, fetcher, now);
    } catch {
      return back('ok=keep&erro=publish');
    }
    if (!clean) return back('ok=keep&erro=publish');
  }
  return back('ok=keep');
}
