// Main photos and static links (Docs/plan.md, *Publicação dos links estáticos*).
//
// When a moderator approves a photo, it becomes the main photo of its target
// (the socket, or the station for a photo of the station in general) if that
// target has none yet. A socket photo also becomes the station's main photo
// when the station has none: most uploads pick a socket, and the station link
// is the one apps use most.
//
// Publishing copies three sizes into the public bucket `pictures`, served by
// pictures.ocarroeletrico.com without a Worker:
//   <target>.jpg        1024 px, from pictures-staging
//   <target>.thumb.jpg   400 px, from pictures-staging
//   <target>.full.jpg   2048 px, from pictures-staging (or Panoramax, for a
//                       photo sent before the galleries: src/galleries.ts)
// Each copy gets an XMP packet with the author and the licence (and nothing
// else: a 2048 px copy from Panoramax loses the EXIF written there): R2 cannot
// send headers of its own, and CC BY-SA needs the credit to travel with the
// file. No GPS, no other metadata.
//
// No cache purge is needed for a first photo: the Cache Rule on pictures.*
// never stores a 4xx (Docs/cloudflare.md, section 3). Replacing a main photo
// needs one (chooseMain): a purge that fails goes to purge_queue, which the
// cron retries (drainPurgeQueue).

import { mainTargets } from './categories.ts';
import type { PhotoEnv } from './photos.ts';
import { fullBytes } from './galleries.ts';
import { PICTURES, SITE, photoPath } from './pages.ts';
import { PUBLIC_SQL, STATION_ID } from './types.ts';
import { awardRefresh, type PointsDb } from './points.ts';
import { forgetPhoto } from './placecache.ts';
import { warn } from './tasks.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

interface PublicBucket {
  head(key: string): Promise<{ etag: string } | null>;
  // null when onlyIf refused it.
  put(key: string, value: Uint8Array, options: {
    httpMetadata: { contentType: string; cacheControl: string }; onlyIf: { etagMatches: string } | { etagDoesNotMatch: string };
  }): Promise<unknown>;
  delete(keys: string[]): Promise<void>;
}
interface StagingBucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface PublishEnv extends PhotoEnv {
  PICTURES?: unknown;
}
const db = (env: PublishEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

const LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/';
export const CACHE_CONTROL = 'public, max-age=86400';
export const SIZES = [
  { suffix: '', staged: 'main' },
  { suffix: '.thumb', staged: 'thumb' },
  { suffix: '.full', staged: null },
] as const;

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

// An XMP packet with creator, rights, licence and where the credit lives.
export function xmpPacket(p: { author: string; photoId: string }): string {
  const author = xml(p.author);
  const page = xml(SITE + photoPath('pt', p.photoId));
  return `<?xpacket begin="\u{FEFF}" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/" xmlns:cc="http://creativecommons.org/ns#">
<dc:creator><rdf:Seq><rdf:li>${author}</rdf:li></rdf:Seq></dc:creator>
<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">© ${author}, CC BY-SA 4.0, via olh'o'posto</rdf:li></rdf:Alt></dc:rights>
<xmpRights:Marked>True</xmpRights:Marked>
<xmpRights:WebStatement>${page}</xmpRights:WebStatement>
<cc:license rdf:resource="${LICENSE_URL}"/>
<cc:attributionName>${author}</cc:attributionName>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="r"?>`;
}

const XMP_NS = 'http://ns.adobe.com/xap/1.0/\0';

// The JPEG with an APP1 XMP segment after SOI (and after APP0 JFIF, which
// must stay first). The input is a clean JPEG from the upload checks.
export function withXmp(jpeg: Uint8Array, packet: string): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a jpeg');
  const payload = new TextEncoder().encode(XMP_NS + packet);
  const length = payload.length + 2;
  if (length > 0xffff) throw new Error('xmp too large');
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4] << 8) | jpeg[5]);
  const out = new Uint8Array(jpeg.length + 2 + length);
  out.set(jpeg.subarray(0, at), 0);
  out.set([0xff, 0xe1, length >> 8, length & 0xff], at);
  out.set(payload, at + 4);
  out.set(jpeg.subarray(at), at + 2 + length);
  return out;
}

interface Approved {
  id: string;
  station_id: string;
  evse_compact: string | null;
  location_id: string | null;
  part: string | null;
  // The status of its location («Local» photos): a dissolved one takes no
  // new main photo; its static link keeps the last one.
  location_status: string | null;
  kind: string;
  credit: string | null;
  panoramax_id: string | null;
}

