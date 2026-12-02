// Moves the photos sent before the galleries into them (Docs/arquitetura.md,
// *Galerias no Panoramax*). Each of those photos is on Panoramax in a
// one-photo upload set of its own; this sends it again into the gallery of
// its station or location, with the same picture id, so the
// panoramax=<id> tags already in OpenStreetMap keep working.
//
// Runs by hand, once, from a computer with the Panoramax token
// (Docs/infra.md, section 6); running it again only picks up what is left:
//
//   PANORAMAX_TOKEN=… node scripts/galleries.ts --remote --dry-run
//   PANORAMAX_TOKEN=… node scripts/galleries.ts --remote [--limit 20] [--chunk 20]
//
// For each chunk of photos:
//   1. The galleries the chunk needs are made, written to D1 at once and read
//      back: an approval that made one meanwhile wins, and our set goes.
//   2. Each 2048 px file is read from Panoramax and kept in --backup (one
//      file per photo, written whole or not at all, removed once D1 knows the
//      photo is in its gallery): from step 3 on it is the only copy.
//   3. The old pictures are deleted, and the script waits until Panoramax's
//      background jobs have deleted their files (waitForDeletes): a picture
//      sent again with the same id any sooner would lose its files to them.
//   4. Each picture is sent into its gallery with its old id; the rows get
//      the gallery's upload set in one D1 write; the old, empty sets go.
// A photo is missing from Panoramax between steps 3 and 4 (seconds). If the
// script stops there, run it again: it finds the photo still in its old set
// in D1, its picture gone (a 404 is fine), and sends it from the backup.
//
// Hidden photos (a removal request) are left in their own set: moving one
// would make it public for a few seconds. Run the script again after the
// moderators decide. A photo hidden or removed while the script runs is
// hidden or deleted again in its gallery right after step 4, before its row
// is written.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  addPicture, captureTime, createGallerySet, deletePicture, deleteSet, fileName, hdBytes, hidePicture, semanticsOf, type GalleryEnv,
} from '../src/galleries.ts';
import {
  GALLERIES_SQL, LEGACY_SQL, insertGallery, photoInGallery, plan, waitForDeletes, type GalleryRow, type LegacyRow,
} from './lib/galleries.ts';
import { WORKER_DIR, d1Async, type D1Session, type Target } from './lib/wrangler.ts';
import { isCleanJpeg } from '../public/jpeg.js';

const { values } = parseArgs({
  options: {
    local: { type: 'boolean', default: false },
    remote: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    limit: { type: 'string' },
    chunk: { type: 'string', default: '20' },
    backup: { type: 'string', default: join(WORKER_DIR, '.galleries-backup') },
  },
});
if (values.local === values.remote) {
  console.error('pass exactly one of --local or --remote');
  process.exit(2);
}
const target: Target = values.remote ? 'remote' : 'local';
const limit = values.limit ? Number(values.limit) : Infinity;
const chunkSize = Number(values.chunk);
if (!(limit > 0) || !(chunkSize > 0)) {
  console.error('--limit and --chunk take a positive number');
  process.exit(2);
}
const env: GalleryEnv = { DB: null, PANORAMAX_TOKEN: process.env.PANORAMAX_TOKEN, PANORAMAX_URL: process.env.PANORAMAX_URL };
if (!env.PANORAMAX_TOKEN && !values['dry-run']) {
  console.error('PANORAMAX_TOKEN is not set (Docs/infra.md, section 6)');
  process.exit(2);
}

