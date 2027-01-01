// Blurring a published photo (src/blur.ts), on the real SQL, a fake Panoramax
// and fake buckets that keep the bytes: whatever fails, the original must
// never be public again.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tokenHash } from '../src/auth.ts';
import { blurHtml, blurPhoto, continueBlur, finishBlur, finishBlurs, sweepBlurred, type BlurState } from '../src/blur.ts';
import { BLURRING, DEADLINE_MS, LEASE_MS, ORPHAN, dropOrphans, dropPicture } from '../src/galleries.ts';
import { relocatePhotos } from '../src/relocate.ts';
import { movePhoto } from '../src/move.ts';
import { stagingImage } from '../src/moderation.ts';
import { chooseMain, publishMain } from '../src/publish.ts';
import { decideTakedown, removePhoto, submitTakedown, type TakedownEnv } from '../src/takedown.ts';
import worker from '../src/index.ts';
import { SITES_CRON } from '../src/sites.ts';
import { bucket, etagOf as etag, refused, type OnlyIf } from './bucket.ts';
import { d1 } from './d1.ts';
import { callList, fakePanoramax } from './pano.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
const NOW = new Date('2026-12-01T12:00:00Z');
const P = '11111111-2222-3333-4444-555555555555';
const PIC = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const STATION = 'EZC-AMD-00051';
const SOCKET = 'PTEZCEAMD000511';
const MOD = { id: 'mod', name: 'Mo', role: 'moderator' } as const;
const TOKEN = '99999999-2222-3333-4444-555555555555';

// A JPEG whose last bytes say whose it is.
const ORIGINAL = 0x51;
const BLURRED = 0x62;
function jpeg(width: number, height: number, mark: number): Uint8Array<ArrayBuffer> {
  const seg = (m: number, p: number[]) => [0xff, m, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p];
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, [74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, mark, 0xff, 0xd9,
  ]);
}
const markOf = (b: Uint8Array | undefined) => b?.[b.length - 3];
const jpegPicture = (id: string) => ({
  id, set: 'set-g1', name: `${id}.jpg`, lat: 38.5, lon: -9.25, takenAt: '', semantics: [], visibility: 'owner-only', bytes: Array.from(jpeg(2048, 1536, ORIGINAL)).join(','),
});
// A published photo of a socket, the main one of the socket and of its station,
// in the station's gallery. `large`: with a file up to 4096 px, by now only on
// Panoramax.
async function world(opts: { large?: boolean; role?: string; main?: boolean } = {}) {
  const db = d1();
  db.sql.exec(`
    INSERT INTO locations (id, level, name, lat, lon, status, updated_at) VALUES ('HUB-w1', 'hub', 'Centro', 38.5, -9.25, 'active', 'x');
    INSERT INTO stations (id, code, opc, operator, name, lat, lon, status, location_id, updated_at) VALUES
      ('${STATION}', 'AMD-00051', 'EZC3', 'EZ', 'Posto', 38.5, -9.25, 'active', 'HUB-w1', 'x'),
      ('EZC-AMD-00052', 'AMD-00052', 'EZC3', 'EZ', 'Posto 2', 38.5, -9.25, 'active', 'HUB-w1', 'x');
    INSERT INTO evses (station_id, point_id, evse_id, evse_compact, dc, updated_at) VALUES ('${STATION}', '1', 'PT*EZC*E*AMD*00051*1', '${SOCKET}', 0, 'x');
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES ('mod', 1, 'Mo', '${opts.role ?? 'moderator'}', 'x', 'x');
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('${await tokenHash('t')}', 'mod', 'x', '2999-01-01');
    INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES ('station', '${STATION}', 'set-g1', 38.5, -9.25, 'x');
    INSERT INTO photos (id, station_id, evse_compact, credit, status, created_at, approved_at, panoramax_set, panoramax_id, full_sha256, large_sha256) VALUES
      ('${P}', '${STATION}', '${SOCKET}', 'Ana', 'published', '2026-11-01T10:00:00Z', '2026-11-01T11:00:00Z', 'set-g1', '${PIC}', 'original', ${opts.large ? `'large'` : 'NULL'});`);
  const pictures = new Map<string, Uint8Array>();
  if (opts.main !== false) {
    for (const t of [SOCKET, STATION]) {
      db.sql.exec(`INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('${t}', '${STATION}', '${P}', 'x', 'x')`);
      for (const s of ['', '.thumb', '.full']) pictures.set(`${t}${s}.jpg`, jpeg(1024, 768, ORIGINAL));
    }
  }
  const pano = fakePanoramax();
  pano.sets.set('set-g1', { title: 'g1', visibility: 'anyone', files: [PIC], completed: 1, deleted: false });
  pano.pictures.set(PIC, { id: PIC, set: 'set-g1', name: `2-${P}.jpg`, lat: 38.5, lon: -9.25, takenAt: '', semantics: [], visibility: null, bytes: Array.from(jpeg(opts.large ? 4096 : 2048, opts.large ? 3072 : 1536, ORIGINAL)).join(',') });
  pano.hd = (id) => { const p = pano.pictures.get(id); return p ? Uint8Array.from(p.bytes.split(',').map(Number)) : null; };
  const staging = new Map<string, Uint8Array>([
    [`${P}/full.jpg`, jpeg(2048, 1536, ORIGINAL)], [`${P}/main.jpg`, jpeg(1024, 768, ORIGINAL)], [`${P}/thumb.jpg`, jpeg(400, 300, ORIGINAL)],
  ]);
  const meta = new Map<string, Record<string, string>>();
  const uploaded = new Map<string, Date>();
  const state = { jobs: 0, purge: true, staging: true, now: NOW };
  const fetcher = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === '/api/jobs/stats') {
      pano.calls.push({ method: 'GET', path: u.pathname });
      return Response.json({ jobs_groups: [{ task: 'delete', nb_jobs: state.jobs }] });
    }
    // As the server: the reports go with their picture.
    if (u.pathname === '/api/users/me/reports') pano.reports = pano.reports.filter((r) => pano.pictures.has(r.picture_id));
    return pano.fetch(url, init);
  };
  pano.other = (url) => (new URL(url).pathname.endsWith('/purge_cache') ? new Response('{}', { status: state.purge ? 200 : 500 }) : null);
  const env = {
    DB: db, PANORAMAX_TOKEN: 'token', PANORAMAX_URL: 'https://pano.test', CF_ZONE_ID: 'zone', CF_CACHE_PURGE_TOKEN: 'purge',
    PICTURES: bucket(pictures),
    STAGING: {
      async get(k: string) { const b = staging.get(k); return b ? { body: b.slice(), httpEtag: etag(b), arrayBuffer: async () => b.slice().buffer } : null; },
      async head(k: string) { const b = staging.get(k); return b ? { etag: etag(b), customMetadata: meta.get(k) } : null; },
      async put(k: string, v: Uint8Array, o?: { onlyIf?: OnlyIf }) {
        if (!state.staging) throw new Error('R2 down');
        if (refused(staging.get(k), o?.onlyIf)) return null;
        staging.set(k, v);
        uploaded.set(k, state.now);
        return {};
      },
      async delete(keys: string | string[]) { for (const k of [keys].flat()) staging.delete(k); },
      async list({ prefix }: { prefix: string }) {
        return { objects: [...staging.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, uploaded: uploaded.get(key) ?? NOW })), truncated: false };
      },
    },
  } as unknown as TakedownEnv;
  if (opts.large) {
    staging.set(`incoming/${TOKEN}.jpg`, jpeg(4096, 3072, BLURRED));
    meta.set(`incoming/${TOKEN}.jpg`, { user: 'mod', width: '4096', height: '3072', sha256: 'large-blurred' });
  }
  const one = <T>(sql: string) => db.sql.prepare(sql).get() as T | undefined;
  return {
    db, env, pano, pictures, staging, state, fetcher,
    row: () => ({ ...one<Record<string, unknown>>(`SELECT status, panoramax_set, panoramax_id, large_sha256, full_sha256 FROM photos WHERE id = '${P}'`)! }),
    job: () => { const v = one<{ value: string }>(`SELECT value FROM import_state WHERE key = '${BLURRING}${P}'`); return v ? JSON.parse(v.value) as { step: string } : null; },
    // What anyone can see: the static links and Panoramax's public pictures.
    public: () => [...pictures.values(), ...[...pano.pictures.values()].filter((p) => p.visibility !== 'owner-only').map((p) => Uint8Array.from(p.bytes.split(',').map(Number)))].map(markOf),
  };
}
type World = Awaited<ReturnType<typeof world>>;