// A target this approval made main: a new row, a lost one taken over, or a
// station main that only a socket photo stood in for (`prior` is what to put
// back if the copies fail).
interface Claim {
  target: string;
  // The claim's own chosen_at: its release touches only the row it wrote,
  // never a later claim of the same photo on the same target.
  chosenAt: string;
  prior: {
    photo_id: string;
    chosen_by: string | null;
    chosen_at: string;
    lost_at: string | null;
    published_at: string | null;
    credit_pending: number;
  } | null;
}

// The commit of a main photo's copies holds only while its photo is still
// published: a hide (src/takedown.ts) that ran before the claim existed
// cleared nothing of ours, and the copies just written must not stay public.
const PUBLISHED_SQL = `EXISTS (SELECT 1 FROM photos ph WHERE ph.id = selections.photo_id AND ph.status = 'published')`;

// A claim never published after this long was abandoned: the Worker stopped
// between the claim and the copies (a waitUntil cut short). Copies take
// seconds, so a live publish never gets this old.
export const CLAIM_TTL_MS = 5 * 60_000;

// An abandoned claim of a photo since hidden or removed is reconcile's
// (src/takedown.ts), not a successor's: its copies, or the purge they still
// owe, are found through this row, and taking it over would lose them.
const RECLAIMABLE_SQL = `(lost_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM photos ph WHERE ph.id = selections.photo_id AND ph.status IN ('hidden', 'removed')))`;

// Claims one target with no live main photo: a new row, else (compare-and-set,
// so two callers cannot both win) a lost row or an abandoned claim. A lost row
// with credit_pending = 1 is still being cleaned up (src/credit.ts): its
// copies are being deleted, so a successor must wait for the lease to go.
//
// `takesOverSocketMain`: the photo is of the station itself, and a socket
// photo may be standing in for it. That stand-in gives way (issue #191): the
// socket photo keeps its own link, the station gets the photo of the station.
//
// `expect` (with `force`): the live main photo the caller saw. Another one
// there now (another moderator chose it meanwhile) is not replaced.
async function claimTarget(
  env: PublishEnv, target: string, stationId: string, photoId: string, userId: string, now: string,
  takesOverSocketMain = false, force = false, expect?: string,
): Promise<Claim | null> {
  const r = await db(env).prepare(
    `INSERT OR IGNORE INTO selections (target, station_id, photo_id, chosen_by, chosen_at) VALUES (?, ?, ?, ?, ?)`,
  ).bind(target, stationId, photoId, userId, now).run();
  if (r.meta.changes === 1) return { target, chosenAt: now, prior: null };
  const abandoned = new Date(Date.parse(now) - CLAIM_TTL_MS).toISOString();
  const prior = await db(env).prepare(
    `SELECT photo_id, chosen_by, chosen_at, lost_at, published_at, credit_pending FROM selections
      WHERE target = ? AND published_at IS NULL
        AND ((lost_at IS NOT NULL AND credit_pending = 0) OR (lost_at IS NULL AND chosen_at < ?))
        AND ${RECLAIMABLE_SQL}`,
  ).bind(target, abandoned).first<NonNullable<Claim['prior']>>();
  if (prior) {
    // credit_pending is rechecked here, not only in the SELECT: a credit
    // change (or its cleanup) may have reserved the row in between.
    const u = await db(env).prepare(
      `UPDATE selections SET photo_id = ?, chosen_by = ?, chosen_at = ?, published_at = NULL, lost_at = NULL, credit_pending = 0
        WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS ? AND published_at IS NULL AND credit_pending = 0
          AND ${RECLAIMABLE_SQL}`,
    ).bind(photoId, userId, now, target, prior.photo_id, prior.chosen_at, prior.lost_at).run();
    return u.meta.changes === 1 ? { target, chosenAt: now, prior } : null;
  }
  if (force) {
    // A moderator replacing a live main: the same lease, so an approval and a
    // choice of the same target cannot write its images at the same time.
    const live = await db(env).prepare(
      `SELECT photo_id, chosen_by, chosen_at, lost_at, published_at, credit_pending FROM selections
        WHERE target = ? AND published_at IS NOT NULL AND lost_at IS NULL`,
    ).bind(target).first<NonNullable<Claim['prior']>>();
    // The UPDATE below compares photo_id too, so the check holds at the write.
    if (!live || (expect !== undefined && live.photo_id !== expect)) return null;
    const u = await db(env).prepare(
      `UPDATE selections SET photo_id = ?, chosen_by = ?, chosen_at = ?, published_at = NULL, lost_at = NULL, credit_pending = 0
        WHERE target = ? AND photo_id = ? AND chosen_at = ? AND published_at IS NOT NULL AND lost_at IS NULL`,
    ).bind(photoId, userId, now, target, live.photo_id, live.chosen_at).run();
    return u.meta.changes === 1 ? { target, chosenAt: now, prior: live } : null;
  }
  if (!takesOverSocketMain) return null;
  // The live main is a socket photo's stand-in: only one that is still
  // published, and still the socket photo the read saw.
  const standing = await db(env).prepare(
    `SELECT sel.photo_id, sel.chosen_by, sel.chosen_at, sel.lost_at, sel.published_at, sel.credit_pending
       FROM selections sel JOIN photos ph ON ph.id = sel.photo_id
      WHERE sel.target = ? AND sel.published_at IS NOT NULL AND sel.lost_at IS NULL AND ph.evse_compact IS NOT NULL`,
  ).bind(target).first<NonNullable<Claim['prior']>>();
  if (!standing) return null;
  const swap = await db(env).prepare(
    `UPDATE selections SET photo_id = ?, chosen_by = ?, chosen_at = ?, published_at = NULL, lost_at = NULL, credit_pending = 0
      WHERE target = ? AND photo_id = ? AND chosen_at = ? AND published_at IS NOT NULL AND lost_at IS NULL`,
  ).bind(photoId, userId, now, target, standing.photo_id, standing.chosen_at).run();
  return swap.meta.changes === 1 ? { target, chosenAt: now, prior: standing } : null;
}

