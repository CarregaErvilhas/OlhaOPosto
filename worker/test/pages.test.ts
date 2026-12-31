import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BRAND, esc, evseChoicePage, homePage, notFoundPage, searchPage, stationPage } from '../src/pages.ts';
import { sitemapXml } from '../src/sitemap.ts';
import { compactCode, ftsQuery, osmStationId, parseOsmRef, type PointRow, type SearchRow, type StationRow } from '../src/types.ts';

const station = (extra: Partial<StationRow> = {}): StationRow => ({
  id: 'EZC-AMD-00051', code: 'AMD-00051', opc: 'EZC3', operator: 'EZ - CHARG3, Lda', name: null,
  address: 'Estrada Santo Eloi, 25', municipality: 'Amadora', region: 'CONT', lat: 38.78791, lon: -9.226767,
  status: 'active', osm_ref: 'node/1', updated_at: '2000-01-02T00:00:00+00:00', source: 'nap', codes: null, ...extra,
});
const point = (extra: Partial<PointRow> = {}): PointRow => ({
  point_id: 'AMD-00051-1', evse_id: 'PT*EZC*E*AMD*00051*1', evse_compact: 'PTEZCEAMD000511',
  connector: 'T2', max_kw: 7.4, dc: 0, status: 'active', ...extra,
});

test('esc covers text and attribute contexts', () => {
  assert.equal(esc(`<script>"&'`), '&lt;script&gt;&quot;&amp;&#39;');
  assert.equal(esc(null), '');
});

test('third-party text never reaches the page unescaped', () => {
  const evil = `<script>alert("x")</script>'&`;
  const page = stationPage('pt', station({ name: evil, address: evil, operator: evil, municipality: evil }), [
    point({ connector: evil, evse_id: evil }),
  ]);
  assert.ok(!page.includes('<script>alert'));
  assert.ok(page.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39;&amp;'));
  // The only script tags are ours.
  assert.deepEqual(page.match(/<script[^>]*>/gi), ['<script src="/theme.js">', '<script src="/install.js" defer>', '<script src="/vizinho.js" data-site="oop" defer>', '<script src="/alerts.js" defer>', '<script src="/site.js" defer>']);
});

test('station page: static links, socket anchors, pt-PT power', () => {
  const page = stationPage('pt', station(), [point(), point({ point_id: '2', evse_id: null, evse_compact: null, connector: 'CCS', max_kw: 50, dc: 1 })]);
  assert.ok(page.includes('data-base="https://pictures.ocarroeletrico.com/EZC-AMD-00051"'));
  assert.ok(page.includes('data-base="https://pictures.ocarroeletrico.com/PTEZCEAMD000511"'));
  assert.ok(page.includes('id="t-PTEZCEAMD000511"'));
  assert.ok(page.includes('7,4 kW'));
  assert.ok(page.includes('Sem código EVSE no NAP'));
  assert.ok(page.includes('href="https://www.openstreetmap.org/node/1"'));
  assert.ok(page.includes('<link rel="canonical" href="https://olhaoposto.ocarroeletrico.com/postos/EZC-AMD-00051">'));
});

test('station title and description: the place first, the code last, «fotos» only when there are some', () => {
  const head = (page: string) => [/<title>([^<]*)</, /name="description" content="([^"]*)"/].map((re) => re.exec(page)?.[1]);
  const named = station({ name: 'Lidl Amadora', operator: 'EZ' });
  const photo = { 'EZC-AMD-00051': { photo_id: 'x', credit: 'Ana', panoramax_id: 'y' } } as unknown as Parameters<typeof stationPage>[3];
  assert.deepEqual(head(stationPage('pt', named, [], photo)), [
    `Lidl Amadora: fotos do posto de carregamento EZC-AMD-00051 · ${esc(BRAND)}`,
    'Fotos do posto de carregamento Lidl Amadora, Amadora (EZC-AMD-00051), operador EZ: tomadas, morada e mapa.',
  ]);
  assert.deepEqual(head(stationPage('en', named, [], photo)), [
    `Lidl Amadora: photos of the EV charger EZC-AMD-00051 · ${esc(BRAND)}`,
    'Photos of the EV charging station Lidl Amadora, Amadora (EZC-AMD-00051), operator EZ: sockets, address and map.',
  ]);
  assert.deepEqual(head(stationPage('pt', named, [])), [
    `Lidl Amadora: posto de carregamento EZC-AMD-00051 · ${esc(BRAND)}`,
    'Posto de carregamento Lidl Amadora, Amadora (EZC-AMD-00051), operador EZ: tomadas, morada e mapa.',
  ]);
  // Neither name nor town: the code is not said twice.
  assert.deepEqual(head(stationPage('en', station({ municipality: null, operator: null }), [], photo)), [
    `Photos of the EV charger EZC-AMD-00051 · ${esc(BRAND)}`,
    'Photos of the EV charging station EZC-AMD-00051: sockets, address and map.',
  ]);
});