function request(opts: { version?: number; large?: boolean; reports?: string[]; origin?: string; cookie?: string; shape?: [number, number][]; path?: string } = {}) {
  const [full, main, thumb] = opts.shape ?? [[2048, 1536], [1024, 768], [400, 300]];
  const form = new FormData();
  for (const [name, [w, h]] of Object.entries({ full, main, thumb })) form.append(name, new Blob([jpeg(w, h, BLURRED)], { type: 'image/jpeg' }), `${name}.jpg`);
  if (opts.large) form.append('large', TOKEN);
  form.append('reports', JSON.stringify(opts.reports ?? []));
  form.append('version', String(opts.version ?? 0));
  return new Request(`${SITE}/admin/desfocar/${P}${opts.path ?? ''}`, {
    method: 'POST', headers: { origin: opts.origin ?? SITE, cookie: opts.cookie ?? '__Host-oop_session=t' }, body: form,
  });
}
const post = async (w: World, opts: Parameters<typeof request>[0] = {}) => {
  const r = await blurPhoto(request(opts), w.env, P, w.fetcher, NOW);
  return { status: r.status, ...await r.json() as { state?: BlurState; error?: string } };
};
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const go = (w: World, min = 1, steps = 1) => finishBlur(w.env, P, w.fetcher, later(min), steps);
const noOriginal = (w: World) => assert.ok(!w.public().includes(ORIGINAL), 'the original is still public');
const report = (w: World, id: string, issue = 'blur_missing') => w.pano.reports.push({ id, picture_id: PIC, status: 'open_autofix', issue, ts_opened: '2026-12-01T11:00:00Z' } as never);
const logs = (w: World) => w.db.sql.prepare('SELECT kind, decision, place, detail, decided_by FROM moderation_log').all().map((r) => ({ ...r }));

test('blur: hidden at once, then back everywhere with the same Panoramax id, and nothing of the original left', async () => {
  const w = await world();
  assert.deepEqual(await post(w), { status: 200, state: 'working' });
  assert.equal(w.row().status, 'hidden');
  assert.deepEqual(w.public(), []);
  assert.equal(w.job()!.step, 'send');
  // Panoramax deletes the files in a job of its own: the same id must wait.
  w.state.jobs = 1;
  assert.equal(await go(w), 'working');
  assert.equal(w.pano.pictures.size, 0);
  w.state.jobs = 0;
  assert.equal(await go(w), 'working');
  assert.equal(await go(w), 'done');
  assert.deepEqual(w.row(), { status: 'published', panoramax_set: 'set-g1', panoramax_id: PIC, large_sha256: null, full_sha256: 'original' });
  // Both static links the photo had, in the three sizes, and Panoramax.
  assert.equal(w.pictures.size, 6);
  assert.deepEqual(new Set(w.public()), new Set([BLURRED]));
  assert.deepEqual([...w.staging.keys()].sort(), ['full', 'main', 'thumb'].map((s) => `${P}/${s}.jpg`));
  assert.ok([...w.staging.values()].every((b) => markOf(b) === BLURRED));
  assert.equal(w.job(), null);
  assert.deepEqual(logs(w), [{ kind: 'photo', decision: 'blurred', place: STATION, detail: null, decided_by: 'mod' }]);
  // The last purge covers the links and Panoramax's images.
  const purges = w.pano.calls.filter((c) => c.path.endsWith('/purge_cache')).map((c) => (JSON.parse(c.body!) as { files: string[] }).files);
  for (const url of [`https://pictures.ocarroeletrico.com/${STATION}.full.jpg`, `https://panoramax.ocarroeletrico.com/api/pictures/${PIC}/hd.jpg`]) {
    assert.ok(purges.at(-1)!.includes(url) || purges.at(-2)!.includes(url), url);
  }
  // Asked again, by a page still open: nothing more to do.
  assert.equal(await go(w), 'done');
});

test('blur: the larger file is the new one, never the hd.jpg Panoramax had', async () => {
  const w = await world({ large: true });
  assert.equal((await post(w, { large: true })).state, 'working');
  assert.equal(await go(w, 1, 3), 'done');
  assert.equal(w.row().large_sha256, 'large-blurred');
  const pic = w.pano.pictures.get(PIC)!;
  assert.equal(pic.bytes, Array.from(jpeg(4096, 3072, BLURRED)).join(','));
  assert.ok(!callList(w.pano).some((c) => c.endsWith('/hd.jpg')));
  assert.ok(!w.staging.has(`incoming/${TOKEN}.jpg`));
  // A browser that could not make it: the 2048 px one takes its place.
  const x = await world({ large: true });
  await post(x);
  assert.equal(await go(x, 1, 3), 'done');
  assert.equal(x.row().large_sha256, null);
  assert.equal(x.pano.pictures.get(PIC)!.bytes, Array.from(jpeg(2048, 1536, BLURRED)).join(','));
  noOriginal(x);
});

