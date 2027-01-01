-- What the app asked to do when the person said yes (src/appauth.ts): the token
-- made from the code gets these scopes and no others. The default is what every
-- version of the app up to 0.7.0 asks for, without saying so.
--
-- Adding a column with a constant default rewrites nothing: no row is written.
ALTER TABLE app_codes ADD COLUMN scopes TEXT NOT NULL DEFAULT 'photos:send';
