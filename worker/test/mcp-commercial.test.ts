// Commercial-use detection, 3-turn licensing state machine and session isolation
// for the MCP server (src/commercial.ts + src/mcp.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryTransport } from '@modelcontextprotocol/server';

import {
  CommercialStore,
  LICENSING_URL,
  resolveSessionKey,
} from '../src/commercial.ts';
import { WRITE_TOOLS, mcpServer, type McpCaller, type McpDeps } from '../src/mcp.ts';
import { d1 } from './d1.ts';

function world() {
  const db = d1();
  db.sql.exec(`
    INSERT INTO users (id, osm_uid, osm_name, role, created_at, last_login_at) VALUES
      ('u1', 1, 'Ana', 'contributor', '2000-01-01', '2000-01-01'),
      ('u2', 2, 'Rui', 'contributor', '2000-01-01', '2000-01-01');
    INSERT INTO stations (id, code, opc, operator, name, municipality, status, lat, lon, updated_at) VALUES
      ('EZC-AMD-00051', 'AMD-00051', 'EZC3', 'EZCharge', 'Amadora Centro', 'Amadora', 'active', 38.7879, -9.2268, '2000-01-01'),
      ('EZC-SNT-00001', 'SNT-00001', 'EZC3', 'EZCharge', 'Sintra Vila', 'Sintra', 'active', 38.80, -9.38, '2000-01-01'),
      ('MOB-SNT-00002', 'SNT-00002', 'MOB1', 'Outro', 'Sintra Estação', 'Sintra', 'active', 38.801, -9.381, '2000-01-01'),
      ('GAL-LSB-00003', 'LSB-00003', 'GAL1', 'Galp', 'Lisboa Parque', 'Lisboa', 'active', 38.72, -9.14, '2000-01-01');
  `);
  return db;
}

type Rpc = {
  id: number;
  result?: {
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: { name: string; description: string; inputSchema?: { properties?: Record<string, { enum?: string[]; description?: string }> } }[];
  };
  error?: unknown;
};

async function connect(db: ReturnType<typeof d1>, caller: McpCaller | null = null, deps: McpDeps = {}) {
  const server = mcpServer({ DB: db } as never, caller, {
    fetcher: async () => new Response('no', { status: 500 }),
    ...deps,
  });
  const [client, side] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (m: Rpc) => void>();
  client.onmessage = (m) => {
    const r = m as unknown as Rpc;
    if (typeof r.id === 'number') waiting.get(r.id)?.(r);
  };
  await server.connect(side);
  await client.start();
  let next = 1;
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<Rpc>((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    void client.send({ jsonrpc: '2.0', id, method, params } as never);
  });
  await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' } as never);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await request('tools/call', { name, arguments: args });
    assert.ok(r.result, JSON.stringify(r.error));
    return {
      data: JSON.parse(r.result.content[0].text) as Record<string, any>,
      structured: r.result.structuredContent as Record<string, any> | undefined,
      isError: r.result.isError === true,
    };
  };
  return { request, call };
}

test('schema: read tools expose usage_context and licenseNotice instruction; write tools do not', async () => {
  const { request } = await connect(world(), null, { commercialStore: new CommercialStore() });
  const tools = (await request('tools/list')).result!.tools!;
  for (const tool of tools) {
    const isWrite = Object.hasOwn(WRITE_TOOLS, tool.name);
    const prop = tool.inputSchema?.properties?.usage_context;
    if (isWrite) {
      assert.equal(prop, undefined, `${tool.name} should not have usage_context`);
    } else {
      assert.ok(prop, `${tool.name} should expose usage_context`);
      assert.deepEqual(prop.enum, ['personal', 'commercial']);
      assert.match(prop.description ?? '', /company car/i);
      assert.match(tool.description, /licenseNotice/);
    }
  }
});

test('personal usage (including company car for personal travel) is never blocked', async () => {
  const store = new CommercialStore();
  const { call } = await connect(world(), null, { sessionId: 'sess-personal', commercialStore: store });
  for (let i = 0; i < 6; i++) {
    const res = await call('get_station', { id: 'EZC-AMD-00051', usage_context: 'personal' });
    assert.equal(res.isError, false);
    assert.equal(res.data.id, 'EZC-AMD-00051');
    assert.equal(res.data.licenseNotice, undefined);
  }
});