test('blur: whatever fails, the photo stays hidden and the next run goes on', async () => {
  // Each: what fails, and how it comes back.
  const cases: [string, (w: World) => void, (w: World) => void][] = [
    ['the purge', (w) => { w.state.purge = false; }, (w) => { w.state.purge = true; }],
    ['hiding on Panoramax', (w) => { w.pano.fail = (m, p) => (m === 'PATCH' && p === `/api/pictures/${PIC}` ? 503 : null); }, (w) => { w.pano.fail = () => null; }],
    ['reading the reports', (w) => { w.pano.fail = (_m, p) => (p === '/api/users/me/reports' ? 503 : null); }, (w) => { w.pano.fail = () => null; }],
    ['deleting on Panoramax', (w) => { w.pano.fail = (m) => (m === 'DELETE' ? 503 : null); }, (w) => { w.pano.fail = () => null; }],
  ];
  for (const [what, breaks, heals] of cases) {
    const w = await world();
    // The POST reads the reports before anything is stored.
    const open = w.env.PANORAMAX_TOKEN;
    let armed = false;
    const run = w.fetcher;
    w.fetcher = async (url: string, init?: RequestInit) => {
      const r = await run(url, init);
      if (!armed && new URL(url).pathname === '/api/users/me/reports') { armed = true; breaks(w); }
      return r;
    };
    assert.ok(open);
    assert.equal((await post(w)).state, 'working', what);
    assert.equal(w.row().status, 'hidden', what);
    assert.equal(w.job()!.step, 'hide', what);
    assert.equal(await go(w), 'working', what);
    assert.ok(w.pano.pictures.has(PIC) && markOf(w.staging.get(`${P}/full.jpg`)) === ORIGINAL, `${what}: went on`);
    heals(w);
    assert.equal(await go(w, 2, 3), 'done', what);
    assert.deepEqual(new Set(w.public()), new Set([BLURRED]), what);
  }
});

test('blur: a send that fails halfway is sent again, and a failed copy to the links is retried', async () => {
  const w = await world();
  await post(w);
  // The file got in, its completion did not.
  w.pano.fail = (_m, p) => (p.endsWith('/complete') ? 503 : null);
  assert.equal(await go(w), 'working');
  assert.equal(w.row().status, 'hidden');
  w.pano.fail = () => null;
  assert.equal(await go(w), 'working');
  assert.equal(w.row().panoramax_id, PIC);
  assert.equal(w.job()!.step, 'publish');
  const put = (w.env.PICTURES as unknown as { put: unknown });
  const works = put.put;
  put.put = async () => { throw new Error('R2 down'); };
  assert.equal(await go(w), 'working');
  assert.equal(w.pictures.size, 0);
  put.put = works;
  assert.equal(await go(w), 'done');
  assert.equal(w.pictures.size, 6);
  noOriginal(w);
});

test('blur: Panoramax\'s delete jobs stuck for long: back with a new id, which no job can touch', async () => {
  const w = await world();
  await post(w);
  w.state.jobs = 3;
  assert.equal(await go(w, 29), 'working');
  assert.equal(await go(w, 31, 2), 'done');
  assert.notEqual(w.row().panoramax_id, PIC);
  assert.deepEqual(new Set(w.public()), new Set([BLURRED]));
});

test('blur: answers the removal requests the moderator read; one they did not read stops it', async () => {
  const w = await world();
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  report(w, 'r1');
  assert.deepEqual(await post(w), { status: 409, error: 'report' });
  assert.equal(w.job(), null);
  assert.equal((await post(w, { reports: ['r1'] })).state, 'working');
  assert.equal(await go(w, 1, 3), 'done');
  assert.deepEqual(logs(w), [{ kind: 'takedown', decision: 'blurred', place: STATION, detail: 'blur_missing', decided_by: 'mod' }]);

  // It came in after the POST looked, before the picture was deleted.
  const x = await world();
  const run = x.fetcher;
  let asked = 0;
  x.fetcher = async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname === '/api/users/me/reports' && ++asked === 2) report(x, 'r2');
    return run(url, init);
  };
  assert.equal((await post(x)).state, 'report');
  assert.equal(x.row().status, 'hidden');
  assert.equal(x.job(), null);
  // Nothing was replaced: the original is there for whoever decides.
  assert.ok(x.pano.pictures.has(PIC));
  assert.equal(markOf(x.staging.get(`${P}/full.jpg`)), ORIGINAL);
  assert.ok(![...x.staging.keys()].some((k) => k.startsWith('blurring/')));
  assert.deepEqual(x.public(), []);
});

test('blur: a removal meanwhile wins, also while the new file is being sent', async () => {
  const w = await world();
  await post(w);
  await removePhoto(w.env, { id: P, status: 'hidden' }, w.fetcher, NOW, { reason: null });
  assert.equal(await go(w), 'gone');
  assert.deepEqual([w.job(), w.pano.pictures.size, w.staging.size, w.pictures.size], [null, 0, 0, 0]);

  const x = await world();
  await post(x);
  const run = x.fetcher;
  x.fetcher = async (url: string, init?: RequestInit) => {
    const r = await run(url, init);
    if (url.endsWith('/complete')) x.db.sql.exec(`UPDATE photos SET status = 'removed'`);
    return r;
  };
  assert.equal(await go(x), 'working');
  assert.equal(x.pano.pictures.size, 0);
  assert.equal(await go(x), 'gone');
  assert.deepEqual([x.job(), x.staging.size, x.pictures.size, x.row().status], [null, 0, 0, 'removed']);
  assert.deepEqual(logs(x), []);
});

test('blur: two runs at once: the second leaves it to the first', async () => {
  const w = await world();
  await post(w);
  const run = w.fetcher;
  const inner: BlurState[] = [];
  w.fetcher = async (url: string, init?: RequestInit) => {
    if (url.endsWith('/files')) inner.push(await finishBlur(w.env, P, run, later(1)));
    return run(url, init);
  };
  assert.equal(await go(w), 'working');
  assert.deepEqual(inner, ['working']);
  assert.equal(callList(w.pano).filter((c) => c === 'POST /api/upload_sets/set-g1/files').length, 1);
  assert.deepEqual(await post(w), { status: 409, error: 'busy' });
});

test('blur: files made from an earlier version of the photo are refused; from the current one, accepted', async () => {
  const w = await world();
  await post(w);
  assert.equal(await go(w, 1, 3), 'done');
  // Another moderator had it open since before: their files show what was hidden.
  assert.deepEqual(await post(w), { status: 409, error: 'changed' });
  assert.equal(w.row().status, 'published');
  const page = await blurHtml('pt', new Request(`${SITE}/x`, { headers: { cookie: '__Host-oop_session=t' } }), w.env, P, {}, w.fetcher);
  const version = Number((await page.text()).match(/"version":(\d+)/)![1]);
  assert.ok(version > 0);
  assert.equal((await post(w, { version })).state, 'working');
  assert.equal(await go(w, 1, 3), 'done');

  // Blurred from end to end between this POST's check and its own row.
  const x = await world();
  const put = (x.env.STAGING as unknown as { put: (k: string, v: Uint8Array) => Promise<void> });
  const works = put.put;
  let raced = false;
  put.put = async (k, v) => {
    if (!raced && k.startsWith('blurring/')) {
      raced = true;
      await post(x);
      assert.equal(await go(x, 1, 3), 'done');
    }
    return works(k, v);
  };
  assert.deepEqual(await post(x), { status: 409, error: 'changed' });
  assert.equal(x.job(), null);
  assert.equal(logs(x).length, 1);
});

