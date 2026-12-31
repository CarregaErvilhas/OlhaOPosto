import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isCleanJpeg, jpegSize } from '../public/jpeg.js';
import { chooseMain, publishMain, withXmp, xmpPacket, type PublishEnv } from '../src/publish.ts';
import { syncCredits } from '../src/credit.ts';
import { bucket } from './bucket.ts';
import { d1 } from './d1.ts';

function jpeg(width: number, height: number, extra: number[] = []): Uint8Array {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...extra,
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9,
  ]);
}
const EXIF = [0xff, 0xe1, 0, 8, 69, 120, 105, 102, 0, 0];
const text = (b: Uint8Array) => new TextDecoder().decode(b);

test('xmpPacket: author escaped, licence and credit page', () => {
  const x = xmpPacket({ author: 'Ana <&> "x"', photoId: 'abc-123' });
  assert.ok(x.includes('<rdf:li>Ana &#60;&#38;&#62; &#34;x&#34;</rdf:li>'));
  assert.ok(x.includes('https://creativecommons.org/licenses/by-sa/4.0/'));
  assert.match(x, /<xmpRights:WebStatement>https:\/\/olhaoposto\.ocarroeletrico\.com\/p\/abc-123<\/xmpRights:WebStatement>/);
  assert.ok(!/gps|lat|lon/i.test(x.replace(/xmlns|creativecommons|olhaoposto|xpacket|attribution/gi, '')));
});

test('withXmp: one APP1 XMP after JFIF, the image untouched', () => {
  const src = jpeg(1024, 768);
  const out = withXmp(src, xmpPacket({ author: 'Ana', photoId: 'X-1' }));
  assert.deepEqual(jpegSize(out), { width: 1024, height: 768 });
  assert.deepEqual([...out.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe0]);   // JFIF still first
  assert.deepEqual([...out.subarray(20, 22)], [0xff, 0xe1]);
  assert.ok(text(out).includes('http://ns.adobe.com/xap/1.0/\0<?xpacket'));
  assert.deepEqual([...out.subarray(out.length - (src.length - 20))], [...src.subarray(20)]);
  assert.equal(isCleanJpeg(out), false);   // it does carry metadata now, on purpose
});

// --- publishMain with fake D1, R2 and Panoramax ---

function world(opts: { evse?: string | null; taken?: string[]; hd?: Uint8Array | number; staged?: boolean } = {}) {
  const selections = new Map<string, string>(opts.taken?.map((t) => [t, 'older']) ?? []);
  const published: string[] = [];
  const r2 = new Map<string, { bytes: Uint8Array; meta: unknown }>();
  const staged = opts.staged === false ? new Map() : new Map([['p1/main.jpg', jpeg(1024, 768)], ['p1/thumb.jpg', jpeg(400, 300)]]);
  const stmt = (sql: string) => {
    let a: unknown[] = [];
    const s = {
      bind(...x: unknown[]) { a = x; return s; },
      async first() {
        if (sql.startsWith('SELECT lost_at FROM selections')) {
          const photo = selections.get(a[0] as string);
          return photo === a[1] ? { lost_at: null } : null;
        }
        if (sql.startsWith('SELECT photo_id FROM selections')) {
          const photo = selections.get(a[0] as string);
          return photo ? { photo_id: photo } : null;
        }
        // ownsClaim: the target still names this photo.
        if (sql.includes('lost_at IS NULL AND published_at IS NULL')) {
          return selections.get(a[0] as string) === a[1] ? { x: 1 } : null;
        }
        if (sql.includes('FROM selections')) return null;   // no lost rows here (test/mains.test.ts has them)
        return { id: 'p1', station_id: 'EZC-AMD-00051', evse_compact: opts.evse === undefined ? 'PTEZCEAMD000511' : opts.evse, credit: 'Ana', panoramax_id: 'pic-1' };
      },
      async all() { return { results: [] }; },
      async run() {
        if (sql.startsWith('INSERT OR IGNORE INTO selections')) {
          if (selections.has(a[0] as string)) return { meta: { changes: 0 } };
          selections.set(a[0] as string, a[2] as string);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith('UPDATE selections')) published.push(a[1] as string);
        if (sql.startsWith('DELETE FROM selections')) selections.delete(a[0] as string);
        return { meta: { changes: 1 } };
      },
    };
    return s;
  };
  const env = {
    DB: { prepare: stmt },
    PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    STAGING: { async get(k: string) { const b = staged.get(k); return b ? { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) } : null; } },
    PICTURES: { async head() { return null; },
      async put(k: string, bytes: Uint8Array, meta: unknown) { r2.set(k, { bytes, meta }); },
      async delete(keys: string[]) { for (const k of keys) r2.delete(k); },
    },
  } as unknown as PublishEnv;
  const fetches: string[] = [];
  const fetcher = async (url: string) => {
    fetches.push(url);
    const hd = opts.hd ?? jpeg(2048, 1536, EXIF);
    return typeof hd === 'number' ? new Response('no', { status: hd }) : new Response(hd);
  };
  return { env, selections, published, r2, fetcher, fetches };
}

