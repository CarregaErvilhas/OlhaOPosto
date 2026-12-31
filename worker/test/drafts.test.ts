// What each photo keeps and still needs on the upload page (public/drafts.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { askedFor, errorCode, missing, nextToFinish, stopsAll } from '../public/drafts.js';
import { parseMeta } from '../src/photos.ts';
import { uploadPage } from '../src/upload.ts';
import { uploadMsg } from './uploadmsg.ts';

const station = { kind: 'station', id: 'EZC-AMD-00051', name: 'X', lat: 38.7, lon: -9.2 };
const location = { kind: 'location', id: 'HUB-w100', name: 'Y', lat: 38.7, lon: -9.2, carrier: 'EDP-LSB-00001' };
const draft = { place: station, category: 'posto', socket: null, part: 'overview', faces: true, noPeople: true };

test('missing: one thing at a time, in the order of the page; null once it can be sent', () => {
  assert.equal(missing(undefined), 'open');
  // Nothing about the place is assumed, whatever else was filled in.
  assert.equal(missing({ ...draft, place: null }), 'place');
  assert.equal(missing({ ...draft, category: null }), 'category');
  assert.equal(missing({ ...draft, category: 'tomada' }), 'socket');
  assert.equal(missing({ ...draft, category: 'tomada', socket: 'PTEZCEAMD000511' }), null);
  // Confirmed before the search for faces ended: not ready yet.
  assert.equal(missing({ ...draft, faces: false }), 'faces');
  assert.equal(missing({ ...draft, noPeople: false }), 'privacy');
  assert.equal(missing(draft), null);
});

test('missing: the page has words for each, in both languages', () => {
  for (const lang of ['pt', 'en'] as const) {
    const msg = uploadMsg(uploadPage(lang, { user: { name: 'Ana', role: 'contributor' }, enabled: true, sending: true }));
    assert.deepEqual(Object.keys(msg.missing).sort(), ['category', 'faces', 'open', 'place', 'privacy', 'socket']);
    assert.deepEqual(Object.keys(msg.categories).sort(), ['chapa', 'local', 'posto', 'tomada']);
    assert.deepEqual(Object.keys(msg.parts).sort(), ['entrance', 'overview', 'signs']);
  }
});

test('nextToFinish: skips the photos sent and the ones ready, and comes round to the start', () => {
  const drafts: Record<string, typeof draft | undefined> = { a: { ...draft, noPeople: false }, b: draft, c: undefined, d: draft };
  const next = (current: number, sent = '') => nextToFinish(['a', 'b', 'c', 'd'], current, (f) => sent.includes(f), (f) => drafts[f]);
  assert.equal(next(0), 2);
  assert.equal(next(2), 0);
  assert.equal(next(2, 'a'), -1);
});

test('askedFor: what the server takes, for a station, a socket, a plate, a location and a new station', () => {
  // parseMeta is the server's own check of these fields.
  const accepted = (d: object) => {
    const asked = askedFor({ ...draft, ...d } as never, true);
    const meta = parseMeta(JSON.stringify({ ...asked, taken_at: null, exif_lat: null, exif_lon: null }));
    assert.notEqual(typeof meta, 'string', String(meta));
    return meta as Exclude<typeof meta, string>;
  };
  assert.equal(accepted({}).target, station.id);
  // A socket chosen and then another category: the socket does not go.
  assert.equal(accepted({ socket: 'PTEZCEAMD000511' }).target, station.id);
  assert.equal(accepted({ category: 'tomada', socket: 'PTEZCEAMD000511' }).target, 'PTEZCEAMD000511');
  assert.equal(accepted({ category: 'chapa' }).kind, 'plate');
  const local = accepted({ place: location, category: 'local', part: 'signs' });
  assert.deepEqual([local.station, local.target, local.location, local.part], ['EDP-LSB-00001', 'EDP-LSB-00001', 'HUB-w100', 'signs']);
  assert.equal(accepted({ place: { kind: 'new', name: 'Novo', ref: null, lat: 38.7, lon: -9.2 } }).new_station?.name, 'Novo');
  // Both confirmations go as they were given.
  assert.equal(parseMeta(JSON.stringify(askedFor(draft, false))), 'consent_required');
  assert.equal(parseMeta(JSON.stringify(askedFor({ ...draft, noPeople: false }, true))), 'consent_required');
});

test('stopsAll: an error about the account or the service stops the rest, one about a photo does not', () => {
  for (const code of ['sign_in_required', 'daily_limit', 'uploads_closed', 'unavailable', 'turnstile', 'too_fast', 'upload_failed']) assert.ok(stopsAll(code), code);
  for (const code of ['duplicate', 'bad_target', 'bad_station', 'bad_photo', 'other']) assert.ok(!stopsAll(code), code);
});

test('errorCode: a failing service stops the list, and is never blamed on the photo', () => {
  // The Worker's own database errors (errorResponse in src/index.ts), and a gateway with no JSON.
  for (const [status, code, want] of [
    [503, 'db_unavailable', 'unavailable'], [503, 'db_quota_exceeded', 'unavailable'], [503, undefined, 'unavailable'],
    [502, undefined, 'upload_failed'], [500, 'boom', 'upload_failed'], [502, 'upload_failed', 'upload_failed'], [503, 'uploads_closed', 'uploads_closed'],
  ] as const) {
    assert.equal(errorCode(status, code), want, `${status} ${code}`);
    assert.ok(stopsAll(want), want);
  }
  assert.equal(errorCode(409, 'duplicate'), 'duplicate');
  assert.equal(errorCode(400, undefined), 'other');
});
