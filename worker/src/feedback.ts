// Community station ratings and structured check-ins (Docs/arquitetura.md,
// *Avaliações e relatos*): signed-in OpenStreetMap accounts only, shown on the
// station page and through GET /api/v1/stations/{id}/feedback (consumed by
// postos.ocarroeletrico.com).
//
// - Two tables keep overall ratings distinct from temporal session reports:
//   `station_ratings` (one 1-5 star score per user and station, upserted) and
//   `station_checkins` (timestamped ok/issue reports with optional socket and
//   closed-enum issue tags, aggregated over a rolling 90-day window so a
//   repaired station is not buried by old faults).
// - Closed enums only (no free text): publishes immediately without a
//   moderation queue. Free text lives in src/comments.ts.
// - D1 cost: station reads hit the primary key prefix of `station_ratings` and
//   `station_checkins_station` (bounded by WINDOW_DAYS and MAX_CHECKINS_READ),
//   cached 5 min per data centre via memo() and purged locally on writes.

import { currentUser, page, sameOrigin, type AuthEnv } from './auth.ts';
import { day } from './comments.ts';
import { PUBLIC_SQL, isPublic, type PointRow } from './types.ts';
import { memo, memoUrl } from './memo.ts';
import { BRAND, SITE, accountPath, esc, layout, socketOptionLabel, stationPath, termsPath, type Lang } from './pages.ts';
import { allowed, clientIp, type RateEnv } from './ratelimit.ts';

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface Db {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<unknown>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as Db;

export const WINDOW_DAYS = 90;
export const SOCKET_WINDOW_DAYS = 30;
export const CHECKINS_PER_DAY = 15;
export const STATION_COOLDOWN_H = 12;
export const MAX_CHECKINS_READ = 200;
export const MAX_TAGS = 8;
const FEEDBACK_TTL = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const FEEDBACK_SUBMIT = '/avaliacoes';
export const FEEDBACK_DELETE = '/conta/avaliacoes/apagar';
export const myFeedbackPath = (lang: Lang) => (lang === 'pt' ? '/conta/avaliacoes' : '/en/account/feedback');
const ANCHOR = '#avaliacoes';

export type Outcome = 'ok' | 'issue';
export type TagGroup = 'activation' | 'speed' | 'reliability' | 'amenities';

export interface TagDef {
  id: string;
  group: TagGroup;
  scope: 'socket' | 'station';
  label: Record<Lang, string>;
}

export const TAG_GROUPS: readonly { id: TagGroup; label: Record<Lang, string> }[] = [
  { id: 'activation', label: { pt: 'Ativação e pagamento', en: 'Activation and payment' } },
  { id: 'speed', label: { pt: 'Potência de carregamento', en: 'Charging speed' } },
  { id: 'reliability', label: { pt: 'Fiabilidade e equipamento', en: 'Reliability and hardware' } },
  { id: 'amenities', label: { pt: 'Local e comodidades', en: 'Site and amenities' } },
];

export const FEEDBACK_TAGS: readonly TagDef[] = [
  { id: 'rfid_failed', group: 'activation', scope: 'socket', label: { pt: 'Cartão CEME / RFID falhou', en: 'RFID / CEME card failed' } },
  { id: 'app_failed', group: 'activation', scope: 'socket', label: { pt: 'App remota falhou', en: 'Remote app failed' } },
  { id: 'adhoc_failed', group: 'activation', scope: 'socket', label: { pt: 'Pagamento QR / Web falhou', en: 'Ad-hoc QR / web failed' } },
  { id: 'contactless_failed', group: 'activation', scope: 'socket', label: { pt: 'Cartão bancário falhou', en: 'Contactless / bank card failed' } },
  { id: 'unresponsive', group: 'activation', scope: 'socket', label: { pt: 'Posto não responde / bloqueado', en: 'Unresponsive / stuck initializing' } },
  { id: 'low_power', group: 'speed', scope: 'socket', label: { pt: 'Potência abaixo do anunciado', en: 'Lower power than advertised' } },
  { id: 'power_sharing', group: 'speed', scope: 'socket', label: { pt: 'Queda de potência com outro carro', en: 'Power drop with another vehicle' } },
  { id: 'session_cutoff', group: 'reliability', scope: 'socket', label: { pt: 'Carregamento parou sem aviso', en: 'Unexpected session cutoff' } },
  { id: 'hardware_damaged', group: 'reliability', scope: 'socket', label: { pt: 'Conector ou ecrã danificado', en: 'Damaged connector or screen' } },
  { id: 'bay_blocked', group: 'reliability', scope: 'station', label: { pt: 'Lugar bloqueado / acesso difícil', en: 'Bay blocked / poor access' } },
  { id: 'poor_amenities', group: 'amenities', scope: 'station', label: { pt: 'Poucas ou más comodidades', en: 'Missing or poor amenities' } },
  { id: 'no_shelter', group: 'amenities', scope: 'station', label: { pt: 'Sem cobertura / abrigo', en: 'No shelter / cover' } },
  { id: 'poor_lighting', group: 'amenities', scope: 'station', label: { pt: 'Má iluminação / segurança à noite', en: 'Poor lighting / night safety' } },
];

export const TAG_MAP = new Map<string, TagDef>(FEEDBACK_TAGS.map((t) => [t.id, t]));

export interface TagStat {
  tag: string;
  group: TagGroup;
  count: number;
  last_seen: string;
}

export interface SocketFeedback {
  ok: number;
  issue: number;
  recent_issues_30d: number;
  top_tags: string[];
}

export interface FeedbackSummary {
  stars: { average: number | null; count: number };
  checkins: { ok: number; issue: number; total: number };
  truncated: boolean;
  top_tags: TagStat[];
  sockets: Record<string, SocketFeedback>;
}

// --- parsing ---

export function parseOutcome(raw: unknown): Outcome | null {
  return raw === 'ok' || raw === 'issue' ? raw : null;
}

// 0 or empty means "not rated". Returns 'bad' for anything else.
export function parseStars(raw: unknown): number | null | 'bad' {
  if (raw === null || raw === undefined || raw === '' || raw === '0') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 'bad';
}

export function parseTags(raw: unknown[]): string[] {
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    if (TAG_MAP.has(v)) {
      seen.add(v);
      if (seen.size >= MAX_TAGS) break;
    }
  }
  return [...seen];
}

