// The decisions history (/admin/decisoes, /en/admin/decisions): who decided
// what, and when, newest first. Each decision is read from the row that already
// records it: photos (approved_by/approved_at, refused_by + refusal_reason),
// photo_moves, comments, stations (a manual one kept or rejected) and the two
// alias tables. Only what leaves no trace there comes from moderation_log
// (src/modlog.ts): removal requests, flags closed and «não é o mesmo».
import { currentUser, page, type AuthEnv } from './auth.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { LOCATION_ID, locationPath } from './locations.ts';
import { canModerate } from './moderation.ts';
import { adminTabPath, modLabels, modNav } from './modnav.ts';
import { REASON_TEXT, isReason } from './reasons.ts';
import { CATEGORY, isCategory } from './categories.ts';

export const DECISIONS_PAGE_SIZE = 50;
// Each page reads every row before it, in every branch of the UNION, so the
// last page costs at most 7 × DECISIONS_MAX_PAGE × DECISIONS_PAGE_SIZE rows of
// the D1 Free daily read quota (in practice about 2 ×: only photos and moves
// are that many). Older decisions are in D1, not here.
export const DECISIONS_MAX_PAGE = 40;

interface Stmt {
  bind(...values: unknown[]): Stmt;
  all<T>(): Promise<{ results: T[] }>;
}

export interface DecisionRow {
  id: string;
  // The station or location to link to, and its name.
  place: string | null;
  place_name: string | null;
  // moved: a move to another category or target (src/move.ts); its
  // reason and note are the categories before and after.
  decision: string;
  reason: string | null;
  note: string | null;
  decided_at: string;
  moderator: string | null;
}

const T = {
  pt: {
    intro: 'Quem decidiu o quê, e quando, do mais recente para o mais antigo.',
    empty: 'Ainda não há decisões.',
    when: 'Quando', who: 'Quem', what: 'Sobre', result: 'Decisão', reason: 'Detalhe',
    decision: {
      approved: 'Foto aprovada', refused: 'Foto recusada ou removida', moved: 'Foto movida',
      comment_published: 'Comentário publicado', comment_hidden: 'Comentário escondido',
      station_kept: 'Posto manual mantido', station_rejected: 'Posto manual rejeitado',
      station_merged: 'Posto juntado', location_merged: 'Local redesenhado confirmado',
      takedown_removed: 'Pedido de remoção aceite', takedown_kept: 'Pedido de remoção recusado',
      takedown_blurred: 'Pedido de remoção: foto desfocada', photo_blurred: 'Foto desfocada',
      flag_right: 'Categoria confirmada', missing_not_same: 'Não é o mesmo posto', redrawn_not_same: 'Não é o mesmo local',
    } as Record<string, string>,
    prev: 'Mais recentes', next: 'Mais antigas',
    forbidden: 'Esta página é só para moderadores e administradores.', back: 'Voltar à conta',
  },
  en: {
    intro: 'Who decided what, and when, newest first.',
    empty: 'No decisions yet.',
    when: 'When', who: 'Who', what: 'About', result: 'Decision', reason: 'Detail',
    decision: {
      approved: 'Photo approved', refused: 'Photo refused or removed', moved: 'Photo moved',
      comment_published: 'Comment published', comment_hidden: 'Comment hidden',
      station_kept: 'Manual station kept', station_rejected: 'Manual station rejected',
      station_merged: 'Station merged', location_merged: 'Redrawn location confirmed',
      takedown_removed: 'Removal request accepted', takedown_kept: 'Removal request refused',
      takedown_blurred: 'Removal request: photo blurred', photo_blurred: 'Photo blurred',
      flag_right: 'Category confirmed', missing_not_same: 'Not the same station', redrawn_not_same: 'Not the same location',
    } as Record<string, string>,
    prev: 'Newer', next: 'Older',
    forbidden: 'This page is only for moderators and admins.', back: 'Back to account',
  },
};

