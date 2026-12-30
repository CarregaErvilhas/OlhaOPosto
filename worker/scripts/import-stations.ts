// Import of stations and charge points from the NAP dashboard network model
// into D1, and of the stations the NAP does not have: under construction (the
// feed's `planned` array), in service only on OSM (`operating`) and to confirm
// on site (`toConfirm`), scripts/lib/construction.ts, with their merges
// into the NAP stations they become, and of what is asked about any of them
// (`questions`, scripts/lib/questions.ts). Runs in GitHub Actions (.github/workflows/import-stations.yml),
// not in the Worker: parsing the ~12 MB feed does not fit the 10 ms CPU limit
// of a Free-plan Cron Trigger.
//
//   node scripts/import-stations.ts --local            # local D1 (wrangler dev)
//   node scripts/import-stations.ts --remote           # real D1
//   options: --dry-run  --force (ignore unchanged generatedAt)
//            --allow-mass-missing  --feed <url or path>
//
// Only rows that changed are written: D1 Free counts rows written per day.

import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  checkMissing, diff, privateIds, sqlValue, toRows, toSql, validateFeed,
  type CurrentEvse, type CurrentStation, EVSE_COLUMNS, STATION_COLUMNS,
} from './lib/stations.ts';
import {
  checkConstructionMissing, checkToConfirm, constructionSql, diffConstruction, holdToConfirm, toConstructionRows,
  type CurrentRow, type Lifecycle,
} from './lib/construction.ts';
import {
  checkDissolved, diffLocations, LOCATION_COLUMNS, locationsSql, toLocationRows, type CurrentLocation, type Membership,
} from './lib/locations.ts';
import { checkQuestions, diffQuestions, moveQuestions, questionsSql, type QuestionRow } from './lib/questions.ts';
import { checkRemoved, diffRemoved, removableRows, removedSql, type RemovableRow } from './lib/removed.ts';
import { d1, type Target } from './lib/wrangler.ts';

const FEED_URL = 'https://proximacentauri.ocarroeletrico.com/chargers.json';

const { values } = parseArgs({
  options: {
    local: { type: 'boolean', default: false },
    remote: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'allow-mass-missing': { type: 'boolean', default: false },
    feed: { type: 'string', default: FEED_URL },
  },
});
if (values.local === values.remote) {
  console.error('pass exactly one of --local or --remote');
  process.exit(2);
}
const target: Target = values.remote ? 'remote' : 'local';

// Raise it when the import reads or keeps something new: the next hourly run then
// goes over a feed an older version already imported, instead of skipping it.
const IMPORT_VERSION = '3';

const FEED_TIMEOUT_MS = 60_000;
const MAX_FEED_BYTES = 64 * 1024 * 1024;
const FEED_MAX_ATTEMPTS = 3;

function retryDelayMs(res: Response, attempt: number): number {
  const raw = res.headers.get('retry-after');
  if (raw !== null && /^\d+$/.test(raw.trim())) {
    return Math.min(Number(raw.trim()) * 1000, 30_000);
  }
  return 1000 * 2 ** (attempt - 1);
}