// --- reading & aggregation ---

interface RatingAgg { n: number; s: number | null }
interface CheckinRow { point_id: string | null; outcome: Outcome; tags: string; created_at: string }

export const RATINGS_AGG_SQL = `SELECT COUNT(*) AS n, SUM(stars) AS s FROM station_ratings WHERE station_id = ?`;
export const CHECKINS_RECENT_SQL =
  `SELECT point_id, outcome, tags, created_at
     FROM station_checkins
    WHERE station_id = ? AND deleted_at IS NULL AND created_at >= ?
    ORDER BY created_at DESC
    LIMIT ${MAX_CHECKINS_READ}`;

export function aggregateFeedback(
  rating: RatingAgg | null,
  rows: CheckinRow[],
  now = new Date(),
): FeedbackSummary {
  const count = Number(rating?.n ?? 0);
  const sum = Number(rating?.s ?? 0);
  const average = count > 0 ? Math.round((sum / count) * 10) / 10 : null;

  const recentCut = new Date(now.getTime() - SOCKET_WINDOW_DAYS * 86_400_000).toISOString();
  let ok = 0;
  let issue = 0;
  const tagCounts = new Map<string, { count: number; last_seen: string }>();
  const sockMap = new Map<string, { ok: number; issue: number; recent_issues_30d: number; tags: Map<string, number> }>();

  for (const r of rows) {
    if (r.outcome === 'ok') ok++;
    else if (r.outcome === 'issue') issue++;
    let parsed: unknown = [];
    try { parsed = JSON.parse(r.tags); } catch { parsed = []; }
    const tags = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && TAG_MAP.has(x)) : [];
    for (const tag of tags) {
      const prev = tagCounts.get(tag);
      if (!prev) tagCounts.set(tag, { count: 1, last_seen: r.created_at });
      else {
        prev.count++;
        if (r.created_at > prev.last_seen) prev.last_seen = r.created_at;
      }
    }
    if (r.point_id) {
      let s = sockMap.get(r.point_id);
      if (!s) {
        s = { ok: 0, issue: 0, recent_issues_30d: 0, tags: new Map() };
        sockMap.set(r.point_id, s);
      }
      if (r.outcome === 'ok') s.ok++;
      else if (r.outcome === 'issue') {
        s.issue++;
        if (r.created_at >= recentCut) s.recent_issues_30d++;
      }
      for (const tag of tags) {
        if (TAG_MAP.get(tag)?.scope === 'socket') s.tags.set(tag, (s.tags.get(tag) ?? 0) + 1);
      }
    }
  }

  const top_tags: TagStat[] = [...tagCounts.entries()]
    .map(([tag, info]) => ({ tag, group: TAG_MAP.get(tag)!.group, count: info.count, last_seen: info.last_seen }))
    .sort((a, b) => b.count - a.count || (b.last_seen > a.last_seen ? 1 : b.last_seen < a.last_seen ? -1 : 0));

  const sockets: Record<string, SocketFeedback> = {};
  for (const [pid, s] of sockMap.entries()) {
    sockets[pid] = {
      ok: s.ok,
      issue: s.issue,
      recent_issues_30d: s.recent_issues_30d,
      top_tags: [...s.tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k),
    };
  }

  return {
    stars: { average, count },
    checkins: { ok, issue, total: ok + issue },
    truncated: rows.length >= MAX_CHECKINS_READ,
    top_tags,
    sockets,
  };
}

