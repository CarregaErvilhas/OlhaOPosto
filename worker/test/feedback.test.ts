// Community station ratings and structured check-ins (src/feedback.ts):
// signed-in OSM accounts only, 1-5 star upsert, 90-day rolling check-in window,
// per-socket breakdown, rate limits, /conta/avaliacoes deletion, merge, and API.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { tokenHash } from '../src/auth.ts';
import {
  CHECKINS_PER_DAY, CHECKINS_RECENT_SQL, RATINGS_AGG_SQL, STATION_COOLDOWN_H, WINDOW_DAYS,
  deleteFeedback, feedbackBody, feedbackChip, feedbackSection, myFeedbackHtml,
  parseOutcome, parseStars, parseTags, purgeDeletedCheckins, socketIssueBadge, stationFeedback, submitFeedback,
} from '../src/feedback.ts';
import { MERGE_SQL, mergeBinds } from '../src/merge.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const S = 'EZC-AMD-00051';
const S2 = 'NEW-AMD-00001';
const NOW = new Date('2026-12-14T12:00:00Z');

async function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at) VALUES
      ('${S}', 'AMD-00051', 'EZC3', 'EZ', 'Posto Amadora', 38.75, -9.23, 'active', 'x'),
      ('${S2}', 'AMD-00001', 'EZC3', 'EZ', 'Posto Novo', 38.75, -9.23, 'active', 'x');
    INSERT INTO stations (id, source, lat, lon, status, updated_at) VALUES
      ('OSM-w1', 'osm', 41.1, -8.6, 'active', 'x'), ('OSM-w2', 'osm', 41.1, -8.6, 'merged', 'x'),
      ('MAN-AAAAAAAAAA', 'manual', 41.1, -8.6, 'active', 'x'), ('MAN-BBBBBBBBBB', 'manual', 41.1, -8.6, 'rejected', 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, connector, max_kw, dc, status, updated_at) VALUES
      ('${S}', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 'CCS', 150, 1, 'active', 'x'),
      ('${S}', 'AMD-00051-2', 'PT*EZC*E*AMD*00051*2', 'PTEZCEAMD000512', 'T2', 22, 0, 'active', 'x'),
      ('${S2}', 'AMD-00051-1', 'PT*EZC*E*AMD*00051*1', 'PTEZCEAMD000511', 'CCS', 150, 1, 'active', 'x');`);
  for (const [i, id] of ['ana', 'bea', 'cid'].entries()) {
    db.sql.exec(`
      INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('${id}', ${i + 1}, '${id.toUpperCase()}', 'contributor', 'x', 'x');
      INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash(id)}', '${id}', 'x', '2999-01-01');`);
  }
  const env = { DB: db } as never;
  const req = (path: string, fields: [string, string][], who?: string, origin = SITE) => {
    const body = new URLSearchParams();
    body.append('lang', 'pt');
    for (const [k, v] of fields) body.append(k, v);
    return new Request(`${SITE}${path}`, {
      method: 'POST',
      headers: { origin, ...(who ? { cookie: `__Host-oop_session=${who}` } : {}) },
      body,
    });
  };
  const post = (who: string | undefined, fields: [string, string][], now = NOW) =>
    submitFeedback(req('/avaliacoes', [['posto', S], ...fields], who), env, now);
  return { db, env, req, post };
}

const where = (r: Response) => r.headers.get('location') ?? '';

test('parsers: outcome, stars, and closed-enum tags', () => {
  assert.equal(parseOutcome('ok'), 'ok');
  assert.equal(parseOutcome('issue'), 'issue');
  assert.equal(parseOutcome('other'), null);

  assert.equal(parseStars(''), null);
  assert.equal(parseStars('0'), null);
  assert.equal(parseStars(null), null);
  assert.equal(parseStars('1'), 1);
  assert.equal(parseStars('5'), 5);
  assert.equal(parseStars('6'), 'bad');
  assert.equal(parseStars('3.5'), 'bad');
  assert.equal(parseStars('abc'), 'bad');

  assert.deepEqual(
    parseTags(['rfid_failed', 'rfid_failed', 'bogus', 'low_power', 'no_shelter']),
    ['rfid_failed', 'low_power', 'no_shelter'],
  );
});

