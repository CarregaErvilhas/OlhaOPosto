// The API described in OpenAPI 3.1, served at /api/v1/openapi.json. The paths
// are relative to the server URL (…/api/v1). test/openapi.test.ts reads
// src/index.ts and fails when a /api/v1 route is missing here, so the two
// cannot drift apart. Docs/api.md is the prose version.
import { LICENSE, LICENSE_URL } from './photolinks.ts';
import { API_MAX_RESULTS } from './types.ts';
import { SITE } from './pages.ts';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullable = (schema: object) => ({ oneOf: [schema, { type: 'null' }] });
const str = { type: 'string' } as const;
const nstr = { type: ['string', 'null'] } as const;
const num = { type: 'number' } as const;

const json = (schema: object, description: string) => ({ description, content: { 'application/json': { schema } } });
const err = (description: string) => json(ref('Error'), description);
const idParam = (name: string, description: string, example: string) =>
  ({ name, in: 'path', required: true, description, schema: str, example });

const AUTH = [{ bearer: [] }, { session: [] }];
const FORBIDDEN_TOKEN = {
  401: err('`sign_in_required`: no or unknown, expired or revoked token, or no session.'),
  403: err('`missing_scope` (the token lacks the scope), `cross_site` (a session cookie outside the site) or `forbidden` (the role).'),
};