export async function stationFeedback(env: { DB: unknown }, stationId: string, now = new Date()): Promise<FeedbackSummary> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
  const [rating, checkins] = await Promise.all([
    db(env).prepare(RATINGS_AGG_SQL).bind(stationId).first<RatingAgg>(),
    db(env).prepare(CHECKINS_RECENT_SQL).bind(stationId, since).all<CheckinRow>(),
  ]);
  return aggregateFeedback(rating, checkins.results, now);
}

export const feedbackMemoKey = (stationId: string) => `feedback/${stationId}`;
// The same memos by URL, to purge in every data centre when a merge moves the
// ratings and check-ins (src/aliases.ts).
export const feedbackUrls = (...stationIds: string[]): string[] => stationIds.map((id) => memoUrl(SITE, feedbackMemoKey(id)));

export function cachedStationFeedback(
  origin: string, env: { DB: unknown }, stationId: string, now = new Date(),
): Promise<FeedbackSummary> {
  return memo(origin, feedbackMemoKey(stationId), FEEDBACK_TTL, () => stationFeedback(env, stationId, now));
}

async function purgeFeedback(origin: string, stationId: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.default.delete(memoUrl(origin, feedbackMemoKey(stationId))).catch(() => false);
}

export async function feedbackBody(origin: string, env: { DB: unknown }, stationId: string, now = new Date()) {
  const summary = await cachedStationFeedback(origin, env, stationId, now);
  return {
    station: stationId,
    url: `${SITE}${stationPath('pt', stationId)}${ANCHOR}`,
    window_days: WINDOW_DAYS,
    truncated: summary.truncated,
    stars: summary.stars,
    checkins: summary.checkins,
    top_tags: summary.top_tags,
    sockets: summary.sockets,
  };
}

// --- texts ---

