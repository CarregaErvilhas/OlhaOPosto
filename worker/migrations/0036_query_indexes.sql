-- Targeted indexes to keep every hot-path, admin and cron query off
-- full-table scans (Docs/cloudflare.md, section 4). Additive only: safe
-- with the Worker already live while the deploy applies this first.

-- Selections by photo: avoids full scans of `selections` in "Os meus envios",
-- moves, takedowns, station admin and credit updates.
CREATE INDEX selections_photo ON selections (photo_id);

-- Photos by Panoramax picture id: takedown reports, deduplication and panels.
CREATE INDEX photos_panoramax ON photos (panoramax_id)
  WHERE panoramax_id IS NOT NULL;

-- Home page recent photos: walks newest approved public non-plate photos
-- without scanning the whole `photos` table.
CREATE INDEX photos_recent ON photos (approved_at, id)
  WHERE status = 'published' AND origin = 'olhaoposto'
    AND kind <> 'plate' AND panoramax_id IS NOT NULL AND approved_at IS NOT NULL;

-- Stations missing from NAP or sourced from OSM: keeps the alert bell and
-- /admin/postos-fora-do-nap from scanning all active NAP stations.
CREATE INDEX stations_alert_candidates ON stations (id)
  WHERE status = 'missing_from_nap'
     OR (source = 'osm' AND status IN ('active', 'missing_from_osm'));

-- Filtered station listings (/postos/sem-foto and /api/v1/stations) by town
-- or operator, in keyset paging order.
CREATE INDEX stations_municipality ON stations (municipality COLLATE NOCASE, id);
CREATE INDEX stations_opc ON stations (opc COLLATE NOCASE, id);

-- Alert bell new-user count, admin users list and one-time osm_key backfill.
CREATE INDEX users_created_at ON users (created_at);
CREATE INDEX users_last_login ON users (last_login_at);
CREATE INDEX users_osm_key_null ON users (id) WHERE osm_key IS NULL;

-- Daily per-user comment report cap and 6-hour cleanup of deleted comments.
CREATE INDEX comment_reports_user ON comment_reports (user_id, reported_at);
CREATE INDEX comments_deleted ON comments (created_at) WHERE status = 'deleted';

-- Retry order for queued edge-cache purges.
CREATE INDEX purge_queue_queued ON purge_queue (queued_at, url);
