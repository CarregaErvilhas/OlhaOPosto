// The user guide (/ajuda, /en/help) and the moderators' manual
// (/admin/manual, /en/admin/manual): status codes, the access check, both
// languages, and where each is linked from.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { HELP } from '../src/help.ts';
import { MCP_PATH } from '../src/mcp.ts';
import worker from '../src/index.ts';
import { accountPage, layout } from '../src/pages.ts';
import { DAILY_LIMIT } from '../src/photos.ts';
import { PLACE_MOVE_MAX } from '../src/placephotos.ts';
import { DEADLINE_H } from '../src/takedown.ts';
import { uploadPage } from '../src/upload.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';

async function world() {
  const db = d1();
  db.sql.exec(`INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
    ('ana', 1, 'Ana', 'contributor', 'x', 'x'), ('tia', 2, 'Tia', 'trusted', 'x', 'x'),
    ('mod', 3, 'Mo', 'moderator', 'x', 'x'), ('adm', 4, 'Ad', 'admin', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01'), ('${await tokenHash('t')}', 'tia', 'x', '2999-01-01'),
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('d')}', 'adm', 'x', '2999-01-01');`);
  const get = (path: string, session?: string) => worker.fetch(
    new Request(SITE + path, session ? { headers: { cookie: `__Host-oop_session=${session}` } } : {}),
    { DB: db } as never, {} as never,
  );
  return { get };
}

test('help: public, cached, indexed, in both languages, with no D1', async () => {
  // No DB at all: the page must not read D1.
  const get = (path: string) => worker.fetch(new Request(SITE + path), {} as never, {} as never);
  for (const [path, lang, other, h1] of [['/ajuda', 'pt-PT', '/en/help', 'Ajuda'], ['/en/help', 'en', '/ajuda', 'Help']] as const) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-language'), lang);
    assert.match(res.headers.get('cache-control') ?? '', /^public/);
    const html = await res.text();
    assert.ok(html.includes(`<h1>${h1}</h1>`));
    assert.ok(html.includes(`<link rel="canonical" href="${SITE}${path}">`));
    assert.ok(html.includes(`href="${SITE}${other}"`));
    assert.ok(!html.includes('noindex'));
  }
});

test('help: the numbers come from the code, and plates are marked by hand', () => {
  assert.ok(HELP.pt.body.includes(`${DAILY_LIMIT.contributor} fotos por dia`));
  assert.ok(HELP.pt.body.includes(`${DEADLINE_H} horas`));
  assert.ok(HELP.en.body.includes(`${DEADLINE_H} hours`));
  assert.match(HELP.pt.body, /matrículas tens de as marcar tu/);
  assert.match(HELP.en.body, /You must mark number plates yourself/);
  // Every in-page link has its target.
  for (const lang of ['pt', 'en'] as const) {
    const ids = new Set([...HELP[lang].body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    for (const [, id] of HELP[lang].body.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), `${lang} #${id}`);
  }
});

test('help: how to connect an assistant, with the real address and the upload page for photos', () => {
  for (const [lang, upload, account] of [['pt', '/enviar', '/conta'], ['en', '/en/upload', '/en/account']] as const) {
    const { body } = HELP[lang];
    const mcp = body.slice(body.indexOf('<h2 id="mcp">'), body.indexOf('<h2 id="tokens">'));
    assert.ok(mcp.includes(`<code>${SITE}${MCP_PATH}</code>`), lang);
    assert.ok(mcp.includes(`claude mcp add --transport http --scope user olhaoposto ${SITE}${MCP_PATH}</code>`), lang);
    for (const id of ['claude', 'chatgpt', 'claude-code', 'other', 'ask', 'account', 'photos']) assert.ok(mcp.includes(`<h3 id="mcp-${id}">`), `${lang} ${id}`);
    assert.ok(mcp.includes(`href="${upload}?posto=`), lang);
    assert.ok(mcp.includes(`href="${account}#h-agents"`), lang);
  }
});

test('help: linked from every footer and from the upload page', () => {
  assert.ok(layout({ lang: 'pt', title: 'x', description: 'x', body: '' }).includes('<a href="/ajuda">Ajuda</a>'));
  assert.ok(layout({ lang: 'en', title: 'x', description: 'x', body: '' }).includes('<a href="/en/help">Help</a>'));
  assert.ok(uploadPage('pt', { enabled: true, user: null }).includes('href="/ajuda"'));
  assert.ok(uploadPage('en', { enabled: true, user: null }).includes('href="/en/help"'));
});

test('manual: sign-in redirect, 403 for non-moderators, moderators and admins in both languages', async () => {
  const { get } = await world();
  for (const [path, lang, h1] of [['/admin/manual', 'pt-PT', 'Manual de moderação'], ['/en/admin/manual', 'en', 'Moderators’ manual']] as const) {
    const anon = await get(path);
    assert.equal(anon.status, 302);
    assert.equal(anon.headers.get('location'), `/auth/osm/login?next=${encodeURIComponent(path)}`);
    for (const s of ['a', 't']) {
      const no = await get(path, s);
      assert.equal(no.status, 403, `${path} as ${s}`);
      assert.equal(no.headers.get('cache-control'), 'no-store');
      assert.ok(!(await no.text()).includes('id="aprovar"'));
    }
    for (const s of ['m', 'd']) {
      const res = await get(path, s);
      assert.equal(res.status, 200, `${path} as ${s}`);
      assert.equal(res.headers.get('content-language'), lang);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const html = await res.text();
      assert.ok(html.includes(`<h1>${h1}</h1>`));
      assert.ok(html.includes('<meta name="robots" content="noindex">'));
      assert.ok(!html.includes('rel="canonical"'));
      assert.ok(html.includes(`até ${PLACE_MOVE_MAX} de cada vez`) || html.includes(`up to ${PLACE_MOVE_MAX} at a time`));
    }
  }
});

test('manual: every in-page link has its target', async () => {
  const { get } = await world();
  for (const path of ['/admin/manual', '/en/admin/manual']) {
    const html = await (await get(path, 'm')).text();
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), `${path} #${id}`);
  }
});

test('manual: linked from the staff links on the account page, only for moderators and admins', () => {
  for (const role of ['moderator', 'admin']) {
    assert.ok(accountPage('pt', { user: { name: 'Mo', role }, enabled: true }).includes('href="/admin/manual"'));
    assert.ok(accountPage('en', { user: { name: 'Mo', role }, enabled: true }).includes('href="/en/admin/manual"'));
  }
  for (const role of ['contributor', 'trusted']) {
    assert.ok(!accountPage('pt', { user: { name: 'Ana', role }, enabled: true }).includes('/admin/manual'));
  }
});
