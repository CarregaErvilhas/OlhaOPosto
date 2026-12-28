// Request limits with the Workers rate limiting binding (wrangler.json,
// `ratelimits`). The zone is on the Free plan, whose single WAF rate limiting
// rule is already used elsewhere, so the limits live here.
//
// Counters are per Cloudflare location and eventually consistent: they stop
// floods and scripts, not a careful attacker spread over many locations. The
// daily upload cap in D1 (src/photos.ts) is the exact one.

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RateEnv {
  UPLOAD_LIMIT?: RateLimiter;   // per signed-in user and per IP (`ip:<addr>`)
  LOGIN_LIMIT?: RateLimiter;    // per IP, OSM sign-in start and callback
  SEARCH_LIMIT?: RateLimiter;   // per IP, text and nearby search (page and API)
  MCP_LIMIT?: RateLimiter;      // per IP, /mcp and /oauth/token (`token:<addr>`)
  TAKEDOWN_LIMIT?: RateLimiter; // per IP, the public removal form
  FLAG_LIMIT?: RateLimiter;     // per IP, «Categoria errada?»
  FEEDBACK_LIMIT?: RateLimiter; // per IP, station ratings and check-ins
}

// Missing binding (tests, local dev without it) or a limiter error: let the
// request through. A broken limiter must not take the site down.
export async function allowed(limiter: RateLimiter | undefined, key: string | null): Promise<boolean> {
  if (!limiter || !key) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    return true;
  }
}

export const clientIp = (request: Request) => request.headers.get('cf-connecting-ip');

// Which limit an MCP or OAuth path counts against. An assistant platform calls
// /mcp and /oauth/token from its own servers, so one address is many people:
// those get a higher limit, each with its own count, so a busy /mcp does not
// stop the hourly token refresh. The consent page runs in the person's browser
// and a registration writes to KV (few free writes a day): both keep the
// sign-in's low limit. The metadata has none.
export function mcpLimit(env: RateEnv, pathname: string, ip: string | null): Promise<boolean> {
  if (pathname === '/mcp') return allowed(env.MCP_LIMIT, ip);
  if (pathname === '/oauth/token') return allowed(env.MCP_LIMIT, ip && `token:${ip}`);
  if (pathname.startsWith('/oauth/')) return allowed(env.LOGIN_LIMIT, ip);
  return Promise.resolve(true);
}

// Seconds until a 60 s window has surely passed.
export const RETRY_AFTER = '60';