test('blur: a run that outlives its lease does not delete what the next one published', async () => {
  const w = await world();
  await post(w);
  const run = w.fetcher;
  let raced = false;
  w.fetcher = async (url: string, init?: RequestInit) => {
    const r = await run(url, init);
    // Its picture is in; before it commits, the lease is over and another run
    // takes the job to the end.
    if (!raced && url.endsWith('/complete')) {
      raced = true;
      assert.equal(await finishBlur(w.env, P, run, later(3), 3), 'done');
    }
    return r;
  };
  await go(w);
  assert.ok(raced);
  assert.equal(w.row().status, 'published');
  assert.ok(w.pano.pictures.has(w.row().panoramax_id as string), 'the row names a picture Panoramax has');
  // The same, and by then a new request had hidden the photo: deleting the
  // picture would delete the request.
  const x = await world();
  await post(x);
  const send = x.fetcher;
  let again = false;
  x.fetcher = async (url: string, init?: RequestInit) => {
    const r = await send(url, init);
    if (!again && url.endsWith('/complete')) {
      again = true;
      assert.equal(await finishBlur(x.env, P, send, later(3), 3), 'done');
      x.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
    }
    return r;
  };
  await go(x);
  assert.ok(again && x.pano.pictures.has(PIC));
  assert.equal(w.pictures.size, 6);
  assert.equal(logs(w).length, 1);
  noOriginal(w);
});

test('blur: nor when Panoramax gave the new file a new id, the same for both runs', async () => {
  // Another picture's delete job stuck for longer than the id is kept: both
  // send without one, and the second is answered with the first's picture.
  for (const until of [2, 1]) {
    const w = await world();
    await post(w);
    w.state.jobs = 1;
    const run = w.fetcher;
    let raced = false;
    w.fetcher = async (url: string, init?: RequestInit) => {
      const r = await run(url, init);
      if (!raced && url.endsWith('/complete')) {
        raced = true;
        await finishBlur(w.env, P, run, later(43), until);
      }
      return r;
    };
    await go(w, 40);
    assert.ok(raced);
    if (until === 1) assert.equal(await go(w, 50), 'done');
    assert.equal(w.row().status, 'published');
    assert.notEqual(w.row().panoramax_id, PIC);
    assert.deepEqual([...w.pano.pictures.keys()], [w.row().panoramax_id]);
    noOriginal(w);
  }
});

test('blur: nor when the other run sent it but has not written its row yet', async () => {
  const w = await world();
  await post(w);
  w.state.jobs = 1;
  const run = w.fetcher;
  let reached = () => {};
  let release = () => {};
  const sent = new Promise<void>((ok) => { reached = ok; });
  const held = new Promise<void>((ok) => { release = ok; });
  let second: Promise<BlurState> | undefined;
  w.fetcher = async (url: string, init?: RequestInit) => {
    const r = await run(url, init);
    if (!second && url.endsWith('/complete')) {
      second = finishBlur(w.env, P, async (u: string, i?: RequestInit) => {
        const answer = await run(u, i);
        if (u.endsWith('/complete')) { reached(); await held; }
        return answer;
      }, later(43));
      await sent;
    }
    return r;
  };
  assert.equal(await go(w, 40), 'working');
  release();
  await second;
  assert.equal(w.row().status, 'published');
  assert.deepEqual([...w.pano.pictures.keys()], [w.row().panoramax_id]);
});

test('blur: a run held up for longer than its lease does not write over the files of a later blurring', async () => {
  const w = await world();
  await post(w);
  const LATER = 0x73;
  const staging = w.env.STAGING as unknown as { put: (k: string, v: Uint8Array, o?: object) => Promise<unknown> };
  const { put } = staging;
  let raced = false;
  staging.put = async (k, v, o) => {
    if (!raced && k === `${P}/full.jpg`) {
      raced = true;
      // Meanwhile another run ended this one, and a second blurring, which
      // hid more, was made from end to end.
      assert.equal(await finishBlur(w.env, P, w.fetcher, later(3), 3), 'done');
      for (const [s, a, b] of [['full', 2048, 1536], ['main', 1024, 768], ['thumb', 400, 300]] as const) await put(`${P}/${s}.jpg`, jpeg(a, b, LATER));
    }
    return put(k, v, o);
  };
  await go(w);
  assert.ok(raced);
  assert.deepEqual(['full', 'main', 'thumb'].map((s) => markOf(w.staging.get(`${P}/${s}.jpg`))), [LATER, LATER, LATER]);
  assert.equal(w.row().status, 'published');
  assert.ok(w.pano.pictures.has(PIC));
});

test('blur: hidden again by a new request before the links were back: said so, and no link', async () => {
  const w = await world();
  await post(w);
  assert.equal(await go(w), 'working');
  assert.equal(w.job()!.step, 'publish');
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  assert.equal(await go(w), 'report');
  assert.equal(w.job(), null);
  assert.equal(w.pictures.size, 0);
});

test('blur: the main photo of a dissolved location keeps its link', async () => {
  const w = await world({ main: false });
  w.db.sql.exec(`
    UPDATE photos SET location_id = 'HUB-w1', part = 'overview', evse_compact = NULL;
    UPDATE locations SET status = 'dissolved';
    INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('HUB-w1', '${STATION}', '${P}', 'x', 'x')`);
  w.pictures.set('HUB-w1.jpg', jpeg(1024, 768, ORIGINAL));
  await post(w);
  assert.deepEqual(w.public(), []);
  assert.equal(await go(w, 1, 3), 'done');
  assert.deepEqual([...w.pictures.keys()].sort(), ['HUB-w1.full.jpg', 'HUB-w1.jpg', 'HUB-w1.thumb.jpg']);
  noOriginal(w);
});

test('blur: «Manter» waits: it would show the original again', async () => {
  const w = await world();
  report(w, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee');
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  w.pano.fail = (m) => (m === 'DELETE' ? 503 : null);
  await post(w, { reports: ['cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee'] });
  const fetcher = async (url: string, init?: RequestInit) => (new URL(url).pathname.startsWith('/api/reports/')
    ? Response.json({ id: 'r', status: 'open_autofix', issue: 'blur_missing', picture_id: PIC }) : w.fetcher(url, init));
  const r = await decideTakedown(new Request(`${SITE}/admin/remocao`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ denuncia: 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee', action: 'keep', lang: 'pt' }),
  }), w.env, fetcher, NOW);
  assert.ok(r.headers.get('location')!.endsWith('erro=blurring'));
  assert.equal(w.row().status, 'hidden');
  assert.deepEqual(w.public(), []);
});

const REPORT = 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee';

