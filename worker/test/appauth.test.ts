import assert from 'node:assert/strict';
import { test } from 'node:test';

import { APP_NAME, REDIRECTS, appAuthorize, appToken, parseAppRequest } from '../src/appauth.ts';
import { langOf, packOAuth, pkceChallenge, tokenHash, unpackOAuth, type AuthEnv } from '../src/auth.ts';
import { optionalCaller } from '../src/photoapi.ts';
import { appLimit } from '../src/ratelimit.ts';
import { COMMENT_SCOPE, MAX_ACTIVE, SENDING, apiCaller, createToken, listTokens, sendsOnly, tokenUser } from '../src/tokens.ts';
import { d1 } from './d1.ts';

const NOW = new Date('2026-11-25T10:00:00Z');
const SITE = 'https://olhaoposto.ocarroeletrico.com';
const APP = REDIRECTS[0];
const VERIFIER = 'v'.repeat(43);
const STATE = 's'.repeat(22);
const HEADERS = { 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'" };
const COOKIE = '__Host-oop_session=sess';

async function setup(role = 'contributor') {
  const db = d1();
  db.sql.prepare(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('ana', 1, 'Ana <3', ?, 'x', 'x')`).run(role);
  db.sql.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, 'ana', 'x', '2999-01-01')`)
    .run(await tokenHash('sess'));
  const env = { DB: db, OSM_CLIENT_ID: 'id', OSM_CLIENT_SECRET: 's' } as unknown as AuthEnv;
  const asked = {
    redirect_uri: APP, state: STATE, code_challenge: await pkceChallenge(VERIFIER), code_challenge_method: 'S256', lang: 'en',
  };
  const wider = { ...asked, scope: 'photos:send comments:send' };
  const open = (cookie = COOKIE, q: Record<string, string> = asked) =>
    appAuthorize(new Request(`${SITE}/auth/app?${new URLSearchParams(q)}`, { headers: { cookie } }), env, HEADERS, NOW);
  const answer = (decision: string, headers: Record<string, string> = { origin: SITE, cookie: COOKIE }, account = 'ana', fields: Record<string, string> = asked) =>
    appAuthorize(new Request(`${SITE}/auth/app`, { method: 'POST', headers, body: new URLSearchParams({ ...fields, account, decision }) }), env, HEADERS, NOW);
  const swap = (fields: Record<string, string>, now = NOW) =>
    appToken(new Request(`${SITE}/auth/app/token`, {
      method: 'POST', body: new URLSearchParams({ code_verifier: VERIFIER, redirect_uri: APP, ...fields }),
    }), env, now);
  const code = async () => new URL((await answer('approve')).headers.get('location')!).searchParams.get('code')!;
  return { db, env, asked, wider, open, answer, swap, code };
}

test('parseAppRequest: only our own app, with PKCE', async () => {
  const { asked } = await setup();
  const parse = (over: Record<string, string>) => parseAppRequest(new URLSearchParams({ ...asked, ...over }));
  assert.equal(parse({})?.redirectUri, APP);
  assert.equal(parse({ lang: 'fr' })?.lang, 'pt');
  for (const uri of ['https://evil.example/', `${APP}/x`, `${APP}?a=b`, 'com.evil:/signed-in', '']) assert.equal(parse({ redirect_uri: uri }), null, uri);
  assert.equal(parse({ code_challenge_method: 'plain' }), null);
  assert.equal(parse({ code_challenge: 'short' }), null);
  assert.equal(parse({ state: 'x' }), null);
});

test('the page: OpenStreetMap first, then who is asking, and the browser may go back to the app', async () => {
  const { open, asked } = await setup();
  const signedOut = await open('');
  assert.equal(signedOut.status, 302);
  const next = new URL(signedOut.headers.get('location')!, SITE).searchParams.get('next')!;
  assert.equal(next, `/auth/app?${new URLSearchParams(asked)}`);
  // In the app's language if OpenStreetMap says no, and without what is not ours.
  assert.equal(langOf(next), 'en');
  assert.equal(langOf(next.replace('lang=en', 'lang=pt')), 'pt');
  const padded = await open('', { ...asked, junk: 'x'.repeat(5000) });
  assert.equal(padded.headers.get('location'), signedOut.headers.get('location'));

  const page = await open();
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy')!, /form-action 'self' com\.ocarroeletrico\.cabosolto:;/);
  const html = await page.text();
  assert.ok(html.includes('Ana &lt;3'));
  assert.ok(html.includes('value="approve"'));

  const bad = await open(COOKIE, { ...asked, redirect_uri: 'https://evil.example/' });
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get('location'), null);
  assert.ok(!(await bad.text()).includes('evil.example'));
});

