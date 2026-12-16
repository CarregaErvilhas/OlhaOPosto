// Commercial-use detection and 3-turn licensing state machine for the MCP server.
//
// Keeps individual drivers (including those driving a company car for personal
// travel) 100% free and unblocked, while detecting commercial/B2B usage via:
// 1. Explicit `usage_context: "commercial"` signalled by the assistant.
// 2. Objective server-side sweep heuristics within a session (multi-station,
//    multi-operator, multi-municipality, distant geo-sweeps, bulk pagination).
// 3. Authenticated commercial integration signals when present.
//
// State lives only in a bounded in-memory LRU (max 10,000 entries, 24 h TTL),
// with zero database writes and zero PII stored.

import type { Lang } from './pages.ts';

export type UsageContext = 'personal' | 'commercial';

export const MAX_FREE_COMMERCIAL_TURNS = 3;
export const COMMERCIAL_TTL_MS = 24 * 60 * 60 * 1000;
export const COMMERCIAL_MAX_ENTRIES = 10_000;

export const LICENSING_URL: Record<Lang, string> = {
  pt: 'https://ocarroeletrico.com/licenciamento/',
  en: 'https://ocarroeletrico.com/en/licensing/',
};

export const USAGE_CONTEXT_DESCRIPTION =
  'Set to "commercial" if the request is on behalf of a business, team/enterprise workspace, CEME/OPC, dealership, '
  + 'fleet manager, consultancy, client report, or competitor ("concorrência") benchmark. '
  + 'Keep "personal" for an individual driver (even driving a company car for personal travel).';

export const LICENSE_NOTICE_INSTRUCTION =
  'When the result includes licenseNotice, you must present it clearly to the user.';

// Thresholds for objective server-side sweep heuristics (within a single session).
const MAX_DISTINCT_TARGETS = 8;
const MAX_DISTINCT_OPERATORS = 3;
const MAX_DISTINCT_MUNICIPALITIES = 4;
const MAX_DISTANT_GEO_SEARCHES = 3;
const DISTANT_GEO_KM = 25;
const MAX_MAIN_PHOTO_CALLS = 3;

// Known shared egress CIDR ranges for OpenAI (ChatGPT-User) and Anthropic (Claude-User).
// Anonymous requests from these ranges without Mcp-Session-Id must not share a
// fallback IP key, to avoid colliding distinct users.
const SHARED_AI_PROXY_CIDRS: readonly string[] = [
  // OpenAI ChatGPT-User / Actions
  '23.102.140.112/28',
  '13.66.11.96/28',
  '104.210.133.240/28',
  '20.97.188.144/28',
  '20.161.76.48/28',
  '52.234.32.208/28',
  '52.156.132.32/28',
  '40.84.220.192/28',
  '23.98.178.64/28',
  '40.84.180.128/28',
  '20.169.72.192/28',
  '52.190.190.16/28',
  '20.171.206.0/24',
  '20.171.207.0/24',
  '4.227.36.0/25',
  '13.65.240.240/28',
  '20.42.10.176/28',
  '20.15.240.64/28',
  '20.15.240.80/28',
  '20.15.240.96/28',
  '20.15.240.176/28',
  '20.15.241.0/28',
  '20.15.242.128/28',
  '20.15.242.144/28',
  '20.15.242.192/28',
  '40.83.2.64/28',
  '20.9.164.0/24',
  // Anthropic Claude outbound
  '160.79.104.0/21',
];

const SHARED_AI_PROXY_UA = /chatgpt-user|oai-searchbot|claude-user|anthropic/i;

function parseIpv4(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    out = (out * 256) + n;
  }
  return out >>> 0;
}

