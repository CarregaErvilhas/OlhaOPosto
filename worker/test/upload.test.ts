import assert from 'node:assert/strict';
import { test } from 'node:test';

import { presetLocation, presetSocket, presetStation, uploadPage } from '../src/upload.ts';

const user = { name: '<b>x</b>', role: 'contributor' };

test('uploadPage: closed while sign-in is off, no script', () => {
  const out = uploadPage('pt', { user: null, enabled: false });
  assert.match(out, /ainda não está aberto/);
  assert.ok(!out.includes('/upload.js'));
  assert.ok(!out.includes('id="upload"'));
  assert.match(out, /<meta name="robots" content="noindex">/);
});

test('uploadPage: signed out gets the sign-in link back to this page', () => {
  const out = uploadPage('en', { user: null, enabled: true });
  assert.ok(out.includes('href="/auth/osm/login?next=%2Fen%2Fupload"'));
  assert.ok(!out.includes('/upload.js'));
});

test('uploadPage: signed in gets the form, the script and an escaped name', () => {
  const out = uploadPage('pt', { user, enabled: true });
  assert.ok(out.includes('<script type="module" src="/upload.js"></script>'));
  assert.ok(out.includes('<form id="upload" class="upload" novalidate hidden>'));
  // If upload.js never runs, upload-guard.js shows this.
  assert.ok(out.includes('<script src="/upload-guard.js" async></script>'));
  assert.match(out, /id="upload-failed"[^>]*hidden>[\s\S]*?Tentar de novo/);
  assert.ok(out.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!out.includes('<b>x</b>'));
  // Both consents are marked as required; upload.js checks them, photo by photo.
  assert.match(out, /id="ok-privacy" name="ok_privacy" required/);
  assert.match(out, /id="ok-license" name="ok_license" required/);
  // Each consent is one full-width target; the terms link sits outside it, so a tap never does both.
  const confirms = [...out.matchAll(/<label class="choice confirm">.*?<\/label>/gs)].map((m) => m[0]);
  assert.equal(confirms.length, 2);
  for (const c of confirms) assert.ok(!c.includes('<a '));
  assert.match(out, /class="confirm-terms"><a href="[^"]+" target="_blank"/);
});

test('uploadPage: the messages for the script are valid JSON that cannot close the script element', () => {
  const out = uploadPage('en', { user, enabled: true });
  const m = out.match(/<script type="application\/json" id="upload-msg">(.*?)<\/script>/s);
  assert.ok(m);
  assert.ok(!m[1].includes('<'));
  const msg = JSON.parse(m[1]);
  assert.equal(msg.lang, 'en');
  assert.equal(msg.host, 'pictures.ocarroeletrico.com');
  for (const key of ['far', 'noGps', 'gpsWiped', 'gpsWipedPlaced', 'zonesCount', 'ready', 'chooseStation', 'notClean']) assert.equal(typeof msg[key], 'string', key);
});

test('uploadPage: pt and en carry the same script messages', () => {
  const keys = (lang: 'pt' | 'en') => {
    const out = uploadPage(lang, { user, enabled: true });
    return Object.keys(JSON.parse(out.match(/id="upload-msg">(.*?)<\/script>/s)![1])).sort();
  };
  assert.deepEqual(keys('pt'), keys('en'));
});

test('uploadPage: the link to send another photo reopens the upload with the same target, next to the station page, and starts hidden', () => {
  for (const [lang, path] of [['pt', '/enviar'], ['en', '/en/upload']] as const) {
    const out = uploadPage(lang, { user, enabled: true, sending: true });
    assert.ok(out.includes(`<p id="send-another" class="zone-tools" hidden><a id="station-page" class="button secondary" href="#">`));
    assert.ok(out.includes(`<a id="another-photo" class="button" href="${path}">`));
    const socket = uploadPage(lang, { user, enabled: true, sending: true, station: 'OPC-1', socket: 'PTOPCE1' });
    assert.ok(socket.includes(`<a id="another-photo" class="button" href="${path}?posto=OPC-1&amp;tomada=PTOPCE1">`));
    // The station-page link is filled in by upload.js; its text comes from here.
    assert.ok(out.includes(lang === 'pt' ? 'Ver a página do posto →' : 'See the station page →'));
  }
});