test('blur: none starts while a «Manter» is under way, so neither undoes the other', async () => {
  const w = await world();
  report(w, REPORT);
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  w.pano.pictures.get(PIC)!.visibility = 'owner-only';
  let raced = false;
  const fetcher = async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.startsWith('/api/reports/')) {
      if (init?.method === 'PATCH') w.pano.reports.length = 0;
      return Response.json({ id: REPORT, status: 'open_autofix', issue: 'blur_missing', picture_id: PIC });
    }
    if (!raced && path === `/api/pictures/${PIC}` && init?.method === 'PATCH') {
      raced = true;
      w.pano.reports.push({ id: REPORT, picture_id: PIC, status: 'open_autofix', issue: 'blur_missing' } as never);
      assert.deepEqual(await post(w, { reports: [REPORT] }), { status: 409, error: 'held' });
      w.pano.reports.length = 0;
    }
    return w.fetcher(url, init);
  };
  const r = await decideTakedown(new Request(`${SITE}/admin/remocao`, {
    method: 'POST', headers: { origin: SITE, cookie: '__Host-oop_session=t' },
    body: new URLSearchParams({ denuncia: REPORT, action: 'keep', lang: 'pt' }),
  }), w.env, fetcher, NOW);
  assert.ok(raced);
  assert.ok(r.headers.get('location')!.endsWith('ok=keep'));
  assert.equal(w.row().status, 'published');
  assert.equal(w.job(), null);
  assert.deepEqual([...w.staging.keys()].filter((k) => k.startsWith('blurring/')), []);
  // Over: it may start now.
  assert.equal((await post(w)).state, 'working');
  assert.equal(await go(w, 1, 3), 'done');
  noOriginal(w);
});

const ask = (w: World, fetcher: (url: string, init?: RequestInit) => Promise<Response>) => {
  Object.assign(w.env, { TURNSTILE_SITEKEY: 'k', TURNSTILE_SECRET: 's', PANORAMAX_REPORT_KEY: 'r' });
  return submitTakedown(new Request(`${SITE}/report`, {
    method: 'POST', headers: { origin: SITE },
    body: new URLSearchParams({ alvo: P, motivo: 'plate', lang: 'pt', 'cf-turnstile-response': 't' }),
  }), w.env, async (url, init) => (new URL(url).hostname === 'challenges.cloudflare.com'
    ? Response.json({ success: true, action: 'takedown', hostname: 'olhaoposto.ocarroeletrico.com' }) : fetcher(url, init)));
};

test('blur: a removal request on its way when it starts is never deleted unread', async () => {
  const w = await world();
  let raced = false;
  const r = await ask(w, async (url, init) => {
    if (new URL(url).pathname !== '/api/reports') return w.fetcher(url, init);
    raced = true;
    assert.deepEqual(await post(w), { status: 409, error: 'held' });
    report(w, REPORT);
    return Response.json({ id: REPORT });
  });
  assert.ok(raced);
  assert.ok(r.headers.get('location')!.endsWith('ok=1'));
  assert.equal(w.row().status, 'hidden');
  assert.deepEqual(await post(w), { status: 409, error: 'report' });
  assert.ok(w.pano.pictures.has(PIC));
  assert.equal(w.pano.reports.length, 1);
});

test('blur: a removal request made meanwhile is told so, not that a moderator will decide', async () => {
  const w = await world();
  await post(w);
  const asked: string[] = [];
  const run = async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname !== '/api/reports') return w.fetcher(url, init);
    asked.push(url);
    report(w, REPORT);
    return Response.json({ id: REPORT });
  };
  assert.ok((await ask(w, run)).headers.get('location')!.endsWith('erro=blurring'));
  assert.deepEqual(asked, []);
  // The new picture is public, only its links are missing: filed as ever.
  await go(w);
  assert.equal(w.job()!.step, 'publish');
  assert.ok((await ask(w, run)).headers.get('location')!.endsWith('ok=1'));
  assert.equal(await go(w), 'report');
  assert.equal(w.pano.reports.length, 1);
});

test('blur: a request Panoramax never answered holds the job, so it cannot hit what the next run sends', async () => {
  for (const answer of [() => { throw new Error('timeout'); }, () => new Response('', { status: 504 })]) {
    const w = await world();
    const run = w.fetcher;
    let late: (() => Promise<Response>) | null = null;
    w.fetcher = async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE' && !late) { late = () => run(url, init); return answer(); }
      return run(url, init);
    };
    await post(w);
    assert.equal(w.job()!.step, 'hide');
    // Whoever asks before the lease ends does nothing.
    assert.equal(await go(w, 1, 3), 'working');
    assert.equal(w.job()!.step, 'hide');
    await late!();
    assert.equal(await go(w, 5, 3), 'done');
    assert.ok(w.pano.pictures.has(PIC));
    noOriginal(w);
  }
});

test('blur: a run held up past its deadline sends nothing more to Panoramax', async (t) => {
  const w = await world();
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === DEADLINE_MS ? deadline.signal : timeout(ms)));
  const run = w.fetcher;
  let looked = false;
  w.fetcher = async (url: string, init?: RequestInit) => {
    const r = await run(url, init);
    // The lookup before the delete answers only after the deadline.
    if (!looked && url.endsWith(`/api/pictures/${PIC}`) && (init?.method ?? 'GET') === 'GET') { looked = true; deadline.abort(); }
    return r;
  };
  await post(w);
  assert.ok(looked);
  assert.ok(DEADLINE_MS < LEASE_MS);
  assert.ok(w.pano.pictures.has(PIC), 'deleted after the deadline');
});

test('blur: hidden by a request before its links were back, the original a move left goes too', async () => {
  const w = await world();
  await post(w);
  await go(w);
  const LEFT = 'dddddddd-bbbb-cccc-dddd-eeeeeeeeeeee';
  w.pano.pictures.set(LEFT, { ...jpegPicture(LEFT), name: `2-${P}.jpg`, visibility: null });
  w.pano.sets.get('set-g1')!.files.push(LEFT);
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  w.pano.fail = (m) => (m === 'DELETE' ? 503 : null);
  assert.equal(await go(w), 'working');
  assert.equal(w.job()!.step, 'publish');
  w.pano.fail = () => null;
  assert.equal(await go(w), 'report');
  assert.ok(!w.pano.pictures.has(LEFT));
  assert.ok(w.pano.pictures.has(PIC));
});

test('blur: not done while another run is at a link of the photo', async () => {
  const w = await world();
  await post(w);
  await go(w);
  // A choice of this photo for the socket, claimed and still copying.
  w.db.sql.exec(`UPDATE selections SET lost_at = NULL, published_at = NULL, chosen_at = '${later(1).toISOString()}' WHERE target = '${SOCKET}'`);
  assert.equal(await go(w), 'working');
  assert.equal(w.job()!.step, 'publish');
  // It failed, and put the row back.
  w.db.sql.exec(`UPDATE selections SET lost_at = 'x', chosen_at = 'x' WHERE target = '${SOCKET}'`);
  assert.equal(await go(w), 'done');
  assert.equal(w.pictures.size, 6);
  noOriginal(w);
});