test('submitting requires same-origin and OSM sign-in (preserving deep link)', async () => {
  const w = await world();
  assert.equal(
    (await submitFeedback(w.req('/avaliacoes', [['posto', S], ['resultado', 'ok']], 'ana', 'https://evil.test'), w.env)).status,
    403,
  );
  const anon = await w.post(undefined, [['resultado', 'issue']]);
  assert.equal(anon.status, 303);
  assert.equal(where(anon), `/auth/osm/login?next=${encodeURIComponent(`/postos/${S}?avaliar=issue#avaliacoes`)}`);
});

test('validation: rejects empty submission, invalid stars, non-NAP stations, and unknown sockets', async () => {
  const w = await world();
  assert.match(where(await w.post('ana', [])), /avaliacao=empty#avaliacoes$/);
  assert.match(where(await w.post('ana', [['estrelas', '9']])), /avaliacao=bad#avaliacoes$/);
  assert.match(
    where(await submitFeedback(w.req('/avaliacoes', [['posto', 'OSM-w2'], ['resultado', 'ok']], 'ana'), w.env, NOW)),
    /avaliacao=station#avaliacoes$/,
  );
  assert.match(
    where(await w.post('ana', [['resultado', 'issue'], ['tomada', 'NO-SUCH-SOCKET']])),
    /avaliacao=socket#avaliacoes$/,
  );
  // Aliased NAP stations (re-keyed) must reject both check-ins and star ratings.
  w.db.sql.prepare(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES ('OLD-NAP-1', 38.75, -9.23, 'missing_from_nap', 'x')`).run();
  w.db.sql.prepare(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OLD-NAP-1', ?, 'x')`).run(S);
  assert.match(
    where(await submitFeedback(w.req('/avaliacoes', [['posto', 'OLD-NAP-1'], ['resultado', 'ok'], ['estrelas', '5']], 'ana'), w.env, NOW)),
    /avaliacao=station#avaliacoes$/,
  );
  assert.match(
    where(await submitFeedback(w.req('/avaliacoes', [['posto', 'OLD-NAP-1'], ['estrelas', '4']], 'ana'), w.env, NOW)),
    /avaliacao=station#avaliacoes$/,
  );
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_ratings WHERE station_id = 'OLD-NAP-1'`).get() as { n: number }).n, 0);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE station_id = 'OLD-NAP-1'`).get() as { n: number }).n, 0);
});

