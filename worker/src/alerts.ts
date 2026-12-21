// The bell for moderators and admins: how many things are waiting in «Por
// tratar» (src/inbox.ts), the same number for all of them.
//
// The header is in every page, and most pages are public and cached, so the
// bell is never in the HTML with a number. The header carries it empty and
// hidden; public/alerts.js asks GET /conta/alertas.json for the total, and
// only when the STAFF_COOKIE hint is there, so anonymous visits cost no
// request. The hint is not a secret and grants nothing: the JSON checks the
// session and the role, and the account page sets or clears the hint on each
// visit. The bell links to the list itself.
import { currentUser, parseCookies, SESSION_COOKIE, SESSION_TTL } from './auth.ts';
import { inboxTotal, type InboxEnv } from './inbox.ts';
import { canModerate } from './moderation.ts';

export const ALERTS_JSON = '/conta/alertas.json';
// Readable by alerts.js, so no HttpOnly. __Host-: Secure, Path=/, no Domain.
export const STAFF_COOKIE = '__Host-oop_staff';
export const staffCookie = (on: boolean) =>
  `${STAFF_COOKIE}=${on ? '1' : ''}; Path=/; Max-Age=${on ? SESSION_TTL : 0}; Secure; SameSite=Lax`;

const json = (status: number, body: unknown, cookies: string[] = []) => {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: h });
};

// GET /conta/alertas.json: { total, partial? } for moderators and admins. Anyone
// else gets 403 and the hint cleared, so their pages stop asking.
export async function alertsJson(request: Request, env: InboxEnv, now = new Date(), fetcher: typeof fetch = fetch): Promise<Response> {
  if (!parseCookies(request.headers.get('cookie')).get(SESSION_COOKIE)) return json(403, null, [staffCookie(false)]);
  const user = await currentUser(request, env).catch(() => null);
  if (!user || !canModerate(user.role)) return json(403, null, [staffCookie(false)]);
  const res = await inboxTotal(env, new URL(request.url).origin, now, fetcher).catch((err) => {
    console.error('alerts: total failed:', err);
    return null;
  });
  return res === null ? json(503, null) : json(200, res);
}