test('uploadPage: only who waits for a moderator is told every photo does', () => {
  const says = (role: string) => uploadPage('pt', { user: { name: 'Ana', role }, enabled: true, sending: true });
  assert.ok(says('contributor').includes('Cada foto passa pela moderação antes de aparecer.'));
  assert.ok(says('trusted').includes('Só esperam por um moderador se o GPS da foto indicar mais de 300 m'));
  for (const role of ['moderator', 'admin']) assert.ok(says(role).includes('As tuas fotos aparecem logo, sem moderação.</p>'), role);
  for (const role of ['trusted', 'moderator', 'admin']) assert.ok(!says(role).includes('Cada foto passa pela moderação'), role);
});

test('uploadPage: with uploads open the button sends and the page says so', () => {
  const closed = uploadPage('pt', { user, enabled: true });
  const open = uploadPage('pt', { user, enabled: true, sending: true });
  assert.match(closed, />Preparar a foto</);
  assert.match(closed, /Ainda em construção/);
  assert.match(open, />Enviar a foto</);
  assert.ok(!open.includes('Ainda em construção'));
  const msg = JSON.parse(open.match(/id="upload-msg">(.*?)<\/script>/s)![1]);
  assert.equal(msg.canSend, true);
  assert.equal(typeof msg.errors.daily_limit, 'string');
});

test('uploadPage: the Turnstile widget only while sending is open', () => {
  const user = { name: 'Ana', role: 'contributor' };
  const open = uploadPage('pt', { user, enabled: true, sending: true, sitekey: 'k"x' });
  assert.ok(open.includes('class="cf-turnstile" data-sitekey="k&quot;x" data-action="upload" data-language="pt-pt"'));
  assert.ok(open.includes('https://challenges.cloudflare.com/turnstile/v0/api.js'));
  const closed = uploadPage('en', { user, enabled: true, sending: false, sitekey: 'k' });
  assert.ok(!closed.includes('cf-turnstile') && !closed.includes('/turnstile/v0/api.js'));
});

test('presetStation: keeps station ids and aliases, drops anything else', () => {
  assert.equal(presetStation('EZC-AMD-00051'), 'EZC-AMD-00051');
  assert.equal(presetStation(' ABT-00026 '), 'ABT-00026');
  assert.equal(presetStation('0001PL0002'), '0001PL0002');
  assert.equal(presetStation(null), null);
  assert.equal(presetStation(''), null);
  assert.equal(presetStation('"><script>'), null);
  assert.equal(presetStation('/x'), null);
  assert.equal(presetStation('a'.repeat(65)), null);
});

test('uploadPage: ?posto= reaches the script, the sign-in link and the language switch', () => {
  const out = uploadPage('pt', { user: null, enabled: true, station: 'ABT-00026' });
  assert.ok(out.includes('href="/auth/osm/login?next=%2Fenviar%3Fposto%3DABT-00026"'));
  assert.ok(out.includes('/en/upload?posto=ABT-00026'));
  const signed = uploadPage('en', { user, enabled: true, station: 'ABT-00026' });
  const m = signed.match(/<script type="application\/json" id="upload-msg">(.*?)<\/script>/s);
  assert.ok(m);
  assert.equal(JSON.parse(m[1]).station, 'ABT-00026');
  assert.equal(JSON.parse(uploadPage('en', { user, enabled: true }).match(/id="upload-msg">(.*?)<\/script>/s)![1]).station, null);
});

