// The moderation decisions that no other row records (migration 0049): a
// removal request decided, a visitor's flag closed, and two places that look
// like one but are not. And a published photo a moderator blurred
// (src/blur.ts), under `takedown` when it answered a removal request. The history lists them (src/decisions.ts), and «Por
// tratar» leaves out the pairs already answered (src/inbox.ts).
import { warn } from './tasks.ts';

interface Stmt {
  bind(...values: unknown[]): Stmt;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
const db = (env: { DB: unknown }) => env.DB as unknown as { prepare(sql: string): Stmt };

export type LogKind = 'takedown' | 'photo' | 'flag' | 'missing' | 'redrawn';
export type LogDecision = 'removed' | 'kept' | 'blurred' | 'right' | 'not_same';
export interface LogEntry {
  kind: LogKind;
  subject: string;
  place?: string | null;
  decision: LogDecision;
  detail?: string | null;
}

export async function writeLog(env: { DB: unknown }, e: LogEntry, userId: string, now: Date): Promise<void> {
  await db(env).prepare(
    `INSERT INTO moderation_log (kind, subject, place, decision, detail, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(e.kind, e.subject, e.place ?? null, e.decision, e.detail ?? null, userId, now.toISOString()).run();
}

// After a decision that already happened: a log that fails must not say that
// the decision did.
export const noteDecision = (env: { DB: unknown }, e: LogEntry, userId: string, now: Date): Promise<void> =>
  writeLog(env, e, userId, now).catch(warn(`moderation log: ${e.kind} ${e.subject}`)) as Promise<void>;

// «Não é o mesmo», as subject + detail. A new suggestion is a new pair, so the
// item comes back when there is something new to look at.
export const pairKey = (subject: string, detail: string | null) => `${subject} ${detail ?? ''}`;
export async function notSame(env: { DB: unknown }, kind: 'missing' | 'redrawn', subjects: string[]): Promise<Set<string>> {
  if (!subjects.length) return new Set();
  const { results } = await db(env).prepare(
    `SELECT m.subject, m.detail FROM json_each(?1) w CROSS JOIN moderation_log m ON m.kind = ?2 AND m.subject = w.value
      WHERE m.decision = 'not_same'`,
  ).bind(JSON.stringify(subjects), kind).all<{ subject: string; detail: string | null }>();
  return new Set(results.map((r) => pairKey(r.subject, r.detail)));
}