// Undoes a claim after a failed copy: a new row goes, a row taken over goes
// back to what it was (never published: a row is only taken over while
// published_at is NULL, and the copies just written are gone again; the one
// exception, a station main swapped from a socket photo, goes back published
// when its objects are untouched).
//
// A restored published row is only published again if its photo still is:
// a photo removed while the copies waited must keep pointing here, with
// lost_at NULL, so hideCopies and reconcile (src/takedown.ts) delete its
// station objects. Its credit_pending is set, since the credit may have
// changed meanwhile and the copies still carry the old XMP.
async function releaseClaim(
  env: PublishEnv, { target, chosenAt, prior }: Claim, photoId: string,
  opts: { publishedIntact?: boolean } = {},
): Promise<void> {
  let lostAt = prior?.lost_at ?? null;
  let publishedAt = prior?.published_at ?? null;
  let creditPending = prior?.credit_pending ?? 0;
  let restoredChosenAt = prior?.chosen_at ?? chosenAt;
  if (prior && publishedAt !== null) {
    if (opts.publishedIntact === false) {
      // Some object was written over and then deleted: do not claim to be
      // published, and do not mark it lost, or the cleanup would skip it.
      publishedAt = null;
    } else {
      const still = await db(env).prepare('SELECT status FROM photos WHERE id = ?')
        .bind(prior.photo_id).first<{ status: string }>().catch(() => null);
      // A removal of the incoming photo under this claim deletes the target's
      // objects (hideCopies), so the prior's copies may be gone too.
      const incoming = await db(env).prepare('SELECT status FROM photos WHERE id = ?')
        .bind(photoId).first<{ status: string }>().catch(() => null);
      if (still?.status === 'published' && incoming?.status === 'published') creditPending = 1;
      else publishedAt = null;
    }
    // Demoted from published to neither published nor lost, the row would
    // look like a fresh claim of the prior photo: make it an abandoned one,
    // so a repair is not refused as stale and «Sem foto principal» shows it.
    if (publishedAt === null && lostAt === null) restoredChosenAt = new Date(0).toISOString();
  }
  const undo = prior
    ? db(env).prepare(
      `UPDATE selections SET photo_id = ?, chosen_by = ?, chosen_at = ?, lost_at = ?, published_at = ?, credit_pending = ?,
              cleanup_at = NULL, cleanup_by = NULL
        WHERE target = ? AND photo_id = ? AND chosen_at = ?`,
    ).bind(prior.photo_id, prior.chosen_by, restoredChosenAt, lostAt, publishedAt, creditPending, target, photoId, chosenAt)
    : db(env).prepare('DELETE FROM selections WHERE target = ? AND photo_id = ? AND chosen_at = ?').bind(target, photoId, chosenAt);
  await undo.run().catch(warn(`publish: undo the claim on ${target}`));
}

