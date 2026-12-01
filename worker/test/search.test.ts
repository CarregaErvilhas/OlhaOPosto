// Word search on the real FTS5 SQL: a country name typed next to a town must
// not narrow the town to the operators named after the country (#141).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { searchStations, type Env } from '../src/data.ts';
import { d1 } from './d1.ts';

test('searchStations: "Beja, Portugal" finds every station in Beja', async () => {
  const db = d1();
  db.sql.exec(`
    INSERT INTO stations (id, code, name, municipality, operator, lat, lon, source, status, updated_at) VALUES
      ('IBD-BJA-00013', 'BJA-00013', 'PCUR Beja', 'Beja', 'Iberdrola Clientes Portugal, Unipessoal, Lda', 38.01, -7.86, 'nap', 'active', 'x'),
      ('EDP-BJA-00001', 'BJA-00001', 'Beja Centro', 'Beja', 'EDP Comercial', 38.02, -7.87, 'nap', 'active', 'x'),
      ('EDP-LSB-00001', 'LSB-00001', 'Lisboa', 'Lisboa', 'Galp Portugal', 38.72, -9.14, 'nap', 'active', 'x');
  `);
  const env = { DB: db } as unknown as Env;
  const ids = async (q: string) => (await searchStations(env, q, 20)).map((r) => r.id).sort();
  assert.deepEqual(await ids('beja, portugal'), ['EDP-BJA-00001', 'IBD-BJA-00013']);
  assert.deepEqual(await ids('Beja'), ['EDP-BJA-00001', 'IBD-BJA-00013']);
  // Alone, "Portugal" still searches: here, the operators named after it.
  assert.deepEqual(await ids('Portugal'), ['EDP-LSB-00001', 'IBD-BJA-00013']);
});
