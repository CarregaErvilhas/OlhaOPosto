-- Claims never published (published_at and lost_at both NULL): live ones for
-- a few seconds, abandoned ones when the Worker stopped between the claim and
-- the copies (src/publish.ts, CLAIM_TTL_MS). The «Sem principal» page reads
-- the abandoned ones however old they are, so they stay recoverable.
CREATE INDEX selections_unpublished ON selections (chosen_at) WHERE published_at IS NULL AND lost_at IS NULL;
