// A station is a station, whatever its data comes from (Docs/arquitetura.md,
// *Um posto é um posto*). Source may only say where the data comes from and
// who updates the row. This test fails when new code reads it elsewhere.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { buildSites, type Site } from '../src/sites.ts';
import { d1 } from './d1.ts';

const SRC = join(import.meta.dirname, '..', 'src');
const SITE = 'https://olhaoposto.ocarroeletrico.com';

// file -> why it may look at the source, and how many lines do.
const ALLOWED: Record<string, { lines: number; why: string }> = {
  'types.ts': { lines: 6, why: 'the helpers below, for texts and API fields' },
  'bodies.ts': { lines: 6, why: 'the API fields that say where the data comes from' },
  'pages.ts': { lines: 6, why: 'the source line (with the credit of a lead), the reference written by whoever added it, the link to the postos site' },
  'merge.ts': { lines: 3, why: 'merging one station into another (identity)' },
  'aliases.ts': { lines: 22, why: 'which station merges into which (identity)' },
  'manualqueue.ts': { lines: 6, why: 'the moderators queue of stations people added' },
  'alerts.ts': { lines: 1, why: 'the count of that queue' },
  'addstation.ts': { lines: 1, why: 'the daily cap of added stations' },
  'photos.ts': { lines: 2, why: 'creating an added station, and its daily cap' },
  'moderation.ts': { lines: 1, why: 'the notice on stations still in the queue' },
};
const READS = /\bsource\s*(?:===|!==|=|<>|!=|IN)\s*\(?\s*'(?:nap|osm|manual|lead)|\b(?:fromManual|fromLead|manualPending|osmInService|goneButInService)\(|'manual', '(?:uploading|active)'/;

test('only identity, provenance and moderation code reads a station source', () => {
  const found: Record<string, string[]> = {};
  for (const f of readdirSync(SRC).filter((n) => n.endsWith('.ts'))) {
    const lines = readFileSync(join(SRC, f), 'utf8').split('\n')
      .filter((l) => !/^\s*(?:\/\/|\*)/.test(l) && READS.test(l));
    if (lines.length) found[f] = lines.map((l) => l.trim());
  }
  for (const [f, lines] of Object.entries(found)) {
    const max = ALLOWED[f]?.lines ?? 0;
    assert.ok(lines.length <= max, `${f}: ${lines.length} lines read the source, ${max} expected.\n${lines.join('\n')}`);
  }
});

test('stations of every source are in the lists, the filters, the sitemap and the API alike', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, opc, operator, name, municipality, lat, lon, source, status, lifecycle, reviewed_at, updated_at) VALUES
      ('EZC-AMD-00001', 'EZC3', 'EZ Charge', 'Posto um', 'Amadora', 38.7, -9.2, 'nap', 'active', NULL, NULL, 'x'),
      ('OSM-w1', NULL, 'Continente', 'Posto dois', 'Amadora', 38.7001, -9.2, 'osm', 'active', 'operating', NULL, 'x'),
      ('OSM-w2', NULL, 'Continente', 'Posto tres', 'Amadora', 38.7002, -9.2, 'osm', 'active', 'construction', NULL, 'x'),
      ('MAN-AAAAAAAAAA', NULL, NULL, 'Posto quatro', NULL, 38.7003, -9.2, 'manual', 'active', NULL, NULL, 'x');`);
  const env = { DB: db } as never;
  const get = async (path: string) => worker.fetch(new Request(SITE + path), env, { waitUntil() {} } as never);
  const ids = async (q: string) => ((await (await get(`/api/v1/stations?${q}`)).json()) as { results: { id: string }[] }).results.map((r) => r.id).sort();
  const all = ['EZC-AMD-00001', 'MAN-AAAAAAAAAA', 'OSM-w1', 'OSM-w2'];
  assert.deepEqual(await ids('has_photo=false'), all);
  assert.deepEqual(await ids('q=posto'), all);
  assert.deepEqual(await ids('lat=38.7&lon=-9.2&radius=500'), all);
  assert.deepEqual(await ids('operator=continente'), ['OSM-w1', 'OSM-w2']);
  assert.deepEqual(await ids('operator=ez+charge&has_photo=false'), ['EZC-AMD-00001']);
  const xml = await (await get('/sitemap.xml')).text();
  for (const id of all) assert.ok(xml.includes(`/postos/${id}<`), id);
  // The operator box of «sem foto» offers, and takes, an operator with no id.
  const page = await (await get('/postos/sem-foto')).text();
  assert.match(page, /Há 4 postos sem foto/);
  assert.ok(page.includes('<option value="Continente">2 sem foto</option>'));
  const filtered = await (await get('/postos/sem-foto?operador=contin')).text();
  assert.ok(filtered.includes('href="/postos/OSM-w1"') && !filtered.includes('href="/postos/EZC-AMD-00001"'));
  assert.ok(filtered.includes('/api/v1/stations?has_photo=false&amp;operator=Continente'));
  // An id-less operator with the same name as one with an id: told apart.
  db.sql.exec(`INSERT INTO stations (id, opc, operator, name, lat, lon, updated_at) VALUES ('CNT-1', 'CNT', 'Continente', 'Posto cinco', 38.7, -9.2, 'x')`);
  const twin = await (await get('/postos/sem-foto')).text();
  assert.ok(twin.includes('<option value="Continente (CNT)">') && twin.includes('<option value="Continente (sem código)">'));
  const noCode = await (await get(`/postos/sem-foto?operador=${encodeURIComponent('Continente (sem código)')}`)).text();
  assert.ok(noCode.includes('href="/postos/OSM-w1"') && !noCode.includes('href="/postos/CNT-1"'));
  // The language link keeps the choice, also for a name that is another
  // operator's code, for one over 80 characters and for accents that only the
  // case tells apart.
  const long = `Operador ${'A'.repeat(71)}`;
  db.sql.exec(`INSERT INTO stations (id, opc, operator, name, lat, lon, updated_at) VALUES
    ('OSM-w11', NULL, 'ABC', 'a', 38.7, -9.2, 'x'), ('ABC-1', 'ABC', 'Zeta', 'b', 38.7, -9.2, 'x'), ('DEF-1', 'DEF', 'Eta', 'g', 38.7, -9.2, 'x'),
    ('OSM-w12', NULL, '${long} Norte', 'c', 38.7, -9.2, 'x'), ('OSM-w13', NULL, '${long} Sul', 'd', 38.7, -9.2, 'x'),
    ('OSM-w14', NULL, 'Évora', 'e', 38.7, -9.2, 'x'), ('OSM-w15', NULL, 'évora', 'f', 38.7, -9.2, 'x')`);
  const listed = (h: string) => [...new Set([...h.matchAll(/href="(?:\/en\/stations|\/postos)\/([A-Z]{3}-[\w-]+)"/g)].map((m) => m[1]))];
  for (const [typed, want] of [['Zeta', 'ABC-1'], ['ABC (sem código)', 'OSM-w11'], ['ABC', 'ABC-1'], ['Norte', 'OSM-w12'], ['Évora', 'OSM-w14'], ['évora', 'OSM-w15'],
    ['nome:zeta', null], ['nome:abc', 'OSM-w11'], ['nome:ÉVORA', 'OSM-w14'], ['nome:évorA', 'OSM-w15'], ['ÉVORA', 'OSM-w14'], ['évorA', 'OSM-w15'],
    ['codigo:abc', 'ABC-1'], ['codigo:Zeta', null], ['Eta', 'DEF-1']] as [string, string | null][]) {
    const pt = await (await get(`/postos/sem-foto?operador=${encodeURIComponent(typed)}`)).text();
    assert.deepEqual(listed(pt), want ? [want] : [], typed);
    if (!want) continue;
    const link = /href="(\/en\/stations\/without-photo\?[^"]+)"/.exec(pt)![1].replace(/&amp;/g, '&');
    assert.deepEqual(listed(await (await get(link)).text()), [want], `${typed} in English`);
  }
  // A name that looks like a link's mark: the suggestion still picks it.
  db.sql.exec(`INSERT INTO stations (id, opc, operator, name, lat, lon, updated_at) VALUES ('OSM-w16', NULL, 'codigo:ABC', 'h', 38.7, -9.2, 'x')`);
  assert.ok((await (await get('/postos/sem-foto')).text()).includes('<option value="nome:codigo:ABC">'));
  assert.deepEqual(listed(await (await get(`/postos/sem-foto?operador=${encodeURIComponent('nome:codigo:ABC')}`)).text()), ['OSM-w16']);
  // An operator's code that is another coded one's name: the link keeps the first.
  db.sql.exec(`DELETE FROM stations WHERE id = 'OSM-w11'; UPDATE stations SET operator = 'ABC' WHERE id = 'DEF-1'`);
  const zeta = await (await get('/postos/sem-foto?operador=Zeta')).text();
  const next = /href="(\/en\/stations\/without-photo\?[^"]+)"/.exec(zeta)![1].replace(/&amp;/g, '&');
  assert.deepEqual(listed(await (await get(next)).text()), ['ABC-1']);
});

test('guardrail: /api/v1/sites produces the same display label across every station source', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, address, municipality, operator, lat, lon, source, status, lifecycle, reviewed_at, updated_at) VALUES
      ('NAP-AGD-00001', 'AGD-00001', 'Águeda', 'Rua Central, 10', 'Águeda', 'Operador X', 40.57, -8.44, 'nap', 'active', NULL, NULL, 'x'),
      ('OSM-w10001', 'AGD-00001', 'Águeda', 'Rua Central, 10', 'Águeda', 'Operador X', 40.57, -8.44, 'osm', 'active', 'operating', NULL, 'x'),
      ('CNF-0000000001', 'AGD-00001', 'Águeda', 'Rua Central, 10', 'Águeda', 'Operador X', 40.57, -8.44, 'lead', 'active', 'unconfirmed', NULL, 'x'),
      ('MAN-CCCCCCCCCC', 'AGD-00001', 'Águeda', 'Rua Central, 10', 'Águeda', 'Operador X', 40.57, -8.44, 'manual', 'active', NULL, 'x', 'x'),
      ('NAP-AVR-00002', NULL, NULL, NULL, 'Aveiro', 'Evio', 40.64, -8.65, 'nap', 'active', NULL, NULL, 'x'),
      ('OSM-w10002', NULL, NULL, NULL, 'Aveiro', 'Evio', 40.64, -8.65, 'osm', 'active', 'construction', NULL, 'x'),
      ('CNF-0000000002', NULL, NULL, NULL, 'Aveiro', 'Evio', 40.64, -8.65, 'lead', 'active', 'unconfirmed', NULL, 'x'),
      ('MAN-DDDDDDDDDD', NULL, NULL, NULL, 'Aveiro', 'Evio', 40.64, -8.65, 'manual', 'active', NULL, 'x', 'x');
  `);
  const parsed = JSON.parse((await buildSites({ DB: db } as never)).body) as { sites: Site[] };
  const label = new Map(parsed.sites.map((s) => [s[0], s[5]]));
  for (const id of ['NAP-AGD-00001', 'OSM-w10001', 'CNF-0000000001', 'MAN-CCCCCCCCCC']) {
    assert.equal(label.get(id), 'Rua Central, 10, Águeda', id);
  }
  for (const id of ['NAP-AVR-00002', 'OSM-w10002', 'CNF-0000000002', 'MAN-DDDDDDDDDD']) {
    assert.equal(label.get(id), 'Evio, Aveiro', id);
  }
});