test('blur: a dissolved location keeps its link to a photo moved elsewhere, also to one now a plate', async () => {
  for (const kind of ['photo', 'plate']) {
    const w = await world({ main: false });
    w.db.sql.exec(`
      UPDATE photos SET kind = '${kind}', evse_compact = NULL;
      UPDATE locations SET status = 'dissolved';
      INSERT INTO selections (target, station_id, photo_id, chosen_at, published_at) VALUES ('HUB-w1', '${STATION}', '${P}', 'x', 'x')`);
    w.pictures.set('HUB-w1.jpg', jpeg(1024, 768, ORIGINAL));
    await post(w);
    assert.equal(await go(w, 1, 3), 'done');
    assert.ok(w.pictures.has('HUB-w1.jpg'), kind);
    assert.equal(w.pictures.has(`${STATION}.jpg`), kind === 'photo');
    noOriginal(w);
  }
});

test('blur: the original a move sent goes even when D1 fails right after', async () => {
  // Whether D1 answers again at once, or is still down when the move gives up.
  for (const down of [false, true]) {
    const w = await world({ main: false });
    await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
    let broken = false;
    const racing = async (url: string, init?: RequestInit) => {
      if (!broken && url.endsWith('/files') && init?.method === 'POST') {
        assert.equal((await post(w)).state, 'working');
        assert.equal(await go(w, 1, 3), 'done');
        broken = true;
      }
      return w.fetcher(url, init);
    };
    const db = w.db as unknown as { batch: unknown; prepare: unknown };
    const { batch, prepare } = db;
    db.batch = async (s: unknown) => { if (broken) throw new Error('D1 down'); return (batch as (x: unknown) => unknown).call(db, s); };
    db.prepare = (s: string) => { if (broken && down && s.startsWith('SELECT 1 AS x FROM photos')) throw new Error('D1 down'); return (prepare as (x: string) => unknown).call(db, s); };
    assert.equal(await relocatePhotos(w.env, racing, NOW), 0);
    Object.assign(db, { batch, prepare });
    assert.ok(broken);
    if (down) {
      // Left for the hourly cron, but not while it could still be on its way.
      assert.equal(await dropOrphans(w.env, w.fetcher), 0);
      assert.equal(await dropOrphans(w.env, w.fetcher, Date.now() + 60 * 60_000), 1);
    }
    noOriginal(w);
    assert.equal(w.row().panoramax_id, PIC);
    assert.ok(w.pano.pictures.has(PIC));
  }
});