function detail(lang: Lang, r: DecisionRow): string {
  const cat = (c: string | null) => (isCategory(c) ? CATEGORY[c].name[lang] : c ?? '');
  if (r.decision === 'moved') return `${esc(cat(r.reason))} → ${esc(cat(r.note))}`;
  if (r.decision.endsWith('_merged')) return `${esc(r.id)} → ${esc(r.place ?? '')}`;
  if (r.decision === 'refused') {
    const reason = isReason(r.reason) ? REASON_TEXT[lang][r.reason] : '';
    return `${esc(reason)}${r.note ? `${reason ? ' — ' : ''}<span lang="">${esc(r.note)}</span>` : ''}`;
  }
  // What a visitor suggested, or the place it is not.
  return r.decision === 'flag_right' || r.decision.endsWith('not_same') ? esc(cat(r.reason)) : '';
}

export function decisionsPage(lang: Lang, rows: DecisionRow[], pageNo: number, more: boolean): string {
  const t = T[lang];
  const title = modLabels(lang).tabs.history;
  const where = (r: DecisionRow) => (r.place === null ? esc(r.id)
    : `<a href="${LOCATION_ID.test(r.place) ? locationPath(lang, r.place) : stationPath(lang, r.place)}">${esc(r.place_name ?? r.place)}</a>`);
  const row = (r: DecisionRow) => `<tr><td>${esc(r.decided_at.slice(0, 16).replace('T', ' '))}</td>
<td lang="">${esc(r.moderator ?? '—')}</td>
<td>${esc(Object.hasOwn(t.decision, r.decision) ? t.decision[r.decision] : r.decision)}</td>
<td>${where(r)}</td>
<td>${detail(lang, r)}</td></tr>`;
  const here = adminTabPath(lang, 'history');
  const nav = [
    pageNo > 1 ? `<a href="${here}${pageNo > 2 ? `?pagina=${pageNo - 1}` : ''}">${t.prev}</a>` : '',
    more ? `<a href="${here}?pagina=${pageNo + 1}">${t.next}</a>` : '',
  ].filter(Boolean).join(' · ');
  const body = [
    modNav(lang, 'history'),
    `<h1>${title}</h1>`,
    `<p>${t.intro}</p>`,
    rows.length === 0
      ? `<p>${t.empty}</p>`
      : `<div class="table-wrap"><table class="users">
<thead><tr><th scope="col">${t.when}</th><th scope="col">${t.who}</th><th scope="col">${t.result}</th><th scope="col">${t.what}</th><th scope="col">${t.reason}</th></tr></thead>
<tbody>${rows.map(row).join('\n')}</tbody></table></div>`,
    nav ? `<p>${nav}</p>` : '',
  ].filter(Boolean).join('\n');
  return layout({
    lang, title: `${title} · ${BRAND}`, description: title, noindex: true,
    switchTo: { pt: adminTabPath('pt', 'history'), en: adminTabPath('en', 'history') },
    body,
  });
}

// One branch per place a decision is recorded, each by an index on its time.
// Rows without a moderator (the import's own aliases) stay out.
const recent = (cols: string, from: string, at: string, tie = 'id') =>
  `SELECT * FROM (SELECT ${cols} FROM ${from} AND ${at} > '' ORDER BY ${at} DESC, ${tie} ASC LIMIT ?1)`;