async function readFeedText(res: Response, src: string): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) {
    throw new Error(`feed: response exceeds ${MAX_FEED_BYTES} bytes from ${src}`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`feed: response exceeds ${MAX_FEED_BYTES} bytes from ${src}`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(out);
}

async function loadFeed(src: string): Promise<unknown> {
  if (!/^https?:\/\//.test(src)) return JSON.parse(readFileSync(src, 'utf8'));
  for (let attempt = 1; attempt <= FEED_MAX_ATTEMPTS; attempt++) {
    const res = await fetch(src, {
      headers: { 'user-agent': 'OlhaOPosto-import' },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (res.ok) return JSON.parse(await readFeedText(res, src));
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === FEED_MAX_ATTEMPTS) {
      throw new Error(`feed: HTTP ${res.status} from ${src}`);
    }
    await res.body?.cancel().catch(() => {});
    const waitMs = retryDelayMs(res, attempt);
    console.warn(`feed: HTTP ${res.status} from ${src}; retrying in ${waitMs} ms (${attempt}/${FEED_MAX_ATTEMPTS})`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error(`feed: failed to fetch ${src}`);
}

const feed = validateFeed(await loadFeed(values.feed));
const rows = toRows(feed);
const hidden = privateIds(feed);
console.log(`feed ${feed.generatedAt}: ${rows.stations.length} stations, ${rows.evses.length} points` +
  (rows.skipped.length ? `, ${rows.skipped.length} sites skipped` : ''));

d1(target, (db) => {
  const marks = new Map(db.query<{ key: string; value: string }>(
    `SELECT key, value FROM import_state WHERE key IN ('generated_at', 'import_version')`).map((m) => [m.key, m.value]));
  const rerun = values.force || marks.get('import_version') !== IMPORT_VERSION;
  if (marks.get('generated_at') === feed.generatedAt && !rerun) {
    console.log('feed unchanged since the last import; nothing to do (--force to rerun)');
    return;
  }
  // Parse locations before scanning D1: when a feed has invalid locations and
  // its stations were already applied on an earlier run, skip the ~31k-row
  // table reads completely instead of repeating them every hour.
  const loc = toLocationRows(feed);
  if (loc === 'invalid' && !rerun) {
    const done = db.query<{ value: string }>(`SELECT value FROM import_state WHERE key = 'stations_applied'`)[0]?.value;
    if (done?.split(' ')[0] === feed.generatedAt) {
      console.log('::warning::locations still invalid and stations for this feed were already applied; skipping D1 reads');
      return;
    }
  }
  // One scan of `stations` feeds NAP diff, OSM construction/operating diff and
  // location memberships instead of four separate full-table reads.
  type StationSnapshot = CurrentStation & CurrentRow & Membership & QuestionRow & Pick<RemovableRow, 'removed_on_osm'>;
  const allStations = db.query<StationSnapshot>(
    `SELECT ${STATION_COLUMNS.join(', ')}, source, status, codes, lifecycle, osm_stalls, access, questions, near_osm, location_id, area_id, removed_on_osm FROM stations`,
  );
  const current = {
    stations: allStations,
    evses: db.query<CurrentEvse>(`SELECT ${EVSE_COLUMNS.join(', ')}, status FROM evses`),
  };
  const d = diff(rows, current, hidden);
  console.log(`stations: +${d.insertStations.length} ~${d.updateStations.length} missing ${d.missingStations.length} private +${d.hideStations.length}` +
    ` | points: +${d.insertEvses.length} ~${d.updateEvses.length} missing ${d.missingEvses.length}` +
    (d.conflicts.length ? ` | conflicts (not NAP rows): ${d.conflicts.join(', ')}` : ''));

  const refusal = checkMissing(d, current.stations);
  if (refusal && !values['allow-mass-missing']) throw new Error(refusal);

  // Stations under construction. The NAP stations they may merge into are D1
  // as this run leaves it: the feed's rows active, the ones it dropped gone.
  // The private ones are out by now: neither missing nor there to merge.
  const hide = new Set(d.hideStations);
  const osmCurrent = allStations.filter((s) => s.source === 'osm' || s.source === 'lead')
    .map((s) => (hide.has(s.id) ? { ...s, status: 'private' } : s));
  // NAP stations flagged as still in service on OSM (missing from the NAP).
  const flagged = new Set(allStations.filter((s) => s.source === 'nap' && s.lifecycle === 'operating').map((s) => s.id));
  const gone = new Set(d.missingStations);
  const nap = new Map(current.stations.filter((s) => s.source === 'nap')
    .map((s) => [s.id, { id: s.id, status: hide.has(s.id) ? 'private' : gone.has(s.id) ? 'missing_from_nap' : s.status, code: s.code, osm_ref: s.osm_ref, lifecycle: flagged.has(s.id) ? 'operating' : null }]));
  for (const s of rows.stations) {
    if (!d.conflicts.includes(s.id)) nap.set(s.id, { id: s.id, status: 'active', code: s.code, osm_ref: s.osm_ref, lifecycle: flagged.has(s.id) ? 'operating' : null });
  }
  // Under construction (`planned`), in service only on OSM (`operating`) and to
  // confirm (`toConfirm`), one list: a site that opens keeps its id and moves
  // from one to the other.
  const present = new Set<Lifecycle>([...(feed.planned === undefined ? [] : ['construction' as const]),
    ...(feed.operating === undefined ? [] : ['operating' as const]),
    ...(feed.toConfirm === undefined ? [] : ['unconfirmed' as const])]);
  const osmRows = present.size ? toConstructionRows([...(feed.planned ?? []), ...(feed.operating ?? []), ...(feed.toConfirm ?? [])], hidden) : null;
  // A few hundred rows at most, read only on a run with a new feed.
  const aliases = new Map(db.query<{ old_id: string; new_id: string }>(`SELECT old_id, new_id FROM station_aliases`).map((a) => [a.old_id, a.new_id]));
  let cd = diffConstruction(osmRows, osmCurrent, [...nap.values()], present, aliases, hidden);
  const count = (l: Lifecycle) => (osmRows ?? []).filter((r) => r.lifecycle === l).length;
  console.log(osmRows === null
    ? `from OSM: no planned, operating or toConfirm array in the feed; merges ${cd.merges.length}`
    : `from OSM: ${count('construction')} under construction, ${count('operating')} in service` +
      (present.has('operating') ? '' : ' (no operating array)') +
      (present.has('unconfirmed') ? `, ${count('unconfirmed')} to confirm` : ' (no toConfirm array)') +
      `, +/~${cd.upsert.length} missing ${cd.missing.length} merges ${cd.merges.length}` +
      (cd.merges.length ? ` (${cd.merges.map((m) => `${m.from}->${m.to}`).join(', ')})` : '') +
      ` | NAP stations gone but in service on OSM: +${cd.napInService?.length ?? 0} -${cd.napCleared?.length ?? 0} reopened ${cd.napReopened?.length ?? 0}`);
  // The guards see what D1 has now, so the ones turning private count.
  const cRefusal = checkConstructionMissing(cd, allStations, [...flagged].filter((id) => !hide.has(id)).length, hide);
  if (cRefusal && !values['allow-mass-missing']) throw new Error(cRefusal);
  // Lists that look cut stay as they are and the rest is imported. The
  // workflow opens an issue about them (`held`).
  const held: string[] = [];
  const hold = (what: string) => { console.log(`::warning::${what}`); held.push(what); };
  const uncertain = checkToConfirm(cd, allStations, hide);
  if (uncertain && !values['allow-mass-missing']) {
    hold(uncertain);
    cd = holdToConfirm(cd, osmCurrent, osmRows ?? []);
    const listed = new Set(allStations.filter((s) => s.source !== 'nap' && s.lifecycle === 'unconfirmed').map((s) => s.id));
    d.hideStations = d.hideStations.filter((id) => !listed.has(id));
  }

  // Taken away, says OSM: only on the stations this run leaves gone from the
  // NAP or from OSM, and not in service on OSM.
  const cleared = new Set(cd.napCleared ?? []);
  const removable = removableRows(allStations.filter((s) => !hide.has(s.id)), {
    // Not the conflicts: a row of another source keeps what it has.
    active: new Set([...rows.stations.map((s) => s.id).filter((id) => !d.conflicts.includes(id)), ...cd.upsert.map((r) => r.id), ...cd.merges.map((m) => m.from)]),
    left: new Set([...gone, ...cd.missing]),
    inService: new Set([...[...flagged].filter((id) => !cleared.has(id)), ...(cd.napInService ?? []), ...(cd.napReopened ?? [])]),
  });
  let rd = diffRemoved(feed.removed, removable);
  const cut = checkRemoved(rd, removable);
  if (cut && !values['allow-mass-missing']) {
    hold(`removed on OSM: ${cut}`);
    rd = diffRemoved(undefined, removable);
  }
  console.log(feed.removed === undefined ? 'removed on OSM: no removed array in the feed'
    : `removed on OSM: ${feed.removed.length} in the feed | stations +${rd.set.length} -${rd.clear.length}`);

  // What is asked about the stations, as this run leaves them. Held with the
  // places to confirm: a cut list has no questions of the ones that stay.
  const inserted = [...rows.stations, ...cd.upsert].map((r) => r.id);
  const moved = new Map([...aliases, ...[...(cd.same ?? []), ...cd.merges].map((m): [string, string] => [m.from, m.to])]);
  let qd = uncertain && !values['allow-mass-missing'] ? null
    : diffQuestions(feed.questions, feed.questionHints, allStations, inserted, moved);
  const fewer = qd && checkQuestions(qd, allStations);
  if (fewer && !values['allow-mass-missing']) {
    hold(fewer);
    qd = null;
  }
  qd ??= moveQuestions(allStations, inserted, moved);
  console.log(feed.questions === undefined ? 'questions: no questions array in the feed'
    : `questions: ${feed.questions.length} in the feed | stations ~${qd.set.length}` +
      (qd.unknown.length ? ` | about no station here: ${qd.unknown.join(', ')}` : ''));

  // Locations (hubs and station areas). After the stations: the memberships
  // are written on the station rows, new ones included.
  let locSql: string[] = [];
  if (loc === null) {
    console.log('locations: no stationAreas/hubs in the feed; nothing touched');
  } else if (loc === 'invalid') {
    console.log('::warning::locations: one without finite coordinates or with a non-integer stall count; nothing touched, and the feed is retried next run');
  } else {
    const locCurrent = db.query<CurrentLocation>(`SELECT ${LOCATION_COLUMNS.join(', ')}, status FROM locations`);
    const memCurrent = allStations.filter((s) => s.location_id !== null || s.area_id !== null);
    const ids = new Set([...current.stations.map((s) => s.id), ...rows.stations.map((s) => s.id)]);
    const ld = diffLocations(loc, locCurrent, memCurrent, ids);
    console.log(`locations: ${loc.locations.length} in the feed, +/~${ld.upsert.length} dissolved ${ld.dissolved.length}` +
      ` | stations moved ${ld.members.length}` + (ld.successors.length ? ` | successors ${ld.successors.length}` : '') +
      (ld.revived.length ? ` | back ${ld.revived.length}` : '') + (ld.changes.length ? ` | changed ${ld.changes.length}` : '') +
      (loc.hubsRetired ? ' | schema 2: hubs retired' : ''));
    const lRefusal = checkDissolved(ld, locCurrent, loc.hubsRetired);
    if (lRefusal && !values['allow-mass-missing']) throw new Error(lRefusal);
    locSql = locationsSql(ld, feed.generatedAt);
  }

  // The stations come first: the merges point at the NAP stations. The
  // generated_at marker goes last, so a failed run is rerun.
  // Locations refused: everything else is written, but not the marker; the
  // stations_applied key tells the map's hourly refresh (src/sites.ts) that
  // the stations changed all the same. Its value is the feed's generatedAt
  // plus when it was written: a rerun of the same feed that corrects a station
  // still changes it, so the map rebuilds.
  const marker = toSql(d, feed.generatedAt);
  const applied = `INSERT INTO import_state (key, value) VALUES ('stations_applied', ${sqlValue(`${feed.generatedAt} ${new Date().toISOString()}`)}) ` +
    `ON CONFLICT (key) DO UPDATE SET value = excluded.value;`;
  const asked = questionsSql(qd, feed.generatedAt);
  const changes = [...marker.slice(0, -1), ...constructionSql(cd, feed.generatedAt), ...removedSql(rd, feed.generatedAt), ...asked, ...locSql];
  // Locations refused and nothing else changed: the next hourly runs see the
  // same feed again (no marker). Once its stations are applied, skip the
  // remote write, which makes D1 unavailable for a few seconds.
  if (loc === 'invalid' && changes.length === 0 && !rerun) {
    const done = db.query<{ value: string }>(`SELECT value FROM import_state WHERE key = 'stations_applied'`)[0]?.value;
    if (done?.split(' ')[0] === feed.generatedAt) {
      console.log('locations still refused and nothing else changed since the last run; nothing written');
      return;
    }
  }
  const version = `INSERT INTO import_state (key, value) VALUES ('import_version', ${sqlValue(IMPORT_VERSION)}) ` +
    `ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE import_state.value <> excluded.value;`;
  // Also with new questions: a rerun of the same feed must not wait for FORCED_HOUR to reach the map's files.
  const statements = [...changes, version, ...(loc === 'invalid' || asked.length ? [applied] : []), ...(loc === 'invalid' ? [] : marker.slice(-1))];
  if (values['dry-run']) {
    console.log(`dry run: ${statements.length} statements, nothing written`);
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'olhaoposto-import-'));
  try {
    const file = join(dir, 'import.sql');
    writeFileSync(file, statements.join('\n') + '\n');
    const written = db.executeFile(file);
    console.log(`done: ${statements.length} statements` + (written === null ? '' : `, ${written} rows written`));
    // Only a run that got here has looked at the lists, and one that is not in
    // the feed was not imported.
    const lists = held.length ? 'held' : feed.toConfirm && feed.removed ? 'ok' : '';
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `lists=${lists}\nheld=${held.join(' | ')}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