test('blur: a move between galleries never brings the original back', async () => {
  // Being blurred: not moved.
  const w = await world({ main: false });
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
  w.pano.fail = (m) => (m === 'DELETE' ? 503 : null);
  await post(w);
  w.pano.fail = () => null;
  assert.equal(await relocatePhotos(w.env, w.fetcher, NOW), 0);
  assert.equal(await go(w, 1, 3), 'done');
  // Sent straight into the gallery of where it is now.
  assert.notEqual(w.row().panoramax_set, 'set-g1');
  assert.equal(w.pano.pictures.size, 1);
  noOriginal(w);

  // Its row written, and the run that hides it not there yet: not touched.
  const y = await world({ main: false });
  await movePhoto(y.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, y.fetcher, NOW);
  y.db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('${BLURRING}${P}', '{}')`);
  y.pano.calls.length = 0;
  assert.equal(await relocatePhotos(y.env, y.fetcher, NOW), 0);
  assert.deepEqual(callList(y.pano).filter((c) => !c.startsWith('GET ')), []);

  // Blurred from end to end while the move held the original's bytes.
  const x = await world({ main: false });
  await movePhoto(x.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, x.fetcher, NOW);
  let raced = false;
  const racing = async (url: string, init?: RequestInit) => {
    if (!raced && url.endsWith('/files') && init?.method === 'POST') {
      raced = true;
      assert.equal((await post(x)).state, 'working');
      assert.equal(await go(x, 1, 3), 'done');
    }
    return x.fetcher(url, init);
  };
  assert.equal(await relocatePhotos(x.env, racing, NOW), 0);
  assert.ok(raced);
  assert.equal(x.row().panoramax_id, PIC);
  assert.equal(x.row().status, 'published');
  noOriginal(x);
});

test('blur: a move that was fetching the original when the photo was blurred keeps none of it', async () => {
  // Its larger file is only on Panoramax: the move brings it to staging first.
  const w = await world({ large: true, main: false });
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
  let raced = false;
  const racing = async (url: string, init?: RequestInit) => {
    const r = await w.fetcher(url, init);
    if (!raced && url.endsWith('/hd.jpg')) {
      raced = true;
      assert.equal((await post(w, { large: true })).state, 'working');
      assert.equal(await go(w, 1, 3), 'done');
    }
    return r;
  };
  assert.equal(await relocatePhotos(w.env, racing, NOW), 0);
  assert.ok(raced);
  assert.equal(w.row().panoramax_id, PIC);
  assert.ok(w.pano.pictures.has(PIC));
  assert.ok([...w.staging.values()].every((b) => markOf(b) === BLURRED));
  // Nor on the runs after it.
  await relocatePhotos(w.env, w.fetcher, later(360));
  await relocatePhotos(w.env, w.fetcher, later(720));
  noOriginal(w);
});

test('blur: the original a move sent, and Panoramax would not delete, is hidden and deleted by the hourly cron', async () => {
  const w = await world({ main: false });
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
  let down = false;
  const racing = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (down && (init?.method === 'DELETE' || init?.method === 'PATCH')) return new Response('{}', { status: 503 });
    if (!down && u.pathname.endsWith('/files') && init?.method === 'POST') {
      assert.equal((await post(w)).state, 'working');
      assert.equal(await go(w, 1, 3), 'done');
      down = true;
    }
    return w.fetcher(url, init);
  };
  assert.equal(await relocatePhotos(w.env, racing, NOW), 0);
  assert.ok(down);
  const left = [...w.pano.pictures.keys()].filter((id) => id !== w.row().panoramax_id);
  assert.equal(left.length, 1, 'neither deleted nor hidden');
  const orphans = () => w.db.sql.prepare(`SELECT key FROM import_state WHERE key LIKE '${ORPHAN}%'`).all().map((r) => (r as { key: string }).key);
  assert.deepEqual(orphans(), [ORPHAN + left[0]]);
  // Still down, then back. The photo removed meanwhile changes nothing.
  assert.equal(await dropOrphans(w.env, racing), 0);
  assert.equal(orphans().length, 1);
  w.db.sql.exec(`UPDATE photos SET status = 'removed'`);
  assert.equal(await dropOrphans(w.env, w.fetcher), 1);
  assert.deepEqual(orphans(), []);
  assert.ok(!w.pano.pictures.has(left[0]));
  // Three that Panoramax keeps refusing do not hold back a fourth.
  const y = await world();
  for (const id of ['stuck-1', 'stuck-2', 'stuck-3', 'free']) y.db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('${ORPHAN}${id}', '1')`);
  y.pano.fail = (m, p) => (m === 'DELETE' && p.includes('stuck') ? 503 : null);
  let freed = 0;
  for (let i = 0; i < 60 && !freed; i++) freed = await dropOrphans(y.env, y.fetcher);
  assert.equal(freed, 1);
  // The note that cannot be cleared is not a failure: the picture is gone.
  const z = await world();
  const zdb = z.db as unknown as { prepare(q: string): unknown };
  const { prepare } = zdb;
  const broken = { bind: () => broken, run: async () => { throw new Error('D1 down'); } };
  zdb.prepare = (q) => (q.startsWith('DELETE FROM import_state WHERE key = ?') ? broken : prepare(q));
  assert.equal(await dropPicture(z.env, z.fetcher, 'left'), true);
  // One a photo names after all stays; with none, no request.
  const x = await world();
  x.db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('${ORPHAN}${PIC}', '1')`);
  assert.equal(await dropOrphans(x.env, x.fetcher), 0);
  assert.deepEqual(x.pano.calls, []);
});

test('blur: only a moderator, from our own page, and only the same photo', async () => {
  const w = await world();
  assert.equal((await post(w, { origin: 'https://example.com' })).status, 403);
  assert.equal((await post(w, { cookie: '' })).status, 401);
  assert.equal((await post(await world({ role: 'trusted' }))).status, 403);
  assert.deepEqual(await post(w, { shape: [[1536, 2048], [768, 1024], [300, 400]] }), { status: 400, error: 'bad_photo' });
  assert.deepEqual(await post(w, { large: true }), { status: 400, error: 'bad_large' });
  // Hidden without a request: a removal that stopped halfway.
  w.db.sql.exec(`UPDATE photos SET status = 'hidden'`);
  assert.deepEqual(await post(w), { status: 409, error: 'removing' });
  w.db.sql.exec(`UPDATE photos SET status = 'pending'`);
  assert.deepEqual(await post(w), { status: 404, error: 'gone' });
  assert.equal(w.job(), null);
  const step = (cookie: string) => continueBlur(new Request(`${SITE}/admin/desfocar/${P}/acabar`, { method: 'POST', headers: { origin: SITE, cookie } }), w.env, P, w.fetcher, NOW);
  assert.equal((await step('')).status, 401);
  // Without the purge the edge would keep the original.
  delete (w.env as { CF_CACHE_PURGE_TOKEN?: string }).CF_CACHE_PURGE_TOKEN;
  assert.equal((await post(w)).status, 503);
  // R2 down: nothing changes.
  const x = await world();
  x.state.staging = false;
  assert.deepEqual(await post(x), { status: 502, error: 'store' });
  assert.equal(x.job(), null);
  assert.equal(x.row().status, 'published');
});

test('finishBlurs: the cron ends what a closed page left, and reads one range when there is nothing', async () => {
  const w = await world();
  assert.equal(await finishBlurs(w.env, w.fetcher, NOW, async () => {}), 0);
  assert.deepEqual(w.pano.calls, []);
  await post(w);
  w.state.jobs = 1;
  const slept: number[] = [];
  assert.equal(await finishBlurs(w.env, w.fetcher, later(60), async (ms) => { slept.push(ms); w.state.jobs = 0; }), 1);
  assert.equal(slept.length, 0, 'an hour later it no longer waits for the jobs');
  assert.equal(w.row().status, 'published');
  noOriginal(w);

  const x = await world();
  await post(x);
  x.state.jobs = 1;
  assert.equal(await finishBlurs(x.env, x.fetcher, later(5), async (ms) => { slept.push(ms); x.state.jobs = 0; }), 1);
  assert.equal(slept.length, 1);
  assert.equal(x.row().panoramax_id, PIC);
});

test('finishBlurs: one run stays well under the Free plan\'s 50 queries and 50 requests, and the next one ends it', async () => {
  const w = await world({ large: true });
  await post(w, { large: true });
  // The dearest run: from the first step, after a POST whose run died.
  w.db.sql.exec(`UPDATE import_state SET value = json_set(value, '$.step', 'hide', '$.lease', 0) WHERE key = '${BLURRING}${P}'`);
  w.pano.calls.length = 0;
  const db = w.db as unknown as { prepare(q: string): Record<string, (...a: unknown[]) => unknown>; batch(s: unknown[]): unknown };
  const { prepare, batch } = db;
  let queries = 0;
  db.prepare = (q) => {
    const s = prepare(q);
    for (const m of ['first', 'all', 'run']) {
      const f = s[m];
      s[m] = (...a) => { queries++; return f(...a); };
    }
    return s;
  };
  db.batch = (s) => { queries++; return batch(s); };
  // With the longest wait for Panoramax's jobs.
  let waits = 0;
  w.state.jobs = 1;
  assert.equal(await finishBlurs(w.env, w.fetcher, later(60), async () => { if (++waits === 3) w.state.jobs = 0; }), 0);
  assert.equal(waits, 3);
  assert.equal(w.row().status, 'published');
  assert.ok(queries <= 35, `${queries} queries`);
  assert.ok(w.pano.calls.length <= 20, `${w.pano.calls.length} requests`);
  queries = 0;
  assert.equal(await finishBlurs(w.env, w.fetcher, later(120), async () => {}), 1);
  assert.equal(w.pictures.size, 6);
  assert.ok(queries <= 25, `${queries} queries`);
  // One that fails is not tried again in the same run.
  const x = await world();
  await post(x);
  x.pano.fail = (_m, p) => (p.endsWith('/files') ? 503 : null);
  x.pano.calls.length = 0;
  assert.equal(await finishBlurs(x.env, x.fetcher, later(60), async () => {}), 0);
  assert.equal(callList(x.pano).filter((c) => c.endsWith('/files')).length, 2, 'the same id, then a new one');
});

test('the hourly cron: a photo that waited for long keeps its id, also with a picture to delete', async (t) => {
  const w = await world();
  await post(w);
  w.db.sql.exec(`UPDATE import_state SET value = json_set(value, '$.since', ${Date.now() - 3_600_000}, '$.lease', 0) WHERE key = '${BLURRING}${P}'`);
  w.db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('${ORPHAN}left', '1')`);
  w.pano.pictures.set('left', { ...jpegPicture('left') });
  // Panoramax deletes the files in a job.
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') w.state.jobs = 1;
    return w.fetcher(url, init);
  });
  t.mock.method(console, 'error', () => {});
  const waits: Promise<unknown>[] = [];
  await worker.scheduled({ cron: SITES_CRON, scheduledTime: Date.now() } as never, w.env as never, { waitUntil: (p: Promise<unknown>) => waits.push(p) } as never);
  await Promise.all(waits);
  assert.equal(w.row().status, 'published');
  assert.equal(w.row().panoramax_id, PIC);
  assert.deepEqual([...w.pano.pictures.keys()], [PIC]);
});

