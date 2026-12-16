// Commercial-use detection and 3-turn licensing state machine for the MCP server.
//
// Keeps individual drivers (including those driving a company car for personal
// travel) free for normal lookups, while detecting commercial/B2B usage via:
// 1. Explicit `usage_context: "commercial"` signalled by the assistant.
// 2. Objective server-side sweep heuristics within a session (multi-station,
//    multi-operator, multi-municipality, distant geo-sweeps, bulk pagination).
// 3. Authenticated commercial integration signals when present.
//
// Session tracking uses only the authenticated account id or the MCP
// `Mcp-Session-Id` header (never IP or User-Agent), stored in a bounded
// in-memory LRU (max 10,000 entries, 24 h TTL) with irreversible hashes only:
// zero database writes and zero PII/coordinates retained.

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
const MAX_DISTANT_GEO_CELLS = 3;
const MAX_MAIN_PHOTO_CALLS = 3;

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

// ~25 km grid cell hash so no raw GPS coordinates are stored in memory.
function geoCellHash(lat: number, lon: number): string {
  const latCell = Math.round(lat * 4);
  const lonCell = Math.round(lon * 4);
  return hashKey(`${latCell},${lonCell}`);
}

export interface SessionIdentity {
  sessionId?: string | null;
  userId?: string | null;
  commercialAccount?: boolean;
}

export function resolveSessionKey(id: SessionIdentity): string | null {
  if (id.userId) return `user:${hashKey(id.userId)}`;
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
  geoCells: Set<string>;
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

  private getValid(key: string, nowMs: number): SessionState | null {
    const existing = this.entries.get(key);
    if (!existing) return null;
    this.entries.delete(key);
    if (existing.expiresAt <= nowMs) return null;
    this.entries.set(key, existing);
    return existing;
  }

  private getOrCreate(key: string, nowMs: number): SessionState {
    const existing = this.getValid(key, nowMs);
    if (existing) return existing;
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
      geoCells: new Set(),
      mainPhotoCalls: 0,
    };
    this.entries.set(key, fresh);
    return fresh;
  }

  // Pre-execution check: blocks immediately before querying D1 if the session
  // has already exhausted its free commercial turns.
  checkBlocked(identity: SessionIdentity, lang: Lang, nowMs = Date.now()): CommercialDecision | null {
    const key = resolveSessionKey(identity);
    if (!key) return null;
    const state = this.getValid(key, nowMs);
    if (!state || state.commercialTurns < MAX_FREE_COMMERCIAL_TURNS) return null;
    state.commercialTurns += 1;
    const turn = state.commercialTurns;
    return {
      action: 'block',
      turn,
      maxTurns: MAX_FREE_COMMERCIAL_TURNS,
      payload: formatLicenseRequiredPayload(lang, turn),
    };
  }

  // Post-execution accounting: called only after a read tool succeeds, so
  // failed/invalid calls never consume a staged licensing notice.
  evaluate(
    identity: SessionIdentity,
    signal: CommercialSignal,
    lang: Lang,
    nowMs = Date.now(),
  ): CommercialDecision {
    const key = resolveSessionKey(identity);
    const explicitCommercial = signal.usageContext === 'commercial' || identity.commercialAccount === true;

    if (!key) {
      // Ephemeral request without userId or Mcp-Session-Id: never collide users,
      // but still warn on explicit commercial usage.
      if (explicitCommercial) {
        return { action: 'warn', turn: 1, maxTurns: MAX_FREE_COMMERCIAL_TURNS, notice: formatLicenseNotice(lang, 1) };
      }
      return { action: 'allow' };
    }

    const state = this.getOrCreate(key, nowMs);
    if (state.commercialTurns >= MAX_FREE_COMMERCIAL_TURNS) {
      state.commercialTurns += 1;
      const turn = state.commercialTurns;
      return {
        action: 'block',
        turn,
        maxTurns: MAX_FREE_COMMERCIAL_TURNS,
        payload: formatLicenseRequiredPayload(lang, turn),
      };
    }

    let heuristicTriggered = false;

    if (signal.targetId) {
      if (state.targets.size <= MAX_DISTINCT_TARGETS) {
        state.targets.add(hashKey(signal.targetId.toUpperCase()));
      }
      if (state.targets.size > MAX_DISTINCT_TARGETS) heuristicTriggered = true;
    }
    if (signal.operator) {
      if (state.operators.size < MAX_DISTINCT_OPERATORS) {
        state.operators.add(hashKey(signal.operator.trim().toLowerCase()));
      }
      if (state.operators.size >= MAX_DISTINCT_OPERATORS) heuristicTriggered = true;
    }
    if (signal.municipality) {
      if (state.municipalities.size < MAX_DISTINCT_MUNICIPALITIES) {
        state.municipalities.add(hashKey(signal.municipality.trim().toLowerCase()));
      }
      if (state.municipalities.size >= MAX_DISTINCT_MUNICIPALITIES) heuristicTriggered = true;
    }
    if (signal.lat !== undefined && signal.lon !== undefined) {
      if (state.geoCells.size <= MAX_DISTANT_GEO_CELLS) {
        state.geoCells.add(geoCellHash(signal.lat, signal.lon));
      }
      if (state.geoCells.size > MAX_DISTANT_GEO_CELLS) heuristicTriggered = true;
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
