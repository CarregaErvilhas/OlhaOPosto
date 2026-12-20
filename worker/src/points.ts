// Gamification (Docs/arquitetura.md, *Pontos e ranking*): points for approved
// photos and for answers, medals from the all-time total, and the ranking.
//
// The rules:
//   approved     +2  every approved photo;
//   first_photo  +3  the first approved photo of its target (a socket, the
//                    station in general, or a location: any of its parts);
//   refresh      +2  a photo that replaces a main photo more than 12 months old;
//   answer       +1  a published comment on a station that a moderator accepted
//                    as the answer to an open question (the ones the trip game
//                    asks, src/trip.ts). Always less than a photo.
// The same person on the same target within 30 days counts once, photos and
// answers apart: a second photo there earns nothing, nor does a second answer,
// but a photo and an answer earn both. Points always go to the photo's author, never to
// the moderator who approved it. Points of a photo that is later hidden or
// removed stop counting (the ranking only adds up published photos), so a
// takedown or a cheat found later takes them away without deleting rows. An
// answer is the same: it counts while its comment is published, and is only
// awarded and dated when a moderator accepts it as an answer.

interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface PointsDb {
  prepare(sql: string): Stmt;
}

export const POINTS = { approved: 2, first_photo: 3, refresh: 2, answer: 1 } as const;
export type Reason = keyof typeof POINTS;
export const SAME_TARGET_DAYS = 30;
export const REFRESH_AGE_DAYS = 365;
const DAY = 86_400_000;

// From the all-time total, highest first.
export const MEDALS = [
  { id: 'gold', min: 200 },
  { id: 'silver', min: 50 },
  { id: 'bronze', min: 10 },
] as const;
export type Medal = (typeof MEDALS)[number]['id'];
export const medalFor = (total: number): Medal | null => MEDALS.find((m) => total >= m.min)?.id ?? null;

interface PhotoTarget {
  id: string;
  uploader_id: string | null;
  station_id: string;
  evse_compact: string | null;
  // A rating plate counts apart from the photos of the same station.
  kind?: string | null;
  // A location photo counts on the location, whichever station it was taken at.
  location_id?: string | null;
}

// The photos on the same target as p, as SQL on `alias` and its binds.
function sameTarget(alias: string, p: PhotoTarget): { sql: string; binds: unknown[] } {
  if (p.location_id) return { sql: `${alias}.location_id = ?`, binds: [p.location_id] };
  return {
    sql: `${alias}.station_id = ? AND ${alias}.evse_compact IS ? AND ${alias}.kind = ? AND ${alias}.location_id IS NULL`,
    binds: [p.station_id, p.evse_compact, p.kind ?? 'photo'],
  };
}

const insert = (db: PointsDb, userId: string, photoId: string, reason: Reason, now: Date) =>
  db.prepare(
    `INSERT INTO points (user_id, photo_id, points, reason, month, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6
      WHERE NOT EXISTS (SELECT 1 FROM points WHERE photo_id = ?2 AND reason = ?4)`,
  ).bind(userId, photoId, POINTS[reason], reason, now.toISOString().slice(0, 7), now.toISOString());

async function loadPhoto(db: PointsDb, photoId: string): Promise<PhotoTarget | null> {
  return db.prepare(
    `SELECT id, uploader_id, station_id, evse_compact, kind, location_id FROM photos WHERE id = ? AND status = 'published' AND origin = 'olhaoposto'`,
  ).bind(photoId).first<PhotoTarget>();
}

// Has this person already earned points on this target in the last 30 days,
// with another photo? Drives from `photos` (photos_station / photos_location,
// a few rows per target) into `points_photo` instead of scanning all points of
// a prolific uploader via `points_user`.
async function recentOnTarget(db: PointsDb, p: PhotoTarget, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - SAME_TARGET_DAYS * DAY).toISOString();
  const t = sameTarget('ph', p);
  const row = await db.prepare(
    `SELECT 1 AS hit FROM photos ph CROSS JOIN points pt ON pt.photo_id = ph.id
      WHERE ${t.sql} AND ph.id <> ? AND +pt.user_id = ? AND pt.created_at >= ?
      LIMIT 1`,
  ).bind(...t.binds, p.id, p.uploader_id, since).first<{ hit: number }>();
  return row !== null;
}

// Points for a photo that was just approved (by a moderator, or directly for
// a trusted account). Returns the reasons awarded. Safe to call twice: each
// reason is awarded once per photo.
export async function awardApproval(db: PointsDb, photoId: string, now = new Date()): Promise<Reason[]> {
  const p = await loadPhoto(db, photoId);
  if (!p?.uploader_id) return [];
  if (await recentOnTarget(db, p, now)) return [];
  const t = sameTarget('photos', p);
  const earlier = await db.prepare(
    `SELECT COUNT(*) AS n FROM photos
      WHERE ${t.sql} AND id <> ? AND status = 'published' AND origin = 'olhaoposto'`,
  ).bind(...t.binds, p.id).first<{ n: number }>();
  const reasons: Reason[] = ['approved'];
  if ((earlier?.n ?? 0) === 0) reasons.push('first_photo');
  for (const r of reasons) await insert(db, p.uploader_id, p.id, r, now).run();
  return reasons;
}

