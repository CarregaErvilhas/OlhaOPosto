// A D1 stand-in on node:sqlite with every migration applied, so the tests
// run the real SQL. Only the calls the Worker uses.
// Every SELECT/WITH/UPDATE/DELETE originating from worker/src/ is checked once
// per process against EXPLAIN QUERY PLAN on a production-shaped DB (querybudget.ts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertQueryPlan } from './querybudget.ts';

const DIR = join(import.meta.dirname, '..', 'migrations');

function workerOrigin(): string | null {
  const stack = new Error().stack ?? '';
  for (const line of stack.split('\n')) {
    const m = line.match(/[\\/]worker[\\/]src[\\/]([^)\s]+)/);
    if (m) return m[1];
  }
  return null;
}

export function d1() {
  // D1's own limits: 5 terms in a UNION and 100 bound parameters (SQLite alone
  // takes 500 and 32 766). Older Node versions ignore the option;
  // test/querybudget.ts counts the terms too.
  const sql = new DatabaseSync(':memory:', { limits: { compoundSelect: 5, variableNumber: 100 } } as object);
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(join(DIR, f), 'utf8'));
  }
  // D1 reports `changes` as every row the statement wrote, the rows its
  // triggers wrote included (sqlite3_total_changes before and after), not
  // sqlite3_changes as node:sqlite does. A guard such as `changes === 1` on an
  // UPDATE that fires a trigger sees 2 in production: count the same way here.
  const total = () => Number((sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
  const exec = (st: ReturnType<typeof sql.prepare>, args: unknown[]) => {
    const before = total();
    st.run(...(args as never[]));
    return total() - before;
  };
  const prepare = (query: string) => {
    const origin = workerOrigin();
    if (origin) assertQueryPlan(query, origin);
    let args: unknown[] = [];
    const s = {
      bind(...a: unknown[]) { args = a; return s; },
      async first<T>() { return (sql.prepare(query).get(...(args as never[])) ?? null) as T | null; },
      async all<T>() { return { results: sql.prepare(query).all(...(args as never[])) as T[] }; },
      async run() { return { meta: { changes: exec(sql.prepare(query), args) } }; },
      // For batch: the rows and the changes, as D1 returns for each statement.
      step() {
        const st = sql.prepare(query);
        if (st.columns().length) return { results: st.all(...(args as never[])), meta: { changes: 0 } };
        return { results: [], meta: { changes: exec(st, args) } };
      },
    };
    return s;
  };
  return {
    sql,
    prepare,
    // One transaction, like D1: a statement that throws undoes the others.
    async batch(stmts: { step(): unknown }[]) {
      sql.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.step());
        sql.exec('COMMIT');
        return out;
      } catch (err) {
        sql.exec('ROLLBACK');
        throw err;
      }
    },
  };
}
