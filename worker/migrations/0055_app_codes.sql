-- Signing in from the Android app (Docs/arquitetura.md, *Entrar na app*): the
-- one-time code the browser hands to the app, which swaps it for a token
-- (src/appauth.ts). Only the SHA-256 of the code, like the sessions and the
-- tokens. A row lasts a few minutes: it goes when the code is used, and the
-- next sign-in deletes the expired ones.
--
-- A new, empty table: applying this writes no row.
CREATE TABLE app_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,            -- PKCE, S256
  expires_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX app_codes_expiry ON app_codes (expires_at);