// The photo the target's selection names now (null: none), to fence a
// publisher's writes against a takedown or a successor taking the row.
async function ownerOf(env: PublishEnv, target: string): Promise<string | null> {
  const row = await db(env).prepare('SELECT photo_id FROM selections WHERE target = ?')
    .bind(target).first<{ photo_id: string }>();
  return row?.photo_id ?? null;
}

// Whether this claim still owns its target: no takedown marked it lost and no
// successor took it over.
async function ownsClaim(env: PublishEnv, c: Claim, photoId: string): Promise<boolean> {
  const row = await db(env).prepare(
    `SELECT 1 AS x FROM selections
      WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS NULL AND published_at IS NULL`,
  ).bind(c.target, photoId, c.chosenAt).first();
  return Boolean(row);
}

// What the target's three keys hold. Read before the last look at the claim, so
// writeOver only writes over what was there while the target was ours: a
// publisher held up between the two must not write over a later one's files. The
// same photo may have others by then: a moderator blurred it (src/blur.ts), and
// ours are the original.
const etagsOf = (pictures: PublicBucket, target: string) =>
  Promise.all(SIZES.map(async (size) => (await pictures.head(`${target}${size.suffix}.jpg`))?.etag));
async function writeOver(pictures: PublicBucket, key: string, bytes: Uint8Array, etag: string | undefined): Promise<void> {
  const put = await pictures.put(key, bytes, {
    httpMetadata: { contentType: 'image/jpeg', cacheControl: CACHE_CONTROL },
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' },
  });
  if (put === null) throw new Error(`publish: ${key} changed meanwhile`);
}

// Takes the copies this claim wrote out again. R2 has no conditional delete, so
// the row goes under the cleanup lease first (lost, credit_pending = 1, as in
// src/credit.ts): until it is given back nobody can claim the target, and no
// newer files can land under a delete still on its way. False: the row is not
// ours any more, nor what is there. 'failed': the delete or its purge is still
// owed; the lease stays, and the credit cron (finishRetire) ends it. 'lost' and
// 'live': clean, and what the row was before; the lease is then the caller's to
// end, with releaseClaim or endLease.
async function dropCopies(
  env: PublishEnv, c: Claim, photoId: string, keys: string[], fetcher: Fetch, now: Date,
): Promise<false | 'failed' | 'lost' | 'live'> {
  const row = await db(env).prepare('SELECT lost_at FROM selections WHERE target = ? AND photo_id = ? AND chosen_at = ?')
    .bind(c.target, photoId, c.chosenAt).first<{ lost_at: string | null }>().catch(() => null);
  if (!row) return false;
  const by = crypto.randomUUID();
  // lost_at compared too: it is what tells the caller how to end the lease.
  const leased = await db(env).prepare(
    `UPDATE selections SET lost_at = COALESCE(lost_at, ?), published_at = NULL, credit_pending = 1, cleanup_at = ?, cleanup_by = ?
      WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS ?
        AND (lost_at IS NULL OR credit_pending = 0)`,
  ).bind(now.toISOString(), now.toISOString(), by, c.target, photoId, c.chosenAt, row.lost_at).run().catch(() => null);
  if (!leased || leased.meta.changes === 0) return false;
  try {
    await (env.PICTURES as PublicBucket).delete(keys);
    // After the delete: a request during our writes may have cached them.
    const urls = pictureUrls(c.target);
    if (await purge(env, urls, fetcher) !== null) await queuePurge(env, urls, now);
  } catch (err) {
    warn(`publish: take out the copies of ${photoId}`)(err);
    await db(env).prepare('UPDATE selections SET cleanup_at = NULL, cleanup_by = NULL WHERE target = ? AND cleanup_by = ?')
      .bind(c.target, by).run().catch(warn(`publish: the cleanup of ${c.target}`));
    return 'failed';
  }
  return row.lost_at === null ? 'live' : 'lost';
}
// The target stays without a main photo, as the takedown that lost it left it.
const endLease = (env: PublishEnv, c: Claim, photoId: string) => db(env).prepare(
  `UPDATE selections SET credit_pending = 0, cleanup_at = NULL, cleanup_by = NULL
    WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS NOT NULL AND credit_pending = 1`,
).bind(c.target, photoId, c.chosenAt).run().catch(warn(`publish: end the cleanup of ${c.target}`));

