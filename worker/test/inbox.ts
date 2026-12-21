// «Por tratar» (src/inbox.ts) for the tests of the modules it brings together:
// the page from given lists, or the real one from a database.
import { inboxHtml, inboxPage, type Inbox } from '../src/inbox.ts';
import type { InboxKind } from '../src/modnav.ts';
import type { QueueRow } from '../src/moderation.ts';
import type { Lang } from '../src/pages.ts';

const SITE = 'https://olhaoposto.ocarroeletrico.com';
export const inboxOf = (over: Partial<Inbox> = {}): Inbox => ({
  queue: { rows: [], counts: {}, sockets: [], siblings: [] },
  takedowns: [], comments: [], lost: [], flagged: [], dissolved: [], missing: [], manual: [], redrawn: [], ...over,
});

export const photosView = (lang: Lang, rows: QueueRow[], q = '', kind: InboxKind | null = 'fotos') =>
  inboxPage(lang, inboxOf({ queue: { rows, counts: { posto: rows.length }, sockets: [], siblings: [] } }), { kind, q: new URLSearchParams(q) });

export const getInbox = (
  env: unknown, session: string, q = '', fetcher: (url: string, init?: RequestInit) => Promise<Response> = async () => Response.json({ reports: [] }),
  now = new Date('2026-12-12T12:00:00Z'), lang: Lang = 'pt',
) => inboxHtml(lang, new Request(`${SITE}${lang === 'pt' ? '/admin/fila' : '/en/admin/queue'}${q}`, { headers: { cookie: `__Host-oop_session=${session}` } }),
  env as never, {}, fetcher, now);
