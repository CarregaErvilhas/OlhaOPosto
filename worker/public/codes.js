// @ts-check
// A location on the upload page: its operators, short enough for someone at a
// hub with 20 stations to recognise the place, and what a photo of it needs.
// Plain JavaScript so the page loads it as is and the tests import the same
// file.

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
 * The location chosen, from GET /api/v1/locations/{id}: the stations in it,
 * and the one to send its photos with (in service first). Null when no photo
 * can go to it (unknown, dissolved or without stations).
 * @param {{ id: string, name: string | null, level: string, floor: string | null, status: string,
 *   stations: { id: string, status: string }[] } | null} body
 */
export function locationPreset(body) {
  if (body?.status !== 'active' || !body.stations?.length) return null;
  const carrier = body.stations.find((s) => s.status === 'active') ?? body.stations[0];
  const { id, name, level, floor } = body;
  return { id, name, level, floor, carrier: carrier.id, stations: new Set(body.stations.map((s) => s.id)) };
}