test('publishMain: socket photo becomes main of the socket and of a station without one', async () => {
  const w = world();
  assert.deepEqual(await publishMain(w.env, 'p1', 'mod', w.fetcher), ['PTEZCEAMD000511', 'EZC-AMD-00051']);
  assert.deepEqual([...w.r2.keys()].sort(), [
    'EZC-AMD-00051.full.jpg', 'EZC-AMD-00051.jpg', 'EZC-AMD-00051.thumb.jpg',
    'PTEZCEAMD000511.full.jpg', 'PTEZCEAMD000511.jpg', 'PTEZCEAMD000511.thumb.jpg',
  ]);
  assert.deepEqual(w.published, ['PTEZCEAMD000511', 'EZC-AMD-00051']);
  assert.deepEqual(w.fetches, ['https://pano.test/api/pictures/pic-1/hd.jpg']);
  const full = w.r2.get('EZC-AMD-00051.full.jpg')!;
  assert.deepEqual(jpegSize(full.bytes), { width: 2048, height: 1536 });
  assert.ok(!text(full.bytes).includes('Exif\0'));            // Panoramax's EXIF is gone
  assert.ok(text(full.bytes).includes('<rdf:li>Ana</rdf:li>'));
  assert.deepEqual(full.meta, { httpMetadata: { contentType: 'image/jpeg', cacheControl: 'public, max-age=86400' }, onlyIf: { etagDoesNotMatch: '*' } });
  assert.deepEqual(jpegSize(w.r2.get('EZC-AMD-00051.thumb.jpg')!.bytes), { width: 400, height: 300 });
});

test('publishMain: targets that already have a main photo are left alone', async () => {
  const w = world({ taken: ['EZC-AMD-00051'] });
  assert.deepEqual(await publishMain(w.env, 'p1', 'mod', w.fetcher), ['PTEZCEAMD000511']);
  assert.equal(w.selections.get('EZC-AMD-00051'), 'older');
  const none = world({ evse: null, taken: ['EZC-AMD-00051'] });
  assert.deepEqual(await publishMain(none.env, 'p1', 'mod', none.fetcher), []);
  assert.equal(none.r2.size, 0);
  assert.equal(none.fetches.length, 0);
});

test('publishMain: a failure leaves no copies and frees the targets', async () => {
  for (const w of [world({ hd: 500 }), world({ staged: false })]) {
    await assert.rejects(publishMain(w.env, 'p1', 'mod', w.fetcher));
    assert.equal(w.r2.size, 0);
    assert.equal(w.selections.size, 0);
  }
});

// --- publishMain over the real SQL (test/d1.ts), for the station main ---

const NOW = new Date('2026-11-25T12:00:00Z');

