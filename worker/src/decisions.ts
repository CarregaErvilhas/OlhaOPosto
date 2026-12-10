// The decisions history for moderators (/admin/decisoes, /en/admin/decisions):
// who approved, refused or moved what, and when, with the reason. Photos come from
// approved_by/approved_at (and refused_by + refusal_reason for a refusal).
// Removals by takedown have no
// moderator in our rows (the report lives in Panoramax), so they are not here.
import { currentUser, page, type AuthEnv } from './auth.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { canModerate, decisionsPath, queuePath } from './moderation.ts';
import { REASON_TEXT, isReason } from './reasons.ts';
import { CATEGORY, isCategory } from './categories.ts';

export const DECISIONS_PAGE_SIZE = 50;
// Each page reads every row before it, in both branches of the UNION, so the
// last page costs about 2 × DECISIONS_MAX_PAGE × DECISIONS_PAGE_SIZE rows of
// the D1 Free daily read quota. Older decisions are in the D1, not here.
export const DECISIONS_MAX_PAGE = 40;

interface Stmt {
  bind(...values: unknown[]): Stmt;
  all<T>(): Promise<{ results: T[] }>;
}

export interface DecisionRow {
  kind: 'photo';
  id: string;
  station_id: string;
  station_name: string | null;
  // moved: a move to another category or target (src/move.ts); its
  // reason and note are the categories before and after.
  decision: 'approved' | 'refused' | 'moved';
  reason: string | null;
  note: string | null;
  decided_at: string;
  moderator: string | null;
}

const T = {
  pt: {
    title: 'Histórico de decisões',
    intro: 'As decisões mais recentes sobre fotos: quem decidiu, quando e porquê. As remoções por pedido de remoção não entram: ficam nas denúncias do Panoramax.',
    empty: 'Ainda não há decisões.',
    when: 'Quando', who: 'Quem', what: 'O quê', result: 'Decisão', reason: 'Motivo',
    photo: 'Foto',
    approved: 'Aprovada', refused: 'Recusada', moved: 'Movida',
    prev: 'Mais recentes', next: 'Mais antigas',
    queue: 'Fila de moderação', back: 'Voltar à conta',
    forbidden: 'Esta página é só para moderadores e administradores.',
  },
  en: {
    title: 'Decisions history',
    intro: 'The latest decisions on photos: who decided, when and why. Removals by removal request are not here: they live in the Panoramax reports.',
    empty: 'No decisions yet.',
    when: 'When', who: 'Who', what: 'What', result: 'Decision', reason: 'Reason',
    photo: 'Photo',
    approved: 'Approved', refused: 'Refused', moved: 'Moved',
    prev: 'Newer', next: 'Older',
    queue: 'Moderation queue', back: 'Back to account',
    forbidden: 'This page is only for moderators and admins.',
  },
};