// Whether a target of this photo is in someone's hands: claimed and not yet
// published (an abandoned claim does not count, publishMain takes it over), or
// under the cleanup lease.
export const unsettledMain = async (env: PublishEnv, photoId: string, now: Date): Promise<boolean> =>
  (await db(env).prepare(
    `SELECT 1 AS x FROM selections WHERE photo_id = ?
        AND ((lost_at IS NULL AND published_at IS NULL AND chosen_at >= ?) OR (lost_at IS NOT NULL AND credit_pending = 1)) LIMIT 1`,
  ).bind(photoId, new Date(now.getTime() - CLAIM_TTL_MS).toISOString()).first()) !== null;

// Targets this approval makes main, already claimed in `selections`. A
// target whose main photo left (lost_at set), or whose claim was abandoned,
// has no main either, so it is claimed too; one with a live main photo is
// left alone.
async function claim(env: PublishEnv, p: Approved, userId: string, now: string): Promise<Claim[]> {
  // A socket photo also stands for its station; a location's overview, for
  // its location only (src/categories.ts).
  let targets = mainTargets(p);
  // A dissolved location gets no new main photo, but keeps the one it had:
  // hidden and public again, that photo takes its link back.
  if (p.location_id && p.location_status !== 'active' && await ownerOf(env, p.location_id) !== p.id) targets = [];
  // Also after it was moved elsewhere: the link of the dissolved location stays
  // with it (src/move.ts), and no other photo can take that one.
  const { results: kept } = await db(env).prepare(
    `SELECT sel.target FROM selections sel JOIN locations l ON l.id = sel.target
      WHERE sel.photo_id = ? AND sel.lost_at IS NOT NULL AND l.status = 'dissolved'`,
  ).bind(p.id).all<{ target: string }>();
  targets = [...new Set([...targets, ...kept.map((k) => k.target)])];
  // A photo of the station in general may replace the station's main when a
  // socket photo was only standing in for it (issue #191).
  const stationPhoto = !p.location_id && p.evse_compact === null;
  const won: Claim[] = [];
  for (const target of targets) {
    const c = await claimTarget(env, target, p.station_id, p.id, userId, now, stationPhoto && target === p.station_id);
    if (c) won.push(c);
  }
  return won;
}

// Publishes an approved photo as main where its targets have none. Returns
// the targets published. On a failure the claims are released, so the next
// approval of that target can try again, and the error goes up.
// Every approval comes through here, also of a photo that becomes no main
// photo: either way the places that show it forget their cached JSON.
export async function publishMain(
  env: PublishEnv, photoId: string, userId: string, fetcher: Fetch = fetch, now = new Date(),
): Promise<string[]> {
  try {
    return await publishMainNow(env, photoId, userId, fetcher, now);
  } finally {
    await forgetPhoto(env, photoId, fetcher);
  }
}