// A station whose main photo may already be a socket photo, with a new photo
// of the station itself waiting to be published.
function realWorld(opts: { stationMain?: string; missingHd?: boolean; failPutAfter?: number; onHd?: () => void; onPut?: (n: number) => void } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at)
      VALUES ('mod', 1, 'Mo', 'moderator', 'x', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, updated_at)
      VALUES ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'x');
    INSERT INTO photos (id, station_id, evse_compact, credit, uploader_id, status, created_at, panoramax_id) VALUES
      ('p-station', 'EZC-AMD-00051', NULL, 'Ana', 'mod', 'published', 'x', 'pic-station'),
      ('p-other', 'EZC-AMD-00051', NULL, 'Ana', 'mod', 'published', 'x', 'pic-other'),
      ('p-socket', 'EZC-AMD-00051', 'PTEZCEAMD000511', 'Ana', 'mod', 'published', 'x', 'pic-socket');
  `);
  const selections = (target: string, photo: string, publishedAt: string | null = 'then') =>
    db.sql.prepare(`INSERT INTO selections (target, station_id, photo_id, chosen_by, chosen_at, published_at)
      VALUES (?, 'EZC-AMD-00051', ?, 'mod', 'then', ?)`).run(target, photo, publishedAt);
  // The socket's own main photo, always there next to the station's.
  selections('PTEZCEAMD000511', 'p-socket');
  if (opts.stationMain) selections('EZC-AMD-00051', opts.stationMain);

  const staging = new Map<string, Uint8Array>([['p-station/main.jpg', jpeg(1024, 768)], ['p-station/thumb.jpg', jpeg(400, 300)]]);
  const pictures = new Map<string, Uint8Array>();
  const calls: { url: string; body?: string }[] = [];
  let puts = 0;
  const fetcher = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body as string | undefined });
    if (url.startsWith('https://pano.test/')) {
      opts.onHd?.();
      return new Response(opts.missingHd ? 'no' : jpeg(2048, 1536), { status: opts.missingHd ? 500 : 200 });
    }
    return new Response('{}');
  };
  const env = {
    DB: db,
    PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test',
    CF_ZONE_ID: 'zone', CF_CACHE_PURGE_TOKEN: 'purge',
    STAGING: { async get(k: string) { const b = staging.get(k); return b ? { arrayBuffer: async () => b.buffer } : null; } },
    PICTURES: bucket(pictures, {
      before: () => { if (opts.failPutAfter !== undefined && ++puts > opts.failPutAfter) throw new Error('R2 failed'); },
      after: () => opts.onPut?.(puts),
    }),
  } as unknown as PublishEnv;
  const main = (target: string) =>
    db.sql.prepare('SELECT photo_id, published_at, lost_at, credit_pending FROM selections WHERE target = ?').get(target) as
      { photo_id: string; published_at: string | null; lost_at: string | null; credit_pending: number } | undefined;
  return { env, pictures, calls, fetcher, main };
}

test('publishMain: a station photo replaces a station main that only a socket photo stood in for (issue #191)', async () => {
  const w = realWorld({ stationMain: 'p-socket' });
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), ['EZC-AMD-00051']);
  // The station now shows the photo of the station, published.
  assert.equal(w.main('EZC-AMD-00051')?.photo_id, 'p-station');
  assert.ok(w.main('EZC-AMD-00051')?.published_at);
  // The socket photo keeps its own link.
  assert.equal(w.main('PTEZCEAMD000511')?.photo_id, 'p-socket');
  assert.equal(w.main('PTEZCEAMD000511')?.published_at, 'then');
  // The station's three static URLs changed under the edge cache: purged.
  const purge = w.calls.find((c) => c.url.includes('/purge_cache'));
  assert.ok(purge);
  assert.deepEqual(JSON.parse(purge.body!), { files: [
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg',
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.thumb.jpg',
    'https://pictures.ocarroeletrico.com/EZC-AMD-00051.full.jpg',
  ] });
});

test('publishMain: a station main that is already a station photo is left alone', async () => {
  const w = realWorld({ stationMain: 'p-other' });
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), []);
  assert.equal(w.main('EZC-AMD-00051')?.photo_id, 'p-other');
  assert.equal(w.pictures.size, 0);
  // No copy, no static-link purge (the places' JSON cache is another thing).
  assert.deepEqual(w.calls.filter((c) => new URL(c.url).hostname === 'pictures.ocarroeletrico.com'), []);
  assert.deepEqual(w.calls.filter((c) => c.url.startsWith('https://pano.test/')), []);
});

test('publishMain: a failed copy puts the socket stand-in back as it was', async () => {
  const w = realWorld({ stationMain: 'p-socket', missingHd: true });
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW));
  const row = w.main('EZC-AMD-00051');
  assert.equal(row?.photo_id, 'p-socket');
  assert.equal(row?.published_at, 'then');
  // Its credit may have changed while the copies waited: sync them again.
  assert.equal(row?.credit_pending, 1);
  assert.equal(w.pictures.size, 0);
});

test('publishMain: a write failing after one public object is overwritten never restores a published main without its image', async () => {
  const w = realWorld({ stationMain: 'p-socket', failPutAfter: 1 });
  // The station .jpg was live before this publish.
  w.pictures.set('EZC-AMD-00051.jpg', jpeg(1024, 768));
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW));
  // Its .jpg was written over and then deleted with the failed copies.
  assert.equal(w.pictures.has('EZC-AMD-00051.jpg'), false);
  // So the row cannot say it is published: it waits in «Sem foto principal».
  const row = w.main('EZC-AMD-00051');
  assert.equal(row?.photo_id, 'p-socket');
  assert.equal(row?.published_at, null);
  // Not marked lost: hideCopies and reconcile must still find it if the
  // socket photo is removed.
  assert.equal(row?.lost_at, null);
  // The replacement may have reached the cache before the failure: purged.
  const purge = w.calls.find((c) => c.url.includes('/purge_cache') && c.body?.includes('EZC-AMD-00051.jpg'));
  assert.ok(purge);
});

test('publishMain: a photo removed while the copies wait is not restored as published', async () => {
  const w = realWorld({ stationMain: 'p-socket', missingHd: true });
  // A takedown hid the socket photo after the station main was claimed.
  w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-socket'`).bind().run();
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW));
  const row = w.main('EZC-AMD-00051');
  // The row still names the removed photo, so its cleanup stays reachable,
  // but it does not claim to be published.
  assert.equal(row?.photo_id, 'p-socket');
  assert.equal(row?.published_at, null);
  assert.equal(row?.lost_at, null);
});