test('presetSocket: either EVSE form becomes the compact code, anything else is dropped', () => {
  assert.equal(presetSocket('PT*EZC*E*AMD*00051*1'), 'PTEZCEAMD000511');
  assert.equal(presetSocket('ptezceamd000511'), 'PTEZCEAMD000511');
  // Dashes, as some operators use (src/types.ts compactCode).
  assert.equal(presetSocket('PT*VIA*EMOBI-CSC-00189-3'), 'PTVIAEMOBI-CSC-00189-3');
  assert.equal(presetSocket('<script>'), null);
  assert.equal(presetSocket(null), null);
});

test('uploadPage: ?tomada= reaches the script, and the targets ask what the photo shows', () => {
  const page = uploadPage('pt', { user, enabled: true, sending: true, station: 'EZC-AMD-00051', socket: 'PTEZCEAMD000511' });
  assert.ok(page.includes('"presetSocket":"PTEZCEAMD000511"'));
  assert.ok(page.includes('O que mostra esta foto?'));
  assert.ok(page.includes('/en/upload?posto=EZC-AMD-00051&amp;tomada=PTEZCEAMD000511'));
});

test('uploadPage: the drop zone wraps the one file input, in both languages', () => {
  for (const [lang, hint] of [['pt', 'Ou arrasta as fotos para aqui.'], ['en', 'Or drag your photos here.']] as const) {
    const page = uploadPage(lang, { user, enabled: true, sending: true });
    const zone = page.match(/<div id="photo-drop"[\s\S]*?<\/div>/)?.[0] ?? '';
    assert.match(zone, /<input id="photo"[^>]* multiple required /);
    assert.ok(zone.includes(hint));
    assert.equal(page.match(/type="file"/g)?.length, 1);
    assert.match(page, /<ul id="photo-list"[^>]* hidden><\/ul>/);
  }
});

test('presetLocation: hub and station area ids, anything else is dropped', () => {
  assert.equal(presetLocation(' HUB-w100 '), 'HUB-w100');
  assert.equal(presetLocation('EST-r7'), 'EST-r7');
  for (const raw of ['hub-w100', 'EST-n1', 'EZC-AMD-00051', 'HUB-w1<', '', null]) assert.equal(presetLocation(raw), null);
});

test('uploadPage: ?local= reaches the script, the sign-in link and the language switch, with ?posto= as fallback', () => {
  const out = uploadPage('pt', { user: null, enabled: true, location: 'EST-w200', station: 'ABT-00026' });
  assert.ok(out.includes('href="/auth/osm/login?next=%2Fenviar%3Flocal%3DEST-w200%26posto%3DABT-00026"'));
  assert.ok(out.includes('/en/upload?local=EST-w200&amp;posto=ABT-00026'));
  const msg = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="upload-msg">(.*?)<\/script>/s)![1]);
  assert.equal(msg(uploadPage('en', { user, enabled: true, location: 'HUB-w100' })).location, 'HUB-w100');
  assert.equal(msg(uploadPage('en', { user, enabled: true })).location, null);
});

test('uploadPage: mobile upload controls, progress bars, near-me GPS button and role=alert error regions', () => {
  for (const lang of ['pt', 'en'] as const) {
    const out = uploadPage(lang, { user, enabled: true, sending: true });
    assert.match(out, /id="photo-strip"[^>]*hidden/);
    assert.match(out, /id="near-me"/);
    assert.match(out, /id="zone-list"[^>]*hidden/);
    assert.match(out, /id="photo-progress"[^>]*aria-label="[^"]+"[^>]*hidden/);
    assert.match(out, /id="detect-progress"[^>]*aria-label="[^"]+"[^>]*hidden/);
    assert.match(out, /id="send-progress"[^>]*aria-label="[^"]+"[^>]*hidden/);
    assert.match(out, /id="photo-error"[^>]*role="alert"/);
    assert.match(out, /id="send-error"[^>]*role="alert"/);
    assert.match(out, /id="install-bar"[^>]*data-install-defer/);
    assert.match(out, /class="cat-icon cat-posto"[^>]*stroke="currentColor"/);
    assert.match(out, /accept="[^"]*image\/png[^"]*\.png"/);
    assert.ok(out.includes('PNG'));
  }
});