function write(db: D1Session, statements: string[]) {
  if (!statements.length) return;
  const dir = mkdtempSync(join(tmpdir(), 'olhaoposto-galleries-'));
  try {
    const file = join(dir, 'galleries.sql');
    writeFileSync(file, statements.join('\n') + '\n');
    db.executeFile(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await d1Async(target, async (db) => {
  const rows = db.query<LegacyRow>(LEGACY_SQL);
  const galleries = db.query<GalleryRow>(GALLERIES_SQL);
  const published = rows.filter((r) => r.status === 'published').slice(0, limit);
  const p = plan([...published, ...rows.filter((r) => r.status !== 'published')], galleries);
  console.log(`${p.moves.length} photos to move into galleries, ${p.create.length} galleries to make ` +
    `(${galleries.length} already exist).`);
  if (p.hidden.length) console.log(`Left in their own set while hidden: ${p.hidden.map((r) => r.id).join(', ')}`);
  if (p.lost.length) console.log(`Left alone, their place has no position: ${p.lost.map((r) => r.id).join(', ')}`);
  if (values['dry-run'] || !p.moves.length) return;

  mkdirSync(values.backup!, { recursive: true });
  const sets = new Map(galleries.map((g) => [`${g.kind}:${g.ref}`, g]));
  const toMake = new Map(p.create.map((g) => [`${g.key.kind}:${g.key.ref}`, g]));
  let moved = 0;
  const failed: string[] = [];
  for (let i = 0; i < p.moves.length; i += chunkSize) {
    const chunk = p.moves.slice(i, i + chunkSize);
    const now = new Date().toISOString();

    // 1. The galleries this chunk needs.
    const made: string[] = [];
    const ours = new Map<string, string>();
    for (const m of chunk) {
      const k = `${m.key.kind}:${m.key.ref}`;
      const g = toMake.get(k);
      if (!g || sets.has(k) || ours.has(k)) continue;
      const setId = await createGallerySet(env, fetch, `OlhaOPosto ${m.key.ref}`);
      made.push(insertGallery(g, setId, now));
      ours.set(k, setId);
    }
    write(db, made);
    // What D1 now holds: an approval may have made one of these galleries
    // since the script read them, and then its set is the gallery, and ours,
    // still empty, goes (as ensureGallery does in the Worker).
    if (ours.size) {
      for (const g of db.query<GalleryRow>(GALLERIES_SQL)) {
        const k = `${g.kind}:${g.ref}`;
        if (!ours.has(k)) continue;
        sets.set(k, g);
        if (g.upload_set !== ours.get(k)) await deleteSet(env, fetch, ours.get(k)!);
      }
    }

    // 2. The files, kept on disk.
    const ready: { m: (typeof chunk)[number]; bytes: Uint8Array; file: string }[] = [];
    for (const m of chunk) {
      if (!sets.has(`${m.key.kind}:${m.key.ref}`)) {
        failed.push(`${m.photo.id}: its gallery is not in D1`);
        continue;
      }
      const file = join(values.backup!, `${m.photo.id}.jpg`);
      try {
        // Written under another name and renamed once whole (hdBytes checked
        // it). A copy already on disk is checked again before the picture is
        // deleted: a broken one is fetched anew, or the photo waits.
        const fetchCopy = async () => {
          writeFileSync(`${file}.part`, await hdBytes(env, fetch, m.photo.panoramax_id));
          renameSync(`${file}.part`, file);
        };
        if (!existsSync(file)) await fetchCopy();
        let bytes = new Uint8Array(readFileSync(file));
        if (!isCleanJpeg(bytes)) {
          await fetchCopy();
          bytes = new Uint8Array(readFileSync(file));
        }
        ready.push({ m, bytes, file });
      } catch (err) {
        failed.push(`${m.photo.id}: no 2048 px file (${String(err)})`);
      }
    }

    // 3. The old pictures, then their files.
    const gone = [];
    for (const r of ready) {
      if (await deletePicture(env, fetch, r.m.photo.panoramax_id)) gone.push(r);
      else failed.push(`${r.m.photo.id}: Panoramax did not delete ${r.m.photo.panoramax_id}`);
    }
    await waitForDeletes(env, fetch);

    // 4. Into the galleries, with the same ids.
    const done: string[] = [];
    const written: string[] = [];
    const oldSets = new Set<string>();
    for (const { m, bytes, file } of gone) {
      const g = sets.get(`${m.key.kind}:${m.key.ref}`)!;
      try {
        const { id } = await addPicture(env, fetch, g.upload_set, {
          bytes, fileName: fileName(m.photo), lat: g.lat, lon: g.lon,
          takenAt: captureTime(m.photo.taken_at, m.photo.created_at),
          semantics: semanticsOf(m.photo, m.photo.evse_id),
          pictureId: m.photo.panoramax_id,
        });
        if (id !== m.photo.panoramax_id) throw new Error(`Panoramax gave it id ${id}`);
        done.push(photoInGallery(m.photo.id, id, g.upload_set));
        oldSets.add(m.photo.panoramax_set);
        written.push(file);
        moved++;
      } catch (err) {
        failed.push(`${m.photo.id}: not sent again (${String(err)}); its file is in ${file}`);
      }
    }
    // A photo hidden (a removal request) or removed since the script read it
    // went into a public gallery all the same: taken out of view again, as
    // the Worker would, before anything else is written. If D1 cannot say,
    // every picture just sent is hidden: a published one is sent again, in
    // view, by the next run (its row still names its old set).
    const sent = gone.map((r) => r.m.photo);
    let unknown = false;
    if (sent.length) {
      let changed: { status: string; panoramax_id: string }[];
      try {
        changed = db.query<{ status: string; panoramax_id: string }>(
          `SELECT status, panoramax_id FROM photos WHERE status <> 'published' AND id IN (${sent.map((x) => `'${x.id.replace(/'/g, "''")}'`).join(', ')})`,
        );
      } catch (err) {
        changed = sent.map((x) => ({ status: 'hidden', panoramax_id: x.panoramax_id }));
        unknown = true;
        failed.push(`D1 could not say which photos were hidden meanwhile (${String(err)}); all of this chunk's are hidden, run the script again`);
      }
      // A removed one goes; a hidden one stays, for the moderators, hidden.
      for (const h of changed) {
        const ok = h.status === 'hidden' ? await hidePicture(env, fetch, h.panoramax_id) : await deletePicture(env, fetch, h.panoramax_id);
        if (!ok) failed.push(`${h.panoramax_id}: ${h.status} in D1, and Panoramax did not take it out of view; do it by hand`);
      }
    }
    // Rows written only when the statuses were read: otherwise the next run
    // finds these photos in their old sets and sends them again, the
    // published ones in view (their backups stay for it).
    if (unknown) {
      moved -= done.length;
      process.exitCode = 1;
      break;
    }
    write(db, done);
    // The copies on disk go only once D1 knows where the photos are.
    for (const f of written) rmSync(f, { force: true });
    for (const s of oldSets) await deleteSet(env, fetch, s);
    console.log(`${Math.min(i + chunkSize, p.moves.length)}/${p.moves.length}: ${moved} moved`);
  }
  console.log(`done: ${moved} photos moved into galleries.`);
  if (failed.length) {
    console.log(`${failed.length} not moved; run the script again:\n${failed.join('\n')}`);
    process.exitCode = 1;
  }
});
