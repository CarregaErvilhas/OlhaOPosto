// «Por tratar» (src/inbox.ts): one list for everything that waits, and the way
// back to it from every decision.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { decisionsHtml } from '../src/decisions.ts';
import { inboxPage, inboxReturn, movedToInbox } from '../src/inbox.ts';
import worker from '../src/index.ts';
import type { QueueRow } from '../src/moderation.ts';
import type { PanelItem } from '../src/takedown.ts';
import { d1 } from './d1.ts';
import { getInbox, inboxOf } from './inbox.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-12-12T12:00:00Z');
const C = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('mod', 1, 'Mo', 'moderator', 'x', 'x'), ('ana', 2, 'Ana', 'contributor', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES
      ('${await tokenHash('m')}', 'mod', 'x', '2999-01-01'), ('${await tokenHash('a')}', 'ana', 'x', '2999-01-01');
    INSERT INTO stations (id, code, name, lat, lon, source, status, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'Posto NAP', 38.7, -9.1, 'nap', 'active', 'x'),
      ('OSM-w1', NULL, 'Posto OSM', 38.7001, -9.1, 'osm', 'active', 'x'),
      ('EZC-AMD-00009', 'AMD-00009', 'Posto antigo', 39.7, -9.1, 'nap', 'missing_from_nap', 'x');
    INSERT INTO photos (id, station_id, uploader_id, panoramax_id, status, created_at) VALUES
      ('p1', 'OSM-w1', 'ana', 'x1', 'published', 'x'), ('p2', 'EZC-AMD-00009', 'ana', 'x2', 'published', 'x');
    INSERT INTO comments (id, station_id, user_id, body, status, created_at) VALUES
      ('${C(1)}', 'EZC-AMD-00051', 'ana', '<b>olá</b>', 'pending', '2026-12-10T12:00:00Z'),
      ('${C(2)}', 'EZC-AMD-00051', 'ana', 'segundo', 'pending', '2026-12-12T09:00:00Z');`);
  const env = { DB: db } as never;
  const post = (path: string, fields: Record<string, string>, session = 'm', origin = SITE) => worker.fetch(new Request(SITE + path, {
    method: 'POST', headers: { origin, cookie: `__Host-oop_session=${session}` }, body: new URLSearchParams({ lang: 'pt', ...fields }),
  }), env, { waitUntil() {} } as never);
  return { db, env, post, page: async (q = '') => (await getInbox(env, 'm', q, undefined, NOW)).text() };
}
const tags = (html: string) => [...html.matchAll(/<span class="inbox-tag">([^<]*)<\/span>/g)].map((m) => m[1]);
const where = (r: Response) => r.headers.get('location') ?? '';

test('removals first, then from the oldest; the first line open, each with its own way back', () => {
  const photo: QueueRow = {
    id: C(3), station_id: 'EZC-AMD-00051', station_name: 'Posto', operator: null, evse_compact: null, credit: 'Ana', taken_at: null,
    exif_lat: null, exif_lon: null, distance_m: 10, created_at: '2026-12-01T10:00:00Z',
  };
  const report = (id: string, at: string): PanelItem => ({
    report: { id, issue: 'privacy', status: 'open', picture_id: C(4), ts_opened: at },
    photo: { id: C(4), station_id: 'EZC-AMD-00051', station_name: 'Posto', evse_compact: null, status: 'hidden', uncleared: 0 },
  });
  const comment = { id: C(1), station_id: 'EZC-AMD-00051', location_id: null, target_name: 'Posto', station_status: 'active', point_id: null, evse_id: null,
    author: 'Ana', body: 'x', status: 'pending', created_at: '2026-11-30T10:00:00Z', reports: 0, answer_accepted_at: null };
  const d = inboxOf({
    queue: { rows: [photo], counts: { posto: 60 }, sockets: [], siblings: [] },
    takedowns: [report('r1', '2026-12-10T12:00:00+00:00')], comments: [comment],
  });
  const html = inboxPage('pt', d, { kind: null }, NOW);
  assert.deepEqual(tags(html), ['Remoção', 'Comentário', 'Foto nova']);
  assert.ok(html.includes('<span class="inbox-when">Faltam 24 h</span>') && html.includes('há 12 dias'));
  assert.equal(html.match(/<details open>/g)?.length, 1);
  assert.ok(html.indexOf('<details open>') < html.indexOf('Remoção</span>'));
  // Every waiting photo counts, also past the ones the page shows.
  assert.ok(html.includes('Tudo (62)') && html.includes('Fotos (60)'));
  // All the forms come back to everything; under a filter, to the filter.
  const actions = (h: string) => [...h.matchAll(/action="(\/admin\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(actions(html).length >= 5 && actions(html).every((a) => a.endsWith('?v=tudo')), actions(html).join());
  const only = inboxPage('pt', d, { kind: 'comentarios' }, NOW);
  assert.deepEqual(tags(only), ['Comentário']);
  assert.ok(actions(only).every((a) => a.endsWith('?v=comentarios')));
  // What cannot be undone takes a second step.
  assert.match(html, /<summary class="button danger-ghost compact">Remover…<\/summary><div class="drawer-body"><p>[^<]+<strong>Não se desfaz\.<\/strong><\/p>/);
  // No links inside a line's summary.
  for (const s of html.match(/<summary>.*?<\/summary>/g) ?? []) assert.ok(!s.includes('<a '), s);
});

test('a decision goes back to the list it was sent from, with its message', async () => {
  const w = await world();
  const r = await w.post('/admin/comentarios/decidir?v=tudo', { comentario: C(1), para: 'published' });
  assert.equal(where(r), '/admin/fila?feito=1');
  const html = await w.page('?feito=1');
  assert.ok(html.includes('<p class="notice ok" role="status">Feito.</p>') && html.includes('segundo') && !html.includes('olá'));
  assert.equal(where(await w.post('/admin/comentarios/decidir?v=comentarios', { comentario: C(2), para: 'hidden' })), '/admin/fila?tipo=comentarios&feito=1');
  // From «Administração» it stays there, and anything else is untouched.
  assert.equal(where(await w.post('/admin/comentarios/decidir', { comentario: C(1), para: 'hidden' })), '/admin/comentarios?feito=1');
  assert.equal((await w.post('/admin/comentarios/decidir?v=tudo', { comentario: C(1), para: 'published' }, 'a')).status, 403);
  assert.match(where(await w.post('/admin/comentarios/decidir?v=tudo', { comentario: C(1), para: 'published' }, 'nobody')), /^\/auth\/osm\/login/);

  const back = async (v: string, to: string) => where(await inboxReturn(new URL(`${SITE}/admin/x?v=${v}`), new Response(null, { status: 303, headers: { location: to } })));
  // The same key means different things to different pages: `de` says whose.
  assert.equal(await back('tudo', '/admin/remocoes?ok=remove'), '/admin/fila?de=remocoes&ok=remove');
  assert.equal(await back('postos', '/en/admin/manual-stations?ok=kept&sem_link=1&posto=MAN-1'), '/en/admin/queue?tipo=postos&de=manual&ok=kept&sem_link=1&posto=MAN-1');
  assert.equal(await back('fotos', '/admin/fila?categoria=tomada&lote=2'), '/admin/fila?tipo=fotos&de=fila&categoria=tomada&lote=2');
  assert.equal(await back('mapa', '/admin/remocoes?ok=remove'), '/admin/remocoes?ok=remove');
  assert.equal(await back('tudo', 'https://evil.example/admin/fila'), '/admin/fila');
  const said = (q: string) => inboxPage('pt', inboxOf(), { kind: null, q: new URLSearchParams(q) }, NOW);
  assert.ok(said('de=remocoes&ok=remove').includes('Foto removida.'));
  assert.ok(said('de=manual&ok=kept').includes('Posto mantido como manual.'));
  assert.ok(said('de=nap&ok=merged').includes('Posto juntado:'));
  assert.ok(said('de=fila&ok=approve').includes('Foto aprovada.'));
  assert.ok(!said('ok=constructor&erro=__proto__&principal=toString').includes('class="notice'));
});

test('the pages it took over redirect to their filter, old names too', async () => {
  const to = (path: string) => movedToInbox(new URL(path, SITE));
  assert.equal(to('/admin/remocoes'), '/admin/fila?tipo=remocoes');
  assert.equal(to('/admin/sem-principal?principal=filled-2'), '/admin/fila?tipo=principal&principal=filled-2');
  assert.equal(to('/en/admin/rekeys?ok=1'), '/en/admin/queue?tipo=postos&de=nap&ok=1');
  assert.equal(to('/admin/postos-manuais'), '/admin/fila?tipo=postos');
  // Still pages of their own.
  for (const p of ['/admin/fila', '/admin/comentarios', '/admin/locais-mudados', '/admin/fotos']) assert.equal(to(p), null);
  // Legacy /admin/posto/{id} decodes the path segment before setting ?posto= and preserves query params.
  const r1 = await worker.fetch(new Request(`${SITE}/admin/posto/EZC%2DAMD%2D00051?erro=bad`), {} as never, {} as never);
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get('location'), '/admin/fotos?erro=bad&posto=EZC-AMD-00051');
  const r2 = await worker.fetch(new Request(`${SITE}/admin/posto/%ZZ`), {} as never, {} as never);
  assert.equal(r2.status, 400);
});

test('«Não é o mesmo»: the pair leaves the list, until there is another suggestion', async () => {
  const w = await world();
  const html = await w.page('?tipo=postos');
  assert.deepEqual(tags(html), ['Fora do NAP', 'Fora do NAP']);
  // With a suggestion it is «not the same»; without one it can only stay.
  assert.ok(html.includes('Não é o mesmo posto') && html.includes('Fica como está') && html.includes('pode ser EZC-AMD-00051'));
  const no = (fields: Record<string, string>, session = 'm', origin = SITE) => w.post('/admin/nao-e-o-mesmo?v=postos', { kind: 'missing', ...fields }, session, origin);
  assert.equal((await no({ subject: 'OSM-w1', detail: 'EZC-AMD-00051' }, 'a')).status, 403);
  assert.equal((await no({ subject: 'OSM-w1', detail: 'EZC-AMD-00051' }, 'm', 'https://evil.test')).status, 403);
  const bads: Record<string, string>[] = [{ subject: 'NOPE-1', detail: '' }, { subject: "x' OR 1", detail: '' }, { kind: 'redrawn', subject: 'OSM-w1', detail: '' }];
  for (const bad of bads) assert.match(where(await no(bad)), /visto=0/);
  assert.equal(where(await no({ subject: 'OSM-w1', detail: 'EZC-AMD-00051' })), '/admin/fila?tipo=postos&de=fila&visto=1');
  await no({ subject: 'EZC-AMD-00009', detail: '' });
  assert.ok((await w.page('?tipo=postos&visto=1')).includes('Nada por tratar aqui.'));
  // The station it looked like leaves, another shows up beside it.
  w.db.sql.exec(`UPDATE stations SET status = 'missing_from_nap' WHERE id = 'EZC-AMD-00051';
    INSERT INTO stations (id, name, lat, lon, source, status, updated_at) VALUES ('GAL-AMD-00001', 'Outro', 38.70011, -9.1, 'nap', 'active', 'x')`);
  assert.ok((await w.page('?tipo=postos')).includes('pode ser GAL-AMD-00001'));
});

test('the history has every kind of decision, newest first, and not the import’s own', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES
      ('EST-w1', 'estacao', 'Velho', 38.7, -9.1, 'dissolved', 'x'), ('EST-w2', 'estacao', 'Novo', 38.7, -9.1, 'active', 'x');
    INSERT INTO stations (id, name, lat, lon, source, status, reviewed_by, reviewed_at, updated_at) VALUES
      ('OLD-1', 'Antigo', 38, -9, 'nap', 'merged', NULL, NULL, 'x'), ('OSM-w9', 'Obra', 38, -9, 'osm', 'merged', NULL, NULL, 'x'),
      ('MAN-AAAAAAAAAA', 'Mantido', 38, -9, 'manual', 'active', 'mod', '2026-12-01T01:00:00Z', 'x'),
      ('MAN-BBBBBBBBBB', 'Rejeitado', 38, -9, 'manual', 'rejected', 'mod', '2026-12-01T02:00:00Z', 'x');
    INSERT INTO station_aliases (old_id, new_id, created_by, created_at) VALUES
      ('OLD-1', 'EZC-AMD-00051', 'mod', '2026-12-01T03:00:00Z'), ('OSM-w9', 'EZC-AMD-00051', NULL, '2026-12-01T09:00:00Z');
    INSERT INTO location_aliases (old_id, new_id, created_by, created_at) VALUES ('EST-w1', 'EST-w2', 'mod', '2026-12-01T04:00:00Z');
    INSERT INTO moderation_log (kind, subject, place, decision, detail, decided_by, decided_at) VALUES
      ('takedown', 'p1', 'EZC-AMD-00051', 'kept', 'privacy', 'mod', '2026-12-01T05:00:00Z'),
      ('flag', 'p1', 'EZC-AMD-00051', 'right', 'chapa', 'mod', '2026-12-01T06:00:00Z');`);
  await w.post('/admin/comentarios/decidir', { comentario: C(1), para: 'hidden' });
  const html = await (await decisionsHtml('pt', new Request(`${SITE}/admin/decisoes`, { headers: { cookie: '__Host-oop_session=m' } }), w.env, {})).text();
  const rows = [...html.matchAll(/<tr><td>[^<]*<\/td>\n<td lang="">([^<]*)<\/td>\n<td>([^<]*)<\/td>\n<td>(?:<a [^>]*>)?([^<]*)(?:<\/a>)?<\/td>\n<td>([^<]*)<\/td><\/tr>/g)].map((m) => [m[1], m[2], m[3], m[4]]);
  assert.deepEqual(rows, [
    ['Mo', 'Comentário escondido', 'Posto NAP', ''],
    ['Mo', 'Categoria confirmada', 'Posto NAP', 'Chapa'],
    ['Mo', 'Pedido de remoção recusado', 'Posto NAP', ''],
    ['Mo', 'Local redesenhado confirmado', 'Novo', 'EST-w1 → EST-w2'],
    ['Mo', 'Posto juntado', 'Posto NAP', 'OLD-1 → EZC-AMD-00051'],
    ['Mo', 'Posto manual rejeitado', 'Rejeitado', ''],
    ['Mo', 'Posto manual mantido', 'Mantido', ''],
  ]);
});

