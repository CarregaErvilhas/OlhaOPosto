import assert from 'node:assert/strict';
import { test } from 'node:test';

import { allowed, mcpLimit, type RateLimiter } from '../src/ratelimit.ts';

const limiter = (successes: boolean[]): RateLimiter & { keys: string[] } => {
  const keys: string[] = [];
  return { keys, async limit({ key }) { keys.push(key); return { success: successes.shift() ?? false }; } };
};

test('allowed: follows the limiter, per key', async () => {
  const l = limiter([true, false]);
  assert.equal(await allowed(l, 'u1'), true);
  assert.equal(await allowed(l, 'u1'), false);
  assert.deepEqual(l.keys, ['u1', 'u1']);
});

test('allowed: fails open by default and fails closed when requested', async () => {
  assert.equal(await allowed(undefined, 'u1'), true);
  assert.equal(await allowed(limiter([false]), null), true);
  const broken = { limit: async () => { throw new Error('down'); } };
  assert.equal(await allowed(broken, 'u1'), true);
  assert.equal(await allowed(broken, 'u1', { failClosed: true }), false);
});

test('mcpLimit: assistant platforms share an address, so /mcp and the token refresh have their own limit', async () => {
  const mcp = limiter([true, true]);
  const login = limiter([true, true, true]);
  const search = limiter([]);
  const env = { MCP_LIMIT: mcp, LOGIN_LIMIT: login, SEARCH_LIMIT: search };
  for (const p of ['/mcp', '/oauth/token', '/oauth/register', '/oauth/authorize', '/.well-known/oauth-authorization-server']) {
    assert.equal(await mcpLimit(env, p, '192.0.2.1'), true, p);
  }
  assert.deepEqual(mcp.keys, ['192.0.2.1', 'token:192.0.2.1']);
  assert.deepEqual(login.keys, ['192.0.2.1', '192.0.2.1']);
  assert.deepEqual(search.keys, []);
  assert.equal(await mcpLimit(env, '/mcp', '192.0.2.1'), false, 'over the limit');
  assert.equal(await mcpLimit(env, '/oauth/token', null), true, 'no address, no count');
});