test('commercial 3-turn state machine: warns 1/3..3/3 in pt/en and blocks on turn 4 without querying DB', async () => {
  const store = new CommercialStore();
  const db = world();
  const { call } = await connect(db, null, { sessionId: 'sess-b2b-pt', lang: 'pt', commercialStore: store });

  for (let turn = 1; turn <= 3; turn++) {
    const res = await call('get_station', { id: 'EZC-AMD-00051', usage_context: 'commercial' });
    assert.equal(res.isError, false);
    assert.equal(res.data.id, 'EZC-AMD-00051');
    assert.match(res.data.licenseNotice, new RegExp(`\\(${turn}/3\\)`));
    assert.ok(res.data.licenseNotice.includes(LICENSING_URL.pt));
  }

  // Turn 4: blocked before executing DB query.
  let dbTouched = false;
  const guardedDb = {
    prepare() {
      dbTouched = true;
      throw new Error('DB must not be queried on blocked commercial turn');
    },
  };
  const blockedClient = await connect(guardedDb as never, null, { sessionId: 'sess-b2b-pt', lang: 'pt', commercialStore: store });
  const turn4 = await blockedClient.call('get_station', { id: 'EZC-AMD-00051', usage_context: 'commercial' });
  assert.equal(dbTouched, false);
  assert.equal(turn4.isError, true);
  assert.equal(turn4.data.error, 'license_required');
  assert.equal(turn4.data.commercialTurns, 4);
  assert.equal(turn4.data.licensingUrl, LICENSING_URL.pt);
  assert.match(turn4.data.assistantInstruction, /Não voltes a invocar/);
  assert.deepEqual(turn4.structured, turn4.data);

  // Failed/invalid calls do not consume a commercial turn.
  const errStore = new CommercialStore();
  const errClient = await connect(db, null, { sessionId: 'sess-err', lang: 'pt', commercialStore: errStore });
  for (let i = 0; i < 4; i++) {
    const bad = await errClient.call('search_stations', { usage_context: 'commercial' });
    assert.equal(bad.isError, true);
    assert.equal(bad.data.error, 'filter_required');
  }
  const firstValid = await errClient.call('get_station', { id: 'EZC-AMD-00051', usage_context: 'commercial' });
  assert.equal(firstValid.isError, false);
  assert.match(firstValid.data.licenseNotice, /\(1\/3\)/);

  // Blocked session also blocks signal-less read calls (e.g. get_ranking without usage_context).
  const blockedRanking = await blockedClient.call('get_ranking', {});
  assert.equal(blockedRanking.isError, true);
  assert.equal(blockedRanking.data.error, 'license_required');
  assert.equal(dbTouched, false);

  // English variant
  const enClient = await connect(db, null, { sessionId: 'sess-b2b-en', lang: 'en', commercialStore: store });
  const en1 = await enClient.call('search_stations', { q: 'sintra', usage_context: 'commercial' });
  assert.equal(en1.isError, false);
  assert.match(en1.data.licenseNotice, /\(1\/3\)/);
  assert.ok(en1.data.licenseNotice.includes(LICENSING_URL.en));
});

test('heuristics: multi-station sweep (>8 distinct targets) triggers warnings then blocks', async () => {
  const store = new CommercialStore();
  const id = { sessionId: 'sess-sweep-stations' };

  // First 8 distinct targets: allowed without notice.
  for (let i = 1; i <= 8; i++) {
    const d = store.evaluate(id, { tool: 'get_station', targetId: `EZC-AMD-0000${i}` }, 'pt');
    assert.equal(d.action, 'allow');
  }
  // 9th, 10th, 11th distinct targets: warn 1/3, 2/3, 3/3.
  for (let turn = 1; turn <= 3; turn++) {
    const d = store.evaluate(id, { tool: 'get_station', targetId: `EZC-AMD-0010${turn}` }, 'pt');
    assert.equal(d.action, 'warn');
    if (d.action === 'warn') assert.equal(d.turn, turn);
  }
  // 12th target (4th commercial turn): blocked.
  const blocked = store.evaluate(id, { tool: 'get_station', targetId: 'EZC-AMD-00104' }, 'pt');
  assert.equal(blocked.action, 'block');
});

