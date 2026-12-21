// The locations each import changed (Docs/arquitetura.md, *Locais*): a list
// for moderators, newest run first, to see what the network model moved
// before it shows up in the photos. The import writes it (location_changes,
// scripts/lib/locations.ts); this only reads, in primary-key order, so a view
// reads at most CHANGES_LIMIT rows.

import { currentUser, page } from './auth.ts';
import { locationPath } from './locations.ts';
import { BRAND, esc, layout, type Lang } from './pages.ts';
import type { PhotoEnv } from './photos.ts';
import { canModerate } from './moderation.ts';
import { modLabels, modNav } from './modnav.ts';

interface Stmt {
  bind(...values: unknown[]): Stmt;
  all<T>(): Promise<{ results: T[] }>;
}
const db = (env: PhotoEnv) => env.DB as unknown as { prepare(sql: string): Stmt };

export const changesPath = (lang: Lang) => (lang === 'pt' ? '/admin/locais-mudados' : '/en/admin/changed-locations');
export const CHANGES_LIMIT = 300;

export interface LocationChangeRow {
  changed_at: string;
  change: string;
  id: string;
  level: string;
  name: string | null;
  status: string;
}

export const CHANGES_SQL =
  `SELECT c.changed_at, c.change, l.id, l.level, l.name, l.status
     FROM location_changes c JOIN locations l ON l.id = c.location_id
    ORDER BY c.changed_at DESC, c.location_id DESC
    LIMIT ${CHANGES_LIMIT}`;

export async function locationChanges(env: PhotoEnv): Promise<LocationChangeRow[]> {
  const { results } = await db(env).prepare(CHANGES_SQL).all<LocationChangeRow>();
  return results;
}

const ORDER = ['new', 'revived', 'dissolved', 'changed', 'stations'] as const;

const T = {
  pt: {
    intro: 'Os hubs e as estações que cada import do modelo da rede mudou, nos últimos 30 dias, do mais recente para o mais antigo. Só para consultar: um local redesenhado por confirmar, ou uma foto de um local desfeito, aparece em «Por tratar».',
    empty: 'Nenhum local mudou nos últimos 30 dias.',
    run: (at: string) => `Import de ${at.slice(0, 16).replace('T', ' ')} UTC`,
    change: {
      new: 'Novos', revived: 'Voltaram', dissolved: 'Desfeitos', changed: 'Mudaram (nome, sítio ou hub)', stations: 'Ganharam ou perderam postos',
    } as Record<string, string>,
    level: { hub: 'hub', estacao: 'estação' } as Record<string, string>,
    more: (n: number) => `Mostradas as ${n} mudanças mais recentes.`,
    forbidden: 'Só moderadores e administradores podem ver esta página.',
  },
  en: {
    intro: 'The hubs and station areas each import of the network model changed, over the last 30 days, newest first. For reference only: a redrawn location to confirm, or a photo of a dissolved one, shows in “To do”.',
    empty: 'No location changed in the last 30 days.',
    run: (at: string) => `Import of ${at.slice(0, 16).replace('T', ' ')} UTC`,
    change: {
      new: 'New', revived: 'Back', dissolved: 'Dissolved', changed: 'Changed (name, place or hub)', stations: 'Gained or lost stations',
    } as Record<string, string>,
    level: { hub: 'hub', estacao: 'station area' } as Record<string, string>,
    more: (n: number) => `Showing the ${n} latest changes.`,
    forbidden: 'Only moderators and admins can see this page.',
  },
};

export function changesBody(lang: Lang, rows: LocationChangeRow[]): string {
  const t = T[lang];
  if (!rows.length) return `<p>${t.empty}</p>`;
  const runs = new Map<string, LocationChangeRow[]>();
  for (const r of rows) runs.set(r.changed_at, [...(runs.get(r.changed_at) ?? []), r]);
  const out: string[] = [];
  for (const [at, list] of runs) {
    out.push(`<h2>${esc(t.run(at))}</h2>`);
    for (const kind of ORDER) {
      const of = list.filter((r) => r.change === kind).sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, 'pt'));
      if (!of.length) continue;
      out.push(`<h3>${t.change[kind]} (${of.length})</h3>`, '<ul>', ...of.map((r) =>
        `<li><a href="${locationPath(lang, r.id)}">${esc(r.name ?? r.id)}</a> <span class="muted">${Object.hasOwn(t.level, r.level) ? t.level[r.level] : esc(r.level)} · ${esc(r.id)}</span></li>`), '</ul>');
    }
  }
  if (rows.length >= CHANGES_LIMIT) out.push(`<p class="muted">${t.more(CHANGES_LIMIT)}</p>`);
  return out.join('\n');
}

export async function changesHtml(lang: Lang, request: Request, env: PhotoEnv, headers: Record<string, string>): Promise<Response> {
  const t = T[lang];
  const title = modLabels(lang).tabs.locations;
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(changesPath(lang))}`, 'cache-control': 'no-store' } });
  const shell = (body: string) => layout({
    lang,
    title: `${title} · ${BRAND}`,
    description: title,
    noindex: true,
    switchTo: { pt: changesPath('pt'), en: changesPath('en') },
    body,
  });
  if (!canModerate(user.role)) {
    return page(lang, shell(`<div class="page-msg">\n<h1>${title}</h1>\n<p>${t.forbidden}</p>\n</div>`), 403, headers);
  }
  const rows = await locationChanges(env);
  return page(lang, shell([
    modNav(lang, 'locations'),
    `<h1>${title}</h1>`,
    `<p>${t.intro}</p>`,
    changesBody(lang, rows),
  ].join('\n')), 200, headers);
}