test('publishMain: removing the incoming photo under the claim keeps the prior main unpromoted', async () => {
  const w = realWorld({
    stationMain: 'p-socket',
    missingHd: true,
    // A takedown of the incoming photo: it sees the station selection naming
    // it and deletes the station objects, which still hold the socket's JPEGs.
    onHd: () => { w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run(); },
  });
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW));
  const row = w.main('EZC-AMD-00051');
  assert.equal(row?.photo_id, 'p-socket');
  // Its images may be gone: no published claim, no credit rewrite, and the
  // row stays reachable for reconcile.
  assert.equal(row?.published_at, null);
  assert.equal(row?.lost_at, null);
  assert.equal(row?.credit_pending, 0);
});

test('publishMain: a photo hidden before the claim gets no public copies', async () => {
  const w = realWorld({
    // A hide that ran after publishMain read the photo but before it claimed
    // the station: it found no selection to clear. Same state at the commit.
    onHd: () => { w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run(); },
  });
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), []);
  assert.equal([...w.pictures.keys()].filter((k) => k.startsWith('EZC-AMD-00051')).length, 0);
  // The claim goes: no row says the hidden photo is (about to be) main.
  assert.equal(w.main('EZC-AMD-00051'), undefined);
  assert.ok(w.calls.some((c) => c.url.includes('/purge_cache') && c.body?.includes('EZC-AMD-00051.jpg')));
});

test('chooseMain: a photo hidden before the claim gets no public copies', async () => {
  const w = realWorld({
    onHd: () => { w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run(); },
  });
  const r = await chooseMain(w.env, 'EZC-AMD-00051', 'p-station', 'mod', w.fetcher, NOW, { reserve: true });
  assert.equal(r.stale, true);
  assert.deepEqual(r.targets, []);
  assert.equal(w.pictures.size, 0);
  assert.equal(w.main('EZC-AMD-00051'), undefined);
  // The copies may have reached the edge before the commit failed: purged.
  assert.ok(w.calls.some((c) => c.url.includes('/purge_cache') && c.body?.includes('EZC-AMD-00051.jpg')));
});