test('an odd osm_ref is not linked; the map at the coordinates is', () => {
  const page = stationPage('pt', station({ osm_ref: 'javascript:alert(1)' }), []);
  assert.ok(!page.includes('openstreetmap.org/javascript'));
  assert.ok(page.includes('?mlat=38.78791&amp;mlon=-9.226767'));
});

test('stations gone from the NAP say so', () => {
  const page = stationPage('pt', station({ status: 'missing_from_nap' }), []);
  assert.match(page, /<span class="chip warn">Saiu do NAP<\/span>/);
  assert.match(page, /deixou de aparecer no NAP/);
  // The same words for a station whose data comes from OSM.
  const osm = stationPage('en', station({ source: 'osm', lifecycle: 'operating', status: 'missing_from_osm' }), []);
  assert.match(osm, /<span class="chip warn">No longer in OpenStreetMap<\/span>/);
  assert.match(osm, /no longer appears in OpenStreetMap/);
});

test('a station page is the same whatever the source: only the line that names it changes', () => {
  const mains = { 'EZC-AMD-00051': { credit: 'Ana', panoramax_id: 'pano-1', photo_id: 'ph1' } };
  const own = [{ id: 'ph2', credit: 'Ana', panoramax_id: 'pano-2' }];
  for (const lang of ['pt', 'en'] as const) {
    for (const [points, main, photos] of [[[point()], mains, own], [[], {}, own], [[], {}, []]] as const) {
      const page = (over: object) => stationPage(lang, station({ code: null, reviewed_at: 'x', ...over }), [...points], main, [...photos])
        .replace(/<p>(Fonte|Source): [^<]+<\/p>/, '<p>SOURCE</p>');
      const nap = page({ source: 'nap' });
      assert.match(nap, /<p>SOURCE<\/p>/);
      assert.equal(page({ source: 'osm', lifecycle: 'operating' }), nap);
      assert.equal(page({ source: 'manual' }), nap);
    }
  }
  // One still in the moderators' queue says so, and nothing else changes.
  const kept = stationPage('pt', station({ source: 'manual', reviewed_at: 'x' }), []);
  const pending = stationPage('pt', station({ source: 'manual', reviewed_at: null }), []);
  assert.equal(pending.replace('<p class="notice">Um moderador ainda vai confirmar este posto.</p>\n', ''), kept);
});

test('a repeated EVSE code lists every station', () => {
  const m = { station_id: 'A-1', name: null, opc: null, operator: null, point_id: '1', evse_id: 'PT*X*E1', evse_compact: 'PTXE1', connector: null, max_kw: null, dc: 0, status: 'active', updated_at: '', lat: 0, lon: 0, socket_photo: 0, socket_credit: null, socket_pano: null, station_photo: 0, station_credit: null, station_pano: null };
  const page = evseChoicePage('pt', 'PTXE1', [m, { ...m, station_id: 'B-1' }]);
  assert.ok(page.includes('href="/postos/A-1#t-PTXE1"') && page.includes('href="/postos/B-1#t-PTXE1"'));
});

test('compactCode accepts the code with or without the *, in any case', () => {
  assert.equal(compactCode('pt*ezc*e*amd*00051*1'), 'PTEZCEAMD000511');
  assert.equal(compactCode('PT*VIA*EMOBI-CSC-00189-3'), 'PTVIAEMOBI-CSC-00189-3');
  assert.equal(compactCode('<x>'), null);
});