test('chained merges flatten routing aliases while history keeps the original destination', async () => {
  const w = await world();
  w.db.sql.exec(`
    INSERT INTO stations (id, name, lat, lon, source, status, updated_at) VALUES
      ('OLD-A', 'Posto A', 38.7, -9.1, 'nap', 'missing_from_nap', 'x'),
      ('MID-B', 'Posto B', 38.7, -9.1, 'nap', 'active', 'x'),
      ('NEW-C', 'Posto C', 38.7, -9.1, 'nap', 'active', 'x');`);
  // Merge OLD-A → MID-B, then MID-B becomes missing and merges MID-B → NEW-C.
  assert.equal((await w.post('/admin/alias', { old: 'OLD-A', new: 'MID-B' })).status, 303);
  w.db.sql.exec(`UPDATE stations SET status = 'missing_from_nap' WHERE id = 'MID-B'`);
  assert.equal((await w.post('/admin/alias', { old: 'MID-B', new: 'NEW-C' })).status, 303);
  // Routing flattened OLD-A → NEW-C, but merged_into preserved MID-B.
  assert.deepEqual(
    { ...w.db.sql.prepare(`SELECT new_id, merged_into FROM station_aliases WHERE old_id = 'OLD-A'`).get() },
    { new_id: 'NEW-C', merged_into: 'MID-B' },
  );
  const html = await (await decisionsHtml('pt', new Request(`${SITE}/admin/decisoes`, { headers: { cookie: '__Host-oop_session=m' } }), w.env, {})).text();
  assert.ok(html.includes('OLD-A → MID-B'));
  assert.ok(html.includes('MID-B → NEW-C'));
});

test('chips show N+ when a source reaches its display limit', () => {
  const comments = Array.from({ length: 50 }, (_, i) => ({
    id: `c-${i}`, station_id: 'EZC-AMD-00051', station_status: 'active', location_id: null, point_id: null, evse_id: null, target_name: 'Posto NAP',
    author: 'Ana', body: 'hi', status: 'pending', created_at: '2026-12-10T12:00:00Z', reports: 0, answer_accepted_at: null,
  }));
  const html = inboxPage('pt', inboxOf({ comments }), { kind: null }, NOW);
  assert.ok(html.includes('Tudo (50+)'));
  assert.ok(html.includes('Comentários (50+)'));
  assert.ok(html.includes('Fotos (0)'));
});
