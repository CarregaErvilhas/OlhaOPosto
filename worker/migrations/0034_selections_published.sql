-- The hourly check of the map's file (src/sites.ts) asks for the newest
-- publish: one row read with this index, the whole table without it. Building
-- it writes one row per published main photo; after that, one more row per
-- publish.
CREATE INDEX selections_published ON selections (published_at) WHERE published_at IS NOT NULL;