test('uploadPage: the small photo warning starts empty, before the steps it is about, and names the button it sends to', () => {
  for (const [lang, button] of [['pt', '«Escolher a foto»'], ['en', '“Choose the photo”']] as const) {
    const out = uploadPage(lang, { user, enabled: true });
    const at = out.indexOf('<p id="photo-small" class="photo-small" role="status"></p>');
    assert.ok(at > out.indexOf('id="photo-strip"') && at < out.indexOf('id="step-category"'), lang);
    const { smallPhoto } = JSON.parse(out.match(/id="upload-msg">(.*?)<\/script>/s)![1]);
    assert.ok(smallPhoto.includes('{w} × {h} px') && smallPhoto.includes(button), lang);
    // The label the message quotes is the one on the page.
    assert.ok(out.includes(`<label for="photo">${button.slice(1, -1)}</label>`), lang);
  }
});

test('uploadPage: the previous photo’s place is offered by a hidden button, before the other ways to find one', () => {
  for (const [lang, label] of [['pt', 'Usar o sítio da foto anterior:'], ['en', 'Use the previous photo’s place:']] as const) {
    const out = uploadPage(lang, { user, enabled: true, sending: true });
    const at = out.indexOf('<div id="previous-station" class="near-actions" hidden>');
    assert.ok(at > out.indexOf('id="station-intro"') && at < out.indexOf('id="near-actions"'), lang);
    // type="button": a tap never sends the form. The name is Portuguese in both languages.
    assert.ok(out.includes(`<button type="button" id="use-previous" class="button secondary">${label} <span id="previous-name" lang="pt-PT"></span></button>`), lang);
  }
});

test('uploadPage: the place is the first step, and asks for a station or a location before anything else', () => {
  for (const lang of ['pt', 'en'] as const) {
    const out = uploadPage(lang, { user, enabled: true, sending: true });
    const order = ['id="step-place"', 'name="place" value="station" checked', 'name="place" value="location"', 'id="near-me"', 'id="station-q"', 'id="map-open"', 'id="photo"', 'id="step-category"', 'id="step-blur"', 'id="step-send"'];
    const at = order.map((x) => out.indexOf(x));
    assert.ok(at.every((x) => x > 0), `${lang} ${at}`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, lang);
    // Step 1 shows from the start; «Local» is a choice of that step, not a category.
    assert.match(out, /<section class="card" id="step-place" aria-labelledby="h-place">/);
    assert.deepEqual([...out.matchAll(/name="category" value="(\w+)"/g)].map((m) => m[1]), ['posto', 'tomada', 'chapa']);
    // Each kind has its own words for the search and its results.
    const { find } = JSON.parse(out.match(/id="upload-msg">(.*?)<\/script>/s)![1]);
    assert.deepEqual(Object.keys(find.station), Object.keys(find.location));
    assert.ok(out.includes(`<label for="station-q" id="station-q-label">${find.station.search}</label>`));
  }
  const local = uploadPage('pt', { user, enabled: true, location: 'HUB-w100' });
  assert.ok(local.includes('name="place" value="location" checked') && !local.includes('name="place" value="station" checked'));
  assert.ok(local.includes('>Procurar um local</label>'));
});

test('uploadPage: the link to send another photo says it is for the same station or location', () => {
  for (const [lang, station, location] of [
    ['pt', 'Enviar outra foto deste posto →', 'Enviar outra foto deste local →'],
    ['en', 'Send another photo of this station →', 'Send another photo of this location →'],
  ] as const) {
    const out = uploadPage(lang, { user, enabled: true, sending: true });
    assert.match(out, new RegExp(`<a id="another-photo"[^>]*>${station}</a>`));
    const msg = JSON.parse(out.match(/id="upload-msg">(.*?)<\/script>/s)![1]);
    assert.equal(msg.another, station);
    assert.equal(msg.anotherLocal, location);
    assert.equal(typeof msg.stationPage, 'string');
  }
});