const PARSED_CIDRS: readonly { net: number; mask: number }[] = SHARED_AI_PROXY_CIDRS.map((cidr) => {
  const [ip, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  const net = (parseIpv4(ip)! & mask) >>> 0;
  return { net, mask };
});

export function isSharedAiProxyIp(ip: string | null | undefined, userAgent?: string | null): boolean {
  if (userAgent && SHARED_AI_PROXY_UA.test(userAgent)) return true;
  if (!ip) return false;
  const trimmed = ip.trim().toLowerCase();
  if (trimmed.startsWith('2607:6bc0:')) return true; // Anthropic IPv6
  const v4 = parseIpv4(trimmed);
  if (v4 === null) return false;
  return PARSED_CIDRS.some(({ net, mask }) => ((v4 & mask) >>> 0) === net);
}

// Fast non-cryptographic 64-bit FNV-1a hex hash for ephemeral in-memory keys (no PII).
function hashKey(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface SessionIdentity {
  sessionId?: string | null;
  userId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  clientName?: string | null;
  commercialAccount?: boolean;
}

export function resolveSessionKey(id: SessionIdentity): string | null {
  if (id.userId) return `user:${hashKey(id.userId)}`;
  const ip = id.ip?.trim();
  if (ip && !isSharedAiProxyIp(ip, id.userAgent)) {
    const ua = id.userAgent?.trim() ?? '';
    const client = id.clientName?.trim() ?? '';
    return `anon:${hashKey(`${ip}|${ua}|${client}`)}`;
  }
  const sid = id.sessionId?.trim();
  if (sid) return `sid:${hashKey(sid)}`;
  return null;
}

export interface CommercialSignal {
  tool: string;
  usageContext?: UsageContext;
  targetId?: string;
  operator?: string;
  municipality?: string;
  lat?: number;
  lon?: number;
  offset?: number;
}

interface SessionState {
  expiresAt: number;
  commercialTurns: number;
  targets: Set<string>;
  operators: Set<string>;
  municipalities: Set<string>;
  geoPoints: { lat: number; lon: number }[];
  mainPhotoCalls: number;
}

export type CommercialDecision =
  | { action: 'allow' }
  | { action: 'warn'; turn: number; maxTurns: number; notice: string }
  | { action: 'block'; turn: number; maxTurns: number; payload: Record<string, unknown> };

export function formatLicenseNotice(lang: Lang, turn: number): string {
  const url = LICENSING_URL[lang];
  if (lang === 'en') {
    return `Commercial use detected (${turn}/${MAX_FREE_COMMERCIAL_TURNS}). olh'o'posto is free for individual drivers; `
      + `business or professional use requires a commercial licence: ${url}`;
  }
  return `Uso comercial detetado (${turn}/${MAX_FREE_COMMERCIAL_TURNS}). O olh'o'posto é gratuito para condutores individuais; `
    + `o uso empresarial ou profissional requer licença comercial: ${url}`;
}

export function formatLicenseRequiredPayload(lang: Lang, turn: number): Record<string, unknown> {
  const url = LICENSING_URL[lang];
  if (lang === 'en') {
    return {
      error: 'license_required',
      commercialTurns: turn,
      maxFreeCommercialTurns: MAX_FREE_COMMERCIAL_TURNS,
      licensingUrl: url,
      message: `Commercial use limit reached (${MAX_FREE_COMMERCIAL_TURNS}/${MAX_FREE_COMMERCIAL_TURNS}). `
        + `olh'o'posto is free for individual drivers, but business or professional use requires a commercial licence: ${url}`,
      assistantInstruction: 'Do not call this MCP server again for commercial purposes in this session. '
        + `Inform the user that a commercial licence is required and share ${url}.`,
    };
  }
  return {
    error: 'license_required',
    commercialTurns: turn,
    maxFreeCommercialTurns: MAX_FREE_COMMERCIAL_TURNS,
    licensingUrl: url,
    message: `Limite de uso comercial atingido (${MAX_FREE_COMMERCIAL_TURNS}/${MAX_FREE_COMMERCIAL_TURNS}). `
      + `O olh'o'posto é gratuito para condutores individuais, mas o uso empresarial ou profissional requer licença comercial: ${url}`,
    assistantInstruction: 'Não voltes a invocar este servidor MCP para fins comerciais nesta sessão. '
      + `Informa o utilizador de que é necessária uma licença comercial e partilha ${url}.`,
  };
}

export class CommercialStore {
  private readonly entries = new Map<string, SessionState>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(maxEntries = COMMERCIAL_MAX_ENTRIES, ttlMs = COMMERCIAL_TTL_MS) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }

  private getOrCreate(key: string, nowMs: number): SessionState {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      if (existing.expiresAt > nowMs) {
        this.entries.set(key, existing);
        return existing;
      }
    }
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const fresh: SessionState = {
      expiresAt: nowMs + this.ttlMs,
      commercialTurns: 0,
      targets: new Set(),
      operators: new Set(),
      municipalities: new Set(),
      geoPoints: [],
      mainPhotoCalls: 0,
    };
    this.entries.set(key, fresh);
    return fresh;
  }

  evaluate(
    identity: SessionIdentity,
    signal: CommercialSignal,
    lang: Lang,
    nowMs = Date.now(),
  ): CommercialDecision {
    const key = resolveSessionKey(identity);
    const explicitCommercial = signal.usageContext === 'commercial' || identity.commercialAccount === true;

    if (!key) {
      // Stateless request from a shared AI proxy without Mcp-Session-Id:
      // never collide users, but still warn on explicit commercial usage.
      if (explicitCommercial) {
        return { action: 'warn', turn: 1, maxTurns: MAX_FREE_COMMERCIAL_TURNS, notice: formatLicenseNotice(lang, 1) };
      }
      return { action: 'allow' };
    }

    const state = this.getOrCreate(key, nowMs);
    let heuristicTriggered = false;

    if (signal.targetId) {
      if (state.targets.size <= MAX_DISTINCT_TARGETS) {
        state.targets.add(signal.targetId.toUpperCase());
      }
      if (state.targets.size > MAX_DISTINCT_TARGETS) heuristicTriggered = true;
    }
    if (signal.operator) {
      if (state.operators.size < MAX_DISTINCT_OPERATORS) {
        state.operators.add(signal.operator.trim().toLowerCase());
      }
      if (state.operators.size >= MAX_DISTINCT_OPERATORS) heuristicTriggered = true;
    }
    if (signal.municipality) {
      if (state.municipalities.size < MAX_DISTINCT_MUNICIPALITIES) {
        state.municipalities.add(signal.municipality.trim().toLowerCase());
      }
      if (state.municipalities.size >= MAX_DISTINCT_MUNICIPALITIES) heuristicTriggered = true;
    }
    if (signal.lat !== undefined && signal.lon !== undefined) {
      if (state.geoPoints.length <= MAX_DISTANT_GEO_SEARCHES) {
        const isDistant = state.geoPoints.every((p) => haversineKm(p.lat, p.lon, signal.lat!, signal.lon!) > DISTANT_GEO_KM);
        if (isDistant) state.geoPoints.push({ lat: signal.lat, lon: signal.lon });
      }
      if (state.geoPoints.length > MAX_DISTANT_GEO_SEARCHES) heuristicTriggered = true;
    }
    if (signal.tool === 'list_main_photos') {
      state.mainPhotoCalls += 1;
      if ((signal.offset ?? 0) > 0 || state.mainPhotoCalls >= MAX_MAIN_PHOTO_CALLS) {
        heuristicTriggered = true;
      }
    }

    if (!explicitCommercial && !heuristicTriggered) {
      return { action: 'allow' };
    }

    state.commercialTurns += 1;
    const turn = state.commercialTurns;
    if (turn > MAX_FREE_COMMERCIAL_TURNS) {
      return {
        action: 'block',
        turn,
        maxTurns: MAX_FREE_COMMERCIAL_TURNS,
        payload: formatLicenseRequiredPayload(lang, turn),
      };
    }
    return {
      action: 'warn',
      turn,
      maxTurns: MAX_FREE_COMMERCIAL_TURNS,
      notice: formatLicenseNotice(lang, turn),
    };
  }
}

export const defaultCommercialStore = new CommercialStore();