test('each language has its own canonical and the full hreflang set', () => {
  for (const [lang, self] of [['pt', '/postos/EZC-AMD-00051'], ['en', '/en/stations/EZC-AMD-00051']] as const) {
    const page = stationPage(lang, station(), [point()]);
    assert.ok(page.includes(`<link rel="canonical" href="https://olhaoposto.ocarroeletrico.com${self}">`));
    assert.ok(page.includes(`<meta property="og:url" content="https://olhaoposto.ocarroeletrico.com${self}">`));
    assert.ok(page.includes('hreflang="pt-PT" href="https://olhaoposto.ocarroeletrico.com/postos/EZC-AMD-00051"'));
    assert.ok(page.includes('hreflang="en" href="https://olhaoposto.ocarroeletrico.com/en/stations/EZC-AMD-00051"'));
    assert.ok(page.includes('hreflang="x-default" href="https://olhaoposto.ocarroeletrico.com/postos/EZC-AMD-00051"'));
  }
  const home = homePage('en');
  assert.ok(home.includes('<html lang="en">') && home.includes('href="https://olhaoposto.ocarroeletrico.com/en/"'));
});

test('English page: English UI, NAP text marked as Portuguese', () => {
  const page = stationPage('en', station({ name: 'Estação' }), [point()]);
  assert.ok(page.includes('<html lang="en">'));
  assert.ok(page.includes('Type 2 · 7.4 kW · AC'));
  assert.ok(page.includes('Mainland Portugal'));
  assert.ok(page.includes('<p class="operator"><span lang="pt-PT">EZ - CHARG3, Lda</span></p>'));
  assert.ok(page.includes('<span lang="pt-PT">Estação · Estrada Santo Eloi, 25, Amadora</span>'));
  assert.ok(page.includes('href="/postos/EZC-AMD-00051" hreflang="pt-PT" lang="pt-PT">PT</a>'));
  assert.ok(page.includes('href="/en/stations/EZC-AMD-00051" hreflang="en" lang="en" aria-current="page">EN</a>'));
  assert.ok(!page.includes('Tomadas'));
});

test('pages that should not be indexed have no canonical', () => {
  const m = { station_id: 'A-1', name: null, opc: null, operator: null, point_id: '1', evse_id: 'PT*X*E1', evse_compact: 'PTXE1', connector: null, max_kw: null, dc: 0, status: 'active', updated_at: '', lat: 0, lon: 0, socket_photo: 0, socket_credit: null, socket_pano: null, station_photo: 0, station_credit: null, station_pano: null };
  const choice = evseChoicePage('en', 'PTXE1', [m, m]);
  assert.ok(choice.includes('<meta name="robots" content="noindex">') && !choice.includes('rel="canonical"'));
  assert.ok(choice.includes('href="/en/stations/A-1#t-PTXE1"'));
  assert.ok(!notFoundPage('pt', 'x').includes('rel="canonical"'));
  assert.ok(notFoundPage('pt', 'x').includes('<meta name="robots" content="noindex">'));
});

