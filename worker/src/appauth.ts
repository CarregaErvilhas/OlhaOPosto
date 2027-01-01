// Signing in from the Android app, Cabo Solto (Docs/arquitetura.md, *Entrar na app*).
//
// The app opens APP_AUTH in the phone's browser, where the person signs in with
// OpenStreetMap as on the site, and always sees who is asking and for what. A yes
// sends the browser back to the app with a one-time code, and the app swaps it for
// an API token (src/tokens.ts) that can only send photos and, if the app asked for
// it, comments on stations, which is how questions are answered. It is listed on the
// account page with the others and is revoked there, or by the app when the person
// signs out.
//
// This is OAuth's authorization code flow with PKCE (RFC 7636, RFC 8252), for one
// client that is ours. The provider in src/oauth.ts stays with the MCP server: its
// tokens only open /mcp, last an hour and are kept in KV, where nothing can be used
// just once for sure.
import { currentUser, loginEnabled, page, pkceChallenge, randomToken, sameOrigin, tokenHash, type AuthEnv, type SessionUser } from './auth.ts';
import { readCappedText } from './http.ts';
import { accountPath, BRAND, esc, layout, privacyPath, termsPath, type Lang } from './pages.ts';
import { APP_SCOPES, COMMENT_SCOPE, MAX_ACTIVE, SEND_SCOPE, bearer, createToken, listTokens, revokeTokenItself, type AppScope, type TokenDb } from './tokens.ts';

export const APP_AUTH = '/auth/app';
export const APP_TOKEN = '/auth/app/token';
export const APP_NAME = 'Cabo Solto (Android)';
const APP_DAYS = 365;
const CODE_MS = 5 * 60_000;
const MAX_FORM = 4096;

// The app's own addresses, in full: the released one and the builds that install
// next to it. Any app on a phone can claim an address like these, which is why the
// code is worth nothing without the verifier (PKCE), and why the page says to go on
// only if the person has just asked for it.
const APP_IDS = ['com.ocarroeletrico.cabosolto', 'com.ocarroeletrico.cabosolto.prototipo', 'com.ocarroeletrico.cabosolto.debug'];
export const REDIRECTS = APP_IDS.map((id) => `${id}:/signed-in`);

export interface AppRequest {
  redirectUri: string;
  state: string;
  challenge: string;
  scopes: AppScope[];
  lang: Lang;
}

// Up to 0.7.0 the app asks for nothing in particular, and gets what it always got.
function parseScopes(raw: string): AppScope[] | null {
  if (!raw) return [SEND_SCOPE];
  const asked = raw.split(' ');
  // In our order, whatever theirs: always the photos, and nothing unknown.
  const scopes = APP_SCOPES.filter((s) => asked.includes(s));
  return scopes.length === asked.length && scopes.includes(SEND_SCOPE) ? scopes : null;
}

