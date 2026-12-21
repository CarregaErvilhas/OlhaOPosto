// What a merge leaves for the Worker (Docs/arquitetura.md, *Postos
// em construção*). The import runs in GitHub Actions and only writes to D1
// (src/merge.ts), so two steps wait for the cron, which can reach R2 and
// Panoramax:
//
// 1. A station that took the photos of another and has no main photo gets the
//    one that was the other's main, or else the first approved, as an approval
//    would have done (src/publish.ts). The same for any station that never had
//    a main photo although a photo of it is published (approved before every
//    station could have one). A station whose main photo was lost has a
//    `selections` row and is left to a moderator, as always (src/mains.ts).
// 2. The OlhaOPosto|site tag on Panoramax still says the old id: swapped for
//    the NAP id, then photos.site_tag_old is cleared (like the credit tags in
//    src/credit.ts). A photo whose socket the new station does not have is now
//    a photo of the station in general (src/merge.ts): the socket's tag goes too.
//
// Small batches: the cron shares the 50 external requests of the Free plan
// with the takedowns and the credits.
import { PANORAMAX_URL } from './photos.ts';
import { publishMain, type PublishEnv } from './publish.ts';
import { failed } from './tasks.ts';
import { PUBLIC_SQL } from './types.ts';
import { EVSE_TAG, SITE_TAG } from './galleries.ts';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
interface Stmt {
  bind(...values: unknown[]): Stmt;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
const db = (env: PublishEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

export { SITE_TAG };
export const MAIN_BATCH = 1;
// Stations tried per run before giving up until the next one (failures cost
// a few requests each), and the cron period the start rotates with.
export const MAIN_TRIES = 3;
const CRON_MS = 6 * 3_600_000;
export const SITE_TAG_BATCH = 5;

// Step 1. Returns the stations that got a main photo.
export async function publishMissingMains(env: PublishEnv, fetcher: Fetch = fetch, now = new Date()): Promise<string[]> {
  const { results } = await db(env).prepare(
    `SELECT p.id, p.station_id, COALESCE(p.approved_by, p.uploader_id) AS by
       FROM photos p JOIN stations s ON s.id = p.station_id AND s.status IN ${PUBLIC_SQL}
      WHERE p.status = 'published' AND p.origin = 'olhaoposto' AND p.kind = 'photo'
        AND p.evse_compact IS NULL AND p.location_id IS NULL AND p.panoramax_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM selections sel WHERE sel.target = p.station_id)
      ORDER BY EXISTS (SELECT 1 FROM selections m WHERE m.photo_id = p.id AND m.published_at IS NOT NULL AND m.lost_at IS NULL) DESC,
               p.approved_at, p.id`,
  ).all<{ id: string; station_id: string; by: string | null }>();
  const first = new Map<string, { id: string; by: string | null }>();
  for (const r of results) if (!first.has(r.station_id) && r.by) first.set(r.station_id, r);
  // A photo that cannot be published (its staged or full-size copy gone)
  // leaves no selection and stays first. So each run starts further along the
  // list and tries a few stations, and one broken photo never holds the batch.
  const queue = [...first];
  const start = queue.length ? Math.floor(now.getTime() / CRON_MS) % queue.length : 0;
  const order = [...queue.slice(start), ...queue.slice(0, start)];
  const done: string[] = [];
  for (const [station, p] of order.slice(0, MAIN_TRIES)) {
    if (done.length >= MAIN_BATCH) break;
    const targets = await publishMain(env, p.id, p.by!, fetcher, now).catch(failed<string[]>(`publishMain ${p.id}`, [], console.warn));
    if (targets.includes(station)) done.push(station);
    else console.warn(`publishMissingMains: ${station} (photo ${p.id}) not published`);
  }
  return done;
}

// Step 2. Deleting the new value before adding it makes a retry after a lost
// reply harmless (Panoramax refuses a duplicate tag).
export async function syncSiteTags(env: PublishEnv, fetcher: Fetch = fetch): Promise<number> {
  const d = db(env);
  // Gone from Panoramax, or back where it was: nothing to swap.
  await d.prepare(
    `UPDATE photos SET site_tag_old = NULL
      WHERE site_tag_old IS NOT NULL AND (status IN ('failed', 'removed') OR site_tag_old = station_id)`,
  ).run();
  if (!env.PANORAMAX_TOKEN) return 0;
  const { results } = await d.prepare(
    `SELECT id, panoramax_id, station_id, site_tag_old, evse_compact FROM photos
      WHERE site_tag_old IS NOT NULL AND panoramax_id IS NOT NULL AND status IN ('pending', 'published', 'hidden')
      ORDER BY created_at LIMIT ?`,
  ).bind(SITE_TAG_BATCH).all<{ id: string; panoramax_id: string; station_id: string; site_tag_old: string; evse_compact: string | null }>();
  const base = env.PANORAMAX_URL ?? PANORAMAX_URL;
  for (const p of results) {
    // Which socket it had is no longer in the row, so every code of the old
    // station goes (its sockets stay in D1): deleting a tag that is not there
    // does nothing.
    const { results: sockets } = p.evse_compact ? { results: [] } : await d.prepare(
      'SELECT DISTINCT evse_id FROM evses WHERE station_id = ? AND evse_id IS NOT NULL',
    ).bind(p.site_tag_old).all<{ evse_id: string }>();
    const r = await fetcher(`${base}/api/pictures/${encodeURIComponent(p.panoramax_id)}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${env.PANORAMAX_TOKEN}`, 'user-agent': 'OlhaOPosto', 'content-type': 'application/json' },
      body: JSON.stringify({
        semantics: [
          { action: 'delete', key: SITE_TAG, value: p.site_tag_old },
          { action: 'delete', key: SITE_TAG, value: p.station_id },
          { action: 'add', key: SITE_TAG, value: p.station_id },
          ...sockets.map((e) => ({ action: 'delete', key: EVSE_TAG, value: e.evse_id })),
        ],
      }),
    }).catch((err) => { console.warn(`afterMerges: site tag of ${p.id}:`, String(err)); return null; });
    // 404: the picture is gone, nothing left to tag. Only clear the value
    // just swapped: a second merge meanwhile leaves the new one.
    if (r && (r.ok || r.status === 404)) {
      await d.prepare('UPDATE photos SET site_tag_old = NULL WHERE id = ? AND site_tag_old = ? AND station_id = ?')
        .bind(p.id, p.site_tag_old, p.station_id).run();
    }
  }
  return results.length;
}

// Both, one after the other, from the cron (src/index.ts).
export async function afterMerges(env: PublishEnv, fetcher: Fetch = fetch): Promise<void> {
  await publishMissingMains(env, fetcher).catch(failed<string[]>('publishMissingMains', []));
  await syncSiteTags(env, fetcher).catch(failed('syncSiteTags', 0));
}
