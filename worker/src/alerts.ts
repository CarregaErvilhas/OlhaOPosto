// The alert bell for moderators and admins: what came in since they last
// cleared it, in the six admin lists.
//
// The header is in every page, and most pages are public and cached, so the
// bell is never in the HTML with a number. The header carries it empty and
// hidden; public/alerts.js asks GET /conta/alertas.json for the total, and
// only when the STAFF_COOKIE hint is there, so anonymous visits cost no
// request. The hint is not a secret and grants nothing: the JSON checks the
// session and the role, and the account page sets or clears the hint on each
// visit. The bell links to the account page, which shows each count next to
// its list and the button that clears them all (ACCOUNT_ACTION, clear_alerts).

import { missingStationsWithPhotos } from './aliases.ts';
import { currentUser, parseCookies, SESSION_COOKIE, SESSION_TTL, type AuthEnv } from './auth.ts';
import { canModerate } from './moderation.ts';
import type { PublishEnv } from './publish.ts';
import { openReports, type Report } from './takedown.ts';
import { memo } from './memo.ts';

const ALERTS_TTL = 300;

export const ALERTS_JSON = '/conta/alertas.json';
// Readable by alerts.js, so no HttpOnly. __Host-: Secure, Path=/, no Domain.
export const STAFF_COOKIE = '__Host-oop_staff';
export const staffCookie = (on: boolean) =>
  `${STAFF_COOKIE}=${on ? '1' : ''}; Path=/; Max-Age=${on ? SESSION_TTL : 0}; Secure; SameSite=Lax`;

export const ALERT_KINDS = ['queue', 'comments', 'users', 'takedowns', 'noMain', 'missing', 'manual'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertCounts = Record<AlertKind, number>;

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface AlertsDb {
  prepare(sql: string): Stmt;
}

// The open Panoramax reports, or null when it cannot be read (or for tests
// and local runs without a token).
export const alertReports = (env: PublishEnv, fetcher: typeof fetch = fetch) =>
  openReports(env, fetcher).catch(() => null);

// Same lists as their pages: only what still needs someone (a photo still
// waiting, a request still open, a target still without its main photo), and
// only what arrived after `seen` (a comment hidden by reports: its last report). Removal requests are Panoramax reports, not
// rows (src/takedown.ts), so they come in as `reports`; when Panoramax cannot
// be read they count as none, as the bell is a hint and the page says more. Accounts have no "done", so every new one
// counts until cleared. Stations missing from the NAP come from the page's own
// list (src/aliases.ts), which drops sites under construction with nothing to
// do: one counts when it changed (the import sets updated_at) or got a photo
// after `seen`.
const COUNTS = `SELECT
  (SELECT COUNT(*) FROM photos WHERE status = 'pending' AND created_at > ?1) AS queue,
  (SELECT COUNT(*) FROM users WHERE created_at > ?1) AS users,
  (SELECT COUNT(*) FROM selections WHERE lost_at IS NOT NULL AND lost_at > ?1) AS noMain,
  (SELECT COUNT(*) FROM comments c WHERE c.status IN ('pending', 'reported')
      AND CASE c.status WHEN 'pending' THEN c.created_at
          ELSE (SELECT MAX(r.reported_at) FROM comment_reports r WHERE r.comment_id = c.id) END > ?1) AS comments,
  (SELECT COUNT(*) FROM stations WHERE source = 'manual' AND status = 'active' AND reviewed_at IS NULL AND added_at > ?1) AS manual`;

const ZERO: AlertCounts = { queue: 0, comments: 0, users: 0, takedowns: 0, noMain: 0, missing: 0, manual: 0 };

export const alertTotal = (c: AlertCounts) => ALERT_KINDS.reduce((n, k) => n + c[k], 0);

// The counts for one moderator or admin. A first look sets the mark to now.
export async function alertCounts(db: AlertsDb, userId: string, now = new Date(), reports?: Report[] | null): Promise<AlertCounts> {
  const row = await db.prepare('SELECT alerts_seen_at FROM users WHERE id = ?').bind(userId).first<{ alerts_seen_at: string | null }>();
  if (!row) return { ...ZERO };
  if (!row.alerts_seen_at) {
    await clearAlerts(db, userId, now);
    return { ...ZERO };
  }
  const c = await db.prepare(COUNTS).bind(row.alerts_seen_at).first<Omit<AlertCounts, 'takedowns' | 'missing'>>();
  const missing = (await missingStationsWithPhotos({ DB: db as unknown as D1Database }, row.alerts_seen_at)).length;
  // Panoramax writes ts_opened with an offset, ours ends in Z: compare times.
  const seen = Date.parse(row.alerts_seen_at);
  const takedowns = (reports ?? []).filter((r) => Date.parse(r.ts_opened) > seen).length;
  const got = { ...ZERO, ...c, takedowns, missing } as AlertCounts;
  return Object.fromEntries(ALERT_KINDS.map((k) => [k, Number(got[k]) || 0])) as AlertCounts;
}

export async function clearAlerts(db: AlertsDb, userId: string, now = new Date()): Promise<void> {
  await db.prepare('UPDATE users SET alerts_seen_at = ? WHERE id = ?').bind(now.toISOString(), userId).run();
}

const json = (status: number, body: unknown, cookies: string[] = []) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: h });
};

// Memoized alert counts shared by /conta and /conta/alertas.json. The cache
// key carries `alerts_seen_at`, so clearing the bell reflects immediately.
export async function cachedAlertCounts(
  origin: string, env: AuthEnv & PublishEnv, userId: string, now = new Date(), fetcher: typeof fetch = fetch,
): Promise<AlertCounts> {
  const db = env.DB as unknown as AlertsDb;
  const seen = await db.prepare('SELECT alerts_seen_at FROM users WHERE id = ?').bind(userId)
    .first<{ alerts_seen_at: string | null }>();
  if (!seen?.alerts_seen_at) {
    return alertCounts(db, userId, now, await alertReports(env, fetcher));
  }
  return memo(origin, `alerts-counts/${userId}/${seen.alerts_seen_at}`, ALERTS_TTL, async () =>
    alertCounts(db, userId, now, await alertReports(env, fetcher)));
}

// GET /conta/alertas.json: { total } for moderators and admins. Anyone else
// gets 403 and the hint cleared, so their pages stop asking.
export async function alertsJson(request: Request, env: AuthEnv & PublishEnv, now = new Date(), fetcher: typeof fetch = fetch): Promise<Response> {
  if (!parseCookies(request.headers.get('cookie')).get(SESSION_COOKIE)) return json(403, null, [staffCookie(false)]);
  const user = await currentUser(request, env).catch(() => null);
  if (!user || !canModerate(user.role)) return json(403, null, [staffCookie(false)]);
  const total = await cachedAlertCounts(new URL(request.url).origin, env, user.id, now, fetcher)
    .then(alertTotal, () => null);
  if (total === null) return json(503, null);
  return json(200, { total });
}