// What the app asked for, from the URL or from our own form. Null for anything else.
export function parseAppRequest(q: { get(name: string): unknown }): AppRequest | null {
  const text = (name: string) => { const v = q.get(name); return typeof v === 'string' ? v : ''; };
  const redirectUri = text('redirect_uri');
  const state = text('state');
  const challenge = text('code_challenge');
  if (!REDIRECTS.includes(redirectUri) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return null;
  // SHA-256 in base64url, always 43 characters.
  if (text('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  const scopes = parseScopes(text('scope'));
  if (!scopes) return null;
  return { redirectUri, state, challenge, scopes, lang: text('lang') === 'en' ? 'en' : 'pt' };
}

const T = {
  pt: {
    title: 'Entrar na app Cabo Solto',
    intro: `A app <strong>Cabo Solto</strong> quer enviar fotos para o ${BRAND} em teu nome.`,
    introAnswers: `A app <strong>Cabo Solto</strong> quer enviar fotos e respostas para o ${BRAND} em teu nome.`,
    signedIn: (n: string) => `Entraste como <strong lang="">${n}</strong>.`,
    can: 'Só pode enviar fotos, que passam pela moderação como as que envias aqui. Não vê a tua palavra-passe, nem retira fotos ou muda a tua conta.',
    canAnswers: 'Só pode enviar fotos, que passam pela moderação como as que envias aqui, e comentar postos, que é como se responde às perguntas. Os comentários são públicos, com o teu nome, e têm as regras e os limites dos que fazes aqui. Não vê a tua palavra-passe, nem retira fotos, apaga comentários ou muda a tua conta.',
    careful: 'Continua só se acabaste de carregar em «Entrar» na app.',
    rules: `O que enviares segue as <a href="${termsPath('pt')}">condições de utilização</a>. Podes sair na própria app ou na <a href="${accountPath('pt')}#h-tokens">tua conta</a>, em «Tokens de API». O que guardamos está na <a href="${privacyPath('pt')}">política de privacidade</a>.`,
    approve: 'Continuar na app',
    deny: 'Cancelar',
    full: `Já tens ${MAX_ACTIVE} tokens ativos, o máximo. Revoga um na <a href="${accountPath('pt')}#h-tokens">tua conta</a> e volta a carregar em «Entrar» na app.`,
    bad: 'Este endereço só funciona a partir da app Cabo Solto. Volta à app e carrega em «Entrar».',
    off: 'De momento não dá para iniciar sessão. Tenta mais tarde.',
    ended: 'A tua sessão terminou. Volta à app e carrega em «Entrar».',
  },
  en: {
    title: 'Sign in to the Cabo Solto app',
    intro: `The <strong>Cabo Solto</strong> app wants to send photos to ${BRAND} on your behalf.`,
    introAnswers: `The <strong>Cabo Solto</strong> app wants to send photos and answers to ${BRAND} on your behalf.`,
    signedIn: (n: string) => `Signed in as <strong lang="">${n}</strong>.`,
    can: 'It can only send photos, which are moderated like the ones you send here. It never sees your password, and cannot remove photos or change your account.',
    canAnswers: 'It can only send photos, which are moderated like the ones you send here, and comment on stations, which is how questions are answered. Comments are public, under your name, with the same rules and limits as the ones you write here. It never sees your password, and cannot remove photos, delete comments or change your account.',
    careful: 'Go on only if you have just pressed “Sign in” in the app.',
    rules: `What you send follows the <a href="${termsPath('en')}">terms of use</a>. You can sign out in the app itself or on <a href="${accountPath('en')}#h-tokens">your account</a>, under “API tokens”. What we keep is in the <a href="${privacyPath('en')}">privacy policy</a>.`,
    approve: 'Continue in the app',
    deny: 'Cancel',
    full: `You already have ${MAX_ACTIVE} active tokens, the most you can have. Revoke one on <a href="${accountPath('en')}#h-tokens">your account</a>, then press “Sign in” in the app again.`,
    bad: 'This address only works from the Cabo Solto app. Go back to the app and press “Sign in”.',
    off: 'Signing in is not available right now. Try again later.',
    ended: 'Your session has ended. Go back to the app and press “Sign in”.',
  },
};

const sheet = (lang: Lang, inner: string) =>
  layout({ lang, title: T[lang].title, description: T[lang].title, noindex: true, installDefer: true, body: `<div class="page-msg prose">\n<h1>${T[lang].title}</h1>\n${inner}\n</div>` });

// The request again, and nothing else that came with it.
const fieldsOf = (req: AppRequest) => ({
  redirect_uri: req.redirectUri, state: req.state, code_challenge: req.challenge, code_challenge_method: 'S256', lang: req.lang,
  // Not when it is what they all get: the address goes in a cookie.
  ...(req.scopes.length > 1 ? { scope: req.scopes.join(' ') } : {}),
});

function consent(req: AppRequest, user: SessionUser): string {
  const t = T[req.lang];
  const answers = req.scopes.includes(COMMENT_SCOPE);
  const hidden = Object.entries({ ...fieldsOf(req), account: user.id }).map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value)}">`).join('');
  return sheet(req.lang, `<p>${answers ? t.introAnswers : t.intro}</p>
<p>${t.signedIn(esc(user.name))}</p>
<p>${answers ? t.canAnswers : t.can}</p>
<p class="notice">${t.careful}</p>
<form method="post" action="${APP_AUTH}">${hidden}
<p><button type="submit" name="decision" value="approve" class="button">${t.approve}</button>
<button type="submit" name="decision" value="deny" class="button secondary">${t.deny}</button></p>
</form>
<p class="hint">${t.rules}</p>`);
}

// Our form's answer is a redirect to the app, which the browser checks against
// form-action too: without the app's address there, Chrome stops it.
const withApp = (headers: Record<string, string>, req: AppRequest) => ({
  ...headers,
  'content-security-policy': headers['content-security-policy']
    ?.replace("form-action 'self'", `form-action 'self' ${req.redirectUri.slice(0, req.redirectUri.indexOf(':') + 1)}`) ?? "default-src 'none'",
});

const backToApp = (req: AppRequest, answer: Record<string, string>) => new Response(null, {
  status: 303,
  headers: { location: `${req.redirectUri}?${new URLSearchParams({ ...answer, state: req.state })}`, 'cache-control': 'no-store' },
});

// GET shows the page, POST takes the answer.
export async function appAuthorize(request: Request, env: AuthEnv, headers: Record<string, string>, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  const post = request.method === 'POST';
  if (post && !sameOrigin(request)) return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  const text = post ? await readCappedText(request, MAX_FORM) : null;
  if (post && text === null) return new Response('payload too large', { status: 413, headers: { 'cache-control': 'no-store' } });
  const form = text === null ? null : new URLSearchParams(text);
  const req = parseAppRequest(form ?? url.searchParams);
  const say = (lang: Lang, status: number, text: string) => page(lang, sheet(lang, `<p>${text}</p>`), status, headers);
  if (!req) {
    const lang: Lang = (form ?? url.searchParams).get('lang') === 'en' ? 'en' : 'pt';
    return say(lang, 400, T[lang].bad);
  }
  const t = T[req.lang];
  if (!loginEnabled(env)) return say(req.lang, 503, t.off);
  const user = await currentUser(request, env);
  if (!user) {
    if (post) return say(req.lang, 401, t.ended);
    // Back here after OpenStreetMap, with the same request: it travels in a cookie, which has to stay short.
    return new Response(null, {
      status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(`${APP_AUTH}?${new URLSearchParams(fieldsOf(req))}`)}`, 'cache-control': 'no-store' },
    });
  }
  if (form && form.get('decision') !== 'approve') return backToApp(req, { error: 'access_denied' });
  // Said here, where the account page is one tap away, and not later in the app.
  if ((await listTokens(env.DB as unknown as TokenDb, user.id, now)).length >= MAX_ACTIVE) return say(req.lang, 409, t.full);
  // Also when another account signed in while the page was open: the yes was for the one it named.
  if (!form || form.get('account') !== user.id) return page(req.lang, consent(req, user), 200, withApp(headers, req));

  const code = randomToken(32);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM app_codes WHERE expires_at <= ?').bind(now.toISOString()),
    env.DB.prepare('INSERT INTO app_codes (code_hash, user_id, redirect_uri, challenge, expires_at, scopes) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await tokenHash(code), user.id, req.redirectUri, req.challenge, new Date(now.getTime() + CODE_MS).toISOString(), req.scopes.join(' ')),
  ]);
  return backToApp(req, { code });
}

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

// POST swaps the code for the token, DELETE revokes the token that comes in the
// request. Neither reads the session cookie.
export async function appToken(request: Request, env: AuthEnv, now = new Date()): Promise<Response> {
  const db = env.DB as unknown as TokenDb;
  if (request.method === 'DELETE') {
    const token = bearer(request);
    if (!token) return json(401, { error: 'sign_in_required' });
    // One already revoked, or expired, is as gone as the app wants it.
    await revokeTokenItself(db, token, now);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  }
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  const text = await readCappedText(request, MAX_FORM);
  if (text === null) return json(413, { error: 'payload_too_large' });
  const form = new URLSearchParams(text);
  const code = form.get('code') ?? '';
  const verifier = form.get('code_verifier') ?? '';
  if (!code || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return json(400, { error: 'invalid_request' });
  // Gone with the first try, right or wrong: a stolen code gets no second guess.
  const row = await env.DB.prepare('DELETE FROM app_codes WHERE code_hash = ? RETURNING user_id, redirect_uri, challenge, expires_at, scopes')
    .bind(await tokenHash(code)).first<{ user_id: string; redirect_uri: string; challenge: string; expires_at: string; scopes: string }>();
  if (!row || row.expires_at <= now.toISOString() || row.redirect_uri !== form.get('redirect_uri')
    || row.challenge !== await pkceChallenge(verifier)) return json(400, { error: 'invalid_grant' });
  const user = await env.DB.prepare('SELECT COALESCE(pseudonym, osm_name) AS name FROM users WHERE id = ?')
    .bind(row.user_id).first<{ name: string }>();
  if (!user) return json(400, { error: 'invalid_grant' });
  // What the page said, whatever this request asks for.
  const scopes = parseScopes(row.scopes) ?? [SEND_SCOPE];
  const made = await createToken(db, row.user_id, { name: APP_NAME, scopes, days: APP_DAYS }, now);
  if (made === 'too_many') return json(409, { error: 'too_many' });
  return json(200, { token: made.token, name: user.name, expires_at: made.expiresAt, scope: scopes.join(' ') });
}