test('a yes gives a code that works once, for a token that only sends photos', async () => {
  const { db, env, answer, swap } = await setup('admin');
  const back = await answer('approve');
  assert.equal(back.status, 303);
  const to = back.headers.get('location')!;
  assert.ok(to.startsWith(`${APP}?`));
  const q = new URL(to).searchParams;
  assert.equal(q.get('state'), STATE);
  const code = q.get('code')!;
  // Only its hash is kept.
  assert.equal((db.sql.prepare('SELECT code_hash FROM app_codes').get() as { code_hash: string }).code_hash, await tokenHash(code));

  const res = await swap({ code });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const made = await res.json() as { token: string; name: string; expires_at: string };
  assert.equal(made.name, 'Ana <3');
  assert.equal(made.expires_at, '2027-11-25T10:00:00.000Z');
  assert.deepEqual((await tokenUser(db, made.token, NOW))?.scopes, ['photos:send']);
  assert.ok(!('user' in await apiCaller(new Request(SITE, { method: 'POST', headers: { authorization: `Bearer ${made.token}` } }), env, COMMENT_SCOPE, NOW)));
  assert.deepEqual((await listTokens(db, 'ana', NOW)).map((t) => t.name), [APP_NAME]);

  const call = (scope: Parameters<typeof apiCaller>[2]) =>
    apiCaller(new Request(`${SITE}/api/v1/photos`, { method: 'POST', headers: { authorization: `Bearer ${made.token}` } }), env, scope, NOW);
  assert.ok('user' in await call(SENDING));
  // Removing or moving photos, and choosing main ones, even for an admin.
  assert.deepEqual(await call('photos:write'), { error: 'missing_scope', status: 403 });
  assert.deepEqual(await call('selections:write'), { error: 'missing_scope', status: 403 });

  // Reading, it is no one: an admin's phone does not show what others have waiting.
  assert.equal(await optionalCaller(new Request(SITE, { headers: { authorization: `Bearer ${made.token}` } }), env), null);

  assert.equal((await swap({ code })).status, 400);
  assert.equal((await listTokens(db, 'ana', NOW)).length, 1);
});

test('an app that also asks to comment: the page says so, and the token gets what the page said', async () => {
  const { db, env, asked, wider, open, answer, swap } = await setup('admin');
  for (const scope of ['comments:send', 'photos:send photos:write', 'photos:send  comments:send', 'photos:send photos:send', 'selections:write']) {
    assert.equal(parseAppRequest(new URLSearchParams({ ...asked, scope })), null, scope);
  }
  // It goes with the request through OpenStreetMap's sign-in, and in the page's form.
  const next = new URL((await open('', wider)).headers.get('location')!, SITE).searchParams.get('next')!;
  assert.equal(new URL(next, SITE).searchParams.get('scope'), wider.scope);
  // As the cookie keeps it, whole even with the longest request there can be.
  const long = `/auth/app?${new URLSearchParams({ ...wider, redirect_uri: REDIRECTS[1], state: 's'.repeat(128) })}`;
  const cookie = packOAuth('s', 'v'.repeat(43), long);
  assert.equal(unpackOAuth(cookie)?.next, long);
  assert.ok(cookie.length < 2000);
  const before = await (await open()).text();
  const html = await (await open(COOKIE, wider)).text();
  assert.ok(html.includes('name="scope" value="photos:send comments:send"') && html.includes('comment on stations'));
  assert.ok(!before.includes('name="scope"') && !before.includes('comment on stations'));

  const back = await answer('approve', undefined, 'ana', wider);
  const res = await swap({ code: new URL(back.headers.get('location')!).searchParams.get('code')!, scope: 'photos:write' });
  const made = await res.json() as { token: string; scope: string };
  assert.equal(made.scope, 'photos:send comments:send');
  assert.deepEqual((await tokenUser(db, made.token, NOW))?.scopes, ['photos:send', 'comments:send']);
  const request = new Request(SITE, { headers: { authorization: `Bearer ${made.token}` } });
  assert.ok('user' in await apiCaller(request, env, COMMENT_SCOPE, NOW));
  assert.deepEqual(await apiCaller(request, env, 'photos:write', NOW), { error: 'missing_scope', status: 403 });
  // Still no one for reading, though it has two scopes now.
  assert.equal(await optionalCaller(request, env), null);
});

test('a code from before the scopes were kept gives a token that only sends photos', async () => {
  const { db, swap } = await setup();
  db.sql.prepare(`INSERT INTO app_codes (code_hash, user_id, redirect_uri, challenge, expires_at) VALUES (?, 'ana', ?, ?, '2026-11-25T10:04:00.000Z')`)
    .run(await tokenHash('old'), APP, await pkceChallenge(VERIFIER));
  assert.equal((await (await swap({ code: 'old' })).json() as { scope: string }).scope, 'photos:send');
});

test('two exchanges of one code at once give one token', async () => {
  const { db, swap, code } = await setup();
  const c = await code();
  assert.deepEqual((await Promise.all([swap({ code: c }), swap({ code: c })])).map((r) => r.status).sort(), [200, 400]);
  assert.equal((await listTokens(db, 'ana', NOW)).length, 1);
});