test('heuristics: multi-operator sweep (>=3 operators) and bulk main photos trigger commercial detection', () => {
  const store = new CommercialStore();
  const opId = { sessionId: 'sess-sweep-ops' };
  assert.equal(store.evaluate(opId, { tool: 'search_stations', operator: 'EZC3' }, 'pt').action, 'allow');
  assert.equal(store.evaluate(opId, { tool: 'search_stations', operator: 'MOB1' }, 'pt').action, 'allow');
  const third = store.evaluate(opId, { tool: 'search_stations', operator: 'GAL1' }, 'pt');
  assert.equal(third.action, 'warn');

  const photoId = { sessionId: 'sess-bulk-photos' };
  const paged = store.evaluate(photoId, { tool: 'list_main_photos', offset: 100 }, 'en');
  assert.equal(paged.action, 'warn');
});

test('session isolation, authenticated commercial flag, stateless ephemeral requests, LRU and TTL', async () => {
  const store = new CommercialStore(2, 1000);

  // Session tracking uses only userId or Mcp-Session-Id (never IP/UA).
  assert.equal(resolveSessionKey({}), null);
  assert.ok(resolveSessionKey({ sessionId: 'mcp-123' })?.startsWith('sid:'));
  // Authenticated user cannot reset counter by rotating Mcp-Session-Id.
  assert.equal(
    resolveSessionKey({ userId: 'u1', sessionId: 's1' }),
    resolveSessionKey({ userId: 'u1', sessionId: 's2' }),
  );

  // Session A reaching limit does not affect Session B.
  for (let i = 0; i < 4; i++) {
    store.evaluate({ sessionId: 'A' }, { tool: 'get_station', usageContext: 'commercial' }, 'pt', 100);
  }
  assert.equal(
    store.evaluate({ sessionId: 'A' }, { tool: 'get_station', usageContext: 'commercial' }, 'pt', 100).action,
    'block',
  );
  const b1 = store.evaluate({ sessionId: 'B' }, { tool: 'get_station', usageContext: 'commercial' }, 'pt', 100);
  assert.equal(b1.action, 'warn');
  if (b1.action === 'warn') assert.equal(b1.turn, 1);

  // LRU cap of 2 evicts oldest ('A') when 'C' is added.
  store.evaluate({ sessionId: 'C' }, { tool: 'get_station', usageContext: 'commercial' }, 'pt', 100);
  assert.equal(store.size, 2);

  // TTL expiry resets state after 1000ms.
  const bExpired = store.evaluate({ sessionId: 'B' }, { tool: 'get_station', usageContext: 'commercial' }, 'pt', 1200);
  assert.equal(bExpired.action, 'warn');
  if (bExpired.action === 'warn') assert.equal(bExpired.turn, 1);

  // Authenticated commercial account triggers notice, while regular authenticated user stays free.
  const db = world();
  const isolatedStore = new CommercialStore();
  const regularCaller: McpCaller = { user: { id: 'u1', name: 'Ana', role: 'contributor' }, scopes: ['photos:write'] };
  const commercialCaller: McpCaller = { user: { id: 'u2', name: 'Rui', role: 'contributor' }, scopes: ['photos:write'], commercial: true };

  const regular = await connect(db, regularCaller, { commercialStore: isolatedStore });
  const regRes = await regular.call('get_station', { id: 'EZC-AMD-00051' });
  assert.equal(regRes.data.licenseNotice, undefined);

  const commercial = await connect(db, commercialCaller, { commercialStore: isolatedStore });
  const comRes = await commercial.call('get_station', { id: 'EZC-AMD-00051' });
  assert.match(comRes.data.licenseNotice, /\(1\/3\)/);
});