async function publishMainNow(
  env: PublishEnv, photoId: string, userId: string, fetcher: Fetch, now: Date,
): Promise<string[]> {
  if (!env.PICTURES || !env.STAGING) return [];
  const p = await db(env).prepare(
    // Any station with a public page, whatever its source. A plate is the main
    // photo of nothing, but may still have a dissolved location's link (claim).
    `SELECT p.id, p.station_id, p.evse_compact, p.location_id, p.part, p.kind, p.credit, p.panoramax_id, l.status AS location_status
       FROM photos p JOIN stations s ON s.id = p.station_id
        AND s.status IN ${PUBLIC_SQL}
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = ? AND p.status = 'published' AND p.origin = 'olhaoposto'`,
  ).bind(photoId).first<Approved>();
  if (!p) return [];
  const claims = await claim(env, p, userId, now.toISOString());
  if (claims.length === 0) return [];
  const pictures = env.PICTURES as PublicBucket;
  const staging = env.STAGING as unknown as StagingBucket;
  const written: string[] = [];
  const touched = new Set<string>();
  const done: string[] = [];
  try {
    const bytes: Record<string, Uint8Array> = {};
    for (const size of SIZES) {
      if (size.staged) {
        const obj = await staging.get(`${p.id}/${size.staged}.jpg`);
        if (!obj) throw new Error(`staging ${size.staged} missing`);
        bytes[size.suffix] = new Uint8Array(await obj.arrayBuffer());
      } else {
        // The private copy; a photo sent before the galleries has it only on
        // Panoramax, without the EXIF Panoramax writes (src/galleries.ts).
        const full = await fullBytes(env, fetcher, p);
        if (!full) throw new Error('2048 px file missing');
        bytes[size.suffix] = full;
      }
    }
    const packet = xmpPacket({ author: p.credit ?? 'olh\'o\'posto', photoId: p.id });
    const nowIso = now.toISOString();
    for (const c of claims) {
      // A takedown (or a successor, once it marked the row lost) may have
      // taken the target while the bytes were loading: write nothing then.
      const etags = await etagsOf(pictures, c.target);
      if (!(await ownsClaim(env, c, p.id))) continue;
      const keys: string[] = [];
      touched.add(c.target);
      for (const [i, size] of SIZES.entries()) {
        const key = `${c.target}${size.suffix}.jpg`;
        await writeOver(pictures, key, withXmp(bytes[size.suffix], packet), etags[i]);
        keys.push(key);
        written.push(key);
      }
      // Only while the photo is still published (PUBLISHED_SQL): a hide that
      // ran entirely between the read above and the claim found no row of
      // ours to clear, so this commit is the last place to notice it.
      const committed = await db(env).prepare(
        `UPDATE selections SET published_at = ?
          WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS NULL AND published_at IS NULL
            AND ${PUBLISHED_SQL}`,
      ).bind(nowIso, c.target, p.id, c.chosenAt).run();
      if (committed.meta.changes > 0) {
        done.push(c.target);
        continue;
      }
      // A takedown marked it lost after our writes, or hid the photo before our
      // claim existed: take the objects out either way.
      const dropped = await dropCopies(env, c, p.id, keys, fetcher, now);
      if (dropped === 'lost') await endLease(env, c, p.id);
      // Hidden before the claim: no takedown will clear this row, so the claim
      // goes back.
      else if (dropped === 'live') await releaseClaim(env, c, p.id, { publishedIntact: false });
      else if (dropped === false) {
        // A successor, or a newer generation of this photo, owns the row.
        const owner = await ownerOf(env, c.target).catch(() => null);
        // Our writes sit on a successor's keys: publish its photo again.
        if (owner && owner !== p.id) await chooseMain(env, c.target, owner, userId, fetcher, now).catch(() => {});
      }
    }
    // A station main swapped from its socket photo's stand-in was live in the
    // edge cache: purge it, or queue it, as chooseMain does (issue #191).
    for (const c of claims) {
      if (!done.includes(c.target) || !c.prior?.published_at) continue;
      const urls = pictureUrls(c.target);
      const cacheError = await purge(env, urls, fetcher).catch((err) => String(err));
      if (cacheError !== null) await queuePurge(env, urls, now).catch(() => {});
    }
    return done;
  } catch (err) {
    for (const c of claims) {
      const keys = written.filter((k) => k.startsWith(`${c.target}.`));
      // A cache may already hold what was written before the failure, so its
      // purge goes with the delete.
      const dropped = keys.length ? await dropCopies(env, c, p.id, keys, fetcher, now) : 'live';
      if (dropped === 'live' || dropped === 'lost') await releaseClaim(env, c, p.id, { publishedIntact: !touched.has(c.target) });
    }
    throw err;
  }
}

// Choose (or replace) the main photo of a target. Trusted or moderator only
// (enforced by the caller). Copies the three sizes over the existing keys and
// purges the cache. Returns the targets published. Also how a target that
// lost its main photo gets the next one: never on its own, always chosen by
// a moderator (src/mains.ts), since the next photo may not be one anyone
// would pick.
export interface Chosen {
  // Empty when the photo cannot be the main photo of that target.
  targets: string[];
  // The edge still serves the old copies: the purge failed and is queued.
  cachePending: boolean;
  // Why the purge failed: "not configured" or Cloudflare's own error codes,
  // never the token. Moderators see it, so a broken secret is found without
  // the Worker logs.
  cacheError?: string;
  // reserve only: the target had a live main photo, or another caller won it.
  stale?: boolean;
}