test('sitemap lists both languages and escapes ids', () => {
  const xml = sitemapXml([{ id: 'A_1', lastmod: '2000-01-02T00:00:00+00:00' }]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  // Home, help, privacy, terms, group, ranking and without-photo in both languages, plus the station in both.
  assert.equal(xml.match(/<url>/g)?.length, 16);
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/ranking</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/en/stations/without-photo</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/ajuda</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/en/help</loc></url>'));
  assert.ok(!xml.includes('/admin/'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/condicoes</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/en/privacy</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/grupo</loc></url>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/en/stations/A_1</loc><lastmod>2000-01-02T00:00:00+00:00</lastmod>'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/</loc></url>'));
});

test('sitemap lists locations and photo pages with their image', () => {
  const xml = sitemapXml([], [{ id: 'HUB-w1', lastmod: '2000-01-02' }], [
    { id: 'm1', station_id: 'S1', evse_compact: null, location_id: null, approved_at: '2000-01-03', panoramax_id: 'p1', is_main: 1 },
    { id: 'o1', station_id: 'S1', evse_compact: null, location_id: null, approved_at: null, panoramax_id: 'p2', is_main: 0 },
    { id: 'l1', station_id: 'S1', evse_compact: null, location_id: 'HUB-w1', approved_at: null, panoramax_id: 'p3', is_main: 1 },
  ]);
  assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.ok(xml.includes('<loc>https://olhaoposto.ocarroeletrico.com/en/locations/HUB-w1</loc><lastmod>2000-01-02</lastmod>'));
  assert.ok(xml.includes('/p/m1</loc><lastmod>2000-01-03</lastmod><image:image><image:loc>https://pictures.ocarroeletrico.com/S1.jpg?v=m1</image:loc>'));
  assert.ok(xml.includes('<image:loc>https://panoramax.ocarroeletrico.com/api/pictures/p2/sd.jpg</image:loc>'));
  assert.ok(xml.includes('<image:loc>https://pictures.ocarroeletrico.com/HUB-w1.jpg?v=l1</image:loc>'));
});

test('ftsQuery: words as quoted prefixes, never FTS syntax', () => {
  assert.equal(ftsQuery('Lisboa'), '"Lisboa"*');
  assert.equal(ftsQuery('EZC-AMD-00051'), '"EZC"* AND "AMD"* AND "00051"*');
  assert.equal(ftsQuery('Açores'), '"Açores"*');
  assert.equal(ftsQuery('a "b" * NEAR( name:x OR y'), '"NEAR"* AND "name"* AND "OR"*');
  assert.equal(ftsQuery(' " * : '), null);
  assert.equal(ftsQuery('a b'), null);
  assert.equal(ftsQuery('um dois três quatro cinco seis sete oito')?.split(' AND ').length, 6);
  for (const q of ['"', '*', 'x"y', 'name:"', '-amd']) assert.ok(!(ftsQuery(q) ?? '').match(/"[^"]*"[^*\s]/));
});

test('ftsQuery: drops "Portugal" next to a place, keeps it alone (#141)', () => {
  assert.equal(ftsQuery('beja, portugal'), '"beja"*');
  assert.equal(ftsQuery('BEJA PORTUGAL'), '"BEJA"*');
  assert.equal(ftsQuery('Portugal'), '"Portugal"*');
  assert.equal(ftsQuery('Beja PT'), '"Beja"* AND "PT"*');
  assert.equal(ftsQuery('Iberdrola Portugal Beja'), '"Iberdrola"* AND "Beja"*');
});

test('parseOsmRef, osmStationId and ftsQuery: OSM references and URLs', () => {
  assert.deepEqual(parseOsmRef('way/1589934811'), { type: 'way', digits: '1589934811', ambiguous: false });
  assert.deepEqual(parseOsmRef('w1589934811'), { type: 'way', digits: '1589934811', ambiguous: true });
  assert.deepEqual(parseOsmRef('osm-1589934811'), { type: null, digits: '1589934811', ambiguous: false });
  assert.equal(parseOsmRef('1589934811'), null);
  assert.equal(osmStationId('https://www.openstreetmap.org/way/1589934811'), 'OSM-w1589934811');
  assert.equal(osmStationId('node/14404098069'), 'OSM-n14404098069');
  assert.equal(osmStationId('relation/42'), null);
  assert.equal(osmStationId('osm-1589934811'), null);
  assert.equal(ftsQuery('N125'), '("n125"* OR {osm_ref osm_stalls} : "node 125")');
  assert.equal(ftsQuery('way/1589934811'), '({osm_ref osm_stalls} : "way 1589934811"* OR ("OSM" AND "w1589934811"*))');
});

test('search page: escapes the query, links each language, is not indexed', () => {
  const r: SearchRow = { id: 'EZC-AMD-00051', name: null, opc: 'EZC3', operator: 'EZ', address: 'Rua', municipality: 'Amadora', region: 'CONT', lat: 0, lon: 0, status: 'missing_from_nap', source: 'nap' };
  const evil = '<script>"x"';
  const page = searchPage('pt', evil, [r], 20);
  assert.ok(!page.includes('<script>"x"'));
  assert.ok(page.includes('value="&lt;script&gt;&quot;x&quot;"'));
  assert.ok(page.includes(`<title>Pesquisa: &lt;script&gt;&quot;x&quot; · ${esc(BRAND)}</title>`));
  assert.ok(page.includes('<meta name="robots" content="noindex">') && !page.includes('rel="canonical"'));
  assert.ok(page.includes('href="/en/search?q=%3Cscript%3E%22x%22"'));
  assert.ok(page.includes('href="/postos/EZC-AMD-00051"') && page.includes('Saiu do NAP'));
  const en = searchPage('en', 'nada', [], 20);
  assert.ok(en.includes('No stations or locations found for “nada”.') && en.includes('action="/en/search"'));
  assert.ok(searchPage('pt', 'a', null, 20).includes('pelo menos duas'));
  assert.ok(searchPage('pt', 'x', Array(20).fill(r), 20).includes('Primeiros 20 postos'));
});

test('the search: in the top bar of the home page, with a visible label on its own page', () => {
  const home = homePage('pt');
  assert.ok(home.includes('<form class="header-search" action="/pesquisa" method="get" role="search">'));
  assert.ok(home.includes('<label class="sr-only" for="q">Procurar um posto ou local</label>'));
  const own = searchPage('pt', 'x', [], 20);
  assert.ok(own.includes('<form class="search" action="/pesquisa" method="get" role="search">'));
  assert.ok(own.includes('<label for="q">Procurar um posto ou local</label>'));
  assert.ok(!own.includes('header-search'));
});

test('every page has the theme picker, hidden until theme.js shows it', () => {
  for (const [page, label] of [[homePage('pt'), 'Tema'], [notFoundPage('en', 'x'), 'Theme']] as const) {
    assert.ok(page.includes('<script src="/theme.js"></script>'));
    assert.ok(page.includes('<button type="button" class="theme-btn" id="theme" hidden'));
    assert.ok(page.includes(`data-auto="${label}:`));
    assert.ok(page.includes('data-light=') && page.includes('data-dark='));
  }
});

test('stationPage: main photo with credit, socket thumbnails, upload link when empty', () => {
  const withPhoto = stationPage('pt', station(), [point()], {
    'EZC-AMD-00051': { credit: '<b>Ana</b>' }, PTEZCEAMD000511: { credit: 'Ana' },
  });
  assert.ok(withPhoto.includes('src="https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg"'));
  assert.ok(withPhoto.includes('&lt;b&gt;Ana&lt;/b&gt;'));
  assert.ok(withPhoto.includes('CC BY-SA 4.0'));
  assert.ok(withPhoto.includes('PTEZCEAMD000511.thumb.jpg'));
  assert.ok(withPhoto.includes('Com foto'));
  const empty = stationPage('en', station(), [point()]);
  assert.ok(empty.includes('href="/en/upload"'));
  assert.ok(!empty.includes('.thumb.jpg'));
});

test('stationPage: the location\'s main photo under «Fica em» only while the station has none', () => {
  const at = station({ location_id: 'EST-w1', location_name: 'Zunder <A8>', location_photo_id: 'abcdef1234', location_photo_credit: '<i>Alex</i>' });
  const page = stationPage('pt', at, [point()]);
  assert.ok(page.includes('class="location-thumb"'));
  assert.ok(page.includes('src="https://pictures.ocarroeletrico.com/EST-w1.thumb.jpg?v=abcdef12"'));
  assert.ok(page.includes('href="/locais/EST-w1"><img'));
  assert.ok(page.includes('alt="Vista geral de Zunder &lt;A8&gt;"'));
  assert.ok(page.includes('&lt;i&gt;Alex&lt;/i&gt;'));
  // The station's own static link does not change.
  assert.ok(page.includes('https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg'));
  assert.ok(!stationPage('pt', at, [point()], { 'EZC-AMD-00051': { credit: 'Ana' } }).includes('location-thumb'));
  assert.ok(!stationPage('pt', at, [point()], { PTEZCEAMD000511: { credit: 'Ana' } }).includes('location-thumb'));
  assert.ok(!stationPage('pt', at, [point()], {}, [{ id: 'ph1', credit: 'Ana', panoramax_id: 'p1' }]).includes('location-thumb'));
  assert.ok(!stationPage('pt', station({ location_id: 'EST-w1' }), [point()]).includes('location-thumb'));
});

test('stationPage: see also links to the NAP dashboard, and to Panoramax once there is a photo', () => {
  const none = stationPage('pt', station(), [point()]);
  assert.ok(none.includes('href="https://postos.ocarroeletrico.com/?posto=AMD-00051"'));
  assert.ok(!none.includes('panoramax.ocarroeletrico.com/viewer'));
  const withPhoto = stationPage('en', station(), [point()], {
    'EZC-AMD-00051': { credit: 'Ana', panoramax_id: '0f0e-"x"' },
  });
  assert.ok(withPhoto.includes(
    'href="https://panoramax.ocarroeletrico.com/viewer?focus=map&amp;map=19/38.78791/-9.226767&amp;pic=0f0e-%22x%22&amp;lang=en"'));
  // Gone from the NAP: the dashboard has nothing to show, and no photo means no card at all.
  const gone = stationPage('pt', station({ status: 'missing_from_nap' }), []);
  assert.ok(!gone.includes('postos.ocarroeletrico.com/?posto='));
  assert.ok(!gone.includes('Ver também'));
});

test('station page: add-to-OSM tag and iD link only with a main photo on Panoramax', () => {
  const mains = { 'EZC-AMD-00051': { credit: 'Ana', panoramax_id: 'abc-"1"' } };
  const linked = stationPage('pt', station({ osm_ref: 'way/7' }), [point()], mains);
  assert.match(linked, /<code id="osm-tag">panoramax=abc-&quot;1&quot;<\/code>/);
  assert.match(linked, /data-target="osm-tag"/);
  assert.match(linked, /href="https:\/\/www\.openstreetmap\.org\/edit\?editor=id&amp;way=7">Abrir o elemento no editor iD/);
  assert.doesNotMatch(linked, /ainda não está ligado a um elemento: procura/);

  const unlinked = stationPage('en', station({ osm_ref: null }), [point()], mains);
  assert.match(unlinked, /edit\?editor=id#map=19\//);
  assert.match(unlinked, /Open the place in the iD editor/);
  assert.match(unlinked, /not linked to an element yet/);

  assert.doesNotMatch(stationPage('pt', station(), [point()]), /osm-tag/);
  assert.doesNotMatch(stationPage('pt', station(), [point()], { 'EZC-AMD-00051': { credit: 'Ana', panoramax_id: null } }), /osm-tag/);
});

test('station under construction: its state, codes and gallery, with the same cards as any other', () => {
  const s = station({ id: 'OSM-w1551836005', code: 'ALM-00114', opc: null, source: 'osm', codes: 'ALM-00114 ALM-00155', osm_ref: 'way/1551836005' });
  const empty = stationPage('pt', s, []);
  assert.match(empty, /<span class="chip warn">Em construção<\/span>/);
  assert.match(empty, /pode ainda não carregar/);
  assert.match(empty, /<code>ALM-00155<\/code>/);
  assert.match(empty, /enviar\?posto=OSM-w1551836005/);
  assert.ok(empty.includes('pictures.ocarroeletrico.com/OSM-w1551836005'));
  assert.ok(!empty.includes('postos.ocarroeletrico.com/?posto='));
  assert.match(empty, /Ainda não temos a lista de tomadas/);
  assert.doesNotMatch(empty, /noindex/);
  const withPhotos = stationPage('en', s, [], {}, [{ id: 'ph1', credit: 'Ana', panoramax_id: 'pano-1' }]);
  assert.match(withPhotos, /panoramax\.ocarroeletrico\.com\/api\/pictures\/pano-1\/thumb\.jpg/);
  assert.match(withPhotos, /href="\/en\/p\/ph1"/);
  assert.match(withPhotos, /Under construction: it may not charge yet/);
  const gone = stationPage('pt', { ...s, status: 'missing_from_osm' }, []);
  assert.match(gone, /A obra deste posto saiu do OpenStreetMap/);
});

test('stationPage: each socket with an EVSE code links to the upload page with that socket picked', () => {
  const page = stationPage('pt', station(), [point()]);
  assert.ok(page.includes('href="/enviar?posto=EZC-AMD-00051&amp;tomada=PTEZCEAMD000511">Enviar foto desta tomada</a>'));
  const en = stationPage('en', station(), [point()], { PTEZCEAMD000511: { credit: 'Ana' } });
  assert.ok(en.includes('tomada=PTEZCEAMD000511">Send another photo of this socket</a>'));
});

test('stationPage: one link to send a photo of the station, with or without photos', () => {
  const links = (page: string) => [...page.matchAll(/<a href="((?!\/admin|\/en\/admin)[^"]*\?posto=[^"&]*)">([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
  const mains = { 'EZC-AMD-00051': { credit: 'Ana' } };
  const own = [{ id: 'ph1', credit: 'Ana', panoramax_id: 'pano-1' }];
  const first = [['/enviar?posto=EZC-AMD-00051', 'Envia a primeira']];
  const more = [['/enviar?posto=EZC-AMD-00051', 'Enviar outra foto']];
  assert.deepEqual(links(stationPage('pt', station(), [point()])), first);
  assert.deepEqual(links(stationPage('pt', station(), [point()], mains)), more);
  assert.deepEqual(links(stationPage('pt', station(), [point()], mains, own)), more);
  assert.deepEqual(links(stationPage('en', station(), [point()], mains)), [['/en/upload?posto=EZC-AMD-00051', 'Send another photo']]);
  // Only a socket has a photo: the station still asks for its first.
  assert.deepEqual(links(stationPage('pt', station(), [point()], { PTEZCEAMD000511: { credit: 'Ana' } })), first);
  // Under construction: no main photo, only the gallery.
  const building = station({ id: 'OSM-w1', source: 'osm', osm_ref: 'way/1' });
  assert.deepEqual(links(stationPage('pt', building, [])), [['/enviar?posto=OSM-w1', 'Envia a primeira']]);
  assert.deepEqual(links(stationPage('pt', building, [], {}, own)), [['/enviar?posto=OSM-w1', 'Enviar outra foto']]);
});

test('stationPage: link previews show the main photo with its credit, else the mascot', () => {
  const withPhoto = stationPage('pt', station(), [point()], { 'EZC-AMD-00051': { credit: '<b>Ana</b>' } });
  assert.ok(withPhoto.includes('<meta property="og:image" content="https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg">'));
  assert.ok(withPhoto.includes('<meta property="og:image:alt" content="Foto principal do posto EZC-AMD-00051 · © &lt;b&gt;Ana&lt;/b&gt;, CC BY-SA 4.0">'));
  assert.ok(withPhoto.includes('<meta name="twitter:card" content="summary_large_image">'));
  // Only a socket's photo: the station has no static link of its own.
  const socketOnly = stationPage('en', station(), [point()], { PTEZCEAMD000511: { credit: 'Ana' } });
  assert.ok(socketOnly.includes(`<meta property="og:image" content="https://olhaoposto.ocarroeletrico.com/icon-512.png">`));
  assert.ok(socketOnly.includes('<meta name="twitter:card" content="summary">'));
  const building = stationPage('pt', station({ id: 'OSM-w1', source: 'osm', osm_ref: 'way/1' }), [], { 'OSM-w1': { credit: 'Ana' } });
  assert.ok(building.includes('og:image" content="https://pictures.ocarroeletrico.com/OSM-w1.jpg'));
});

test('every page has the back-to-top link, labelled in its language', () => {
  assert.match(homePage('pt'), /<header class="site-header" id="top">/);
  assert.match(homePage('pt'), /<a class="to-top" href="#top" aria-label="Voltar ao topo">/);
  assert.match(homePage('en'), /<a class="to-top" href="#top" aria-label="Back to top">/);
});

test('layout: skip link, distinct header/footer nav landmarks, and light/dark theme-color', () => {
  const pt = homePage('pt');
  assert.match(pt, /<a class="skip" href="#main">Saltar para o conteúdo principal<\/a>/);
  assert.match(pt, /<main id="main">/);
  assert.match(pt, /<nav class="site-nav" aria-label="Navegação principal">/);
  assert.match(pt, /<nav class="footer-nav" aria-label="Rodapé">/);
  assert.match(pt, /<meta name="theme-color" content="#F2B33D" media="\(prefers-color-scheme: light\)">/);
  assert.match(pt, /<meta name="theme-color" content="#0F131A" media="\(prefers-color-scheme: dark\)">/);
  const en = homePage('en');
  assert.match(en, /<a class="skip" href="#main">Skip to main content<\/a>/);
  assert.match(en, /<nav class="site-nav" aria-label="Main navigation">/);
  assert.match(en, /<nav class="footer-nav" aria-label="Footer">/);
});

test('stationPage: sockets appear before static links, main photo has LCP hints, and lightbox dialog is present', () => {
  const page = stationPage('pt', station(), [point()], {
    'EZC-AMD-00051': { credit: 'Ana', photo_id: 'ph1' },
  });
  assert.ok(page.indexOf('<h2>Tomadas</h2>') < page.indexOf('<h2>Links estáticos</h2>'));
  assert.match(page, /<img src="https:\/\/pictures\.ocarroeletrico\.com\/EZC-AMD-00051\.jpg\?v=ph1"[^>]*width="1024" height="768" fetchpriority="high"/);
  assert.match(page, /<dialog class="lightbox-dlg" id="photo-lightbox" closedby="any"/);
  // The lightbox keeps the full size, and reports the photo shown, not whichever is main later.
  // With a Panoramax copy it shows that photo's own file, which a new main photo does not replace.
  const own = stationPage('pt', station(), [point()], { 'EZC-AMD-00051': { credit: 'Ana', photo_id: 'ph1', panoramax_id: 'pic1' } });
  assert.match(own, /data-lb-src="https:\/\/panoramax\.ocarroeletrico\.com\/api\/pictures\/pic1\/hd\.jpg"/);
  assert.match(page, /data-lb-src="https:\/\/pictures\.ocarroeletrico\.com\/EZC-AMD-00051\.full\.jpg\?v=ph1"/);
  assert.match(page, /data-lb-report="\/report\?alvo=ph1"/);
});

test('stationPage: Google Maps card links to the station coordinates in both languages', () => {
  const pt = stationPage('pt', station(), [point()]);
  assert.ok(pt.includes('<section class="card" id="gmaps">'));
  assert.ok(pt.includes('<h2>No Google Maps</h2>'));
  assert.ok(pt.includes('<a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&amp;query=38.78791,-9.226767">Ver no Google Maps</a>'));
  assert.ok(pt.indexOf('id="osm"') < pt.indexOf('id="gmaps"') && pt.indexOf('id="gmaps"') < pt.indexOf('Ver também'));

  const en = stationPage('en', station(), [point()]);
  assert.ok(en.includes('<h2>On Google Maps</h2>'));
  assert.ok(en.includes('<a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&amp;query=38.78791,-9.226767">View on Google Maps</a>'));

  const noCoords = stationPage('pt', station({ lat: Number.NaN, lon: Number.NaN }), [point()]);
  assert.ok(!noCoords.includes('id="gmaps"'));
});

test('homePage: renders photo and site coverage indicator below the map when stats are available', () => {
  const ptPhotos = (1234).toLocaleString('pt-PT');
  const ptCovered = (456).toLocaleString('pt-PT');
  const ptTotal = (6789).toLocaleString('pt-PT');
  const pt = homePage('pt', [], false, { photos: 1234, sitesWithPhoto: 456, totalSites: 6789 });
  assert.ok(
    pt.includes(`<p class="map-stats"><span>${ptPhotos} fotos publicadas</span><span class="map-stats-sep" aria-hidden="true"> · </span><span>${ptCovered} de ${ptTotal} pontos no mapa com foto (7%)</span></p>`),
    pt,
  );
  assert.ok(pt.indexOf('class="map-legend"') < pt.indexOf('class="map-stats"'));

  const en = homePage('en', [], false, { photos: 1, sitesWithPhoto: 1, totalSites: 4 });
  assert.ok(
    en.includes('<p class="map-stats"><span>1 published photo</span><span class="map-stats-sep" aria-hidden="true"> · </span><span>1 of 4 map sites with a photo (25%)</span></p>'),
    en,
  );

  // photos: null or 0 omits the photo count and keeps site coverage.
  const noPhotos = homePage('pt', [], false, { photos: null, sitesWithPhoto: 0, totalSites: 10 });
  assert.ok(noPhotos.includes('<p class="map-stats"><span>0 de 10 pontos no mapa com foto (0%)</span></p>'));
  const zeroPhotos = homePage('en', [], false, { photos: 0, sitesWithPhoto: 2, totalSites: 10 });
  assert.ok(zeroPhotos.includes('<p class="map-stats"><span>2 of 10 map sites with a photo (20%)</span></p>'));

  // sitesWithPhoto > totalSites clamps to 100%.
  const clamped = homePage('en', [], false, { photos: 5, sitesWithPhoto: 12, totalSites: 10 });
  assert.ok(clamped.includes('<span>10 of 10 map sites with a photo (100%)</span>'));

  // totalSites <= 0 or missing stats omits the indicator altogether.
  assert.ok(!homePage('pt', [], false, { photos: 5, sitesWithPhoto: 0, totalSites: 0 }).includes('class="map-stats"'));
  assert.ok(!homePage('pt').includes('class="map-stats"'));
});

test('robots.txt: open to every crawler, except the sign-in', () => {
  const lines = readFileSync(fileURLToPath(import.meta.resolve('../public/robots.txt')), 'utf8').split('\n');
  assert.deepEqual(lines.filter((l) => /^(user-agent|allow|disallow):/i.test(l)), ['User-agent: *', 'Allow: /', 'Disallow: /auth/']);
});