test('ratings upsert per user, check-ins aggregate over 90d window with per-socket breakdown', async () => {
  const w = await world();
  // Ana reports an issue on socket 1 with 2 stars and two tags.
  assert.match(
    where(await w.post('ana', [
      ['resultado', 'issue'],
      ['estrelas', '2'],
      ['tomada', 'AMD-00051-1'],
      ['tags', 'rfid_failed'],
      ['tags', 'low_power'],
      ['tags', 'unknown_tag'],
    ])),
    /avaliacao=ok#avaliacoes$/,
  );
  // Bea reports ok on socket 2 with 5 stars.
  assert.match(
    where(await w.post('bea', [
      ['resultado', 'ok'],
      ['estrelas', '5'],
      ['tomada', 'AMD-00051-2'],
      ['tags', 'no_shelter'],
    ])),
    /avaliacao=ok#avaliacoes$/,
  );
  // Ana updates her star rating alone (allowed even during check-in cooldown).
  assert.match(where(await w.post('ana', [['estrelas', '4']])), /avaliacao=ok#avaliacoes$/);

  // Insert an old check-in (> 90 days ago) and a 45-day-old issue on socket 1.
  const oldIso = new Date(NOW.getTime() - (WINDOW_DAYS + 5) * 86_400_000).toISOString();
  const midIso = new Date(NOW.getTime() - 45 * 86_400_000).toISOString();
  w.db.sql.prepare(
    `INSERT INTO station_checkins (id, station_id, point_id, user_id, outcome, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('00000000-0000-4000-8000-000000000001', S, 'AMD-00051-1', 'cid', 'issue', '["hardware_damaged"]', oldIso);
  w.db.sql.prepare(
    `INSERT INTO station_checkins (id, station_id, point_id, user_id, outcome, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('00000000-0000-4000-8000-000000000002', S, 'AMD-00051-1', 'cid', 'issue', '["rfid_failed"]', midIso);

  const summary = await stationFeedback(w.env, S, NOW);
  assert.deepEqual(summary.stars, { average: 4.5, count: 2 });
  assert.deepEqual(summary.checkins, { ok: 1, issue: 2, total: 3 });
  // hardware_damaged (>90d) is excluded; rfid_failed has 2 reports.
  assert.equal(summary.top_tags[0].tag, 'rfid_failed');
  assert.equal(summary.top_tags[0].count, 2);
  assert.equal(summary.top_tags.some((t) => t.tag === 'hardware_damaged'), false);
  // Socket 1 has 2 issues in 90d, only 1 in the last 30d.
  assert.deepEqual(summary.sockets['AMD-00051-1'], {
    ok: 0,
    issue: 2,
    recent_issues_30d: 1,
    top_tags: ['rfid_failed', 'low_power'],
  });
  assert.deepEqual(summary.sockets['AMD-00051-2'], {
    ok: 1,
    issue: 0,
    recent_issues_30d: 0,
    top_tags: [],
  });
  assert.equal(summary.truncated, false);

  // Rendering helpers produce clean HTML with no inline style attribute.
  const chip = feedbackChip('pt', summary);
  assert.match(chip, /4,5 ★ \(2\)/);
  const badge = socketIssueBadge('pt', summary.sockets['AMD-00051-1']);
  assert.match(badge, /1 problema \(30d\)/);
  assert.equal(socketIssueBadge('pt', summary.sockets['AMD-00051-2']), '');

  const html = feedbackSection('pt', S, [
    { point_id: 'AMD-00051-1', evse_id: 'PT*EZC*E*AMD*00051*1', evse_compact: 'PTEZCEAMD000511', connector: 'CCS', max_kw: 150, dc: 1, status: 'active' },
  ], summary, 'ok');
  assert.match(html, /<meter class="rating"/);
  assert.match(html, /<input type="range" class="rating"/);
  assert.match(html, /<dialog class="feedback-dlg" id="feedback-dialog" closedby="any"/);
  assert.match(html, /Cartão CEME \/ RFID falhou/);
  assert.doesNotMatch(html, /\sstyle="/);

  // Inherited property names on ?avaliacao= must not resolve to Object.prototype functions.
  for (const key of ['constructor', 'toString', '__proto__']) {
    const safeHtml = feedbackSection('pt', S, [], summary, key);
    assert.doesNotMatch(safeHtml, /role="alert"/);
  }
});

test('rate limits: 12h cooldown per station, atomic under parallel requests, and daily cap per account', async () => {
  const w = await world();
  // Two parallel requests for the same station: only one check-in is inserted.
  const [r1, r2] = await Promise.all([
    w.post('ana', [['resultado', 'ok'], ['estrelas', '4']], NOW),
    w.post('ana', [['resultado', 'issue'], ['estrelas', '5']], NOW),
  ]);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE user_id = 'ana'`).get() as { n: number }).n, 1);
  assert.deepEqual([where(r1), where(r2)].map((u) => new URL(u, SITE).searchParams.get('avaliacao')).sort(), ['cooldown', 'ok']);
  // Stars update still applies even when the check-in hits cooldown.
  const soon = new Date(NOW.getTime() + (STATION_COOLDOWN_H - 1) * 3_600_000);
  assert.match(where(await w.post('ana', [['resultado', 'issue'], ['estrelas', '3']], soon)), /avaliacao=cooldown/);
  assert.equal((w.db.sql.prepare(`SELECT stars FROM station_ratings WHERE station_id = ? AND user_id = 'ana'`).get(S) as { stars: number }).stars, 3);
  // After cooldown: allowed.
  const later = new Date(NOW.getTime() + (STATION_COOLDOWN_H + 1) * 3_600_000);
  assert.match(where(await w.post('ana', [['resultado', 'issue']], later)), /avaliacao=ok/);

  // Daily cap across stations.
  for (let i = 0; i < CHECKINS_PER_DAY; i++) {
    const sid = `CAP-${String(i).padStart(5, '0')}`;
    w.db.sql.prepare(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES (?, 38.7, -9.1, 'active', 'x')`).run(sid);
    const ts = new Date(NOW.getTime() - i * 1000);
    assert.match(
      where(await submitFeedback(w.req('/avaliacoes', [['posto', sid], ['resultado', 'ok']], 'bea'), w.env, ts)),
      /avaliacao=ok/,
    );
  }
  assert.match(where(await w.post('bea', [['resultado', 'ok']], NOW)), /avaliacao=limit/);
});

test('«As minhas avaliações»: lists own records, deletes only own, cascades on account delete', async () => {
  const w = await world();
  await w.post('ana', [['resultado', 'issue'], ['estrelas', '3'], ['tags', 'low_power']]);
  await w.post('bea', [['resultado', 'ok'], ['estrelas', '5']]);
  const [anaCheckin] = w.db.sql.prepare(`SELECT id FROM station_checkins WHERE user_id = 'ana'`).all() as { id: string }[];

  const html = await (await myFeedbackHtml('pt', new Request(`${SITE}/conta/avaliacoes`, { headers: { cookie: '__Host-oop_session=ana' } }), w.env, {})).text();
  assert.match(html, /Posto Amadora/);
  assert.match(html, /3 de 5 estrelas/);
  assert.match(html, /Potência abaixo do anunciado/);

  // Bea cannot delete Ana's check-in.
  await deleteFeedback(w.req('/conta/avaliacoes/apagar', [['tipo', 'checkin'], ['id', anaCheckin.id]], 'bea'), w.env);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE user_id = 'ana'`).get() as { n: number }).n, 1);

  // Ana deletes her rating and check-in: disappears from aggregates and account page
  // immediately, while the soft-deleted check-in keeps enforcing cooldown for 24 h.
  await deleteFeedback(w.req('/conta/avaliacoes/apagar', [['tipo', 'rating'], ['posto', S]], 'ana'), w.env, NOW);
  await deleteFeedback(w.req('/conta/avaliacoes/apagar', [['tipo', 'checkin'], ['id', anaCheckin.id]], 'ana'), w.env, NOW);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_ratings WHERE user_id = 'ana'`).get() as { n: number }).n, 0);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE user_id = 'ana' AND deleted_at IS NULL`).get() as { n: number }).n, 0);
  assert.deepEqual((await stationFeedback(w.env, S, NOW)).checkins, { ok: 1, issue: 0, total: 1 });
  const afterHtml = await (await myFeedbackHtml('pt', new Request(`${SITE}/conta/avaliacoes`, { headers: { cookie: '__Host-oop_session=ana' } }), w.env, {})).text();
  assert.match(afterHtml, /Ainda não enviaste nenhum relato/);
  // Deleting did not reset Ana's 12 h cooldown on S.
  assert.match(where(await w.post('ana', [['resultado', 'ok']], new Date(NOW.getTime() + 60_000))), /avaliacao=cooldown/);
  // Cron purges the soft-deleted row after 24 h.
  await purgeDeletedCheckins(w.env, NOW);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE user_id = 'ana'`).get() as { n: number }).n, 1);
  await purgeDeletedCheckins(w.env, new Date(NOW.getTime() + 25 * 3_600_000));
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins WHERE user_id = 'ana'`).get() as { n: number }).n, 0);

  // Account deletion cascades Bea's records.
  w.db.sql.exec(`DELETE FROM sessions WHERE user_id = 'bea'; DELETE FROM users WHERE id = 'bea'`);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_ratings`).get() as { n: number }).n, 0);
  assert.equal((w.db.sql.prepare(`SELECT COUNT(*) AS n FROM station_checkins`).get() as { n: number }).n, 0);
});