test('blur: a publisher held up with the original in hand never writes it over the blurred links', async () => {
  // Where it is held up: at its first write, or at the last.
  for (const at of ['', '.full']) for (const how of ['choose', 'approve'] as const) {
    const w = await world();
    if (how === 'approve') { w.db.sql.exec('DELETE FROM selections'); w.pictures.clear(); }
    const bucket = w.env.PICTURES as unknown as { put: (k: string, v: Uint8Array, o?: object) => Promise<unknown> };
    const { put } = bucket;
    let raced = false;
    bucket.put = async (k, v, o) => {
      if (!raced && k === `${SOCKET}${at}.jpg`) {
        raced = true;
        assert.equal((await post(w)).state, 'working');
        assert.equal(await go(w, 1, 3), 'done');
      }
      return put(k, v, o);
    };
    await (how === 'choose' ? chooseMain(w.env, SOCKET, P, 'mod', w.fetcher, NOW) : publishMain(w.env, P, 'mod', w.fetcher, NOW)).catch(() => {});
    assert.ok(raced);
    for (const s of ['', '.thumb', '.full']) assert.equal(markOf(w.pictures.get(`${SOCKET}${s}.jpg`)), BLURRED, `${how} ${at} ${s}`);
    noOriginal(w);
  }
});

test('blur: a copy of the original a move left behind is not what the next blurring opens', async () => {
  const w = await world({ large: true, main: false });
  const open = () => stagingImage(new Request(`${SITE}/x`, { headers: { cookie: '__Host-oop_session=t' } }), w.env, `${P}/large.jpg`, w.fetcher);
  // The larger file cannot be had right now: said so, not a smaller one instead.
  w.pano.fail = (_m, p) => (p.endsWith('/hd.jpg') ? 503 : null);
  assert.equal((await open()).status, 502);
  w.pano.fail = () => null;
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
  let raced = false;
  await relocatePhotos(w.env, async (url: string, init?: RequestInit) => {
    const r = await w.fetcher(url, init);
    if (!raced && url.endsWith('/hd.jpg')) {
      raced = true;
      // At 2048 px only, so nothing is there to refuse the late copy.
      await post(w);
      assert.equal(await go(w, 1, 3), 'done');
    }
    return r;
  }, NOW);
  assert.ok(raced);
  assert.equal(markOf(w.staging.get(`large/${P}.jpg`)), ORIGINAL);
  assert.equal(markOf(new Uint8Array(await (await open()).arrayBuffer())), BLURRED);
  await relocatePhotos(w.env, w.fetcher, later(360));
  noOriginal(w);
});

test('blur: the original a move put in the gallery without completing it does not stay there', async () => {
  // The answer lost, and its id with it: the blurring finds it at its end. Or
  // sent when that had ended already: the move takes it out.
  for (const lost of [false, true]) {
    const w = await world({ main: false });
    await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
    let raced = false;
    await relocatePhotos(w.env, async (url: string, init?: RequestInit) => {
      if (raced || !url.endsWith('/files') || init?.method !== 'POST') return w.fetcher(url, init);
      raced = true;
      // The blurring looks for what a move left before the file is in.
      assert.equal((await post(w)).state, 'working');
      if (!lost) assert.equal(await go(w, 1, 3), 'done');
      const r = await w.fetcher(url, init);
      w.pano.fail = (_m, p) => (p.endsWith('/complete') ? 503 : null);
      if (lost) throw new Error('no answer');
      return r;
    }, NOW);
    assert.ok(raced);
    w.pano.fail = () => null;
    assert.equal(await go(w, 1, 3), 'done');
    assert.deepEqual([...w.pano.pictures.keys()], [w.row().panoramax_id], `lost: ${lost}`);
    noOriginal(w);
  }
});

test('blur: a move tells a blurring by its version, whatever the clocks say', async () => {
  const w = await world({ main: false });
  await movePhoto(w.env, MOD, P, { category: 'posto', target: 'EZC-AMD-00052' }, w.fetcher, NOW);
  let raced = false;
  await relocatePhotos(w.env, async (url: string, init?: RequestInit) => {
    if (!raced && url.endsWith('/files') && init?.method === 'POST') {
      raced = true;
      await post(w);
      assert.equal(await go(w, 1, 3), 'done');
      w.db.sql.exec(`UPDATE moderation_log SET decided_at = '2026-11-30T00:00:00.000Z' WHERE decision = 'blurred'`);
    }
    return w.fetcher(url, init);
  }, NOW);
  assert.ok(raced);
  noOriginal(w);
});

test('finishBlurs: one that a page holds does not hold back the others', async () => {
  const w = await world();
  await post(w);
  w.db.sql.exec(`INSERT INTO import_state (key, value) VALUES ('${BLURRING}held', '{"run":"r","step":"send","tried":0,"lease":${later(61).getTime()}}')`);
  assert.equal(await finishBlurs(w.env, w.fetcher, later(60), async () => {}), 1);
  assert.equal(w.row().status, 'published');
});

test('sweepBlurred: files no row names go after an hour; the others stay', async () => {
  const w = await world();
  await w.env.STAGING!.put(`blurring/${P}/dead-full.jpg`, new Uint8Array([1]));
  w.pano.fail = (m) => (m === 'DELETE' ? 503 : null);
  await post(w);
  assert.equal(await sweepBlurred(w.env, later(30)), 0);
  assert.equal(await sweepBlurred(w.env, later(90)), 1);
  assert.equal([...w.staging.keys()].filter((k) => k.startsWith('blurring/')).length, 3);
});

test('the page: the requests to read, or how it is going; nothing for a photo that is not published', async () => {
  const w = await world();
  const get = async (lang: 'pt' | 'en' = 'pt', id = P) => {
    const r = await blurHtml(lang, new Request(`${SITE}/admin/desfocar/${id}`, { headers: { cookie: '__Host-oop_session=t' } }), w.env, id, {}, w.fetcher);
    return { status: r.status, html: await r.text() };
  };
  const open = await get();
  assert.equal(open.status, 200);
  assert.ok(open.html.includes('id="blur"') && open.html.includes('src="/blur.js"') && open.html.includes(`/admin/staging/${P}/large.jpg`));
  report(w, 'r1');
  assert.ok((await get()).html.includes('Falta desfocar pessoas ou veículos'));
  assert.ok((await get('en')).html.includes('People or vehicles not blurred'));
  await post(w, { reports: ['r1'] });
  const going = await get();
  assert.ok(!going.html.includes('id="blur"') && going.html.includes('"finishing":true'));
  assert.equal((await get('pt', '00000000-0000-0000-0000-000000000000')).status, 404);
  assert.equal((await get('pt', 'x')).status, 404);
});

test('the pages for moderators may run the search for number plates, and talk to nobody but us', async () => {
  const w = await world();
  for (const path of ['/admin/desfocar/x', '/en/admin/blur/x', '/admin/fila', '/en/admin/queue']) {
    const r = await worker.fetch(new Request(`${SITE}${path}`, { headers: { cookie: '__Host-oop_session=t' } }), w.env as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const csp = r.headers.get('content-security-policy')!.split(';').map((x) => x.trim());
    assert.ok(csp.includes("script-src 'self' 'wasm-unsafe-eval'"), path);
    assert.ok(csp.includes("connect-src 'self'"), path);
  }
  const html = await (await blurHtml('pt', new Request(`${SITE}/x`, { headers: { cookie: '__Host-oop_session=t' } }), w.env, P, {}, w.fetcher)).text();
  for (const id of ['detect', 'detect-progress', 'detect-status']) assert.ok(html.includes(`id="${id}"`), id);
});