const LOCALE: Record<Lang, string> = { pt: 'pt-PT', en: 'en-GB' };
const fmt1 = (lang: Lang, v: number) => v.toLocaleString(LOCALE[lang], { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const T = {
  pt: {
    heading: 'Avaliações e relatos',
    intro: `Experiência real de quem carregou aqui. Os relatos e problemas mostrados são dos últimos ${WINDOW_DAYS} dias.`,
    none: 'Ainda não há avaliações nem relatos recentes para este posto.',
    starsOf: (v: string) => `${v} de 5 estrelas`,
    starsCount: (n: number) => (n === 1 ? '1 avaliação' : `${n} avaliações`),
    noStars: 'Sem estrelas ainda',
    checkinsSummary: (ok: number, issue: number, pct: number, truncated: boolean) =>
      `${pct}% sem problemas (${ok} ${ok === 1 ? 'carregamento bem-sucedido' : 'carregamentos bem-sucedidos'}, ${issue} ${issue === 1 ? 'relato de problema' : 'relatos de problemas'} ${truncated ? `nos últimos ${MAX_CHECKINS_READ} relatos` : `nos últimos ${WINDOW_DAYS} dias`})`,
    topTags: 'Problemas mais reportados',
    chipScore: (v: string, n: number) => `${v} ★ (${n})`,
    chipOk: (pct: number) => `${pct}% ok`,
    socketIssue: (n: number) => (n === 1 ? `1 problema (${SOCKET_WINDOW_DAYS}d)` : `${n} problemas (${SOCKET_WINDOW_DAYS}d)`),
    btnOk: 'Carreguei bem',
    btnIssue: 'Tive problemas',
    btnRate: 'Avaliar posto',
    fallbackSummary: 'Avaliar ou reportar carregamento',
    dlgTitle: 'Avaliar ou reportar carregamento',
    dlgClose: 'Fechar',
    outcomeLegend: 'Como correu o carregamento?',
    outcomeOk: 'Carreguei sem problemas',
    outcomeIssue: 'Tive problemas',
    outcomeNone: 'Só dar estrelas (sem relato de sessão)',
    starsLabel: 'Classificação global do posto (opcional)',
    starsNotRated: 'Sem classificação',
    starsValue: (n: number) => (n === 1 ? '1 de 5 estrelas' : `${n} de 5 estrelas`),
    socketLabel: 'Tomada utilizada (opcional)',
    socketAny: 'Posto no geral / não especificar',
    tagsToggle: 'Indicar problemas ou detalhes do local (opcional)',
    send: 'Enviar avaliação',
    rules: (terms: string) => `Precisas de entrar com a conta do OpenStreetMap. Podes atualizar as tuas estrelas quando quiseres; só podes enviar um relato por posto a cada ${STATION_COOLDOWN_H} h. Regras nas <a href="${terms}#avaliacoes">condições</a>.`,
    saved: 'Avaliação registada. Obrigado por ajudares a comunidade.',
    errors: {
      empty: 'Escolhe se carregaste bem/com problemas ou atribui uma classificação de 1 a 5 estrelas.',
      bad: 'Os dados enviados não são válidos. Tenta outra vez.',
      station: 'Este posto não aceita avaliações.',
      socket: 'A tomada escolhida não pertence a este posto.',
      limit: `Já enviaste ${CHECKINS_PER_DAY} relatos nas últimas 24 horas. Volta mais tarde.`,
      cooldown: `Já enviaste um relato para este posto nas últimas ${STATION_COOLDOWN_H} horas. Podes atualizar apenas as estrelas ou voltar mais tarde.`,
      rate: 'Demasiados pedidos seguidos. Espera um minuto.',
    } as Record<string, string>,
    mineTitle: 'As minhas avaliações',
    mineIntro: 'As tuas classificações e os teus relatos de carregamento. Apagar é definitivo.',
    mineRatingsH: 'Classificações por estrelas',
    mineCheckinsH: 'Relatos de carregamento',
    mineNoRatings: 'Ainda não classificaste nenhum posto.',
    mineNoCheckins: 'Ainda não enviaste nenhum relato de carregamento.',
    delete: 'Apagar',
    deleted: 'Registo apagado.',
    backAccount: 'Voltar à conta',
    outcomeLabel: { ok: 'Carreguei bem', issue: 'Tive problemas' } as Record<Outcome, string>,
    socketPrefix: 'Tomada',
  },
  en: {
    heading: 'Ratings and reports',
    intro: `Real-world experience from drivers who charged here. Session reports and issue tags cover the last ${WINDOW_DAYS} days.`,
    none: 'No ratings or recent reports for this station yet.',
    starsOf: (v: string) => `${v} out of 5 stars`,
    starsCount: (n: number) => (n === 1 ? '1 rating' : `${n} ratings`),
    noStars: 'No star ratings yet',
    checkinsSummary: (ok: number, issue: number, pct: number, truncated: boolean) =>
      `${pct}% successful (${ok} successful, ${issue} ${issue === 1 ? 'issue report' : 'issue reports'} ${truncated ? `across the latest ${MAX_CHECKINS_READ} reports` : `in the last ${WINDOW_DAYS} days`})`,
    topTags: 'Most reported issues',
    chipScore: (v: string, n: number) => `${v} ★ (${n})`,
    chipOk: (pct: number) => `${pct}% ok`,
    socketIssue: (n: number) => (n === 1 ? `1 issue (${SOCKET_WINDOW_DAYS}d)` : `${n} issues (${SOCKET_WINDOW_DAYS}d)`),
    btnOk: 'Charged successfully',
    btnIssue: 'Had issues',
    btnRate: 'Rate station',
    fallbackSummary: 'Rate or report a charging session',
    dlgTitle: 'Rate or report a charging session',
    dlgClose: 'Close',
    outcomeLegend: 'How did charging go?',
    outcomeOk: 'Charged successfully',
    outcomeIssue: 'Had issues',
    outcomeNone: 'Star rating only (no session report)',
    starsLabel: 'Overall station rating (optional)',
    starsNotRated: 'Not rated',
    starsValue: (n: number) => (n === 1 ? '1 out of 5 stars' : `${n} out of 5 stars`),
    socketLabel: 'Socket used (optional)',
    socketAny: 'Station in general / unspecified',
    tagsToggle: 'Report specific issues or site details (optional)',
    send: 'Submit feedback',
    rules: (terms: string) => `You need to sign in with your OpenStreetMap account. You can update your star rating anytime; session reports have a ${STATION_COOLDOWN_H}-hour cooldown per station. Rules in the <a href="${terms}#avaliacoes">terms</a>.`,
    saved: 'Feedback saved. Thank you for helping the community.',
    errors: {
      empty: 'Choose a charging outcome or give a 1 to 5 star rating.',
      bad: 'The submitted data is not valid. Please try again.',
      station: 'This station does not accept feedback.',
      socket: 'The selected socket does not belong to this station.',
      limit: `You sent ${CHECKINS_PER_DAY} reports in the last 24 hours. Come back later.`,
      cooldown: `You already reported on this station in the last ${STATION_COOLDOWN_H} hours. You can still update your star rating alone or come back later.`,
      rate: 'Too many requests in a row. Wait a minute.',
    } as Record<string, string>,
    mineTitle: 'My ratings and reports',
    mineIntro: 'Your star ratings and charging session reports. Deleting is final.',
    mineRatingsH: 'Star ratings',
    mineCheckinsH: 'Charging reports',
    mineNoRatings: 'You have not rated any station yet.',
    mineNoCheckins: 'You have not sent any charging report yet.',
    delete: 'Delete',
    deleted: 'Removed.',
    backAccount: 'Back to the account',
    outcomeLabel: { ok: 'Charged successfully', issue: 'Had issues' } as Record<Outcome, string>,
    socketPrefix: 'Socket',
  },
};

// Compact chip near the top of the station page (.title-row .chips), linked to #avaliacoes.
export function feedbackChip(lang: Lang, summary: FeedbackSummary): string {
  const t = T[lang];
  const parts: string[] = [];
  if (summary.stars.average !== null && summary.stars.count > 0) {
    parts.push(t.chipScore(fmt1(lang, summary.stars.average), summary.stars.count));
  }
  if (summary.checkins.total > 0) {
    const pct = Math.round((summary.checkins.ok / summary.checkins.total) * 100);
    parts.push(t.chipOk(pct));
  }
  if (!parts.length) return '';
  const warn = summary.checkins.total > 0 && summary.checkins.issue > summary.checkins.ok;
  return `<a class="chip${warn ? ' warn' : ' ok'} fb-chip-link" href="${ANCHOR}">${esc(parts.join(' · '))}</a>`;
}

// Discreet warning badge on a socket row when recent issues were reported on it.
export function socketIssueBadge(lang: Lang, sock?: SocketFeedback): string {
  if (!sock || sock.recent_issues_30d <= 0) return '';
  return `<a class="chip warn socket-issue" href="${ANCHOR}">${esc(T[lang].socketIssue(sock.recent_issues_30d))}</a>`;
}

// The feedback section and progressive <dialog> on the station page.
// The page is public and cached, so the markup is identical for everyone.
export function feedbackSection(
  lang: Lang,
  stationId: string,
  points: PointRow[],
  summary: FeedbackSummary,
  msg: string | null = null,
): string {
  const t = T[lang];
  const notice = msg === 'ok' ? t.saved : null;
  const err = msg && Object.hasOwn(t.errors, msg) ? t.errors[msg] : null;
  const hasData = summary.stars.count > 0 || summary.checkins.total > 0;
  const pct = summary.checkins.total > 0 ? Math.round((summary.checkins.ok / summary.checkins.total) * 100) : 0;

  const starsHtml = summary.stars.average !== null
    ? `<div class="fb-score">
        <meter class="rating" min="0" max="5" value="${summary.stars.average}" aria-labelledby="fb-stars-text" aria-valuetext="${esc(t.starsOf(fmt1(lang, summary.stars.average)))}">${esc(t.starsOf(fmt1(lang, summary.stars.average)))}</meter>
        <span id="fb-stars-text" class="fb-score-text"><strong>${esc(fmt1(lang, summary.stars.average))}</strong> / 5 <span class="muted">(${esc(t.starsCount(summary.stars.count))})</span></span>
      </div>`
    : `<p class="muted fb-no-stars">${t.noStars}</p>`;

  const ratioHtml = summary.checkins.total > 0
    ? `<p class="fb-ratio">
        <progress class="fb-ratio-bar" max="100" value="${pct}" aria-hidden="true"></progress>
        <span>${esc(t.checkinsSummary(summary.checkins.ok, summary.checkins.issue, pct, summary.truncated))}</span>
      </p>`
    : '';

  const tagsSummaryHtml = summary.top_tags.length
    ? `<div class="fb-top-tags">
        <span class="label">${t.topTags}</span>
        <ul class="fb-tag-chips" role="list">
          ${summary.top_tags.slice(0, 6).map((s) => {
            const def = TAG_MAP.get(s.tag);
            const label = def ? def.label[lang] : s.tag;
            return `<li class="chip warn">${esc(label)} <span class="fb-tag-n">(${s.count})</span></li>`;
          }).join('\n          ')}
        </ul>
      </div>`
    : '';

  const socketSelect = points.length
    ? `<div class="fb-field">
        <label for="fb-socket">${t.socketLabel}</label>
        <select id="fb-socket" name="tomada">
          <option value="">${t.socketAny}</option>
          ${points.map((p) => `<option value="${esc(p.point_id)}"${p.evse_compact ? ` data-compact="${esc(p.evse_compact)}"` : ''}>${esc(socketOptionLabel(lang, p))}</option>`).join('\n          ')}
        </select>
      </div>`
    : '';

  const tagFieldsets = TAG_GROUPS.map((g) => {
    const items = FEEDBACK_TAGS.filter((x) => x.group === g.id);
    return `<fieldset class="fb-tag-group">
          <legend>${esc(g.label[lang])}</legend>
          <div class="fb-tag-options">
            ${items.map((item) => `<label class="fb-tag-opt"><input type="checkbox" name="tags" value="${item.id}"><span>${esc(item.label[lang])}</span></label>`).join('\n            ')}
          </div>
        </fieldset>`;
  }).join('\n        ');

  const formHtml = `<form method="post" action="${FEEDBACK_SUBMIT}" id="feedback-form" class="fb-form">
      <input type="hidden" name="lang" value="${lang}">
      <input type="hidden" name="posto" value="${esc(stationId)}">
      <fieldset class="fb-outcome">
        <legend>${t.outcomeLegend}</legend>
        <label class="fb-choice"><input type="radio" name="resultado" value="ok"><span>${t.outcomeOk}</span></label>
        <label class="fb-choice"><input type="radio" name="resultado" value="issue"><span>${t.outcomeIssue}</span></label>
        <label class="fb-choice"><input type="radio" name="resultado" value="" checked><span>${t.outcomeNone}</span></label>
      </fieldset>
      <div class="fb-field fb-stars-field">
        <label for="fb-stars">${t.starsLabel}</label>
        <div class="fb-stars-row">
          <input type="range" class="rating" id="fb-stars" name="estrelas" min="0" max="5" step="1" value="0" aria-valuetext="${esc(t.starsNotRated)}" data-empty="${esc(t.starsNotRated)}" data-one="${esc(t.starsValue(1))}" data-many="${esc(t.starsValue(2).replace('2', '{n}'))}">
          <output for="fb-stars" id="fb-stars-out" class="fb-stars-out" aria-hidden="true">${t.starsNotRated}</output>
        </div>
      </div>
      ${socketSelect}
      <details class="fb-tags-box" id="fb-tags-box">
        <summary>${t.tagsToggle}</summary>
        <div class="fb-tags-groups">
        ${tagFieldsets}
        </div>
      </details>
      <p class="hint">${t.rules(termsPath(lang))}</p>
      <p class="fb-submit-row"><button type="submit" class="button">${t.send}</button></p>
    </form>`;

  return `<section class="card feedback" id="avaliacoes" aria-labelledby="avaliacoes-h">
    <h2 id="avaliacoes-h">${t.heading}</h2>
    <p class="hint">${t.intro}</p>
    ${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ''}${err ? `<p class="notice" role="alert">${esc(err)}</p>` : ''}
    ${hasData ? `<div class="fb-summary">${starsHtml}${ratioHtml}${tagsSummaryHtml}</div>` : `<p class="muted">${t.none}</p>`}
    <div class="fb-actions">
      <button type="button" class="button fb-btn-ok" data-fb-open="ok" hidden>${t.btnOk}</button>
      <button type="button" class="button secondary fb-btn-issue" data-fb-open="issue" hidden>${t.btnIssue}</button>
      <button type="button" class="button secondary" data-fb-open="rate" hidden>${t.btnRate}</button>
    </div>
    <details class="fb-fallback" id="avaliar">
      <summary>${t.fallbackSummary}</summary>
      ${formHtml}
    </details>
  </section>
  <dialog class="feedback-dlg" id="feedback-dialog" closedby="any" aria-labelledby="fb-dlg-title">
    <div class="fb-dlg-head">
      <h2 id="fb-dlg-title">${t.dlgTitle}</h2>
      <button type="button" class="lb-btn" id="fb-dlg-close" aria-label="${esc(t.dlgClose)}">×</button>
    </div>
    <div id="fb-dlg-body"></div>
  </dialog>`;
}

// --- writing ---

const redirect = (location: string) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) => new Response(body, { status, headers: { 'cache-control': 'no-store' } });
const backTo = (lang: Lang, stationId: string, q: string) => `${stationPath(lang, stationId)}?avaliacao=${q}${ANCHOR}`;
const loginTo = (next: string) => redirect(`/auth/osm/login?next=${encodeURIComponent(next)}`);

async function formOf(request: Request): Promise<FormData | null> {
  try { return await request.formData(); } catch { return null; }
}

// Any station with a public page, whatever its source. Merged and re-keyed ones
// redirect to their replacement, where their feedback went (src/merge.ts).
async function feedbackableStation(env: { DB: unknown }, id: string): Promise<boolean> {
  return Boolean(await db(env).prepare(
    `SELECT 1 AS ok FROM stations
      WHERE id = ?1 AND status IN ${PUBLIC_SQL}
        AND NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?1)`,
  ).bind(id).first<{ ok: number }>());
}

// POST /avaliacoes
export async function submitFeedback(request: Request, env: AuthEnv & RateEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const stationId = String(form.get('posto') ?? '').slice(0, 64);
  if (!stationId) return noStore('bad request', 400);

  const outcome = parseOutcome(form.get('resultado'));
  const user = await currentUser(request, env).catch(() => null);
  if (!user) {
    const mode = outcome ?? 'rate';
    return loginTo(`${stationPath(lang, stationId)}?avaliar=${mode}${ANCHOR}`);
  }
  if (!(await allowed(env.FEEDBACK_LIMIT, clientIp(request)))) return redirect(backTo(lang, stationId, 'rate'));
  if (!(await feedbackableStation(env, stationId))) return redirect(backTo(lang, stationId, 'station'));

  const stars = parseStars(form.get('estrelas'));
  if (stars === 'bad') return redirect(backTo(lang, stationId, 'bad'));
  if (!outcome && stars === null) return redirect(backTo(lang, stationId, 'empty'));

  const pointRaw = String(form.get('tomada') ?? '').trim().slice(0, 128);
  const pointId = outcome && pointRaw ? pointRaw : null;
  if (pointId) {
    const hasSocket = await db(env).prepare(`SELECT 1 AS ok FROM evses WHERE station_id = ? AND point_id = ?`)
      .bind(stationId, pointId).first<{ ok: number }>();
    if (!hasSocket) return redirect(backTo(lang, stationId, 'socket'));
  }

  const tags = outcome ? parseTags(form.getAll('tags')) : [];
  const iso = now.toISOString();

  let checkinSkipped: 'limit' | 'cooldown' | 'station' | null = null;
  if (outcome) {
    const dayAgo = new Date(now.getTime() - 24 * 3_600_000).toISOString();
    const cooldownSince = new Date(now.getTime() - STATION_COOLDOWN_H * 3_600_000).toISOString();
    // Fast-path pre-check so we can give the exact reason (limit vs cooldown)
    // without waiting for a write, followed by an atomic conditional INSERT
    // that prevents parallel requests from bypassing either cap or racing with
    // a station re-key. Soft-deleted rows still count for 24 h.
    const recent = await db(env).prepare(
      `SELECT station_id, created_at FROM station_checkins WHERE user_id = ? AND created_at > ?`,
    ).bind(user.id, dayAgo).all<{ station_id: string; created_at: string }>();
    if (recent.results.length >= CHECKINS_PER_DAY) {
      checkinSkipped = 'limit';
    } else if (recent.results.some((r) => r.station_id === stationId && r.created_at > cooldownSince)) {
      checkinSkipped = 'cooldown';
    } else {
      const inserted = await db(env).prepare(
        `INSERT INTO station_checkins (id, station_id, point_id, user_id, outcome, tags, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
          WHERE NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?2)
            AND EXISTS (SELECT 1 FROM stations WHERE id = ?2 AND status IN ${PUBLIC_SQL})
            AND (SELECT COUNT(*) FROM station_checkins WHERE user_id = ?4 AND created_at > ?8) < ?9
            AND NOT EXISTS (SELECT 1 FROM station_checkins WHERE user_id = ?4 AND station_id = ?2 AND created_at > ?10)`,
      ).bind(
        crypto.randomUUID(), stationId, pointId, user.id, outcome, JSON.stringify(tags), iso,
        dayAgo, CHECKINS_PER_DAY, cooldownSince,
      ).run();
      if (inserted.meta.changes === 0) {
        if (!(await feedbackableStation(env, stationId))) {
          checkinSkipped = 'station';
        } else {
          const after = await db(env).prepare(
            `SELECT station_id, created_at FROM station_checkins WHERE user_id = ? AND created_at > ?`,
          ).bind(user.id, dayAgo).all<{ station_id: string; created_at: string }>();
          checkinSkipped = after.results.length >= CHECKINS_PER_DAY ? 'limit' : 'cooldown';
        }
      }
    }
  }

  let ratingSkippedStation = false;
  if (stars !== null && checkinSkipped !== 'station') {
    const upserted = await db(env).prepare(
      `INSERT INTO station_ratings (station_id, user_id, stars, updated_at)
       SELECT ?1, ?2, ?3, ?4
        WHERE NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?1)
          AND EXISTS (SELECT 1 FROM stations WHERE id = ?1 AND status IN ${PUBLIC_SQL})
       ON CONFLICT (station_id, user_id) DO UPDATE SET stars = excluded.stars, updated_at = excluded.updated_at`,
    ).bind(stationId, user.id, stars, iso).run();
    if (upserted.meta.changes === 0) ratingSkippedStation = true;
  }

  if ((outcome && !checkinSkipped) || (stars !== null && !ratingSkippedStation && checkinSkipped !== 'station')) {
    await purgeFeedback(new URL(request.url).origin, stationId);
  }
  return redirect(backTo(lang, stationId, checkinSkipped ?? (ratingSkippedStation ? 'station' : 'ok')));
}

// --- «As minhas avaliações» ---

interface MyRatingRow { station_id: string; station_name: string | null; station_status: string; stars: number; updated_at: string }
interface MyCheckinRow {
  id: string; station_id: string; station_name: string | null; station_status: string; point_id: string | null;
  outcome: Outcome; tags: string; created_at: string;
}

// A rejected manual station has no page to link to.
const stationLink = (lang: Lang, r: { station_id: string; station_name: string | null; station_status: string }) => {
  const name = esc(r.station_name ?? r.station_id);
  return isPublic({ status: r.station_status }) ? `<a href="${stationPath(lang, r.station_id)}${ANCHOR}">${name}</a>` : name;
};

export async function myFeedbackHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) {
    return new Response(null, {
      status: 302,
      headers: { location: `/auth/osm/login?next=${encodeURIComponent(myFeedbackPath(lang))}`, 'cache-control': 'no-store' },
    });
  }
  const t = T[lang];
  const [ratings, checkins] = await Promise.all([
    db(env).prepare(
      `SELECT r.station_id, s.name AS station_name, s.status AS station_status, r.stars, r.updated_at
         FROM station_ratings r JOIN stations s ON s.id = r.station_id
        WHERE r.user_id = ?
        ORDER BY r.updated_at DESC
        LIMIT 200`,
    ).bind(user.id).all<MyRatingRow>(),
    db(env).prepare(
      `SELECT c.id, c.station_id, s.name AS station_name, s.status AS station_status, c.point_id, c.outcome, c.tags, c.created_at
         FROM station_checkins c JOIN stations s ON s.id = c.station_id
        WHERE c.user_id = ? AND c.deleted_at IS NULL
        ORDER BY c.created_at DESC
        LIMIT 200`,
    ).bind(user.id).all<MyCheckinRow>(),
  ]);

  const ok = new URL(request.url).searchParams.get('apagado');
  const parts = [`<h1>${t.mineTitle}</h1>`, `<p>${t.mineIntro}</p>`];
  if (ok) parts.push(`<p class="notice" role="status">${t.deleted}</p>`);

  parts.push(`<h2>${t.mineRatingsH}</h2>`);
  if (!ratings.results.length) {
    parts.push(`<p class="muted">${t.mineNoRatings}</p>`);
  } else {
    for (const r of ratings.results) {
      parts.push(`<article class="lost-item comment">
<p class="comment-meta">${stationLink(lang, r)} · <strong>${esc(t.starsValue(r.stars))}</strong> · <time datetime="${esc(r.updated_at)}">${esc(day(lang, r.updated_at))}</time></p>
<form method="post" action="${FEEDBACK_DELETE}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="tipo" value="rating"><input type="hidden" name="posto" value="${esc(r.station_id)}"><button type="submit" class="button secondary">${t.delete}</button></form>
</article>`);
    }
  }

  parts.push(`<h2>${t.mineCheckinsH}</h2>`);
  if (!checkins.results.length) {
    parts.push(`<p class="muted">${t.mineNoCheckins}</p>`);
  } else {
    for (const c of checkins.results) {
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(c.tags);
        if (Array.isArray(parsed)) tags = parsed.filter((x): x is string => typeof x === 'string');
      } catch { /* ignore */ }
      const tagText = tags.map((id) => TAG_MAP.get(id)?.label[lang] ?? id).join(' · ');
      const sock = c.point_id ? ` · ${t.socketPrefix} <code>${esc(c.point_id)}</code>` : '';
      parts.push(`<article class="lost-item comment">
<p class="comment-meta">${stationLink(lang, c)} · <strong>${esc(t.outcomeLabel[c.outcome])}</strong>${sock} · <time datetime="${esc(c.created_at)}">${esc(day(lang, c.created_at))}</time></p>
${tagText ? `<p class="hint">${esc(tagText)}</p>` : ''}
<form method="post" action="${FEEDBACK_DELETE}"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="tipo" value="checkin"><input type="hidden" name="id" value="${esc(c.id)}"><button type="submit" class="button secondary">${t.delete}</button></form>
</article>`);
    }
  }

  parts.push(`<p><a href="${accountPath(lang)}">${t.backAccount}</a></p>`);
  return page(lang, layout({
    lang, title: `${t.mineTitle} · ${BRAND}`, description: t.mineTitle, noindex: true,
    switchTo: { pt: myFeedbackPath('pt'), en: myFeedbackPath('en') }, body: parts.join('\n'),
  }), 200, headers);
}