test('API route /api/v1/stations/{id}/feedback, alias 301 CORS, and station HTML integration', async () => {
  const w = await world();
  await w.post('ana', [['resultado', 'ok'], ['estrelas', '5'], ['tomada', 'AMD-00051-1']], new Date());
  w.db.sql.prepare(`INSERT INTO stations (id, lat, lon, status, updated_at) VALUES ('OLD-1', 38.75, -9.23, 'missing_from_nap', 'x')`).run();
  w.db.sql.prepare(`INSERT INTO station_aliases (old_id, new_id, created_at) VALUES ('OLD-1', ?, 'x')`).run(S);

  const res = await worker.fetch(new Request(`${SITE}/api/v1/stations/${S}/feedback`), w.env, {} as never);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(res.headers.get('cache-control'), 'public, no-cache');
  const body = await res.json() as Awaited<ReturnType<typeof feedbackBody>>;
  assert.equal(body.station, S);
  assert.equal(body.window_days, WINDOW_DAYS);
  assert.deepEqual(body.stars, { average: 5, count: 1 });
  assert.deepEqual(body.checkins, { ok: 1, issue: 0, total: 1 });

  const redir = await worker.fetch(new Request(`${SITE}/api/v1/stations/OLD-1/feedback`), w.env, {} as never);
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get('location'), `/api/v1/stations/${S}/feedback`);
  assert.equal(redir.headers.get('access-control-allow-origin'), '*');

  const miss = await worker.fetch(new Request(`${SITE}/api/v1/stations/NOPE/feedback`), w.env, {} as never);
  assert.equal(miss.status, 404);

  const pageRes = await worker.fetch(new Request(`${SITE}/postos/${S}`), w.env, {} as never);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /id="avaliacoes"/);
  assert.match(pageHtml, /<script type="module" src="\/feedback\.js"><\/script>/);
  assert.match(pageHtml, /5,0 ★ \(1\)/);
});