// Points for a photo that became a target's main photo in place of an older
// one. oldPublishedAt is when the replaced photo went up as main.
export async function awardRefresh(
  db: PointsDb, photoId: string, oldPublishedAt: string | null, now = new Date(),
): Promise<boolean> {
  if (!oldPublishedAt) return false;
  const age = now.getTime() - Date.parse(oldPublishedAt);
  if (!(age > REFRESH_AGE_DAYS * DAY)) return false;
  const p = await loadPhoto(db, photoId);
  if (!p?.uploader_id) return false;
  await insert(db, p.uploader_id, p.id, 'refresh', now).run();
  return true;
}

// Points for a published comment on a station that a moderator accepted as
// the answer to an open question (the caller checked that there is one).
// Locations do not earn answer points. The same person on the same station
// counts once in SAME_TARGET_DAYS, measured on the date of the earlier point
// (an answer is dated when it is accepted), unless that other answer is no
// longer published: one hidden by a moderator counts for nothing, while one
// temporarily withheld by reports still reserves the window. Drives from
// points_user_created: one person's recent answer points, to the comment each
// one belongs to.
export async function awardAnswer(db: PointsDb, commentId: string, now = new Date()): Promise<void> {
  await db.prepare(
    `INSERT INTO points (user_id, comment_id, points, reason, month, created_at)
     SELECT c.user_id, c.id, ?2, 'answer', ?3, ?4 FROM comments c
      WHERE c.id = ?1 AND c.status = 'published' AND c.station_id IS NOT NULL AND c.location_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM points pt WHERE pt.comment_id = c.id AND pt.reason = 'answer')
        AND NOT EXISTS (
          SELECT 1 FROM points pt JOIN comments o ON o.id = pt.comment_id
           WHERE pt.user_id = c.user_id AND pt.reason = 'answer' AND pt.comment_id <> c.id
             AND pt.created_at >= ?5 AND o.status IN ('published', 'reported')
             AND o.station_id IS c.station_id AND o.location_id IS NULL)`,
  ).bind(commentId, POINTS.answer, now.toISOString().slice(0, 7), now.toISOString(),
    new Date(now.getTime() - SAME_TARGET_DAYS * DAY).toISOString()).run();
}

export interface RankingRow {
  name: string;
  points: number;
  photos: number;
  medal: Medal | null;
}

// Top 50, by points of published photos and answers. The medal is always from the
// all-time total, also in the monthly ranking.
export async function ranking(db: PointsDb, period: 'month' | 'all', now = new Date()): Promise<RankingRow[]> {
  const month = now.toISOString().slice(0, 7);
  const { results } = await db.prepare(
    `SELECT COALESCE(u.pseudonym, u.osm_name) AS name,
            SUM(CASE WHEN ?1 = 'all' OR p.month = ?2 THEN p.points ELSE 0 END) AS score,
            COUNT(DISTINCT CASE WHEN p.reason = 'approved' AND (?1 = 'all' OR p.month = ?2) THEN p.photo_id END) AS photos,
            SUM(p.points) AS total
       FROM points p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN photos ph ON ph.id = p.photo_id
       LEFT JOIN comments c ON c.id = p.comment_id
      WHERE u.ranking_opt_out = 0 AND (ph.status = 'published' OR c.status = 'published')
      GROUP BY u.id
     HAVING score > 0
      ORDER BY score DESC, name ASC
      LIMIT 50`,
  ).bind(period, month).all<{ name: string; score: number; photos: number; total: number }>();
  return results.map((r) => ({
    name: r.name, points: Number(r.score), photos: Number(r.photos), medal: medalFor(Number(r.total)),
  }));
}

export interface MyPoints {
  total: number;
  month: number;
  photos: number;
  medal: Medal | null;
  optOut: boolean;
}

// The account page: a person's own points, also when they left the ranking.
export async function myPoints(db: PointsDb, userId: string, now = new Date()): Promise<MyPoints> {
  const month = now.toISOString().slice(0, 7);
  const row = await db.prepare(
    `SELECT COALESCE(SUM(p.points), 0) AS total,
            COALESCE(SUM(CASE WHEN p.month = ?2 THEN p.points ELSE 0 END), 0) AS month,
            COUNT(DISTINCT CASE WHEN p.reason = 'approved' THEN p.photo_id END) AS photos,
            (SELECT ranking_opt_out FROM users WHERE id = ?1) AS opt_out
       FROM points p
       LEFT JOIN photos ph ON ph.id = p.photo_id
       LEFT JOIN comments c ON c.id = p.comment_id
      WHERE p.user_id = ?1 AND (ph.status = 'published' OR c.status = 'published')`,
  ).bind(userId, month).first<{ total: number; month: number; photos: number; opt_out: number | null }>();
  const total = Number(row?.total ?? 0);
  return { total, month: Number(row?.month ?? 0), photos: Number(row?.photos ?? 0), medal: medalFor(total), optOut: row?.opt_out === 1 };
}

export async function setRankingOptOut(db: PointsDb, userId: string, out: boolean): Promise<void> {
  await db.prepare('UPDATE users SET ranking_opt_out = ? WHERE id = ?').bind(out ? 1 : 0, userId).run();
}
