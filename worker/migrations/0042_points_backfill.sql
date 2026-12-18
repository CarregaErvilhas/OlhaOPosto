-- Points of photos approved while approvePhoto took a successful approval for a
-- stale one: the trigger added in 0039 made D1 report 2 changes, so the photo
-- was published but awardApproval (src/points.ts) never ran. One-off repair,
-- with that function's rules at the time of each approval:
--   approved     +1  unless the same person earned points on the same target
--                    in the 30 days before (or with an earlier photo in here);
--   first_photo  +3  when no photo of the target was published before it.
-- The bounds are the two deploys, a little wide: a photo that already has its
-- points is skipped. A few hundred rows written, through indexes only.
INSERT INTO points (user_id, photo_id, points, reason, month, created_at)
WITH missed AS MATERIALIZED (
  SELECT id, uploader_id, station_id, evse_compact, kind, location_id, approved_at
    FROM photos
   WHERE approved_at >= '2026-12-14T12:47:00.000Z' AND approved_at < '2026-12-14T22:53:00.000Z'
     AND status = 'published' AND origin = 'olhaoposto' AND uploader_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM points pt WHERE pt.photo_id = photos.id AND pt.reason IN ('approved', 'first_photo'))
),
eligible AS (
  -- A location photo counts on the location, whichever station it was taken at.
  SELECT m.*, ROW_NUMBER() OVER (
           PARTITION BY uploader_id, location_id,
                        CASE WHEN location_id IS NULL THEN station_id END,
                        CASE WHEN location_id IS NULL THEN evse_compact END,
                        CASE WHEN location_id IS NULL THEN kind END
               ORDER BY approved_at, id) AS nth
    FROM missed m
   WHERE NOT EXISTS (
     SELECT 1 FROM photos ph CROSS JOIN points pt ON pt.photo_id = ph.id
      WHERE (ph.location_id = m.location_id
             OR (m.location_id IS NULL AND ph.station_id = m.station_id AND ph.location_id IS NULL
                 AND ph.evse_compact IS m.evse_compact AND ph.kind = m.kind))
        AND ph.id <> m.id AND +pt.user_id = m.uploader_id
        AND pt.created_at <= m.approved_at
        AND pt.created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', m.approved_at, '-30 days'))
),
awards (reason, points) AS (VALUES ('approved', 1), ('first_photo', 3))
SELECT e.uploader_id, e.id, a.points, a.reason, substr(e.approved_at, 1, 7), e.approved_at
  FROM eligible e CROSS JOIN awards a
 WHERE e.nth = 1
   AND (a.reason = 'approved' OR NOT EXISTS (
     SELECT 1 FROM photos ph
      WHERE (ph.location_id = e.location_id
             OR (e.location_id IS NULL AND ph.station_id = e.station_id AND ph.location_id IS NULL
                 AND ph.evse_compact IS e.evse_compact AND ph.kind = e.kind))
        AND ph.status = 'published' AND ph.origin = 'olhaoposto'
        AND (COALESCE(ph.approved_at, ph.created_at), ph.id) < (e.approved_at, e.id)))
 ORDER BY e.approved_at, e.id, a.points;