// `reserve`: only for a target without a live main photo (the «Sem
// principal» page). The target is claimed before the copies, like an
// approval, so two moderators cannot both fill it; the other gets `stale`.
// `replaces`: the main photo the caller saw leaving (the place manager's
// successor). A different live main photo there now stays, and the caller
// gets `stale`; a target left without one is filled.
export async function chooseMain(
  env: PublishEnv, target: string, photoId: string, userId: string,
  fetcher: Fetch = fetch, now = new Date(), opts: { reserve?: boolean; replaces?: string } = {},
): Promise<Chosen> {
  const none: Chosen = { targets: [], cachePending: false };
  if (!env.PICTURES || !env.STAGING || !STATION_ID.test(target)) return none;
  const p = await db(env).prepare(
    // Any station with a public page, whatever its source.
    `SELECT p.id, p.station_id, p.evse_compact, p.location_id, p.part, p.credit, p.panoramax_id, l.status AS location_status
       FROM photos p JOIN stations s ON s.id = p.station_id
        AND s.status IN ${PUBLIC_SQL}
       LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.id = ? AND p.status = 'published' AND p.origin = 'olhaoposto' AND p.kind = 'photo'`,
  ).bind(photoId).first<Approved>();
  // A rating plate is never a main photo (kind = 'plate').
  // The target comes from the photo, not from its shape: a compact EVSE code
  // (PTEZCEAMD000511) also passes STATION_ID. A station takes only a photo of
  // the station in general; a socket, only a photo of that socket.
  if (!p) return none;
  const stationId = p.station_id;
  // A location takes only an overview of that location, and only while it
  // is active: a dissolved one keeps the main photo it had.
  const ok = p.location_id ? p.location_status === 'active' && mainTargets({ ...p, kind: 'photo' }).includes(target)
    : p.evse_compact ? target === p.evse_compact : target === p.station_id;
  if (!ok) return none;
  // The same lease as an approval (claimTarget): the copies below are not
  // written at the same time as another publish of this target. `reserve`
  // keeps its rule, only filling a target without a live main photo.
  const reserved = await claimTarget(env, target, stationId, photoId, userId, now.toISOString(), false, !opts.reserve, opts.replaces);
  if (!reserved) return { ...none, stale: true };

  const targets = [target];
  const pictures = env.PICTURES as PublicBucket;
  const staging = env.STAGING as unknown as StagingBucket;
  const written: string[] = [];
  try {
    const bytes: Record<string, Uint8Array> = {};
    for (const size of SIZES) {
      if (size.staged) {
        const obj = await staging.get(`${p.id}/${size.staged}.jpg`);
        if (!obj) throw new Error(`staging ${size.staged} missing`);
        bytes[size.suffix] = new Uint8Array(await obj.arrayBuffer());
      } else {
        // The private copy; a photo sent before the galleries has it only on
        // Panoramax, without the EXIF Panoramax writes (src/galleries.ts).
        const full = await fullBytes(env, fetcher, p);
        if (!full) throw new Error('2048 px file missing');
        bytes[size.suffix] = full;
      }
    }
    const packet = xmpPacket({ author: p.credit ?? 'olh\'o\'posto', photoId: p.id });
    // A takedown or a successor may have taken the target while loading.
    const etags = await etagsOf(pictures, target);
    if (!(await ownsClaim(env, reserved, photoId))) return { ...none, stale: true };
    for (const t of targets) {
      for (const [i, size] of SIZES.entries()) {
        const key = `${t}${size.suffix}.jpg`;
        await writeOver(pictures, key, withXmp(bytes[size.suffix], packet), etags[i]);
        written.push(key);
      }
    }
    const nowIso = now.toISOString();
    const committed = await db(env).prepare(
      `UPDATE selections SET published_at = ?, credit_pending = 0
        WHERE target = ? AND photo_id = ? AND chosen_at = ? AND lost_at IS NULL AND published_at IS NULL
          AND ${PUBLISHED_SQL}`,
    ).bind(nowIso, target, photoId, reserved.chosenAt).run();
    if (!(committed.meta.changes > 0)) {
      // Lost the row to a takedown or a successor, or the photo was hidden
      // before the claim (PUBLISHED_SQL): drop our copies only while the row
      // still holds our generation; otherwise they may be theirs. When that
      // fails the lease stays, and the credit cron ends it.
      const dropped = await dropCopies(env, reserved, photoId, written, fetcher, now);
      if (dropped === 'live' || dropped === 'lost') await releaseClaim(env, reserved, photoId, { publishedIntact: false });
      return { ...none, stale: true };
    }

    // Purge the cache for the three keys. Without it the edge keeps the old
    // photo for up to 30 days, under the new credit: a failure is queued for
    // the cron (drainPurgeQueue) and told to the caller.
    const urls = targets.flatMap(pictureUrls);
    const cacheError = await purge(env, urls, fetcher).catch((err) => String(err));
    if (cacheError !== null) await queuePurge(env, urls, now).catch(warn(`publish: queue the purge for ${photoId}`));
    // The JSON of the places that show it (src/placecache.ts), apart: those
    // copies expire in minutes, so a failure there is not queued.
    await forgetPhoto(env, photoId, fetcher);

    // +2 for the author when the replaced main photo was over 12 months old.
    // From the claim's prior, not an earlier read: a reserve claim fills a gap
    // (prior published_at NULL) and is no refresh.
    if (reserved.prior && reserved.prior.photo_id !== photoId) {
      await awardRefresh(env.DB as unknown as PointsDb, photoId, reserved.prior.published_at, now).catch(() => false);
    }
    return cacheError === null ? { targets, cachePending: false } : { targets, cachePending: true, cacheError };
  } catch (err) {
    const dropped = written.length ? await dropCopies(env, reserved, photoId, written, fetcher, now) : 'live';
    if (dropped === 'live' || dropped === 'lost') await releaseClaim(env, reserved, photoId, { publishedIntact: written.length === 0 });
    throw err;
  }
}