// POST /conta/avaliacoes/apagar: only the author's own rating or check-in.
// Check-ins are soft-deleted (content cleared at once, row kept 24 h so
// deleting never resets the daily cap or station cooldown, then purged by cron).
export async function deleteFeedback(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  const form = await formOf(request);
  if (!form) return noStore('bad request', 400);
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return loginTo(myFeedbackPath(lang));

  const kind = form.get('tipo');
  let purgedStation: string | null = null;
  if (kind === 'rating') {
    const stationId = String(form.get('posto') ?? '').slice(0, 64);
    if (stationId) {
      const r = await db(env).prepare(`DELETE FROM station_ratings WHERE station_id = ? AND user_id = ? RETURNING station_id`)
        .bind(stationId, user.id).first<{ station_id: string }>();
      purgedStation = r?.station_id ?? null;
    }
  } else if (kind === 'checkin') {
    const id = String(form.get('id') ?? '');
    if (UUID.test(id)) {
      const r = await db(env).prepare(
        `UPDATE station_checkins SET deleted_at = ?, point_id = NULL, tags = '[]'
          WHERE id = ? AND user_id = ? AND deleted_at IS NULL
          RETURNING station_id`,
      ).bind(now.toISOString(), id.toLowerCase(), user.id).first<{ station_id: string }>();
      purgedStation = r?.station_id ?? null;
    }
  }
  if (purgedStation) await purgeFeedback(new URL(request.url).origin, purgedStation);
  return redirect(`${myFeedbackPath(lang)}?apagado=1`);
}

// From the 6-hour cron: remove soft-deleted check-ins once they are older than
// 24 h and no longer count for the daily cap or station cooldown.
export async function purgeDeletedCheckins(env: { DB: unknown }, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  await db(env).prepare(`DELETE FROM station_checkins WHERE deleted_at IS NOT NULL AND created_at < ?`).bind(before).run();
}
