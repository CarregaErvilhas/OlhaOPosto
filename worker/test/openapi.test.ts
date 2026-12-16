import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import worker from '../src/index.ts';
import { openApiSpec } from '../src/openapi.ts';

const INDEX = readFileSync(join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf8');

// Every /api/v1 route in index.ts: a quoted path ('/api/v1/ranking') or a
// regex (/^\/api\/v1\/stations\/([^/]+)$/), both normalised to {} for a parameter.
function indexRoutes(): Set<string> {
  const routes = new Set<string>();
  for (const m of INDEX.matchAll(/'(\/api\/v1\/[A-Za-z0-9._/-]+)'/g)) routes.add(m[1]);
  for (const m of INDEX.matchAll(/\/\^((?:\\\/api\\\/v1)(?:\\\/(?:[A-Za-z0-9._-]+|\(\[\^\/\]\+\)))*)\$\//g)) {
    routes.add(m[1].replace(/\\\//g, '/').replace(/\(\[\^\/\]\+\)/g, '{}'));
  }
  return routes;
}
const specRoutes = () => new Set(Object.keys(openApiSpec().paths).map((p) => '/api/v1' + p.replace(/\{[^}]+\}/g, '{}')));

test('openapi: every /api/v1 route in index.ts is in the spec, and the spec has no other', () => {
  const inIndex = indexRoutes();
  const inSpec = specRoutes();
  // A sanity floor, so a broken extraction cannot pass by finding nothing.
  assert.ok(inIndex.size >= 10, `found only ${[...inIndex]}`);
  assert.deepEqual([...inIndex].filter((r) => !inSpec.has(r)).sort(), [], 'routes missing from the spec');
  assert.deepEqual([...inSpec].filter((r) => !inIndex.has(r)).sort(), [], 'spec paths with no route');
});

test('openapi: the methods match what index.ts serves for the write routes', () => {
  const paths = openApiSpec().paths as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(paths['/photos']), ['post']);
  assert.deepEqual(Object.keys(paths['/photos/{id}']).sort(), ['delete', 'get', 'patch']);
  assert.deepEqual(Object.keys(paths['/selections/{target}']), ['put']);
  assert.deepEqual(Object.keys(paths['/stations']), ['get']);
  for (const m of ["method === 'DELETE'", "method === 'PATCH'", "method === 'PUT'", "pathname === '/api/v1/photos'", "pathname === '/api/v1/stations'"]) {
    assert.ok(INDEX.includes(m), m);
  }
});

test('openapi: a well-formed 3.1 document, every $ref resolves, every operation has an id', () => {
  const spec = openApiSpec();
  assert.equal(spec.openapi, '3.1.0');
  const text = JSON.stringify(spec);
  for (const m of text.matchAll(/#\/components\/schemas\/([A-Za-z]+)/g)) {
    assert.ok(m[1] in spec.components.schemas, `missing schema ${m[1]}`);
  }
  const ops = Object.values(spec.paths).flatMap((p) => Object.values(p as Record<string, { operationId?: string }>));
  const ids = ops.map((o) => o.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  // Writes say how to authenticate.
  const del = (spec.paths['/photos/{id}'] as { delete: { security: unknown[] } }).delete;
  assert.deepEqual(del.security, [{ bearer: [] }, { session: [] }]);
});

test('GET /api/v1/openapi.json serves the spec with open CORS', async () => {
  const res = await worker.fetch(new Request('https://olhaoposto.ocarroeletrico.com/api/v1/openapi.json'), {} as never, {} as never);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = await res.json() as { openapi: string; servers: { url: string }[] };
  assert.equal(body.openapi, '3.1.0');
  assert.equal(body.servers[0].url, 'https://olhaoposto.ocarroeletrico.com/api/v1');
});

// Every key a body from bodies.ts carries is in its schema, all the way down,
// so a field added to the API cannot go undocumented. Built from full rows
// (every optional branch on) so each key shows up at least once.
import { evseBody, mainPhotoBody, searchBody, stationBody } from '../src/bodies.ts';

type Schema = { $ref?: string; oneOf?: Schema[]; anyOf?: Schema[]; properties?: Record<string, Schema>; items?: Schema; prefixItems?: Schema[] };

function undocumented(value: unknown, schema: Schema, path: string, spec = openApiSpec() as { components: { schemas: Record<string, Schema> } }): string[] {
  if (schema.$ref) return undocumented(value, spec.components.schemas[schema.$ref.split('/').pop()!], path, spec);
  if (value === null || typeof value !== 'object') return [];
  const options = schema.oneOf ?? schema.anyOf;
  if (options) {
    const fits = options.filter((s) => (s as { type?: string }).type !== 'null');
    return fits.length ? undocumented(value, fits[0], path, spec) : [];
  }
  if (Array.isArray(value)) return schema.items ? value.flatMap((v, i) => undocumented(v, schema.items!, `${path}[${i}]`, spec)) : [];
  if (!schema.properties) return [`${path}: object with no properties in the spec`];
  return Object.entries(value).flatMap(([k, v]) =>
    k in schema.properties! ? undocumented(v, schema.properties![k], `${path}.${k}`, spec) : [`${path}.${k}`]);
}

test('openapi: every field bodies.ts sends is in its schema', () => {
  const schemas = (openApiSpec() as { components: { schemas: Record<string, Schema> } }).components.schemas;
  const station = {
    id: 'OSM-w1', code: 'X-1', opc: 'EDP', operator: 'EDP', name: 'N', address: 'A', municipality: 'M', region: 'R',
    lat: 38.7, lon: -9.1, status: 'active', osm_ref: 'way/1', updated_at: 'x', source: 'osm', codes: 'X-1 X-2',
    lifecycle: 'operating', access: 'customers', location_id: 'HUB-w1', location_name: 'H',
  };
  const point = { point_id: 'P1', evse_id: 'PT*EDP*E1', evse_compact: 'PTEDPE1', connector: 'CCS', max_kw: 50, dc: 1, status: 'available' };
  const mains = { 'OSM-w1': { credit: 'Ana', panoramax_id: 'p1', photo_id: 'f1' }, PTEDPE1: { credit: 'Ana', panoramax_id: 'p2', photo_id: 'f2' } };
  const own = [{ id: 'f3', credit: 'Ana', panoramax_id: 'p3', evse_compact: 'PTEDPE1', kind: 'plate' as const }];
  const manualStation = {
    ...station, id: 'MAN-AAAAAAAAAA', source: 'manual', codes: 'AMD-00051', lifecycle: null, access: null, reviewed_at: null,
  };
  const problems = [
    ...undocumented(stationBody({ station, points: [point], mains: mains as never, own }), schemas.Station, 'Station'),
    ...undocumented(stationBody({ station: manualStation, points: [], mains: {}, own: [] }), schemas.Station, 'Station(manual)'),
    ...undocumented(searchBody({ ...station, lifecycle: 'construction' } as never), schemas.SearchRow, 'SearchRow'),
    ...undocumented(searchBody({ ...manualStation } as never), schemas.SearchRow, 'SearchRow(manual)'),
    ...undocumented(evseBody({
      station_id: 'S', name: 'N', opc: 'O', operator: 'O', point_id: 'P1', evse_id: 'E', evse_compact: 'C', connector: 'CCS',
      max_kw: 50, dc: 1, status: 'available', updated_at: 'x', lat: 1, lon: 2,
      socket_photo: 1, socket_credit: 'A', socket_pano: 'p', station_photo: 1, station_credit: 'A', station_pano: 'q',
    }), schemas.Evse, 'Evse'),
    ...undocumented(mainPhotoBody({ target: 'S', station_id: 'S', code: 'C', credit: 'A', panoramax_id: 'p', photo_id: 'f', published_at: 'x' }),
      (schemas.MainPhotos.properties!.photos as Schema).items!, 'MainPhotos.photos[]'),
  ];
  assert.deepEqual(problems, []);
});

test('openapi: includes hosted licensing metadata and LicenseMeta schema', () => {
  const spec = openApiSpec();
  assert.equal(spec.info['x-license'].url, 'https://ocarroeletrico.com/licenciamento/');
  assert.equal(spec.info['x-license'].commercial, 'licence_required');
  assert.equal(spec.externalDocs.url, 'https://ocarroeletrico.com/en/licensing/');
  assert.ok('LicenseMeta' in spec.components.schemas);
});