for (const [name, run] of [
  ['publishMain', (w: ReturnType<typeof realWorld>) => publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW)],
  ['chooseMain', (w: ReturnType<typeof realWorld>) => chooseMain(w.env, 'EZC-AMD-00051', 'p-station', 'mod', w.fetcher, NOW, { reserve: true })],
] as const) {
  test(`${name}: copies of a photo hidden before the claim that cannot be deleted leave the target closed until the credit cron deletes them`, async () => {
    const w = realWorld({
      onHd: () => { w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run(); },
    });
    (w.env.PICTURES as unknown as { delete(): Promise<void> }).delete = async () => { throw new Error('R2 down'); };
    await run(w);
    assert.ok(w.pictures.has('EZC-AMD-00051.jpg'));
    // Under the cleanup lease: nobody writes there until they are gone.
    const row = w.main('EZC-AMD-00051');
    assert.equal(row?.photo_id, 'p-station');
    assert.equal(row?.credit_pending, 1);
    assert.equal(row?.published_at, null);
    assert.equal((await chooseMain(w.env, 'EZC-AMD-00051', 'p-other', 'mod', w.fetcher, NOW)).stale, true);
    (w.env.PICTURES as unknown as { delete: unknown }).delete = bucket(w.pictures).delete;
    await syncCredits(w.env, w.fetcher);
    assert.equal(w.pictures.size, 0);
    assert.equal(w.main('EZC-AMD-00051')?.credit_pending, 0);
  });
}

for (const [name, run] of [
  ['publishMain', (w: ReturnType<typeof realWorld>) => publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW)],
  ['chooseMain', (w: ReturnType<typeof realWorld>) => chooseMain(w.env, 'EZC-AMD-00051', 'p-station', 'mod', w.fetcher, NOW, { reserve: true })],
] as const) {
  test(`${name}: a purge neither done nor queued keeps the row of a photo hidden before the claim`, async () => {
    const w = realWorld({
      onHd: () => {
        w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run();
        // The queue cannot take it either.
        w.env.DB.prepare(`DROP TABLE purge_queue`).bind().run();
      },
    });
    const inner = w.fetcher;
    w.fetcher = async (url: string, init?: RequestInit) =>
      url.includes('/purge_cache') ? new Response('{"success":false}', { status: 500 }) : inner(url, init);
    await run(w);
    assert.equal([...w.pictures.keys()].filter((k) => k.startsWith('EZC-AMD-00051')).length, 0);
    // The only record of the purge still owed: the credit cron purges from it.
    const row = w.main('EZC-AMD-00051');
    assert.equal(row?.photo_id, 'p-station');
    assert.equal(row?.credit_pending, 1);
  });
}

test('publishMain: when not even the first file went in, the stand-in stays published', async () => {
  const w = realWorld({ stationMain: 'p-socket', failPutAfter: 0 });
  w.pictures.set('EZC-AMD-00051.jpg', jpeg(1024, 768));
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), /R2 failed/);
  assert.equal(w.main('EZC-AMD-00051')?.photo_id, 'p-socket');
  assert.equal(w.main('EZC-AMD-00051')?.published_at, 'then');
  assert.ok(w.pictures.has('EZC-AMD-00051.jpg'));
});

for (const fails of [false, true]) {
  for (const stationMain of [undefined, 'p-socket']) {
    for (const [name, run] of [
      ['publishMain', (w: ReturnType<typeof realWorld>) => publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW)],
      ['chooseMain', (w: ReturnType<typeof realWorld>) => chooseMain(w.env, 'EZC-AMD-00051', 'p-station', 'mod', w.fetcher, NOW)],
    ] as const) {
      test(`${name}: a takedown during the copies leaves the target lost (${fails ? 'a write fails' : 'the commit is refused'}, ${stationMain ?? 'no main'} before)`, async () => {
        const w = realWorld({ stationMain, ...(fails ? { failPutAfter: 1 } : {}), onPut: () => {
          w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-station'`).bind().run();
          w.env.DB.prepare(`UPDATE selections SET lost_at = 'x' WHERE target = 'EZC-AMD-00051'`).bind().run();
        } });
        if (fails) await assert.rejects(run(w)); else await run(w);
        const row = w.main('EZC-AMD-00051');
        assert.equal(row?.photo_id, 'p-station');
        assert.equal(row?.lost_at, 'x');
        assert.equal(row?.published_at, null);
        assert.equal(row?.credit_pending, 0);
        assert.equal(w.pictures.size, 0);
      });
    }
  }
}

