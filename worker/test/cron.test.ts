import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PURGE_BATCH, drainPurgeQueue } from '../src/publish.ts';
import { failed, runTasks } from '../src/tasks.ts';
import { d1 } from './d1.ts';

// A full queue: Workers Free allows 50 D1 queries per invocation, and a batch
// counts as one, so the drain makes two (the SELECT and the batch), not 101.
function queued(n: number) {
  const db = d1();
  const ins = db.sql.prepare('INSERT INTO purge_queue (url, queued_at) VALUES (?, ?)');
  for (let i = 0; i < n; i++) ins.run(`https://pictures.test/${String(i).padStart(3, '0')}.jpg`, '2000-01-01T00:00:00.000Z');
  let queries = 0;
  const DB = {
    prepare(sql: string) {
      const s = db.prepare(sql);
      return { ...s, bind(...a: unknown[]) { s.bind(...a); return this; },
        all: (...a: []) => { queries++; return s.all(...a); }, run: () => { queries++; return s.run(); }, step: () => s.step() };
    },
    batch(stmts: { step(): unknown }[]) { queries++; return db.batch(stmts); },
  };
  const left = () => db.sql.prepare('SELECT url, attempts, last_error FROM purge_queue ORDER BY url').all() as
    { url: string; attempts: number; last_error: string | null }[];
  return { env: { DB, CF_ZONE_ID: 'z', CF_CACHE_PURGE_TOKEN: 'c' } as never, queries: () => queries, left };
}

test('drainPurgeQueue: a full queue in one batch, accepted', async () => {
  const q = queued(PURGE_BATCH + 5);
  const purges: string[][] = [];
  const ok = async (_url: string, init?: RequestInit) => { purges.push(JSON.parse(String(init!.body)).files); return new Response('{}'); };
  assert.equal(await drainPurgeQueue(q.env, ok), PURGE_BATCH);
  assert.equal(q.queries(), 2);
  assert.equal(purges.length, 1);
  assert.equal(purges[0].length, PURGE_BATCH);
  // The oldest go first; the rest wait for the next run.
  assert.deepEqual(q.left().map((r) => r.url), ['https://pictures.test/100.jpg', 'https://pictures.test/101.jpg',
    'https://pictures.test/102.jpg', 'https://pictures.test/103.jpg', 'https://pictures.test/104.jpg']);
});

test('drainPurgeQueue: refused, every URL stays with the error, in one batch', async () => {
  const q = queued(PURGE_BATCH);
  const log = console.error;
  console.error = () => {};
  try {
    const down = async () => new Response('{"errors":[{"code":10000,"message":"Authentication error"}]}', { status: 403 });
    assert.equal(await drainPurgeQueue(q.env, down), 0);
  } finally {
    console.error = log;
  }
  assert.equal(q.queries(), 2);
  assert.equal(q.left().length, PURGE_BATCH);
  assert.ok(q.left().every((r) => r.attempts === 1 && r.last_error === 'HTTP 403: 10000 Authentication error'));
});

test('drainPurgeQueue: a refused batch goes to the back, so the URLs behind it get their turn', async () => {
  const q = queued(PURGE_BATCH + 5);
  const log = console.error;
  console.error = () => {};
  const sent: string[][] = [];
  let refuse = true;
  const fetcher = async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)).files);
    return refuse ? new Response('{}', { status: 400 }) : new Response('{}');
  };
  try {
    assert.equal(await drainPurgeQueue(q.env, fetcher, new Date('2999-01-01T00:00:00Z')), 0);
  } finally {
    console.error = log;
  }
  refuse = false;
  assert.equal(await drainPurgeQueue(q.env, fetcher, new Date('2999-01-01T00:00:00Z')), PURGE_BATCH);
  // The five that never had a turn go first now.
  assert.deepEqual(sent[1].slice(0, 5), ['https://pictures.test/100.jpg', 'https://pictures.test/101.jpg',
    'https://pictures.test/102.jpg', 'https://pictures.test/103.jpg', 'https://pictures.test/104.jpg']);
});

test('runTasks: a failing task is logged by name and the next ones still run', async () => {
  const ran: string[] = [];
  const logged: string[] = [];
  await runTasks([
    ['first', async () => { ran.push('first'); }],
    ['second', async () => { throw new Error('D1 said no'); }],
    ['third', async () => { ran.push('third'); }],
  ], (...a) => logged.push(a.join(' ')));
  assert.deepEqual(ran, ['first', 'third']);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^cron task second failed: Error: D1 said no/);
});

test('failed: a step of a task is logged by name and resolves to its fallback', async () => {
  const logged: string[] = [];
  const log = (...a: unknown[]) => { logged.push(a.join(' ')); };
  const n = await Promise.reject(new Error('R2 down')).catch(failed('syncCopies', 0, log));
  assert.equal(n, 0);
  assert.match(logged[0], /^cron task syncCopies failed: Error: R2 down/);
});
