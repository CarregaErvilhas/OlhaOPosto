// Pure part of scripts/galleries.ts: which photos sent before the galleries
// move where, and the SQL that records it (Docs/arquitetura.md, *Galerias no
// Panoramax*).
import {
  galleryOf, placeGallery, type GalleryEnv, type GalleryKey, type GalleryKind, type GalleryPhoto,
} from '../../src/galleries.ts';
import { PANORAMAX_URL } from '../../src/pages.ts';
import { sqlValue } from './stations.ts';

// The photos of our own on Panoramax whose upload set is no gallery: each
// photo sent before the galleries has a one-photo set of its own. With the
// position of the place it belongs to (its location, else its station) and
// the EVSE code of its socket, for the tags.
export const LEGACY_SQL = `
  SELECT p.id, p.station_id, p.evse_compact, p.kind, p.location_id, p.part, p.credit, p.taken_at, p.created_at,
         p.status, p.panoramax_set, p.panoramax_id,
         (SELECT e.evse_id FROM evses e WHERE e.station_id = p.station_id AND e.evse_compact = p.evse_compact LIMIT 1) AS evse_id,
         COALESCE(l.lat, s.lat) AS lat, COALESCE(l.lon, s.lon) AS lon
    FROM photos p JOIN stations s ON s.id = p.station_id
    LEFT JOIN locations l ON l.id = p.location_id
   WHERE p.origin = 'olhaoposto' AND p.status IN ('published', 'hidden')
     AND p.panoramax_id IS NOT NULL AND p.panoramax_set IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM galleries g WHERE g.upload_set = p.panoramax_set)
   ORDER BY p.approved_at, p.id`;

export const GALLERIES_SQL = 'SELECT kind, ref, upload_set, lat, lon FROM galleries';

export interface LegacyRow extends GalleryPhoto {
  status: string;
  panoramax_set: string;
  panoramax_id: string;
  evse_id: string | null;
  lat: number | null;
  lon: number | null;
}
export interface GalleryRow { kind: GalleryKind; ref: string; upload_set: string; lat: number; lon: number }
export interface NewGallery { key: GalleryKey; lat: number; lon: number }
export interface Move { photo: LegacyRow; key: GalleryKey }
export interface Plan {
  moves: Move[];
  // Galleries to make, in the order the moves first need them.
  create: NewGallery[];
  // Hidden photos (a removal request): moving one would make it public for a
  // few seconds, so they stay where they are until a moderator decides.
  hidden: LegacyRow[];
  // Without a position (their station or location lost it): left alone.
  lost: LegacyRow[];
}

const keyOf = (k: GalleryKey) => `${k.kind}:${k.ref}`;

export function plan(rows: LegacyRow[], galleries: GalleryRow[]): Plan {
  const out: Plan = { moves: [], create: [], hidden: [], lost: [] };
  const known = new Set(galleries.map((g) => keyOf(g)));
  const taken = galleries.map((g) => ({ lat: g.lat, lon: g.lon }));
  for (const r of rows) {
    if (r.status !== 'published') {
      out.hidden.push(r);
      continue;
    }
    const key = galleryOf(r);
    if (!known.has(keyOf(key))) {
      if (r.lat == null || r.lon == null) {
        out.lost.push(r);
        continue;
      }
      const at = placeGallery({ lat: r.lat, lon: r.lon }, taken);
      out.create.push({ key, ...at });
      known.add(keyOf(key));
      taken.push(at);
    }
    out.moves.push({ photo: r, key });
  }
  return out;
}

export function insertGallery(g: NewGallery, uploadSet: string, at: string): string {
  const v = [g.key.kind, g.key.ref, uploadSet, g.lat, g.lon, at].map(sqlValue).join(', ');
  return `INSERT INTO galleries (kind, ref, upload_set, lat, lon, created_at) VALUES (${v}) ON CONFLICT (kind, ref) DO NOTHING;`;
}

// Only while the row still names the same picture: a photo removed or moved
// meanwhile keeps what the Worker wrote.
export function photoInGallery(photoId: string, pictureId: string, uploadSet: string): string {
  return `UPDATE photos SET panoramax_set = ${sqlValue(uploadSet)} WHERE id = ${sqlValue(photoId)} AND panoramax_id = ${sqlValue(pictureId)};`;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// Panoramax deletes a picture's files in a background job keyed by the
// picture id, after the row is gone. A picture sent again with the same id
// before that job ran would lose its files to it, so wait until no delete
// job is left (panoramax/tests/test_galleries.py checks the route and the
// task name). Throws after the timeout.
export async function waitForDeletes(
  env: GalleryEnv, fetcher: Fetch, opts: { timeoutMs?: number; everyMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const every = opts.everyMs ?? 2000;
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  for (;;) {
    const r = await fetcher(`${env.PANORAMAX_URL ?? PANORAMAX_URL}/api/jobs/stats`, {
      headers: { authorization: `Bearer ${env.PANORAMAX_TOKEN}`, 'user-agent': 'OlhaOPosto' },
    }).catch(() => null);
    const body = r?.ok ? await r.json().catch(() => null) as { jobs_groups?: { task?: string; nb_jobs?: number }[] } | null : null;
    if (body && !(body.jobs_groups ?? []).some((g) => g.task === 'delete' && (g.nb_jobs ?? 0) > 0)) return;
    if (Date.now() >= deadline) throw new Error('Panoramax still has delete jobs waiting; run the script again later');
    await sleep(every);
  }
}