export function decisionsPage(lang: Lang, rows: DecisionRow[], pageNo: number, more: boolean): string {
  const t = T[lang];
  const row = (r: DecisionRow) => {
    if (r.decision === 'moved') {
      const name = (c: string | null) => (isCategory(c) ? CATEGORY[c].name[lang] : c ?? '');
      return `<tr><td>${esc(r.decided_at.slice(0, 16).replace('T', ' '))}</td>
<td lang="">${esc(r.moderator ?? '—')}</td>
<td>${t.photo}: <a href="${stationPath(lang, r.station_id)}">${esc(r.station_name ?? r.station_id)}</a></td>
<td>${t.moved}</td>
<td>${esc(name(r.reason))} → ${esc(name(r.note))}</td></tr>`;
    }
    const reason = r.reason && isReason(r.reason) ? REASON_TEXT[lang][r.reason] : '';
    return `<tr><td>${esc(r.decided_at.slice(0, 16).replace('T', ' '))}</td>
<td lang="">${esc(r.moderator ?? '—')}</td>
<td>${t.photo}: <a href="${stationPath(lang, r.station_id)}">${esc(r.station_name ?? r.station_id)}</a></td>
<td>${r.decision === 'approved' ? t.approved : t.refused}</td>
<td>${esc(reason)}${r.note ? `${reason ? ' — ' : ''}<span lang="">${esc(r.note)}</span>` : ''}</td></tr>`;
  };
  const here = decisionsPath(lang);
  const nav = [
    pageNo > 1 ? `<a href="${here}${pageNo > 2 ? `?pagina=${pageNo - 1}` : ''}">${t.prev}</a>` : '',
    more ? `<a href="${here}?pagina=${pageNo + 1}">${t.next}</a>` : '',
  ].filter(Boolean).join(' · ');
  const body = [
    `<h1>${t.title}</h1>`,
    `<p>${t.intro}</p>`,
    rows.length === 0
      ? `<p>${t.empty}</p>`
      : `<div class="table-wrap"><table>
<thead><tr><th>${t.when}</th><th>${t.who}</th><th>${t.what}</th><th>${t.result}</th><th>${t.reason}</th></tr></thead>
<tbody>${rows.map(row).join('\n')}</tbody></table></div>`,
    nav ? `<p>${nav}</p>` : '',
    `<p><a href="${queuePath(lang)}">${t.queue}</a> · <a href="${accountPath(lang)}">${t.back}</a></p>`,
  ].join('\n');
  return layout({
    lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true,
    switchTo: { pt: decisionsPath('pt'), en: decisionsPath('en') },
    body,
  });
}

export async function decisionsHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) {
    return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(decisionsPath(lang))}`, 'cache-control': 'no-store' } });
  }
  if (!canModerate(user.role)) {
    const t = T[lang];
    return page(lang, layout({
      lang, title: `${t.title} · ${BRAND}`, description: t.title, noindex: true,
      body: `<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
    }), 403, headers);
  }
  const n = Number(new URL(request.url).searchParams.get('pagina'));
  const pageNo = Number.isInteger(n) && n >= 1 && n <= DECISIONS_MAX_PAGE ? n : 1;
  const db = env.DB as unknown as { prepare(sql: string): Stmt };
  const offset = (pageNo - 1) * DECISIONS_PAGE_SIZE;
  const take = offset + DECISIONS_PAGE_SIZE + 1;
  const { results } = await db.prepare(
    `WITH items AS (
       SELECT 'photo' AS kind, id, station_id,
              CASE WHEN refused_by IS NOT NULL THEN 'refused' ELSE 'approved' END AS decision,
              refusal_reason AS reason, refusal_note AS note, approved_at AS decided_at, approved_by AS mod_id
         FROM (
           SELECT id, station_id, refused_by, refusal_reason, refusal_note, approved_at, approved_by
             FROM photos
            WHERE approved_at > '' AND approved_by IS NOT NULL AND origin = 'olhaoposto'
            ORDER BY approved_at DESC, id
            LIMIT ?1
         )
       UNION ALL
       SELECT 'photo' AS kind, photo_id AS id, to_station AS station_id, 'moved' AS decision,
              from_category AS reason, to_category AS note, moved_at AS decided_at, moved_by AS mod_id
         FROM (
           SELECT photo_id, to_station, from_category, to_category, moved_at, moved_by
             FROM photo_moves
            WHERE moved_at > ''
            ORDER BY moved_at DESC, photo_id
            LIMIT ?1
         )
     ), page AS (
       SELECT * FROM items ORDER BY decided_at DESC, id LIMIT ?2 OFFSET ?3
     )
     SELECT p.kind, p.id, p.station_id, s.name AS station_name, p.decision, p.reason, p.note, p.decided_at,
            COALESCE(u.pseudonym, u.osm_name) AS moderator
       FROM page p CROSS JOIN stations s ON s.id = p.station_id LEFT JOIN users u ON u.id = p.mod_id
      ORDER BY p.decided_at DESC, p.id`,
  ).bind(take, DECISIONS_PAGE_SIZE + 1, offset).all<DecisionRow>();
  return page(lang, decisionsPage(lang, results.slice(0, DECISIONS_PAGE_SIZE), pageNo, results.length > DECISIONS_PAGE_SIZE && pageNo < DECISIONS_MAX_PAGE), 200, headers);
}