test('a huge form is refused before it is read', async () => {
  const { env } = await setup();
  const huge = new Request(`${SITE}/auth/app`, { method: 'POST', headers: { origin: SITE, cookie: COOKIE }, body: 'a='.padEnd(5000, 'x') });
  assert.equal((await appAuthorize(huge, env, HEADERS, NOW)).status, 413);
});

test('a no goes back to the app without a code', async () => {
  const { db, answer } = await setup();
  const q = new URL((await answer('deny')).headers.get('location')!).searchParams;
  assert.equal(q.get('error'), 'access_denied');
  assert.equal(q.get('state'), STATE);
  assert.equal(q.get('code'), null);
  assert.equal((db.sql.prepare('SELECT COUNT(*) AS n FROM app_codes').get() as { n: number }).n, 0);
});

test('each step of the sign-in has its own count', async () => {
  const keys: string[] = [];
  const env = { LOGIN_LIMIT: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: true }; } } };
  await appLimit(env, false, '1.2.3.4');
  await appLimit(env, true, '1.2.3.4');
  assert.deepEqual(keys, ['app:1.2.3.4', 'app-token:1.2.3.4']);
});

test('only the app\'s token is for sending only', () => {
  assert.equal(sendsOnly({ scopes: ['photos:send'] }), true);
  assert.equal(sendsOnly({ scopes: ['photos:send', 'comments:send'] }), true);
  assert.equal(sendsOnly({ scopes: ['comments:send'] }), true);
  assert.equal(sendsOnly({ scopes: ['photos:write', 'photos:send'] }), false);
  // A demoted moderator's, with nothing left: still that person, for reading.
  assert.equal(sendsOnly({ scopes: [] }), false);
});

test('the answer only counts from our own page, with a session', async () => {
  const { answer } = await setup();
  assert.equal((await answer('approve', { origin: 'https://evil.example', cookie: COOKIE })).status, 403);
  assert.equal((await answer('approve', { origin: SITE })).status, 401);
});

test('a yes said while another account was signed in shows the page again', async () => {
  const { db, answer } = await setup();
  const again = await answer('approve', undefined, 'rui');
  assert.equal(again.status, 200);
  assert.ok((await again.text()).includes('name="account" value="ana"'));
  assert.equal((db.sql.prepare('SELECT COUNT(*) AS n FROM app_codes').get() as { n: number }).n, 0);
});

test('a code with the wrong verifier or address, or too late, is spent for nothing', async () => {
  const { db, swap, code } = await setup();
  const tries: [Record<string, string>, Date?][] = [
    [{ code_verifier: 'w'.repeat(43) }], [{ redirect_uri: REDIRECTS[1] }], [{}, new Date(NOW.getTime() + 6 * 60_000)],
  ];
  for (const [wrong, when] of tries) {
    const c = await code();
    const res = await swap({ code: c, ...wrong }, when);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'invalid_grant' });
    assert.equal((await swap({ code: c })).status, 400);
  }
  assert.equal((await swap({ code: 'x', code_verifier: 'short' })).status, 400);
  assert.equal((await listTokens(db, 'ana', NOW)).length, 0);
});

test('with every token taken, the page says so before the app gets anything', async () => {
  const { db, open, answer, swap, code } = await setup();
  const early = await code();
  for (let i = 0; i < MAX_ACTIVE; i++) await createToken(db, 'ana', { name: `t${i}`, scopes: ['photos:write'], days: 30 }, NOW);
  const page = await open();
  assert.equal(page.status, 409);
  assert.ok((await page.text()).includes('/en/account#h-tokens'));
  assert.equal((await answer('approve')).status, 409);
  assert.deepEqual([await swap({ code: early })].map((r) => r.status), [409]);
});

test('signing out in the app revokes its token, and expired codes go with the next sign-in', async () => {
  const { db, env, swap, code } = await setup();
  const { token } = await (await swap({ code: await code() })).json() as { token: string };
  const out = (t: string) => appToken(new Request(`${SITE}/auth/app/token`, { method: 'DELETE', headers: { authorization: `Bearer ${t}` } }), env, NOW);
  assert.equal((await out(token)).status, 204);
  assert.equal(await tokenUser(db, token, NOW), null);
  assert.equal((await out(token)).status, 204);
  assert.equal((await appToken(new Request(`${SITE}/auth/app/token`, { method: 'DELETE' }), env, NOW)).status, 401);

  db.sql.exec(`INSERT INTO app_codes (code_hash, user_id, redirect_uri, challenge, expires_at) VALUES ('old', 'ana', 'x', 'x', '2026-11-25T09:00:00.000Z')`);
  await code();
  assert.equal(db.sql.prepare(`SELECT 1 FROM app_codes WHERE code_hash = 'old'`).get(), undefined);
});
