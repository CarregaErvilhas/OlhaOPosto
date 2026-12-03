// Runs wrangler against the local or the remote D1.
//
// The repo never holds the D1 database id nor the KV namespace id (wrangler.json
// has the placeholder "local-only", which only works for --local). For remote
// commands we look the ids up by name with the caller's credentials (`wrangler login`, or
// CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID in CI), write a throwaway copy
// of the config next to wrangler.json, and delete it afterwards.

import { execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = join(WORKER_DIR, 'node_modules', '.bin', 'wrangler');
const CONFIG = join(WORKER_DIR, 'wrangler.json');
// Ignored by git (.gitignore). Same folder as wrangler.json so `main` and
// `migrations_dir` resolve the same way.
const REMOTE_CONFIG = join(WORKER_DIR, '.wrangler.remote.json');
export const DB_NAME = 'pictures';
// The OAuth grants of the MCP server (src/oauth.ts). The deploy creates it when
// missing; when it cannot, the
// Worker deploys without the binding and OAuth answers 503.
export const OAUTH_KV_TITLE = 'olhaoposto-oauth';

const opts = (extra: ExecFileSyncOptions = {}): ExecFileSyncOptions => ({
  cwd: WORKER_DIR,
  maxBuffer: 256 * 1024 * 1024,
  ...extra,
});

export function wrangler(args: string[], capture = false): string {
  const out = execFileSync(BIN, args, opts({ stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' }));
  return capture ? String(out) : '';
}

function remoteDatabaseId(): string {
  const list = JSON.parse(wrangler(['d1', 'list', '--json'], true)) as { name: string; uuid: string }[];
  const db = list.find((d) => d.name === DB_NAME);
  if (!db) throw new Error(`D1 database "${DB_NAME}" not found in this account (Docs/cloudflare.md)`);
  return db.uuid;
}

function remoteKvId(title: string): string | null {
  const list = JSON.parse(wrangler(['kv', 'namespace', 'list'], true)) as { id: string; title: string }[];
  return list.find((n) => n.title === title)?.id ?? null;
}

// Creates the KV namespace; null when the credentials cannot (no KV permission).
function createKv(title: string): string | null {
  try {
    wrangler(['kv', 'namespace', 'create', title], true);
  } catch {
    return null;
  }
  return remoteKvId(title);
}

// What a remote config does with the OAuth KV: 'create' (the deploy) creates
// it if missing, 'lookup' only fills in its id, 'skip' leaves it out. D1-only
// work uses 'skip': the import's API token has no KV permission, and listing
// the namespaces with it fails the whole run.
export type KvMode = 'create' | 'lookup' | 'skip';

const dropOauthKv = (config: { kv_namespaces: { binding: string }[] }) => {
  config.kv_namespaces = config.kv_namespaces.filter((ns) => ns.binding !== 'OAUTH_KV');
};

// Writes a config that points at the real D1 and KV; the caller removes it.
function writeRemoteConfig(kvMode: KvMode): string {
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const id = remoteDatabaseId();
  for (const db of config.d1_databases) if (db.database_name === DB_NAME) db.database_id = id;
  if (kvMode === 'skip') {
    dropOauthKv(config);
  } else {
    const kv = remoteKvId(OAUTH_KV_TITLE) ?? (kvMode === 'create' ? createKv(OAUTH_KV_TITLE) : null);
    if (kv) {
      for (const ns of config.kv_namespaces) if (ns.binding === 'OAUTH_KV') ns.id = kv;
    } else {
      console.warn(`KV namespace "${OAUTH_KV_TITLE}" not found: deploying without OAUTH_KV (Docs/cloudflare.md)`);
      dropOauthKv(config);
    }
  }
  writeFileSync(REMOTE_CONFIG, JSON.stringify(config, null, 2));
  return REMOTE_CONFIG;
}

// Calls fn with the path of a config that points at the real D1 and KV, then
// removes it.
export function withRemoteConfig<T>(fn: (config: string) => T, kvMode: KvMode = 'lookup'): T {
  const config = writeRemoteConfig(kvMode);
  try {
    return fn(config);
  } finally {
    rmSync(config, { force: true });
  }
}

// The same for work that awaits in between (scripts/galleries.ts): the file
// stays until fn's promise settles.
export async function withRemoteConfigAsync<T>(fn: (config: string) => Promise<T>, kvMode: KvMode = 'lookup'): Promise<T> {
  const config = writeRemoteConfig(kvMode);
  try {
    return await fn(config);
  } finally {
    rmSync(config, { force: true });
  }
}

export type Target = 'local' | 'remote';

// One D1 session: query() for reads, executeFile() for the write batch.
export interface D1Session {
  query: <R>(sql: string) => R[];
  executeFile: (path: string) => number | null;
}

function d1Session(target: Target, config: string | null): D1Session {
  const base = ['d1', 'execute', 'DB', `--${target}`, ...(config ? ['-c', config] : [])];
  return {
    query: <R>(sql: string) => {
      const out = JSON.parse(wrangler([...base, '--json', '--command', sql], true));
      return (out[0]?.results ?? []) as R[];
    },
    // Rows written, summed over the statements (D1's meta).
    // The write already happened once wrangler exits 0, so an output we
    // cannot read is not an error: rows_written is then just unknown. Remote
    // runs print upload progress on stdout before the JSON, so parse from the
    // first line that opens it. The local D1 never reports rows_written.
    executeFile: (path: string) => {
      const raw = wrangler([...base, '--json', '--yes', '--file', path], true);
      const start = raw.search(/^\[/m);
      let out: unknown;
      try {
        out = JSON.parse(start < 0 ? raw : raw.slice(start));
      } catch {
        return null;
      }
      const results = (Array.isArray(out) ? out : [out]) as { meta?: { rows_written?: number } }[];
      if (!results.some((r) => typeof r?.meta?.rows_written === 'number')) return null;
      return results.reduce((n, r) => n + (r?.meta?.rows_written ?? 0), 0);
    },
  };
}

export function d1<T>(target: Target, fn: (db: D1Session) => T): T {
  return target === 'remote' ? withRemoteConfig((config) => fn(d1Session(target, config)), 'skip') : fn(d1Session(target, null));
}

// d1() for work that awaits in between.
export function d1Async<T>(target: Target, fn: (db: D1Session) => Promise<T>): Promise<T> {
  return target === 'remote'
    ? withRemoteConfigAsync((config) => fn(d1Session(target, config)), 'skip')
    : fn(d1Session(target, null));
}