// The three public URLs of a target on pictures.*.
export const pictureUrls = (target: string) =>
  SIZES.map((size) => `${PICTURES}/${encodeURIComponent(target)}${size.suffix}.jpg`);

// Purges URLs from the zone's edge cache. False when the secrets are missing
// or Cloudflare says no: the caller decides whether that matters (a takedown
// records it, since the Cache Rule keeps a 200 for 30 days).
// Each failure goes to the Worker's logs with Cloudflare's own error codes
// (never the token), the one place that says why.
export async function purgeUrls(env: PublishEnv, files: string[], fetcher: Fetch): Promise<boolean> {
  return (await purge(env, files, fetcher)) === null;
}

// null when Cloudflare accepted the purge, otherwise why not.
async function purge(env: PublishEnv, files: string[], fetcher: Fetch): Promise<string | null> {
  if (files.length === 0) return null;
  let error: string;
  if (!env.CF_ZONE_ID || !env.CF_CACHE_PURGE_TOKEN) {
    error = 'not configured: CF_ZONE_ID or CF_CACHE_PURGE_TOKEN missing';
  } else {
    try {
      const r = await fetcher(`https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/purge_cache`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.CF_CACHE_PURGE_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      if (r.ok) return null;
      const body = await r.json().catch(() => null) as { errors?: { code?: number; message?: string }[] } | null;
      const why = (body?.errors ?? []).map((e) => `${e.code ?? '?'} ${e.message ?? ''}`.trim()).join('; ');
      error = `HTTP ${r.status}${why ? `: ${why}` : ''}`;
    } catch (err) {
      error = `request failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  console.error(`cache purge failed (${files.length} URLs): ${error}`);
  return error.slice(0, 500);
}

export async function queuePurge(env: PublishEnv, urls: string[], now: Date): Promise<void> {
  for (const url of urls) {
    await db(env).prepare(`INSERT OR IGNORE INTO purge_queue (url, queued_at) VALUES (?, ?)`)
      .bind(url, now.toISOString()).run();
  }
}

// Cloudflare takes up to 100 URLs per purge request on every plan.
export const PURGE_BATCH = 100;

// Retries the queued purges (the cron). A URL leaves the queue only once
// Cloudflare accepted its purge; until then it keeps the last error, for the
// logs and for whoever looks at the table. Returns how many were purged.
// A refused batch goes to the back of the queue (queued_at = now): Cloudflare
// refuses a whole batch for one bad URL, and with the old queued_at the same
// oldest batch came back first on every run, so the URLs behind it never got
// a turn. Nothing is dropped: the edge copy lives 30 days.
export async function drainPurgeQueue(env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<number> {
  const { results } = await db(env).prepare(`SELECT url FROM purge_queue ORDER BY queued_at, url LIMIT ?`)
    .bind(PURGE_BATCH).all<{ url: string }>();
  if (!results.length) return 0;
  const urls = results.map((r) => r.url);
  const error = await purge(env, urls, fetcher);
  // One batch, not a query per URL: Workers Free allows 50 D1 queries per
  // invocation and a batch counts as one, so a full queue no longer runs the
  // cron out of them. Same rows written. One statement per URL, as a single
  // UPDATE ... IN would need 101 binds, over D1's 100.
  const D = env.DB as D1Database;
  await D.batch(urls.map((url) => (error === null
    ? D.prepare(`DELETE FROM purge_queue WHERE url = ?`).bind(url)
    : D.prepare(`UPDATE purge_queue SET attempts = attempts + 1, last_error = ?, queued_at = ? WHERE url = ?`)
      .bind(error, now.toISOString(), url))));
  return error === null ? urls.length : 0;
}