export function openApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: "olh'o'posto API",
      version: '1.0.0',
      summary: 'Community photos of EV charging stations and sockets in Portugal.',
      description:
        'Reads are open (CORS `*`, no key). Writes need a personal access token (`Authorization: Bearer oop_…`, created on the account page) or, from the site\'s own pages, the session cookie. ' +
        'A token acts as its account, with that account\'s role and limits. Photos are CC BY-SA 4.0: credit the author (each photo carries a ready `attribution`). Prose docs: https://github.com/CarregaErvilhas/OlhaOPosto/blob/main/Docs/api.md',
      license: { name: 'CC BY-SA 4.0 (photos)', url: LICENSE_URL },
    },
    servers: [{ url: `${SITE}/api/v1` }],
    tags: [
      { name: 'Stations', description: 'Stations and sockets (NAP Portugal / MOBI.E codes).' },
      { name: 'Photos', description: 'Published photos and their removal.' },
      { name: 'Write', description: 'Needs a token or a session.' },
      { name: 'Community' },
    ],
    paths: {
      '/stations': {
        get: {
          tags: ['Stations'],
          operationId: 'searchStations',
          summary: 'Search stations',
          description:
            'By text (`q`), by place (`lat`, `lon`, `radius`), or by the filters alone (`opc`, `operator`, `municipality`, `has_photo`, paged with `after`). ' +
            '`q` and coordinates cannot be combined. The filters also narrow a text or place search. `has_photo` is about the station\'s own static link.',
          parameters: [
            { name: 'q', in: 'query', schema: str, description: 'Words or OSM references (`way/…`, `node/…`, `OSM-w…`, OSM id or URL): every word must match, as a prefix, accents ignored.' },
            { name: 'lat', in: 'query', schema: { type: 'number', minimum: -90, maximum: 90 } },
            { name: 'lon', in: 'query', schema: { type: 'number', minimum: -180, maximum: 180 } },
            { name: 'radius', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 5000, default: 500 }, description: 'Metres.' },
            { name: 'opc', in: 'query', schema: str, description: 'Operator id (as in `operator.id`), e.g. `EZC3`.' },
            { name: 'operator', in: 'query', schema: str, description: 'Exact operator name (as in `operator.name`), case-insensitive: for stations with no operator id.' },
            { name: 'municipality', in: 'query', schema: str, description: 'Exact municipality name (concelho), case-insensitive.' },
            { name: 'has_photo', in: 'query', schema: { type: 'boolean' }, description: '`true`: only stations with a main photo; `false`: only those without, leaving out the ones that left their source (unless OpenStreetMap maps them as in service).' },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: API_MAX_RESULTS, default: 20 } },
            { name: 'after', in: 'query', schema: str, description: 'Filters-only listing: the `next` of the previous page.' },
          ],
          responses: {
            200: json(ref('SearchResponse'), 'Public stations.'),
            400: err('`q_or_coordinates`, `bad_coordinates`, `bad_filter` or `q_required`.'),
            429: err('`rate_limited`: wait a minute.'),
          },
        },
      },
      '/stations/{id}': {
        get: {
          tags: ['Stations'],
          operationId: 'getStation',
          summary: 'A station and its sockets',
          parameters: [idParam('id', 'Station id, e.g. `EZC-AMD-00051`.', 'EZC-AMD-00051')],
          responses: {
            200: json(ref('Station'), 'The station, with the main photo of itself and of each socket.'),
            301: { description: 'The station was renamed: follow `Location`.' },
            404: err('`not_found`.'),
          },
        },
      },
      '/stations/{id}/comments': {
        get: {
          tags: ['Stations'],
          operationId: 'getStationComments',
          summary: 'The published comments on a station',
          description: 'Any station with a page: from the NAP, from OpenStreetMap or added by hand. Free text from signed-in accounts, newest first, already moderated. Plain text: show it escaped, with its line breaks. Written on the station page (`url`), or by the Android app.',
          parameters: [
            idParam('id', 'Station id, e.g. `EZC-AMD-00051`.', 'EZC-AMD-00051'),
            { name: 'limit', in: 'query', required: false, description: 'How many, 1 to 50 (default 20).', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
          ],
          responses: {
            200: json({
              type: 'object',
              properties: {
                station: str,
                count: { type: 'integer', description: 'All published comments, also those beyond `limit`.' },
                url: { type: 'string', description: 'The comments on the station page, where people read them all and write.' },
                results: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: str, author: str, text: str, created_at: str,
                      socket: nullable({ type: 'object', properties: { id: str, evse: nstr }, description: 'The socket the comment is about (`id` and `evse` as in the station\'s `points`), or null: the station in general.' }),
                    },
                  },
                },
              },
            }, 'The comments.'),
            301: { description: 'The station was renamed: follow `Location`.' },
            404: err('`not_found`.'),
          },
        },
        post: {
          tags: ['Write'],
          operationId: 'commentOnStation',
          summary: 'Comment on a station, which is how its questions are answered',
          description:
            'A token needs the scope `comments:send`, which only the Android app\'s has. Public, under the account\'s name, with the page\'s rules: `pending` until a moderator publishes it, while a contributor\'s account has no published comment (trusted accounts and moderators publish at once); 10 a day per account. ' +
            'The same text again on the same station within a day answers `200` with the comment already there, so it is safe to repeat after a lost answer.',
          security: AUTH,
          parameters: [idParam('id', 'Station id: the `id` of the question in `/missions`.', 'EZC-AMD-00051')],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['text'], properties: { text: { type: 'string', description: 'Plain text, 1 to 1000 characters.' } } } } } },
          responses: {
            200: json(ref('NewComment'), 'Already there.'),
            201: json(ref('NewComment'), 'Received.'),
            400: err('`bad_body` or `bad_text` (empty or too long).'),
            404: err('`bad_target`: no such station, or it takes no comments.'),
            413: err('`payload_too_large`.'),
            429: err('`daily_limit`, or `too_fast` (over 10 requests a minute).'),
            503: err('`unavailable`: the database does not answer for now; nothing was stored.'),
            ...FORBIDDEN_TOKEN,
          },
        },
      },
      '/stations/{id}/feedback': {
        get: {
          tags: ['Stations'],
          operationId: 'getStationFeedback',
          summary: 'Community ratings and recent session reports for a station',
          description: 'Aggregate 1-5 star rating, rolling 90-day charging outcome ratio (`ok` vs `issue`), top reported issue tags, and per-socket breakdown. Ratings and reports are submitted on the station page (`url`) with an OpenStreetMap account, not through the API.',
          parameters: [
            idParam('id', 'Station id, e.g. `EZC-AMD-00051`.', 'EZC-AMD-00051'),
          ],
          responses: {
            200: json({
              type: 'object',
              properties: {
                station: str,
                url: { type: 'string', description: 'The ratings and reports section on the station page.' },
                window_days: { type: 'integer', description: 'Rolling window in days for check-ins and issue tags (90).' },
                truncated: { type: 'boolean', description: 'True when more than 200 check-ins exist in the window and the summary reflects the latest 200.' },
                stars: { type: 'object', properties: { average: nullable(num), count: { type: 'integer' } } },
                checkins: { type: 'object', properties: { ok: { type: 'integer' }, issue: { type: 'integer' }, total: { type: 'integer' } } },
                top_tags: {
                  type: 'array',
                  items: { type: 'object', properties: { tag: str, group: str, count: { type: 'integer' }, last_seen: str } },
                },
                sockets: {
                  type: 'object',
                  additionalProperties: {
                    type: 'object',
                    properties: {
                      ok: { type: 'integer' },
                      issue: { type: 'integer' },
                      recent_issues_30d: { type: 'integer' },
                      top_tags: { type: 'array', items: str },
                    },
                  },
                },
              },
            }, 'Aggregate feedback.'),
            301: { description: 'The station was renamed: follow `Location`.' },
            404: err('`not_found`.'),
          },
        },
      },
      '/locations/{id}/comments': {
        get: {
          tags: ['Stations'],
          operationId: 'getLocationComments',
          summary: 'The published comments on a location',
          description: 'As the comments on a station, for the place as a whole: how to get there, the entrance, where to park. The comments on its stations are not included.',
          parameters: [
            idParam('id', 'Location id, e.g. `EST-w1355046979`.', 'EST-w1355046979'),
            { name: 'limit', in: 'query', required: false, description: 'How many, 1 to 50 (default 20).', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
          ],
          responses: {
            200: json({
              type: 'object',
              properties: {
                location: str,
                count: { type: 'integer', description: 'All published comments, also those beyond `limit`.' },
                url: { type: 'string', description: 'The comments on the location page, where people read them all and write.' },
                results: { type: 'array', items: { type: 'object', properties: { id: str, author: str, text: str, created_at: str } } },
              },
            }, 'The comments.'),
            301: { description: 'The location was redrawn on OpenStreetMap: follow `Location`.' },
            404: err('`not_found`.'),
          },
        },
      },
      '/locations': {
        get: {
          tags: ['Stations'],
          operationId: 'searchLocations',
          summary: 'Search locations',
          description:
            'The hubs and charging stations that match a text (`q`) or have a public station near a point (`lat`, `lon`, `radius`). `q` and coordinates cannot be combined. ' +
            'Only `active` ones. A place search lists the top level alone: a hub, not its station areas, which come in `GET /locations/{id}`.',
          parameters: [
            { name: 'q', in: 'query', schema: str, description: 'Words, a location id or an OSM element (`way/…`, `relation/…`): every word must match the id, name, address or town, as a prefix, accents ignored.' },
            { name: 'lat', in: 'query', schema: { type: 'number', minimum: -90, maximum: 90 } },
            { name: 'lon', in: 'query', schema: { type: 'number', minimum: -180, maximum: 180 } },
            { name: 'radius', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 5000, default: 500 }, description: 'Metres.' },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: API_MAX_RESULTS, default: 20 } },
          ],
          responses: {
            200: json(ref('LocationSearchResponse'), 'Active locations, best match or nearest first.'),
            400: err('`q_or_coordinates`, `bad_coordinates` or `q_required`.'),
            429: err('`rate_limited`: wait a minute.'),
          },
        },
      },
      '/locations/{id}': {
        get: {
          tags: ['Stations'],
          operationId: 'getLocation',
          summary: 'A location: a hub or a charging station',
          description: 'Locations group stations at one place, from OpenStreetMap: a charging station (`EST-…`, the area around a group of chargers) or a hub (`HUB-…`, a place such as a shopping centre with several stations). The NAP dashboard network model decides them. A `dissolved` one is no longer grouped; it still answers.',
          parameters: [idParam('id', 'Location id, e.g. `HUB-w42645796` or `EST-w1355046979`.', 'HUB-w42645796')],
          responses: {
            200: json(ref('Location'), 'The location, its station areas and its stations.'),
            301: { description: 'The location was redrawn on OpenStreetMap: follow `Location`.' },
            404: err('`not_found`.'),
          },
        },
      },
      '/evses/{evse}': {
        get: {
          tags: ['Stations'],
          operationId: 'getEvse',
          summary: 'A socket by its EVSE code',
          parameters: [idParam('evse', 'EVSE code, with or without the `*`.', 'PTEDPELSB9005001')],
          responses: {
            200: json(ref('Evse'), 'The socket and its station.'),
            300: json({ type: 'object', properties: { error: { const: 'ambiguous' }, candidates: { type: 'array', items: ref('Evse') } } }, 'The NAP repeats the code at several stations.'),
            404: err('`not_found`.'),
          },
        },
      },
      '/me': {
        get: {
          tags: ['Photos'],
          operationId: 'getMe',
          summary: 'Who is signed in on this site',
          description: 'For the site\'s own pages: `role` of the session cookie (or null) and whether it moderates. Never cached; a token is not read here.',
          responses: { 200: json({ type: 'object', properties: { role: nstr, moderator: { type: 'boolean' } } }, 'The session\'s role.') },
        },
      },
      '/sites': {
        get: {
          tags: ['Stations'],
          operationId: 'listSites',
          summary: 'Every site of the map',
          description:
            'One point per location (`HUB-…` or `EST-…`, the top level its stations sit in) and one per public station in no location, including stations under construction and those to confirm (there may be no charger there). A station that left its source with no main photo is left out, unless OpenStreetMap maps it as in service. Checked hourly and rebuilt when something changed (at least once a day): `generatedAt` is the last build. Cached 5 minutes, with an `ETag` (`If-None-Match` answers 304).',
          responses: { 200: json(ref('Sites'), 'Sites, by id.'), 304: { description: 'Unchanged.' }, 503: err('`not_ready`: just after the first deploy, the file is still being built; retry after `Retry-After`.') },
        },
      },
      '/missions': {
        get: {
          tags: ['Stations'],
          operationId: 'listMissions',
          summary: 'Every place worth a visit',
          description:
            'What the trip game (Cabo Solto) sends people to: the points of `/sites` without a photo, and those with something to answer. Show it as it is: which places and questions exist, their names and texts are decided here. ' +
            'A question about several stations is listed once, at one of them. Rebuilt with `/sites`, with the same cache policy and its own `ETag`.',
          responses: { 200: json(ref('Missions'), 'Places, by id.'), 304: { description: 'Unchanged.' }, 503: err('`not_ready`: just after the first deploy, the file is still being built; retry after `Retry-After`.') },
        },
      },
      '/main-photos': {
        get: {
          tags: ['Photos'],
          operationId: 'listMainPhotos',
          summary: 'Every published main photo',
          description: 'For sites that copy the thumbnails with the credit (the NAP dashboard reads it periodically). For the whole gallery use `/photos.json`.',
          responses: { 200: json(ref('MainPhotos'), 'Main photos.') },
        },
      },
      '/photos.json': {
        get: {
          tags: ['Photos'],
          operationId: 'exportPhotos',
          summary: 'Daily export of every published photo',
          description:
            'The whole gallery, not only the main photos, for reusers. Cached for a day: fetch it once a day and drop the photos that are no longer listed. ' +
            'The position is the station\'s; the photo\'s own GPS is never published.',
          responses: { 200: json({ type: 'object', properties: { license: str, licenseUrl: str, count: { type: 'integer' }, photos: { type: 'array', items: ref('Photo') } } }, 'All published photos.') },
        },
      },
      '/photos/{id}': {
        get: {
          tags: ['Photos'],
          operationId: 'getPhoto',
          summary: 'One photo',
          description:
            'A published photo is open to everyone. Its author (and moderators) can also read their other photos with a token or session: those add `status` and, when refused, `refusal`, and have no image links. Anyone else gets 404 for them.',
          security: [{}, ...AUTH],
          parameters: [idParam('id', 'Photo id (the `id` returned by `POST /photos`).', '3f2b8d3e-0f0a-4c55-9c44-0a1c1b8d9e10')],
          responses: { 200: json(ref('Photo'), 'The photo.'), 404: err('`not_found`.') },
        },
        delete: {
          tags: ['Write'],
          operationId: 'deletePhoto',
          summary: 'Remove a photo',
          description:
            'The author removes their own photo (waiting, published or hidden); moderators and admins any. The static copies leave the storage, the cache is purged, a main photo that goes leaves the station or socket in «Sem foto principal» until a moderator picks another, and the photo\'s points stop counting. Scope `photos:write`. ' +
            'A moderator removing someone else\'s photo may send a JSON body with a `reason` (a fixed code) and a `note`; the author then sees both on their uploads page.',
          security: AUTH,
          parameters: [idParam('id', 'Photo id.', '3f2b8d3e-0f0a-4c55-9c44-0a1c1b8d9e10')],
          requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string', enum: ['wrong_station', 'privacy', 'quality', 'duplicate', 'advertising', 'other'] }, note: { type: 'string', maxLength: 200 } } } } } },
          responses: {
            200: json({ type: 'object', properties: { removed: { const: true } } }, 'Removed. Repeating the call answers 404.'),
            400: err('`bad_reason` or `bad_body`.'),
            404: err('`not_found`: no such photo, or not yours and not public.'),
            502: err('`panoramax`: Panoramax did not answer. Nothing more was done; repeat the call.'),
            ...FORBIDDEN_TOKEN,
          },
        },
        patch: {
          tags: ['Write'],
          operationId: 'movePhoto',
          summary: 'Move a photo to another category or target',
          description:
            'Moderators and admins only, scope `photos:write`. Fixes what a photo shows (`category`) or the station or socket it is of (`target`), within the same station or another station of the same location; a photo of somewhere else is removed instead (`wrong_station`). ' +
            'A main photo of a target the photo no longer stands for leaves it (its static links answer 404 and the target shows in «Sem foto principal»); a published photo becomes the main photo of a new target that has none. The author sees the corrected category on their uploads page.',
          security: AUTH,
          parameters: [idParam('id', 'Photo id.', '3f2b8d3e-0f0a-4c55-9c44-0a1c1b8d9e10')],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['category'], properties: {
              category: { enum: ['posto', 'tomada', 'chapa', 'local'], description: '`posto`: the station in general; `tomada`: one socket; `chapa`: the rating plate; `local`: the hub or station area as a whole.' },
              target: { type: 'string', maxLength: 80, description: 'Station id for `posto` and `chapa`, EVSE code (with or without `*`) for `tomada`, the hub or station area of the photo\'s station (`HUB-w…`, `EST-w…`) for `local`. Default: where the photo is now (for `local`, the station\'s hub, else its station area).' },
              part: { enum: ['overview', 'entrance', 'signs'], description: '`local` only: what of the location the photo shows. Only the overview can be the location\'s main photo. Default: `overview`.' },
            } } } },
          },
          responses: {
            200: json({ type: 'object', properties: {
              moved: { const: true }, category: str, station: str, socket: nstr, location: nstr, part: nstr,
              lost: { type: 'array', items: str, description: 'Targets whose main photo this was and no longer is.' },
              published: { type: 'array', items: str, description: 'Targets it is now the main photo of.' },
              tagsPending: { type: 'boolean', description: 'Panoramax did not take the new tags yet; they are retried.' },
              storageError: { type: 'boolean', description: 'The old static copies could not be deleted yet; they keep showing this photo until the cron deletes them. Until then the targets in `lost` cannot get a new main photo.' },
              mainError: { type: 'boolean', description: 'Becoming the main photo of the new target failed; choose it by hand.' },
            } }, 'Moved.'),
            400: err('`bad_body`, `bad_category`, `bad_target`, `bad_part` or `other_place`.'),
            404: err('`not_found`.'),
            409: err('`unchanged` (the placement asked for is already there), `stale` (another move changed it first), or `ambiguous_target` with `candidates` (station ids) when the NAP repeats the socket code.'),
            503: err('`unavailable`: the database refused the change (its daily limit). Nothing changed; repeat later.'),
            ...FORBIDDEN_TOKEN,
          },
        },
      },
      '/photos': {
        post: {
          tags: ['Write'],
          operationId: 'uploadPhoto',
          summary: 'Upload a photo',
          description:
            'Three clean JPEGs of the same picture, already blurred and with no metadata at all (EXIF is refused), plus `meta`. Scope `photos:write` (or `photos:send`, the Android app\'s); 50 a day for contributors. ' +
            '`pending` until a moderator approves it; `published` at once for moderators and admins, and for `trusted` accounts on an active station, unless the GPS in `meta` is more than 300 m from it. The GPS in `meta` is for moderators only.',
          security: AUTH,
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['full', 'main', 'thumb', 'meta'],
                  properties: {
                    full: { type: 'string', format: 'binary', description: 'JPEG, longest side up to 2048 px.' },
                    main: { type: 'string', format: 'binary', description: 'JPEG, longest side up to 1024 px.' },
                    thumb: { type: 'string', format: 'binary', description: 'JPEG, longest side up to 400 px.' },
                    meta: { type: 'string', description: 'JSON: `{"station", "target", "kind", "location", "part", "taken_at", "exif_lat", "exif_lon", "license": true, "no_people": true, "large"}`. `large` (optional) is what `POST /photos/large` answered for this photo. `target` is the station id or a compact EVSE code. `kind` is `photo` (default) or `plate`, a charger\'s rating plate, with `target` = the station id. For a photo of the location as a whole (`local`): `location` = the station\'s hub or station area, `part` = `overview`, `entrance` or `signs`, `target` = the station id.' },
                    turnstile: { type: 'string', description: 'Only from the site, with a session.' },
                  },
                },
              },
            },
          },
          responses: {
            201: json({ type: 'object', properties: { id: str, status: { enum: ['pending', 'published'] } } }, 'Received.'),
            400: err('`bad_photo`, `bad_target`, `bad_large` (unknown, someone else\'s or already deleted) or `consent_required`.'),
            409: err('`duplicate`.'),
            429: err('`daily_limit` or `too_fast`.'),
            503: err('`unavailable`: the database refuses writes for now; nothing was stored.'),
            ...FORBIDDEN_TOKEN,
          },
        },
      },
      '/photos/large': {
        post: {
          tags: ['Write'],
          operationId: 'uploadLargePhoto',
          summary: 'Upload the larger file of a photo, before the photo',
          description:
            'Optional, for a photo larger than 2048 px: the same picture as `full`, up to 4096 px, blurred and with no metadata, as the whole body. It is the file Panoramax gets instead of `full`; the static links stay at 2048, 1024 and 400 px. ' +
            'Put the answer\'s `large` in the `meta` of `POST /photos`, sent right after: a file whose photo does not come within an hour is deleted in the next clean-up, every 6 hours. Scope `photos:write` (or `photos:send`).',
          security: AUTH,
          requestBody: { required: true, content: { 'image/jpeg': { schema: { type: 'string', format: 'binary', description: 'JPEG, longest side from 2049 to 4096 px, up to 6 MB.' } } } },
          responses: {
            201: json({ type: 'object', properties: { large: str } }, 'Received: send the photo next.'),
            400: err('`bad_photo`.'),
            413: err('`too_large`.'),
            429: err('`too_fast`.'),
            502: err('`upload_failed`: could not be stored; nothing was kept.'),
            ...FORBIDDEN_TOKEN,
          },
        },
      },
      '/selections/{target}': {
        put: {
          tags: ['Write'],
          operationId: 'setMainPhoto',
          summary: 'Choose the main photo of a station, socket or location',
          description: 'Scope `selections:write`; accounts `moderator` or `admin`. The photo must be published and be of that target; for a location (`HUB-…`, `EST-…`), a published overview of that active location.',
          security: AUTH,
          parameters: [idParam('target', 'Station id, compact EVSE code or location id.', 'EZC-AMD-00051')],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['photo'], properties: { photo: { type: 'string', description: 'Photo id.' } } } } } },
          responses: {
            200: json({
              type: 'object',
              properties: {
                targets: { type: 'array', items: str },
                cachePending: { type: 'boolean', description: 'True when the edge cache could not be purged: the static links keep the old photo until a retry (every 6 hours) succeeds.' },
                cacheError: { type: 'string', description: 'Only with `cachePending`: why the purge failed (`not configured`, or Cloudflare\'s HTTP status and error codes).' },
              },
            }, 'The targets published (empty if the photo does not fit that target).'),
            400: err('`bad_body` or `bad_photo`.'),
            409: err('`stale`: another photo is being published for that target; verify and retry.'),
            502: err('`publish_failed`.'),
            ...FORBIDDEN_TOKEN,
          },
        },
      },
      '/ranking': {
        get: {
          tags: ['Community'],
          operationId: 'getRanking',
          summary: 'Top contributors',
          parameters: [{ name: 'period', in: 'query', schema: { type: 'string', enum: ['month', 'all'], default: 'month' } }],
          responses: {
            200: json({
              type: 'object',
              properties: {
                period: str,
                month: { type: 'string', description: 'UTC `YYYY-MM`, only for `month`.' },
                contributors: { type: 'array', items: { type: 'object', properties: { rank: { type: 'integer' }, name: str, points: { type: 'integer' }, photos: { type: 'integer' }, medal: { enum: ['bronze', 'silver', 'gold', null] } } } },
              },
            }, 'Top 50.'),
          },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['Community'],
          operationId: 'getOpenApi',
          summary: 'This description',
          responses: { 200: { description: 'OpenAPI 3.1 document.', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
    },
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'A personal access token, `oop_…`.' },
        session: { type: 'apiKey', in: 'cookie', name: 'session', description: 'The site\'s own session; only for calls from the site\'s pages.' },
      },
      schemas: {
        Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' }, detail: str } },
        NewComment: { type: 'object', properties: { id: str, status: { enum: ['pending', 'published'] }, station: { type: 'string', description: 'Where it went: another id when the station became another one.' } } },
        Operator: { type: 'object', properties: { id: nstr, name: nstr } },
        SearchRow: {
          type: 'object',
          properties: { id: str, name: nstr, operator: ref('Operator'), address: nstr, municipality: nstr, region: nstr, lat: num, lon: num, status: { enum: ['active', 'missing_from_nap', 'missing_from_osm', 'missing_from_list'] }, lifecycle: { enum: ['construction', 'operating', 'unconfirmed'], description: 'Only on stations the NAP does not publish: `construction` (being built, they do not charge), `operating` (in service according to OSM; no price or live status) or `unconfirmed` (to check on site: there may be no charger, never show it as a place to charge).' }, inServiceOnOsm: { const: true, description: 'Only on NAP stations missing from the NAP that OSM still maps as in service.' }, removedOnOsm: { const: true, description: 'Only on stations that left the NAP or OpenStreetMap and that OSM says were taken away: there is no charger there any more.' }, manual: { enum: ['pending', 'reviewed'], description: 'Only on stations added manually (`MAN-…`): `pending` while waiting for a moderator, or `reviewed` once kept.' }, distance_m: { type: 'integer', description: 'Only in a place search.' } },
        },
        SearchResponse: {
          type: 'object',
          properties: { q: str, lat: num, lon: num, radius: { type: 'integer' }, results: { type: 'array', items: ref('SearchRow') }, next: { ...nstr, description: 'Filters-only listing: pass as `after` for the next page; null on the last.' } },
        },
        LocationRow: {
          type: 'object',
          properties: {
            id: str, level: { enum: ['hub', 'stationArea'] }, name: nstr, address: nstr, municipality: nstr,
            hub: nullable({ type: 'object', properties: { id: str, name: nstr } }), lat: num, lon: num, page: str,
            nearest: { type: 'object', description: 'Only in a place search: its station nearest to the point.', properties: { id: str, lat: num, lon: num } },
            distance_m: { type: 'integer', description: 'Only in a place search: metres to that station, not to the middle of the location.' },
          },
        },
        LocationSearchResponse: {
          type: 'object',
          properties: { q: str, lat: num, lon: num, radius: { type: 'integer' }, results: { type: 'array', items: ref('LocationRow') } },
        },
        Sizes: {
          type: 'object',
          properties: Object.fromEntries(['thumb', 'main', 'full'].map((k) => [k, { type: 'object', properties: { url: { type: 'string', format: 'uri' }, maxPx: { type: ['integer', 'null'], description: 'The longest side, not the width.' } } }])),
        },
        PhotoLink: {
          type: 'object',
          description: 'The main photo of a station or socket.',
          properties: {
            target: str,
            photoId: { type: 'string', description: 'The photo behind the static link now. The link stays the same when the main photo changes: add `?v=<photoId>` where you show it, so no browser keeps the old photo under the new credit.' },
            credit: str, license: { const: LICENSE }, licenseUrl: str,
            attribution: { type: 'string', description: 'Text ready to paste next to the photo.' },
            sizes: ref('Sizes'), page: str, panoramax: nstr, report: str,
          },
        },
        Point: {
          type: 'object',
          properties: { id: str, evse: nstr, compact: nstr, connector: nstr, kw: { type: ['number', 'null'] }, dc: { type: 'boolean' }, status: str, photo: nullable(ref('PhotoLink')) },
        },
        Location: {
          type: 'object',
          properties: {
            id: str, level: { enum: ['hub', 'stationArea'] }, name: nstr, kind: nstr, address: nstr, municipality: nstr,
            floor: nstr, lat: num, lon: num, status: { enum: ['active', 'dissolved'] }, osm: nstr,
            successors: { type: 'array', description: 'A dissolved location only: the locations its stations moved to when it was dissolved. Empty otherwise.', items: { type: 'object', properties: { id: str, name: nstr, floor: nstr, page: str, level: { enum: ['hub', 'stationArea'] }, status: { enum: ['active', 'dissolved'] } } } },
            stallsNotInNap: { type: 'integer', description: 'Charging bays OpenStreetMap maps there that the NAP does not publish.' },
            hub: nullable({ type: 'object', properties: { id: str, name: nstr, floor: nstr, page: str } }),
            stationAreas: { type: 'array', description: 'A hub\'s station areas, each with its own main photo and other photos, so one request gives the hub\'s photos.', items: { type: 'object', properties: { id: str, name: nstr, floor: nstr, page: str, stations: { type: 'array', items: str }, photo: nullable(ref('LocationPhoto')), photos: { type: 'array', items: ref('LocationOtherPhoto') } } } },
            stations: { type: 'array', items: { type: 'object', properties: { id: str, code: nstr, name: nstr, operator: nstr, municipality: nstr, status: str, sockets: { type: 'integer' }, hasPhoto: { type: 'boolean' }, page: str } } },
            answerAt: { type: 'array', items: str, description: 'Ids of its stations with a question still open. A question about several of them is listed at one.' },
            photo: nullable(ref('LocationPhoto')),
            photos: { type: 'array', items: ref('LocationOtherPhoto') },
            page: str, updatedAt: str,
          },
        },
        LocationPhoto: {
          type: 'object',
          description: 'A location\'s main photo (an overview), behind the static link pictures.ocarroeletrico.com/<location id>.jpg.',
          properties: {
            target: str, photoId: str, credit: str, license: { const: LICENSE },
            attribution: { type: 'string', description: 'Text ready to paste next to the photo.' },
            sizes: ref('Sizes'), creditPage: str,
          },
        },
        LocationOtherPhoto: {
          type: 'object',
          description: 'Another published photo of a location: no static link, the Panoramax thumbnail and the credit page.',
          properties: {
            id: str, category: { const: 'local' }, part: str, credit: str, license: { const: LICENSE },
            attribution: str, page: str, thumb: str,
          },
        },
        Station: {
          type: 'object',
          properties: {
            id: str, code: nstr, name: nstr, operator: ref('Operator'), address: nstr, municipality: nstr, region: nstr,
            lat: num, lon: num, status: str, osm: nstr, photo: nullable(ref('PhotoLink')),
            points: { type: 'array', items: ref('Point') }, updatedAt: str,
            location: nullable({
              type: 'object',
              description: 'The hub, else the charging station, the station belongs to: `GET /locations/{id}`. Its photos show the place, not this station in particular, so they are not in the station\'s `photos`.',
              properties: {
                id: str, name: nstr, page: str,
                photo: nullable(ref('LocationPhoto')),
                photos: { type: 'array', items: ref('LocationOtherPhoto') },
              },
            }),
            lifecycle: { enum: ['construction', 'operating', 'unconfirmed'], description: 'Only on stations the NAP does not publish (id OSM-w…, OSM-n… or CNF-…): `construction`, being built, they do not charge; `operating`, in service according to OSM, with no price or live status; `unconfirmed`, to check on site, there may be no charger, never show it as a place to charge. None has sockets. Those from OpenStreetMap merge into their NAP station if it shows up; a `CNF-…` one only when a moderator joins it to a station. The old id then answers 301.' },
            access: { enum: ['yes', 'customers', null], description: 'Who may use it, when the source says so: `customers` is for the customers of the place (a hotel, a shop); such a station is only here, by id, never in a search or a list.' },
            inServiceOnOsm: { const: true, description: 'Only on NAP stations missing from the NAP that OSM still maps as in service.' },
            removedOnOsm: { const: true, description: 'Only on stations that left the NAP or OpenStreetMap and that OSM says were taken away: there is no charger there any more.' },
            manual: { enum: ['pending', 'reviewed'], description: 'Only on stations added manually (`MAN-…`): `pending` while waiting for a moderator, or `reviewed` once kept.' },
            reference: { ...nstr, description: 'What the person who added the station wrote as its reference (a MOBI.E code, charger code, operator name, etc.), or null.' },
            codes: { type: 'array', items: str, description: 'The station\'s MOBI.E codes, when its source has them.' },
            questions: {
              type: 'array', description: 'What people can answer on site about the station: a doubt someone left on OpenStreetMap, or a place from a community map to check. Any station can have some. Answers go in its comments.',
              items: { type: 'object', properties: {
                text: { type: 'array', items: str, description: 'In the words of its source, in Portuguese, each on one line and cut at 500 characters. Third-party text.' },
                hints: { type: 'array', items: { type: 'object', properties: { pt: str, en: str } }, description: 'What to tell whoever answers.' },
                credit: nullable({ type: 'object', properties: { name: str, author: str, url: str }, description: 'The community map it comes from: credit and link it next to the text. Used here with the author\'s permission; ask them before any other reuse. Null when it comes from OpenStreetMap.' }),
              } },
            },
            notes: { type: 'array', items: str, description: 'Only the texts of `questions`.' },
            sourceCredit: nullable({ type: 'object', properties: { name: str, author: str, url: str }, description: 'The community map a `lead` comes from. Used here with the author\'s permission; ask them before any other reuse. Null on the others.' }),
            source: { enum: ['nap', 'osm', 'community', 'lead'], description: 'Where the data comes from: the NAP, OpenStreetMap, a person who added the station, or a community map of places to check (`lead`, ids CNF-…). It changes nothing in what a station can have.' },
            photos: { type: 'array', description: 'The other published photos, the ones that are not a main photo. No static link: the thumbnail is on Panoramax, the page is the photo\'s credit page.', items: { type: 'object', properties: { id: str, kind: { enum: ['photo', 'plate'] }, category: { enum: ['posto', 'tomada', 'chapa'] }, socket: nstr, credit: nstr, license: str, attribution: str, page: str, thumb: str } } },
          },
        },
        Evse: {
          type: 'object',
          properties: {
            evse: str, compact: str,
            station: { type: 'object', properties: { id: str, name: nstr, operator: ref('Operator'), photo: nullable(ref('PhotoLink')) } },
            point: { type: 'object', properties: { id: str, connector: nstr, kw: { type: ['number', 'null'] }, dc: { type: 'boolean' }, status: str } },
            photo: nullable(ref('PhotoLink')), updatedAt: str,
          },
        },
        MainPhotos: {
          type: 'object',
          properties: {
            license: str,
            photos: { type: 'array', items: { type: 'object', properties: { target: str, station: { type: 'object', properties: { id: str, code: nstr } }, credit: nstr, thumb: str, main: str, full: str, page: str, panoramax: nstr, photoId: { type: 'string', description: 'The photo behind the static link now: add `?v=<photoId>` where you show it.' }, publishedAt: str } } },
          },
        },
        Missions: {
          type: 'object',
          properties: {
            v: { const: 1, description: 'Changes with the shape: refuse one you do not know.' },
            generatedAt: str,
            credit: { type: 'object', properties: { name: str, url: str }, description: 'Who to credit, with the link, next to the text of a question with `lead`. Used here with the author\'s permission; ask them before any other reuse.' },
            hints: { type: 'array', items: { type: 'object', properties: { pt: str, en: str } }, description: 'What to tell whoever answers.' },
            places: {
              type: 'array',
              items: { type: 'object', required: ['id', 'lat', 'lon', 'name'], properties: {
                id: { type: 'string', description: 'A station or a location (`HUB-…`, `EST-…`).' }, lat: num, lon: num,
                name: { oneOf: [str, { type: 'object', properties: { pt: str, en: str } }], description: 'One text when it is the same in both languages.' },
                photo: { const: true, description: 'It has no photo: one is wanted.' },
                maybe: { const: true, description: 'There may be no charger there.' },
                asks: { type: 'array', items: { type: 'object', required: ['id', 'lat', 'lon', 'text'], properties: {
                  id: { type: 'string', description: 'The station it is about: the answer goes in its comments.' }, lat: num, lon: num,
                  text: { type: 'array', items: str, description: 'In the words of its source, in Portuguese, each on one line and cut at 500 characters. Third-party text.' },
                  lead: { const: true, description: 'From the community map of `credit`; otherwise from OpenStreetMap.' },
                  hints: { type: 'array', items: { type: 'integer' }, description: 'Positions in the list\'s `hints`.' },
                } } },
              } },
            },
          },
        },
        Sites: {
          type: 'object',
          properties: {
            generatedAt: { type: 'string', format: 'date-time' },
            photos: { type: 'integer', minimum: 0, description: 'Published photos across the site (including charger plates), updated hourly from the O(1) counter.' },
            sites: {
              type: 'array',
              items: {
                type: 'array',
                description: '`[id, lat, lon, stations, photo, name]`. `id`: a location (`HUB-w…`, `EST-w…`) or a station. `lat`, `lon`: 5 decimals. `stations`: public stations at the site. `photo`: 1 when the site has a main photo (a station\'s, the location\'s or one of its station areas\'). `name`: unified display label regardless of source — a specific name (or the location on the same OSM element), else street address (+ municipality), else operator (+ municipality and code), else code (+ municipality), else municipality, else `null`. A seventh value, `unconfirmed`, only on places to confirm: there may be no charger there. An eighth, only on sites with a question still open: the ids of the stations to answer at (the seventh is then `null` when there is nothing to say).',
                prefixItems: [str, num, num, { type: 'integer', minimum: 1 }, { enum: [0, 1] }, nstr, { enum: ['unconfirmed', null] }, { type: 'array', items: str, minItems: 1 }],
                minItems: 6, maxItems: 8,
              },
            },
          },
        },
        Photo: {
          type: 'object',
          description: 'A photo. The position is the station\'s, never the photo\'s GPS. `sizes` are the stable static links for a main photo and Panoramax\'s own images (maxPx unknown) for the others.',
          properties: {
            id: str, origin: { type: 'string', description: 'Always `olhaoposto`: a photo sent here.' },
            kind: { enum: ['photo', 'plate'], description: '`plate`: a charger\'s rating plate (model, serial, rated V/A/kW). Gallery only: never a main photo, no static link.' },
            category: { enum: ['local', 'posto', 'tomada', 'chapa'], description: 'What it shows: the hub or station area as a whole (`location`, `part`), the station in general, one socket, or the rating plate (`kind` `plate`).' },
            target: { type: 'string', description: 'The location id (`local`), the station id, or the compact EVSE code of the socket.' },
            socket: nstr,
            location: { ...nstr, description: '`local` only: the hub or station area (`HUB-w…`, `EST-w…`).' },
            part: { ...nstr, description: '`local` only: `overview` (the only part that can be the main photo), `entrance` or `signs`.' },
            station: { type: 'object', properties: { id: str, code: nstr, name: nstr, operator: ref('Operator'), municipality: nstr, lat: num, lon: num } },
            credit: str, license: str, licenseUrl: nstr, attribution: str,
            takenAt: nstr, publishedAt: nstr, isMain: { type: 'boolean' },
            sizes: nullable(ref('Sizes')), page: str, creditPage: nstr, panoramaxId: nstr, panoramax: nstr, report: nstr,
            status: { type: 'string', description: 'Only for the author and moderators.', enum: ['pending', 'published', 'hidden', 'removed'] },
            refusal: { type: 'object', properties: { reason: str, note: nstr } },
          },
        },
      },
    },
  };
}
