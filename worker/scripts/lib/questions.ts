// Pure part of the import of the questions (Docs/arquitetura.md, *Perguntas sobre
// um posto*): the feed's `questions` and `questionHints` -> stations.questions,
// on every station they are about, whatever its source. No I/O, like stations.ts.

import { questionsOf, type Question } from '../../src/questions.ts';
import { sqlValue } from './stations.ts';

export interface FeedQuestion {
  stations?: unknown;   // ids, the main one first
  text?: unknown;       // third-party text
  tasks?: unknown;      // codes, the keys of questionHints
  lead?: unknown;
  empty?: unknown;
}
export type FeedHints = Record<string, { pt?: unknown; en?: unknown } | undefined>;

export interface QuestionRow { id: string; questions: string | null }
export interface QuestionDiff {
  set: { id: string; questions: string | null }[];   // only the ones that change
  unknown: string[];                                  // ids of the feed that are no station here
}

// Third-party text: each on one line, no control characters, capped. D1 refuses a
// statement over 100 KB, so there is a most of everything on a station, and of
// all of it together (a character can take 6 bytes).
const MAX_TEXTS = 5;
const MAX_HINTS = 5;
const MAX_QUESTIONS = 5;
const MAX_TEXT = 500;
const MAX_BYTES = 90_000;
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const clean = (raw: unknown): string[] => [...new Set(list(raw)
  .map((n) => [...n.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()].slice(0, MAX_TEXT).join('')).filter(Boolean))].slice(0, MAX_TEXTS);

function hintsOf(tasks: unknown, hints: FeedHints): Question['hints'] {
  const out = new Map<string, Question['hints'][number]>();
  for (const k of list(tasks)) {
    const h = Object.hasOwn(hints, k) ? hints[k] : undefined;
    const [pt] = clean([h?.pt]);
    const [en] = clean([h?.en]);
    if (pt && en) out.set(pt, { pt, en });
  }
  return [...out.values()].slice(0, MAX_HINTS);
}

const bytes = (qs: Question[]) => new TextEncoder().encode(sqlValue(JSON.stringify(qs))).length;
function fit(all: Question[]): Question[] {
  const qs = all.slice(0, MAX_QUESTIONS);
  while (bytes(qs) > MAX_BYTES) qs.pop();
  return qs;
}

// A merge may land on a station that merges too.
function placeIn(moved: ReadonlyMap<string, string>): (id: string) => string {
  return (id) => {
    for (let i = 0; i < 5 && moved.has(id); i++) id = moved.get(id)!;
    return id;
  };
}

// `current`: every row of `stations`. `added`: the ids this run inserts.
// `moved`: old id -> new id, the aliases and this run's merges. Questions follow
// them, and a merged row keeps none. null when the feed has no questions array:
// what is there stays.
export function diffQuestions(
  questions: FeedQuestion[] | undefined, hints: FeedHints | undefined,
  current: QuestionRow[], added: Iterable<string>, moved: ReadonlyMap<string, string>,
): QuestionDiff | null {
  if (questions === undefined) return null;
  const known = new Set([...current.map((s) => s.id), ...added]);
  const place = placeIn(moved);
  const want = new Map<string, Question[]>();
  const unknown = new Set<string>();
  for (const q of questions) {
    const text = clean(q?.text);
    const about = [...new Set(list(q?.stations).map(place))];
    const ids = about.filter((id) => known.has(id));
    for (const id of about) if (!known.has(id)) unknown.add(id);
    if (!text.length || !ids.length) continue;
    const kept: Question = {
      id: ids[0], text, hints: hintsOf(q.tasks, hints ?? {}),
      ...(q.lead === true ? { lead: true } : {}), ...(q.empty === true ? { empty: true } : {}),
    };
    for (const id of ids) want.set(id, fit([...(want.get(id) ?? []), kept]));
  }
  const has = new Map(current.map((s) => [s.id, s.questions]));
  const set: QuestionDiff['set'] = [];
  for (const [id, qs] of want) {
    const json = JSON.stringify(qs);
    if ((has.get(id) ?? null) !== json) set.push({ id, questions: json });
  }
  for (const s of current) if (s.questions !== null && !want.has(s.id)) set.push({ id: s.id, questions: null });
  return { set, unknown: [...unknown] };
}

// When the feed's questions are not used (held, or not in it): the ones already
// here still follow this run's merges, after those of the station they land on.
export function moveQuestions(current: QuestionRow[], added: Iterable<string>, moved: ReadonlyMap<string, string>): QuestionDiff {
  const known = new Set([...current.map((s) => s.id), ...added]);
  const place = placeIn(moved);
  const has = new Map(current.map((s) => [s.id, s.questions]));
  const want = new Map<string, Question[]>();
  const set: QuestionDiff['set'] = [];
  for (const s of current) {
    const to = place(s.id);
    if (s.questions === null || to === s.id || !known.has(to)) continue;
    want.set(to, [...(want.get(to) ?? questionsOf(has.get(to))), ...questionsOf(s.questions)]);
    set.push({ id: s.id, questions: null });
  }
  // The station a question names may be one that merged, wherever it is asked.
  for (const s of current) {
    if (s.questions === null || place(s.id) !== s.id || want.has(s.id)) continue;
    const qs = questionsOf(s.questions);
    if (qs.some((q) => place(q.id) !== q.id)) want.set(s.id, qs);
  }
  for (const [id, qs] of want) {
    const once = new Map(qs.map((q) => ({ ...q, id: place(q.id) })).map((q) => [JSON.stringify([q.id, q.text]), q]));
    const json = JSON.stringify(fit([...once.values()]));
    if ((has.get(id) ?? null) !== json) set.push({ id, questions: json });
  }
  return { set, unknown: [] };
}

// Guard against a cut array: less than half as many stations with questions as
// before (one that merges passes them on). They stay as they were, and the rest is
// imported.
export function checkQuestions(d: QuestionDiff, current: QuestionRow[]): string | null {
  const before = new Set(current.filter((s) => s.questions !== null).map((s) => s.id));
  const after = before.size + d.set.filter((s) => s.questions !== null && !before.has(s.id)).length - d.set.filter((s) => s.questions === null).length;
  return before.size >= 10 && after < before.size / 2
    ? `questions on ${after} stations, ${before.size} before: left as they were. Check the feed; rerun with --force --allow-mass-missing if it is right.`
    : null;
}

// After the stations and the merges.
export function questionsSql(d: QuestionDiff, generatedAt: string): string[] {
  return d.set.map((s) => `UPDATE stations SET questions = ${sqlValue(s.questions)}, updated_at = ${sqlValue(generatedAt)} WHERE id = ${sqlValue(s.id)};`);
}