test('merge / re-key moves ratings and check-ins, keeping target rating on conflict and clearing unmatched socket', async () => {
  const w = await world();
  await w.post('ana', [['resultado', 'issue'], ['estrelas', '2'], ['tomada', 'AMD-00051-1']]);
  await w.post('bea', [['resultado', 'ok'], ['estrelas', '4'], ['tomada', 'AMD-00051-2']]);
  // Ana also rated S2 directly: her S2 rating must win on merge.
  await submitFeedback(w.req('/avaliacoes', [['posto', S2], ['estrelas', '5']], 'ana'), w.env, NOW);

  for (const q of MERGE_SQL) {
    w.db.sql.prepare(q).run(...(mergeBinds(q, [S, S2, 'ana', 'x']) as never[]));
  }
  const merged = await stationFeedback(w.env, S2, NOW);
  // Ratings: Ana kept 5, Bea moved 4 -> average 4.5, count 2.
  assert.deepEqual(merged.stars, { average: 4.5, count: 2 });
  assert.deepEqual(merged.checkins, { ok: 1, issue: 1, total: 2 });
  // Socket 1 exists on S2 so it stays; socket 2 does not exist on S2 so its point_id was cleared.
  assert.ok(merged.sockets['AMD-00051-1']);
  assert.equal(merged.sockets['AMD-00051-2'], undefined);
});

test('every feedback query uses an index, never a full table scan', () => {
  const db = d1();
  const plan = (sql: string, ...args: unknown[]) =>
    db.sql.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as never[])).map((r) => String(r.detail)).join('\n');
  assert.doesNotMatch(plan(RATINGS_AGG_SQL, S), /SCAN/);
  assert.doesNotMatch(plan(CHECKINS_RECENT_SQL, S, '2026-09-01T00:00:00Z'), /SCAN/);
  assert.doesNotMatch(plan(`SELECT station_id, created_at FROM station_checkins WHERE user_id = ? AND created_at > ?`, 'ana', '2026-12-01'), /SCAN/);
  assert.doesNotMatch(plan(`SELECT station_id, stars FROM station_ratings WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200`, 'ana'), /SCAN/);
  const insertPlan = plan(
    `INSERT INTO station_checkins (id, station_id, point_id, user_id, outcome, tags, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
      WHERE NOT EXISTS (SELECT 1 FROM station_aliases WHERE old_id = ?2)
        AND (SELECT COUNT(*) FROM station_checkins WHERE user_id = ?4 AND created_at > ?8) < ?9
        AND NOT EXISTS (SELECT 1 FROM station_checkins WHERE user_id = ?4 AND station_id = ?2 AND created_at > ?10)`,
    'id-1', S, null, 'ana', 'ok', '[]', '2026-12-14T12:00:00Z', '2026-12-13T12:00:00Z', 15, '2026-12-14T00:00:00Z',
  );
  assert.doesNotMatch(insertPlan, /^SCAN (?!CONSTANT ROW)/m);
  assert.match(insertPlan, /USING (?:COVERING )?INDEX station_checkins_user/);
  const purgePlan = plan(`DELETE FROM station_checkins WHERE deleted_at IS NOT NULL AND created_at < ?`, '2026-12-13T00:00:00Z');
  assert.match(purgePlan, /station_checkins_deleted/);
  assert.doesNotMatch(purgePlan, /^SCAN station_checkins$/m);
});

