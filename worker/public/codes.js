// @ts-check
// Station codes and operators of a location, short enough for the upload
// page: someone sending a photo of a hub with 20 stations recognises the
// place by its operators, not by 20 codes. Plain JavaScript so the page loads
// it as is and the tests import the same file.

/**
 * The location's operators, most stations first.
 * @param {{ operator: string | null }[]} stations
 * @returns {{ name: string | null, n: number }[]}
 */
export function operatorCounts(stations) {
  /** @type {Map<string | null, number>} */
  const counts = new Map();
  for (const s of stations) counts.set(s.operator ?? null, (counts.get(s.operator ?? null) ?? 0) + 1);
  return [...counts].map(([name, n]) => ({ name, n }))
    // Unknown operator last; ties by name, so the order does not move.
    .sort((a, b) => (a.name === null ? 1 : 0) - (b.name === null ? 1 : 0) || b.n - a.n || String(a.name).localeCompare(String(b.name)));
}

/**
 * Codes grouped by prefix, runs of consecutive numbers as ranges:
 * MOT-ALM-00155, -00156, -00157, -00160 → «MOT-ALM-00155–00157, 00160».
 * A gap stays visible: never «155/.../168» when some are missing.
 * @param {string[]} ids
 * @returns {string[]} one entry per prefix, in order of first appearance
 */
export function groupCodes(ids) {
  /** @type {Map<string, string[]>} */
  const byPrefix = new Map();
  for (const id of [...new Set(ids)]) {
    const cut = id.lastIndexOf('-');
    const prefix = cut > 0 ? id.slice(0, cut + 1) : '';
    const list = byPrefix.get(prefix) ?? [];
    list.push(id.slice(prefix.length));
    byPrefix.set(prefix, list);
  }
  return [...byPrefix].map(([prefix, tails]) => {
    const numeric = tails.every((t) => /^\d+$/.test(t));
    if (!numeric) return prefix + tails.sort().join(', ');
    tails.sort((a, b) => Number(a) - Number(b));
    /** @type {string[][]} */
    const runs = [];
    for (const t of tails) {
      const run = runs.at(-1);
      if (run && Number(t) === Number(run.at(-1)) + 1) run.push(t);
      else runs.push([t]);
    }
    return prefix + runs.map((r) => (r.length === 1 ? r[0] : `${r[0]}–${r.at(-1)}`)).join(', ');
  });
}
