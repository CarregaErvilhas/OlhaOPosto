// What people can answer about a station (Docs/arquitetura.md, *Perguntas sobre um
// posto*): from the feed to the station, its page, its location's and the trip
// game's list.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkQuestions, diffQuestions, questionsSql, type FeedQuestion, type QuestionRow } from '../scripts/lib/questions.ts';
import { validateFeed } from '../scripts/lib/stations.ts';
import worker from '../src/index.ts';
import type { Place } from '../src/missions.ts';
import { questionsOf } from '../src/questions.ts';
import { buildSites } from '../src/sites.ts';
import { LEADS } from '../src/types.ts';
import { d1 } from './d1.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2000-01-02T03:04:05Z');
const HINTS = { card: { pt: 'Diz o que viste.', en: 'Say what you saw.' } };

const rowsOf = (db: ReturnType<typeof d1>) => db.sql.prepare('SELECT id, questions FROM stations').all() as unknown as QuestionRow[];
function importInto(db: ReturnType<typeof d1>, questions: FeedQuestion[], moved: [string, string][] = []) {
  const d = diffQuestions(questions, HINTS, rowsOf(db), [], new Map(moved))!;
  db.sql.exec(questionsSql(d, 'x').join('\n'));
  return d;
}

function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, municipality, lat, lon, status, updated_at) VALUES
      ('HUB-w1', 'hub', 'Centro X', 'Lisboa', 38.75, -9.19, 'active', 'x'), ('EST-w2', 'estacao', NULL, 'Faro', 37.01, -7.93, 'active', 'x');
    INSERT INTO stations (id, name, municipality, lat, lon, source, status, lifecycle, access, location_id, updated_at) VALUES
      ('A1', 'Um', 'Lisboa', 38.7501, -9.19, 'nap', 'active', NULL, NULL, 'HUB-w1', 'x'),
      ('A2', 'Dois', 'Lisboa', 38.7502, -9.19, 'nap', 'active', NULL, NULL, 'HUB-w1', 'x'),
      ('B1', 'Aveiro', 'Aveiro', 40.64, -8.65, 'nap', 'active', NULL, NULL, NULL, 'x'),
      ('B2', 'Rua B', 'Aveiro', 40.64001, -8.65, 'nap', 'active', NULL, NULL, NULL, 'x'),
      ('C1', 'Hotel', 'Faro', 37.02, -7.93, 'nap', 'active', NULL, 'customers', NULL, 'x'),
      ('F1', NULL, 'Faro', 37.01, -7.93, 'nap', 'active', NULL, NULL, 'EST-w2', 'x'),
      ('G1', NULL, 'Guarda', 40.53, -7.26, 'nap', 'missing_from_nap', NULL, NULL, NULL, 'x'),
      ('G2', 'Foi-se', 'Guarda', 40.54, -7.26, 'nap', 'missing_from_nap', NULL, NULL, NULL, 'x'),
      ('L1', NULL, 'Beja', 38.01, -7.86, 'lead', 'active', 'unconfirmed', NULL, NULL, 'x'),
      ('L2', NULL, NULL, 38.02, -7.86, 'lead', 'active', 'unconfirmed', NULL, NULL, 'x'),
      ('L3', 'Vazio', 'Beja', 38.03, -7.86, 'lead', 'active', 'unconfirmed', NULL, NULL, 'x');
    INSERT INTO photos (id, station_id, status, created_at) VALUES ('p', 'B2', 'published', 'x');
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('B2', 'B2', 'p', 'x', 'x');`);
  return db;
}
const list = async (db: ReturnType<typeof d1>) =>
  JSON.parse((await buildSites({ DB: db } as never, NOW)).missionsBody) as { v: number; generatedAt: string; credit: object; hints: object[]; places: Place[] };

test('import: every station a question is about, whatever its source; only what changes is written', () => {
  const db = world();
  const feed: FeedQuestion[] = [
    { stations: ['A1', 'B2', 'nope'], text: [' Aceita\ncartão?\u0007', '', 'x'.repeat(600), 3], tasks: ['card', 'toString', 'details'] },
    { stations: ['L1'], text: ['Possível novo posto'], tasks: [], lead: true, empty: true },
    { stations: ['OLD', 'A1'], text: ['Existe?'] },
    { stations: ['B1'], text: [] },
  ];
  const d = importInto(db, feed, [['OLD', 'MID'], ['MID', 'B1']]);
  assert.deepEqual(d.unknown, ['nope']);
  const at = (id: string) => questionsOf(rowsOf(db).find((r) => r.id === id)!.questions);
  const card = { id: 'A1', text: ['Aceita cartão?', 'x'.repeat(500)], hints: [HINTS.card] };
  assert.deepEqual(at('B2'), [card]);
  assert.deepEqual(at('A1'), [card, { id: 'B1', text: ['Existe?'], hints: [] }]);
  assert.deepEqual(at('L1'), [{ id: 'L1', text: ['Possível novo posto'], hints: [], lead: true, empty: true }]);
  assert.deepEqual(importInto(db, feed, [['OLD', 'B1']]).set, []);
  // Answered: only that station is written.
  assert.deepEqual(importInto(db, feed.slice(1), [['OLD', 'B1']]).set.map((s) => s.id).sort(), ['A1', 'B2']);
  assert.deepEqual(at('B2'), []);
  // Without the key, nothing is touched. A key that is no list is no feed.
  assert.equal(diffQuestions(undefined, HINTS, rowsOf(db), [], new Map()), null);
  assert.throws(() => validateFeed({ schema: 2, generatedAt: 'x', sites: [], questions: {} }), /questions must be an array/);
  // A station this run inserts.
  assert.deepEqual(diffQuestions([{ stations: ['NEW'], text: ['x'] }], undefined, [], ['NEW'], new Map())!.set.map((s) => s.id), ['NEW']);
});

test('import: a cut list is held', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `S${i}`, questions: '[]' }));
  const cut = (n: number, moved: string[] = []) => checkQuestions({
    set: [...rows.slice(0, n).map((r) => ({ id: r.id, questions: null })), ...moved.map((id) => ({ id, questions: '[]' }))], unknown: [],
  }, rows);
  assert.match(cut(7) ?? '', /^questions on 5 stations, 12 before/);
  assert.equal(cut(6), null);
  // Merged into other stations, with their questions: nothing was lost.
  assert.equal(cut(7, ['N1', 'N2']), null);
});

test('import: whatever the feed has, a station fits in the statement D1 takes', () => {
  const codes = Array.from({ length: 200 }, (_, i) => `c${i}`);
  const hints = Object.fromEntries(codes.map((c) => [c, { pt: `${c} ${'é'.repeat(900)}`, en: `${c} ${'e'.repeat(900)}` }]));
  const feed = codes.map((c) => ({ stations: ['A1'], text: codes.map((x) => `${c} ${x} ${'x'.repeat(900)}`), tasks: codes }));
  const [sql] = questionsSql(diffQuestions(feed, hints, [{ id: 'A1', questions: null }], [], new Map())!, 'x');
  assert.ok(new TextEncoder().encode(sql).length < 100_000);
});

test('missions: places without a photo and places with a question, each question once, all with a name', async () => {
  const db = world();
  importInto(db, [
    { stations: ['A2', 'A1'], text: ['Quantas tomadas?'], tasks: ['card'] },          // two stations of one location
    { stations: ['B2', 'B1'], text: ['Aceita cartão?'], tasks: ['card'] },            // two points of the map
    { stations: ['C1', 'F1'], text: ['Horário?'] },                                   // the first is only for customers
    { stations: ['C1'], text: ['Só clientes?'] },
    { stations: ['G1'], text: ['Ainda existe?'] },
    { stations: ['L1'], text: ['Novo posto'], lead: true },
    { stations: ['L3'], text: ['Nada no local'], lead: true, empty: true },
    { stations: ['B1'], text: ['Nada no local'], lead: true, empty: true },           // a station all the same
  ]);
  const got = await list(db);
  assert.deepEqual([got.v, got.generatedAt, got.credit, got.hints], [1, NOW.toISOString(), { name: LEADS.author, url: LEADS.url }, [HINTS.card]]);
  assert.deepEqual(got.places, [
    { id: 'B1', lat: 40.64, lon: -8.65, name: { pt: 'Posto em Aveiro', en: 'Charger in Aveiro' }, photo: true },
    { id: 'B2', lat: 40.64001, lon: -8.65, name: 'Rua B', asks: [{ id: 'B2', lat: 40.64001, lon: -8.65, text: ['Aceita cartão?'], hints: [0] }] },
    { id: 'EST-w2', lat: 37.01, lon: -7.93, name: { pt: 'Posto em Faro', en: 'Charger in Faro' }, photo: true, asks: [{ id: 'F1', lat: 37.01, lon: -7.93, text: ['Horário?'] }] },
    { id: 'G1', lat: 40.53, lon: -7.26, name: { pt: 'Possível posto em Guarda', en: 'Possible charger in Guarda' }, maybe: true, asks: [{ id: 'G1', lat: 40.53, lon: -7.26, text: ['Ainda existe?'] }] },
    { id: 'HUB-w1', lat: 38.75, lon: -9.19, name: 'Centro X', photo: true, asks: [{ id: 'A2', lat: 38.7502, lon: -9.19, text: ['Quantas tomadas?'], hints: [0] }] },
    { id: 'L1', lat: 38.01, lon: -7.86, name: { pt: 'Possível posto em Beja', en: 'Possible charger in Beja' }, photo: true, maybe: true, asks: [{ id: 'L1', lat: 38.01, lon: -7.86, text: ['Novo posto'], lead: true }] },
    { id: 'L2', lat: 38.02, lon: -7.86, name: { pt: 'Possível posto', en: 'Possible charger' }, photo: true, maybe: true },
  ]);
  // The map is as it was: a station gone from the NAP is still not on it.
  const sites = (JSON.parse((await buildSites({ DB: db } as never, NOW)).body) as { sites: unknown[][] }).sites.map((s) => s[0]);
  assert.deepEqual(sites, ['B1', 'B2', 'EST-w2', 'HUB-w1', 'L1', 'L2', 'L3']);
});

test('GET /api/v1/missions serves the stored list, never builds one, and is cached apart from the map', async (t) => {
  const files = new Map<string, string>();
  const PICTURES = { get: async (k: string) => (files.has(k) ? { httpEtag: '"m"', text: async () => files.get(k) } : null) };
  const get = (headers = {}) => worker.fetch(new Request(`${SITE}/api/v1/missions`, { headers }), { PICTURES } as never, { waitUntil() {} } as never);
  assert.equal((await get()).status, 503);
  files.set('_internal/map/missions.json', '{"v":1}');
  const res = await get();
  assert.deepEqual([res.status, await res.text(), res.headers.get('access-control-allow-origin'), res.headers.get('cache-control')], [200, '{"v":1}', '*', 'public, max-age=300']);
  assert.equal((await get({ 'if-none-match': 'W/"m"' })).status, 304);
  const kept = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = { default: {
    match: async (r: Request) => kept.get(r.url)?.clone(), put: async (r: Request, v: Response) => { kept.set(r.url, v); },
  } };
  t.after(() => { delete (globalThis as { caches?: unknown }).caches; });
  files.set('_internal/map/sites.json', '{"sites":[]}');
  const read = async (what: string) => (await worker.fetch(new Request(`${SITE}/api/v1/${what}`), { PICTURES } as never, { waitUntil() {} } as never)).text();
  for (let i = 0; i < 2; i++) assert.deepEqual([await read('sites'), await read('missions')], ['{"sites":[]}', '{"v":1}']);
  assert.equal(kept.size, 2);
});

test('pages: a station with a photo shows its questions too, and its location shows them once', async () => {
  const db = world();
  importInto(db, [{ stations: ['A2', 'A1'], text: ['Aceita <b>cartão</b>?'], tasks: ['card'] }, { stations: ['B2'], text: ['Pista'], lead: true }]);
  const html = async (path: string) => (await worker.fetch(new Request(SITE + path), { DB: db } as never, { waitUntil() {} } as never)).text();
  const a1 = await html('/postos/A1');
  // Just above the comments, where people answer.
  assert.match(a1, /id="por-confirmar">[\s\S]*Aceita &lt;b&gt;cartão&lt;\/b&gt;\?[\s\S]*Diz o que viste\.[\s\S]*Fonte: OpenStreetMap[\s\S]*Responde nos comentários[\s\S]*id="comentarios"/);
  assert.match(a1, /<a class="chip warn" href="#por-confirmar">/);
  // The source is the question's, not the station's.
  const b2 = await html('/en/stations/B2');
  assert.match(b2, /id="por-confirmar">[\s\S]*Pista[\s\S]*Alexandre Moleiro[\s\S]*Answer in the comments/);
  assert.doesNotMatch(await html('/postos/B1'), /por-confirmar/);
  const at = await html('/locais/HUB-w1');
  assert.equal(at.split('Aceita &lt;b&gt;').length, 2);
  assert.ok(at.includes('<a href="/postos/A2#por-confirmar">Responder na página do posto A2</a>'));
});
