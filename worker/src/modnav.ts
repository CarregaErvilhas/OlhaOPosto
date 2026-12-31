// What the three moderation pages share (Docs/arquitetura.md, *Moderação*):
// their paths, the menu on top, and the drawer around an action that cannot be
// undone. It imports nothing from the modules that decide, so all of them can
// use it.
import { manualPath, type Lang } from './pages.ts';

export const inboxPath = (lang: Lang) => (lang === 'pt' ? '/admin/fila' : '/en/admin/queue');
export const placePhotosPath = (lang: Lang) => (lang === 'pt' ? '/admin/fotos' : '/en/admin/photos');

// Blurring one published photo (src/blur.ts): the page, in each language, and
// where its script sends the files and then asks to go on.
export const blurPath = (lang: Lang, id: string) => `${lang === 'pt' ? '/admin/desfocar/' : '/en/admin/blur/'}${encodeURIComponent(id)}`;

// «Administração»: nothing here waits for a decision. One address each, so a
// view reads only its own list.
export const ADMIN_TABS = ['users', 'history', 'comments', 'locations', 'manual'] as const;
export type AdminTab = (typeof ADMIN_TABS)[number];
export const adminTabPath = (lang: Lang, tab: AdminTab): string => ({
  users: lang === 'pt' ? '/admin/utilizadores' : '/en/admin/users',
  history: lang === 'pt' ? '/admin/decisoes' : '/en/admin/decisions',
  comments: lang === 'pt' ? '/admin/comentarios' : '/en/admin/comments',
  locations: lang === 'pt' ? '/admin/locais-mudados' : '/en/admin/changed-locations',
  manual: manualPath(lang),
})[tab];

const T = {
  pt: {
    nav: 'Moderação', sub: 'Administração',
    inbox: 'Por tratar', place: 'Gerir um sítio', admin: 'Administração',
    tabs: { users: 'Utilizadores', history: 'Histórico', comments: 'Comentários publicados', locations: 'Mudanças nos locais', manual: 'Manual' } as Record<AdminTab, string>,
    noUndo: 'Não se desfaz.',
  },
  en: {
    nav: 'Moderation', sub: 'Administration',
    inbox: 'To do', place: 'Manage a place', admin: 'Administration',
    tabs: { users: 'Users', history: 'History', comments: 'Published comments', locations: 'Location changes', manual: 'Manual' } as Record<AdminTab, string>,
    noUndo: 'This cannot be undone.',
  },
};

export const modLabels = (lang: Lang) => T[lang];

// The number is filled in by public/alerts.js, from the same total as the bell.
export function modNav(lang: Lang, active: 'inbox' | 'place' | AdminTab): string {
  const t = T[lang];
  const tab = (ADMIN_TABS as readonly string[]).includes(active) ? active as AdminTab : null;
  const link = (href: string, label: string, on: boolean, extra = '') =>
    `<a href="${href}"${on ? ' aria-current="page"' : ''}>${label}${extra}</a>`;
  return `<nav class="mod-nav" aria-label="${t.nav}">` +
    link(inboxPath(lang), t.inbox, active === 'inbox', ' <span class="alert-badge" data-mod-total hidden></span>') +
    link(placePhotosPath(lang), t.place, active === 'place') +
    link(adminTabPath(lang, 'users'), t.admin, tab !== null) +
    '</nav>' +
    (tab ? `\n<nav class="mod-tabs" aria-label="${t.sub}">${ADMIN_TABS.map((x) => link(adminTabPath(lang, x), t.tabs[x], x === tab)).join('')}</nav>` : '');
}

// An action that cannot be undone takes two steps, with or without scripts.
export const dangerDrawer = (lang: Lang, label: string, what: string, form: string) =>
  `<details class="photo-drawer danger"><summary class="button danger-ghost compact">${label}…</summary>` +
  `<div class="drawer-body"><p>${what} <strong>${T[lang].noUndo}</strong></p>${form}</div></details>`;

// One thing to decide in «Por tratar»: a line that opens in place. `title` and
// `meta` are HTML with everything escaped, and carry no links (they sit in a
// <summary>); `body` has the forms.
export const INBOX_KINDS = ['remocoes', 'fotos', 'comentarios', 'principal', 'postos'] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];
export interface InboxRow {
  kind: InboxKind;
  tag: string;
  title: string;
  meta: string;
  // When it started waiting (ISO), if known.
  at: string | null;
  // Instead of «há 3 dias»: a deadline.
  due?: string;
  urgent?: boolean;
  // A control before the line (the bulk approve's checkbox).
  pick?: string;
  body: string;
}