test('ratings and reports work the same on a station from OSM or added by hand, and follow its merge', async () => {
  const w = await world();
  const rate = (who: string, posto: string, stars: string) =>
    submitFeedback(w.req('/avaliacoes', [['posto', posto], ['resultado', 'ok'], ['estrelas', stars]], who), w.env, NOW);
  for (const id of ['OSM-w1', 'MAN-AAAAAAAAAA']) {
    assert.match(where(await rate('ana', id, '4')), /avaliacao=ok/, id);
    const page = await (await worker.fetch(new Request(`${SITE}/postos/${id}`), w.env, {} as never)).text();
    assert.match(page, /id="avaliacoes"/);
    assert.match(page, /4,0 ★ \(1\)/);
    const api = await (await worker.fetch(new Request(`${SITE}/api/v1/stations/${id}/feedback`), w.env, {} as never)).json() as { stars: object };
    assert.deepEqual(api.stars, { average: 4, count: 1 });
  }
  assert.match(where(await rate('ana', 'MAN-BBBBBBBBBB', '4')), /avaliacao=station/);
  // Rejected between the check and the writes: neither goes in.
  const prepare = w.db.prepare;
  w.db.prepare = ((q: string) => {
    if (q.startsWith('INSERT INTO station_')) w.db.sql.exec(`UPDATE stations SET status = 'rejected' WHERE id = 'MAN-AAAAAAAAAA'`);
    return prepare(q);
  }) as typeof prepare;
  assert.match(where(await rate('bea', 'MAN-AAAAAAAAAA', '1')), /avaliacao=station/);
  const only = w.req('/avaliacoes', [['posto', 'MAN-AAAAAAAAAA'], ['estrelas', '1']], 'bea');
  w.db.sql.exec(`UPDATE stations SET status = 'active' WHERE id = 'MAN-AAAAAAAAAA'`);
  assert.match(where(await submitFeedback(only, w.env, NOW)), /avaliacao=station/);
  w.db.prepare = prepare;
  w.db.sql.exec(`UPDATE stations SET status = 'active' WHERE id = 'MAN-AAAAAAAAAA'`);
  for (const [from, to] of [['MAN-AAAAAAAAAA', 'OSM-w1'], ['OSM-w1', S]]) {
    for (const q of MERGE_SQL) w.db.sql.prepare(q).run(...(mergeBinds(q, [from, to, 'ana', 'x']) as never[]));
  }
  const got = await stationFeedback(w.env, S, NOW);
  assert.deepEqual([got.stars, got.checkins.ok], [{ average: 4, count: 1 }, 2]);
  // A rejected station has no page: its rating is listed without a link.
  w.db.sql.exec(`INSERT INTO station_ratings (station_id, user_id, stars, updated_at) VALUES ('MAN-BBBBBBBBBB', 'bea', 3, 'x')`);
  const mine = await (await myFeedbackHtml('pt', new Request(`${SITE}/conta/avaliacoes`, { headers: { cookie: '__Host-oop_session=bea' } }), w.env, {})).text();
  assert.match(mine, /MAN-BBBBBBBBBB/);
  assert.doesNotMatch(mine, /\/postos\/MAN-BBBBBBBBBB/);
});