test('publishMain: a copy that fails while a newer one of the same photo waits: the late delete never takes the newer files', async () => {
  // Hidden (a blurring, or a removal kept later) after the first file went in.
  let tries = 0;
  let first = true;
  const w = realWorld({ onPut: () => {
    if (!first) return;
    first = false;
    w.env.DB.prepare(`UPDATE selections SET lost_at = 'x' WHERE target = 'EZC-AMD-00051'`).bind().run();
    w.pictures.set('EZC-AMD-00051.thumb.jpg', jpeg(1, 1));   // the next write is refused
  } });
  const pictures = w.env.PICTURES as unknown as { delete(k: string[]): Promise<void> };
  const really = pictures.delete;
  pictures.delete = async (keys) => {
    // Public again before the delete lands: its links must wait for it.
    if (!tries++) assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, new Date(NOW.getTime() + 60_000)), []);
    return really(keys);
  };
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), /changed meanwhile/);
  assert.equal(tries, 1);
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, new Date(NOW.getTime() + 120_000)), ['EZC-AMD-00051']);
  assert.equal([...w.pictures.keys()].filter((k) => k.startsWith('EZC-AMD-00051')).length, 3);
});

test('publishMain: an abandoned claim of a photo since hidden is left to reconcile', async () => {
  // A claim kept for a purge owed (or copies not deleted) of p-other, hidden.
  const w = realWorld({ stationMain: 'p-other' });
  w.env.DB.prepare(`UPDATE selections SET published_at = NULL, chosen_at = '2000-01-01T00:00:00.000Z' WHERE target = 'EZC-AMD-00051'`).bind().run();
  w.env.DB.prepare(`UPDATE photos SET status = 'hidden' WHERE id = 'p-other'`).bind().run();
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), []);
  // Still names the hidden photo, lost_at NULL: reconcile finds it there.
  assert.equal(w.main('EZC-AMD-00051')?.photo_id, 'p-other');
  assert.equal(w.main('EZC-AMD-00051')?.lost_at, null);
  // Once reconcile has marked it lost, the station is free again.
  w.env.DB.prepare(`UPDATE selections SET lost_at = 'x' WHERE target = 'EZC-AMD-00051'`).bind().run();
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), ['EZC-AMD-00051']);
});

test('a claim in flight is not written over by another publisher', async () => {
  const w = realWorld();
  // An approval took the station main and is still copying.
  w.env.DB.prepare(`INSERT INTO selections (target, station_id, photo_id, chosen_by, chosen_at)
    VALUES ('EZC-AMD-00051', 'EZC-AMD-00051', 'p-socket', 'mod', ?)`).bind(NOW.toISOString()).run();
  assert.deepEqual(await chooseMain(w.env, 'EZC-AMD-00051', 'p-other', 'mod', w.fetcher, NOW),
    { targets: [], cachePending: false, stale: true });
  // Nor does a station photo take it over mid-claim.
  assert.deepEqual(await publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW), []);
  assert.equal(w.main('EZC-AMD-00051')?.photo_id, 'p-socket');
  assert.equal(w.pictures.size, 0);
});

test('publishMain: cleanup leaves a newer generation of the same photo alone', async () => {
  const w = realWorld({
    stationMain: 'p-socket',
    failPutAfter: 1,
    // A moderator's «keep» republishes the socket photo after our first write.
    onPut: (n) => {
      if (n === 1) w.env.DB.prepare(`UPDATE selections SET chosen_at = 'later', published_at = 'later' WHERE target = 'EZC-AMD-00051'`).bind().run();
    },
  });
  await assert.rejects(publishMain(w.env, 'p-station', 'mod', w.fetcher, NOW));
  const row = w.main('EZC-AMD-00051');
  assert.equal(row?.photo_id, 'p-station');
  assert.equal(row?.published_at, 'later');
  // Our .jpg was written, but the row is a newer generation: not deleted.
  assert.equal(w.pictures.has('EZC-AMD-00051.jpg'), true);
});