// D1 takes at most 5 terms in one UNION, so they come in two lists.
const union = (branches: string[]) => branches.join('\n  UNION ALL\n  ');
export const DECISIONS_SQL = `WITH photo_items AS (
  ${union([
    recent(`id, COALESCE(location_id, station_id) AS place, CASE WHEN refused_by IS NOT NULL THEN 'refused' ELSE 'approved' END AS decision,
      refusal_reason AS reason, refusal_note AS note, approved_at AS decided_at, approved_by AS mod_id`,
    `photos WHERE approved_by IS NOT NULL AND origin = 'olhaoposto'`, 'approved_at', 'id'),
    recent(`photo_id, COALESCE(to_location, to_station), 'moved', from_category, to_category, moved_at, moved_by`,
      'photo_moves WHERE moved_by IS NOT NULL', 'moved_at', 'photo_id'),
    recent(`id, COALESCE(station_id, location_id), 'comment_' || status, NULL, NULL, decided_at, decided_by`,
      `comments WHERE decided_by IS NOT NULL AND status IN ('published', 'hidden')`, 'decided_at', 'id'),
  ])}
), place_items AS (
  ${union([
    recent(`id, id AS place, CASE status WHEN 'rejected' THEN 'station_rejected' ELSE 'station_kept' END AS decision,
      NULL AS reason, NULL AS note, reviewed_at AS decided_at, reviewed_by AS mod_id`,
      `stations WHERE reviewed_by IS NOT NULL AND status <> 'merged'`, 'reviewed_at', 'id'),
    // Where the moderator sent it (migration 0050), not where routing sends it
    // now; rows from before that migration only have new_id.
    recent(`old_id, COALESCE(merged_into, new_id), 'station_merged', NULL, NULL, created_at, created_by`, 'station_aliases WHERE created_by IS NOT NULL', 'created_at', 'old_id'),
    recent(`old_id, COALESCE(merged_into, new_id), 'location_merged', NULL, NULL, created_at, created_by`, 'location_aliases WHERE created_by IS NOT NULL', 'created_at', 'old_id'),
    recent(`subject, place, kind || '_' || decision, detail, NULL, decided_at, decided_by`, 'moderation_log WHERE decided_by IS NOT NULL', 'decided_at', 'subject'),
  ])}
), items AS (
  SELECT * FROM photo_items UNION ALL
  SELECT id, place, decision, reason, note, decided_at, mod_id FROM place_items
), page AS (
  SELECT * FROM items ORDER BY decided_at DESC, id LIMIT ?2 OFFSET ?3
)
SELECT p.id, p.place, COALESCE(s.name, l.name) AS place_name, p.decision, p.reason, p.note, p.decided_at,
       COALESCE(u.pseudonym, u.osm_name) AS moderator
  FROM page p LEFT JOIN stations s ON s.id = p.place LEFT JOIN locations l ON l.id = p.place LEFT JOIN users u ON u.id = p.mod_id
 ORDER BY p.decided_at DESC, p.id`;

export async function decisionsHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) {
    return new Response(null, { status: 302, headers: { location: `/auth/osm/login?next=${encodeURIComponent(adminTabPath(lang, 'history'))}`, 'cache-control': 'no-store' } });
  }
  if (!canModerate(user.role)) {
    const t = T[lang];
    return page(lang, layout({
      lang, title: `${modLabels(lang).tabs.history} · ${BRAND}`, description: modLabels(lang).tabs.history, noindex: true,
      body: `<div class="page-msg">\n<h1>${modLabels(lang).tabs.history}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
    }), 403, headers);
  }
  const n = Number(new URL(request.url).searchParams.get('pagina'));
  const pageNo = Number.isInteger(n) && n >= 1 && n <= DECISIONS_MAX_PAGE ? n : 1;
  const db = env.DB as unknown as { prepare(sql: string): Stmt };
  const offset = (pageNo - 1) * DECISIONS_PAGE_SIZE;
  const take = offset + DECISIONS_PAGE_SIZE + 1;
  const { results } = await db.prepare(DECISIONS_SQL).bind(take, DECISIONS_PAGE_SIZE + 1, offset).all<DecisionRow>();
  return page(lang, decisionsPage(lang, results.slice(0, DECISIONS_PAGE_SIZE), pageNo, results.length > DECISIONS_PAGE_SIZE && pageNo < DECISIONS_MAX_PAGE), 200, headers);
}
