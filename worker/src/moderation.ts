// The moderation queue: moderators and admins see the pending photos and
// approve or reject them (Docs/plan.md, *Fluxo de upload*, step 7).
//
// Approve: the largest file goes from pictures-staging into the gallery of
// the photo's station or location on Panoramax (src/galleries.ts), public
// from then on, and the row turns `published`. The sizes stay in
// pictures-staging: the main-photo step copies them to `pictures`.
// Reject: the staging copies are deleted and the row turns `removed` (the
// privacy policy promises it). A pending photo is never on Panoramax, except
// one sent before the galleries, whose own hidden upload set is deleted too.
//
// Before approving, the moderator can change the category or the socket
// (src/categories.ts): the approve form carries them, and a change goes
// through movePhoto first (src/move.ts). Moving, then approving: the
// approval publishes the photo where it now is.
//
// approved_by/approved_at record who decided and when, for either outcome.
// Every decision is a compare-and-set on status = 'pending', so two
// moderators on the same photo cannot both act on it.

import { currentUser, page, sameOrigin, type SessionUser } from './auth.ts';
import { BRAND, accountPath, esc, layout, stationPath, type Lang } from './pages.ts';
import { STAGING_STALE_PREFIX, type PhotoEnv } from './photos.ts';
import {
  PanoramaxError, deletePicture, deleteSet, fullKey, hdBytes, largeKey, leftoversGone, markRelocating, pictureGone, removeFromPanoramax, sendToGallery, stagedKeys, type GalleryPhoto,
} from './galleries.ts';
import { FAR_M, unconfirmed, underConstruction } from './types.ts';
import { publishMain } from './publish.ts';
import { awardApproval, type PointsDb } from './points.ts';
import { REASON_TEXT, cleanNote, isReason, reasonOptions, type Reason } from './reasons.ts';
import { CATEGORY, MOVABLE, PARTS, PART_NAME, categoryIcon, categoryOf, categorySql, isMovable, isPart, type Movable } from './categories.ts';
import { locationPath } from './locations.ts';
import { EXPORT_GEN_IF_CHANGED_SQL } from './exports.ts';
import { inboxPath, modLabels, type InboxRow } from './modnav.ts';
import { movePhoto } from './move.ts';
import { warn } from './tasks.ts';

export const queuePath = inboxPath;
// One POST for both languages; the form says which page to go back to.
export const DECIDE_ACTION = '/admin/decidir';
// Approve the photos ticked in the queue, each where it is (no moves).
export const BULK_ACTION = '/admin/aprovar-varias';
// Photos per bulk request. Each approval makes at most 6 external requests
// (approvePhoto), and the Workers Free plan allows 50 per request: 8 is 48.
// Most make 3. D1 and R2 calls are about 30 per approval, of 1000.
export const BULK_LIMIT = 8;
const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Why a photo of a bulk request was not approved; it stays in the queue.
const BULK_FAILED = ['stale', 'panoramax', 'duplicate', 'failed', 'exposed', 'skipped'] as const;
type BulkFailed = (typeof BULK_FAILED)[number];
// Moderator-only view of the private staging copies.
export const STAGING_PREFIX = '/admin/staging/';

export const canModerate = (role: string) => role === 'moderator' || role === 'admin';

export { FAR_M };
export const QUEUE_LIMIT = 50;
// movePhoto errors the queue explains; the rest show as move_failed.
const MOVE_SHOWN = new Set(['unavailable', 'bad_target', 'other_place', 'ambiguous_target']);

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// The slices of D1 and R2 used here, so the tests typecheck under Node.
interface Stmt {
  bind(...values: unknown[]): Stmt;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
interface StagingObject {
  body: ReadableStream;
  httpEtag: string;
}
const db = (env: PhotoEnv) => env.DB as unknown as {
  prepare(sql: string): Stmt;
  batch(stmts: Stmt[]): Promise<{ meta: { changes: number } }[]>;
};
const staging = (env: PhotoEnv) =>
  env.STAGING as unknown as { get(key: string): Promise<StagingObject | null>; delete(keys: string[]): Promise<void> };

const T = {
  pt: {
    building: 'Posto em construção: numa obra há trabalhadores e carrinhas com o nome da empresa. Vê as caras e os letreiros com atenção antes de aprovar.',
    unconfirmed: 'Posto por confirmar: pode não haver lá nenhum posto. A foto serve se mostrar o posto, a obra ou que já lá não está nada.',
    manualStation: 'Posto adicionado manualmente (ainda por rever): confirma no mapa se o posto existe no sítio indicado antes de aprovar.',
    rejectedStation: 'Este posto manual já foi recusado: esta foto não pode ser aprovada, só recusada.',
    station: 'Posto',
    socket: 'Tomada',
    category: 'Categoria',
    socketPick: 'Tomada',
    allPhotos: 'Fotos publicadas aqui',
    stationPick: 'Posto',
    stationChange: 'Muda de posto, no mesmo local.',
    partPick: 'Parte',
    location: 'Local',
    partChange: 'Muda de parte.',
    effect: 'O que muda',
    keep: 'Fica como está.',
    change: 'Passa de {from} a {to}.',
    socketChange: 'Muda de tomada.',
    approveAs: 'Mudar para {name} e aprovar',
    keys: 'Atalhos na foto com o foco: 1 Posto, 2 Tomada, 3 Chapa, 4 Local.',
    filter: 'Filtrar por categoria',
    all: 'Todas',
    moved: (name: string) => `Categoria mudada para ${name}.`,
    sentBy: 'Enviada por',
    full: 'Ver a maior (a que vai para o Panoramax)',
    largest: 'a maior',
    sizes: 'Tamanhos',
    sizesConfirm: 'Confirmo que abri os outros tamanhos e são todos a mesma imagem.',
    mismatch: 'Os tamanhos desta foto não são todos a mesma imagem: abre cada um antes de decidir. Não entra na aprovação de várias.',
    unverified: 'Não foi possível verificar se os tamanhos desta foto são todos a mesma imagem (um não carregou): abre cada um antes de decidir. Não entra na aprovação de várias.',
    plates: {
      looking: 'A procurar matrículas na foto…',
      found: `Pode haver matrículas nesta foto: estão aqui ampliadas. Se alguma se conseguir ler, recusa a foto com «${REASON_TEXT.pt.privacy}». Se já estiverem tapadas, ou não forem matrículas, segue.`,
      none: 'Não foram encontradas matrículas. A procura pode falhar: vê tu a foto.',
      failed: 'A procura de matrículas não funcionou: vê tu a foto.',
      crop: 'Zona {n}, ampliada',
      mark: 'Matrícula?',
      bulkFound: 'Pode haver matrículas em {n} destas fotos: abre os cartões antes de aprovares.',
      bulkLooking: 'A procura de matrículas nas escolhidas ainda não acabou.',
    },
    sentAt: 'Enviada em',
    takenAt: 'Tirada em',
    gps: 'GPS da foto',
    noGps: 'Sem GPS: confirma o posto pela imagem.',
    far: (m: number) => `A ${m} m do posto: pode ser de outro.`,
    near: (m: number) => `A ${m} m do posto.`,
    unknown: 'desconhecida',
    approve: 'Aprovar',
    tag: 'Foto nova',
    reject: 'Recusar',
    rejectNote: 'A foto é apagada. Uma foto do sítio certo na categoria errada corrige-se acima, não se recusa.',
    reason: 'Motivo da recusa',
    reasonPick: 'Escolhe o motivo…',
    note: 'Nota para o autor (opcional)',
    ok: { approve: 'Foto aprovada.', main: 'Foto aprovada e publicada como foto principal: o link estático já a mostra.', reject: 'Foto recusada e apagada.' } as Record<string, string>,
    errors: {
      stale: 'Esta foto já foi decidida por outra pessoa.',
      panoramax: 'O Panoramax não respondeu. Nada mudou; tenta outra vez.',
      closed: 'A ligação ao Panoramax não está configurada.',
      bad: 'Pedido inválido.',
      reason: 'Escolhe o motivo da recusa.',
      publish: 'Mas a cópia para o link estático falhou; a próxima aprovação deste posto tenta outra vez.',
      move_unavailable: 'A base de dados não aceita escritas neste momento (o limite diário). Nada mudou; tenta mais tarde.',
      move_bad_target: 'Esse alvo já não existe (a tomada saiu do NAP, ou o local desfez-se). Nada mudou.',
      move_other_place: 'Esse alvo é de outro sítio. Nada mudou.',
      move_ambiguous_target: 'Esse código de tomada está em vários postos. Nada mudou; muda-a pela API ou pelo MCP, com o posto.',
      move_failed: 'Não foi possível mudar a categoria. Nada mudou.',
      moved_panoramax: 'A categoria mudou, mas o Panoramax não respondeu: a foto continua na fila, por aprovar.',
      approve_failed: 'A base de dados não aceitou a aprovação. Nada mudou; tenta mais tarde.',
      approve_exposed: 'A base de dados não aceitou a aprovação e o Panoramax não deixou tirar a foto da galeria, que pode já estar pública. Aprova-a outra vez mais tarde.',
      duplicate: 'O Panoramax já tem este ficheiro, noutra foto. Recusa-a como duplicada.',
      bulk_none: 'Não escolheste nenhuma foto.',
      bulk_limit: `Escolhe no máximo ${BULK_LIMIT} fotos de cada vez. Nada mudou.`,
      sizes: 'Confirma primeiro que todos os tamanhos são a mesma imagem. Nada mudou.',
    } as Record<string, string>,
    more: (n: number) => `Mostram-se só as ${n} mais antigas.`,
    bulk: {
      pick: 'Escolher para aprovar',
      all: `Escolher as primeiras ${BULK_LIMIT}`,
      note: `Até ${BULK_LIMIT} fotos de cada vez. Cada uma é aprovada na categoria em que está: o que mudares no cartão dela não conta.`,
      button: 'Aprovar selecionadas ({n})',
      title: 'Aprovar {n} fotos?',
      text: 'Ficam públicas nas galerias do Panoramax, como se aprovasses uma a uma, cada uma na categoria em que está. Não dá para desfazer daqui.',
      cancel: 'Cancelar',
      confirm: 'Aprovar {n}',
      done: (n: number) => (n === 1 ? '1 foto aprovada.' : `${n} fotos aprovadas.`),
      mains: (n: number) => (n === 1 ? '1 publicada como foto principal.' : `${n} publicadas como foto principal.`),
      unpublished: (n: number) => `Em ${n}, a cópia para o link estático falhou; a próxima aprovação desses postos tenta outra vez.`,
      failed: (n: number) => (n === 1 ? '1 foto não foi aprovada: o motivo está no cartão dela, ou aqui se não estiver nesta página.' : `${n} fotos não foram aprovadas: o motivo está no cartão de cada uma, ou aqui as que não estão nesta página.`),
      why: {
        stale: 'Não aprovada: já tinha sido decidida por outra pessoa.',
        panoramax: 'Não aprovada: o Panoramax não respondeu. Nada mudou; tenta outra vez.',
        failed: 'Não aprovada: a base de dados falhou. Nada mudou; tenta mais tarde.',
        duplicate: 'Não aprovada: o Panoramax já tem este ficheiro, noutra foto. Recusa-a como duplicada.',
        exposed: 'Não aprovada: a base de dados falhou e o Panoramax não deixou tirar a foto da galeria, que pode já estar pública. Aprova-a outra vez mais tarde.',
        skipped: 'Não tentada: a base de dados falhou numa foto anterior do mesmo pedido. Nada mudou.',
      } as Record<BulkFailed, string>,
    },
  },
  en: {
    building: 'Station under construction: building sites have workers, and vans with the company name. Check faces and lettering carefully before approving.',
    unconfirmed: 'Station to confirm: there may be no charger there. The photo is useful if it shows the station, the works, or that nothing is there any more.',
    manualStation: 'Manually added station (waiting for review): check on the map that the station exists where it says before approving.',
    rejectedStation: 'This manual station was already rejected: this photo can only be rejected, not approved.',
    station: 'Station',
    socket: 'Socket',
    category: 'Category',
    socketPick: 'Socket',
    allPhotos: 'Published photos here',
    stationPick: 'Station',
    stationChange: 'Another station, same location.',
    partPick: 'Part',
    location: 'Location',
    partChange: 'Another part.',
    effect: 'What changes',
    keep: 'It stays as it is.',
    change: 'From {from} to {to}.',
    socketChange: 'Another socket.',
    approveAs: 'Change to {name} and approve',
    keys: 'Shortcuts on the focused photo: 1 Station, 2 Socket, 3 Plate, 4 Location.',
    filter: 'Filter by category',
    all: 'All',
    moved: (name: string) => `Category changed to ${name}.`,
    sentBy: 'Sent by',
    full: 'Open the largest one (the one that goes to Panoramax)',
    largest: 'largest',
    sizes: 'Sizes',
    sizesConfirm: 'I confirm I opened the other sizes and they are all the same picture.',
    mismatch: 'The sizes of this photo are not all the same picture: open each one before deciding. It is left out of the bulk approval.',
    unverified: 'Could not check that the sizes of this photo are all the same picture (one did not load): open each one before deciding. It is left out of the bulk approval.',
    plates: {
      looking: 'Looking for number plates in the photo…',
      found: `There may be number plates in this photo: here they are, enlarged. If any can be read, reject the photo with “${REASON_TEXT.en.privacy}”. If they are already hidden, or are not number plates, go on.`,
      none: 'No number plates found. The search can miss some: look at the photo yourself.',
      failed: 'The search for number plates did not work: look at the photo yourself.',
      crop: 'Area {n}, enlarged',
      mark: 'Number plate?',
      bulkFound: 'There may be number plates in {n} of these photos: open their cards before you approve.',
      bulkLooking: 'The search for number plates in the chosen ones is not over yet.',
    },
    sentAt: 'Sent on',
    takenAt: 'Taken on',
    gps: 'Photo GPS',
    noGps: 'No GPS: check the station from the picture.',
    far: (m: number) => `${m} m from the station: it may be another one.`,
    near: (m: number) => `${m} m from the station.`,
    unknown: 'unknown',
    approve: 'Approve',
    tag: 'New photo',
    reject: 'Reject',
    rejectNote: 'The photo is deleted. A photo of the right place in the wrong category is fixed above, not rejected.',
    reason: 'Reason for refusing',
    reasonPick: 'Choose the reason…',
    note: 'Note for the author (optional)',
    ok: { approve: 'Photo approved.', main: 'Photo approved and published as the main photo: the static link shows it now.', reject: 'Photo rejected and deleted.' } as Record<string, string>,
    errors: {
      stale: 'Someone else already decided on this photo.',
      panoramax: 'Panoramax did not answer. Nothing changed; try again.',
      closed: 'The Panoramax connection is not configured.',
      bad: 'Invalid request.',
      reason: 'Choose the reason for refusing.',
      publish: 'But copying it to the static link failed; the next approval for this station tries again.',
      move_unavailable: 'The database is not taking writes right now (the daily limit). Nothing changed; try later.',
      move_bad_target: 'That target no longer exists (the socket left the NAP, or the location was dissolved). Nothing changed.',
      move_other_place: 'That target is somewhere else. Nothing changed.',
      move_ambiguous_target: 'That socket code is on several stations. Nothing changed; move it through the API or the MCP, with the station.',
      move_failed: 'Couldn’t change the category. Nothing changed.',
      moved_panoramax: 'The category changed, but Panoramax did not answer: the photo is still in the queue, not approved.',
      approve_failed: 'The database did not take the approval. Nothing changed; try later.',
      approve_exposed: 'The database did not take the approval and Panoramax did not let the photo out of the gallery, so it may already be public. Approve it again later.',
      duplicate: 'Panoramax already has this file, in another photo. Reject it as a duplicate.',
      bulk_none: 'You did not pick any photo.',
      bulk_limit: `Pick at most ${BULK_LIMIT} photos at a time. Nothing changed.`,
      sizes: 'Confirm first that all sizes are the same picture. Nothing changed.',
    } as Record<string, string>,
    more: (n: number) => `Only the ${n} oldest are shown.`,
    bulk: {
      pick: 'Pick to approve',
      all: `Pick the first ${BULK_LIMIT}`,
      note: `Up to ${BULK_LIMIT} photos at a time. Each one is approved in the category it is in: changes on its card do not count.`,
      button: 'Approve selected ({n})',
      title: 'Approve {n} photos?',
      text: 'They become public in the Panoramax galleries, as if you approved them one by one, each in the category it is in. This cannot be undone from here.',
      cancel: 'Cancel',
      confirm: 'Approve {n}',
      done: (n: number) => (n === 1 ? '1 photo approved.' : `${n} photos approved.`),
      mains: (n: number) => (n === 1 ? '1 published as the main photo.' : `${n} published as the main photo.`),
      unpublished: (n: number) => `For ${n}, copying to the static link failed; the next approval for those stations tries again.`,
      failed: (n: number) => (n === 1 ? '1 photo was not approved: the reason is on its card, or here if it is not on this page.' : `${n} photos were not approved: the reason is on each one’s card, or here for those not on this page.`),
      why: {
        stale: 'Not approved: someone else had already decided on it.',
        panoramax: 'Not approved: Panoramax did not answer. Nothing changed; try again.',
        failed: 'Not approved: the database failed. Nothing changed; try later.',
        duplicate: 'Not approved: Panoramax already has this file, in another photo. Reject it as a duplicate.',
        exposed: 'Not approved: the database failed and Panoramax did not let the photo out of the gallery, so it may already be public. Approve it again later.',
        skipped: 'Not tried: the database failed on an earlier photo of the same request. Nothing changed.',
      } as Record<BulkFailed, string>,
    },
  },
};

export interface QueueRow {
  id: string;
  station_id: string;
  station_name: string | null;
  operator: string | null;
  evse_compact: string | null;
  kind?: string | null;
  credit: string | null;
  taken_at: string | null;
  exif_lat: number | null;
  exif_lon: number | null;
  distance_m: number | null;
  created_at: string;
  station_status?: string;
  station_source?: string;
  station_lifecycle?: string | null;
  station_reviewed_at?: string | null;
  // «Local»: the photo's location and part; the station's own location (the
  // hub, else the station area), where a move to «Local» goes; and the name.
  location_id?: string | null;
  part?: string | null;
  st_location?: string | null;
  location_name?: string | null;
}

// Another station of the same location (the hub, else the station area) as
// a queued photo's station: the photo can move there (src/move.ts).
export interface QueueSibling {
  location_id: string;
  id: string;
  name: string | null;
}

// A socket of a queued photo's station, for the category's socket choice.
export interface QueueSocket {
  station_id: string;
  evse_compact: string;
  evse_id: string | null;
  connector: string | null;
  max_kw: number | null;
}

const fill = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');

// The approve form: the category (and, for a socket, which one) with the
// photo's own checked. public/moderation.js keeps «O que muda» and the
// button's words in step with the choice, and adds the 1–4 shortcuts;
// without it the form still sends the choice. «Local» needs the station to
// be in a location, and asks for the part.
function approveForm(lang: Lang, r: QueueRow, sockets: QueueSocket[], siblings: QueueSibling[] = []): string {
  const t = T[lang];
  const cur = categoryOf(r) as Movable;
  const id = esc(r.id);
  const known = sockets.some((x) => x.evse_compact === r.evse_compact);
  // The photo's own station first; with other stations of the location, the
  // sockets go in a group per station.
  const others = siblings.filter((x) => x.id !== r.station_id);
  const nameOf = (sid: string) => (sid === r.station_id ? r.station_name : others.find((x) => x.id === sid)?.name) ?? sid;
  const option = (x: QueueSocket) => `<option value="${esc(x.evse_compact)}"${x.evse_compact === r.evse_compact ? ' selected' : ''}>` +
    esc([x.evse_id ?? x.evse_compact, x.connector, x.max_kw ? `${x.max_kw} kW` : null].filter(Boolean).join(' · ')) + '</option>';
  const own = sockets.filter((x) => x.station_id === r.station_id);
  const grouped = others.length
    ? [r.station_id, ...others.map((x) => x.id)].map((sid) => {
      const of = sockets.filter((x) => x.station_id === sid);
      return of.length ? `<optgroup label="${esc(nameOf(sid))}">${of.map(option).join('')}</optgroup>` : '';
    }).filter(Boolean)
    : own.map(option);
  const options = [
    ...(r.evse_compact && !known ? [`<option value="${esc(r.evse_compact)}" selected>${esc(r.evse_compact)}</option>`] : []),
    ...grouped,
  ];
  const stationSelect = others.length
    ? `<p class="queue-socket queue-station"><label for="station-${id}">${t.stationPick}</label> <select id="station-${id}" name="station">` +
      [r.station_id, ...others.map((x) => x.id)].map((sid) =>
        `<option value="${esc(sid)}"${sid === r.station_id ? ' selected' : ''}>${esc(nameOf(sid))} (${esc(sid)})</option>`).join('') +
      '</select></p>'
    : '';
  const where = r.location_id ?? r.st_location ?? null;
  const cards = MOVABLE.map((c, i) => {
    const off = (c === 'tomada' && options.length === 0) || (c === 'local' && !where);
    return `<label class="choice cat-card"><input type="radio" name="category" value="${c}"${c === cur ? ' checked' : ''}${off ? ' disabled' : ''}>` +
      `${categoryIcon(c)}<span class="choice-text"><strong>${CATEGORY[c].name[lang]}</strong> <kbd>${i + 1}</kbd></span></label>`;
  }).join('');
  const part = r.part ?? 'overview';
  const parts = PARTS.map((x) => `<option value="${x}"${x === part ? ' selected' : ''}>${PART_NAME[x][lang]}</option>`).join('');
  return `<form method="post" action="${DECIDE_ACTION}" class="approve-form" data-category="${cur}" data-socket="${esc(r.evse_compact ?? '')}" data-part="${esc(r.part ?? '')}" data-station="${esc(r.station_id)}">` +
    `<input type="hidden" name="photo" value="${id}">` +
    `<input type="hidden" name="action" value="approve">` +
    `<input type="hidden" name="lang" value="${lang}">` +
    `<input type="hidden" name="sizes_ok" value="" data-sizes-ok>` +
    `<fieldset class="queue-cat"><legend>${t.category}</legend><div class="choices cat-cards">${cards}</div></fieldset>` +
    stationSelect +
    (options.length ? `<p class="queue-socket"><label for="socket-${id}">${t.socketPick}</label> <select id="socket-${id}" name="socket">${options.join('')}</select></p>` : '') +
    (where ? `<p class="queue-socket queue-part"><label for="part-${id}">${t.partPick}</label> <select id="part-${id}" name="part">${parts}</select>` +
      ` <a href="${locationPath(lang, where)}" target="_blank" rel="noopener">${esc(r.location_name ?? where)}</a></p>` : '') +
    `<div class="target-summary"><p><strong>${t.effect}:</strong> <span data-effect>${t.keep} ${CATEGORY[cur].effect[lang]}</span></p></div>` +
    `<p class="check" data-sizes-confirm><label><input type="checkbox" name="sizes_reviewed" value="1" required> ${t.sizesConfirm}</label></p>` +
    `<button type="submit" class="button" data-approve>${t.approve}</button></form>`;
}

function card(lang: Lang, r: QueueRow, sockets: QueueSocket[] = [], siblings: QueueSibling[] = [], failed?: BulkFailed): string {
  const t = T[lang];
  const why = failed ? `<p class="notice" role="alert">${t.bulk.why[failed]}</p>` : '';
  const stated = { source: r.station_source, lifecycle: r.station_lifecycle };
  const building = underConstruction(stated) ? `<p class="notice">${t.building}</p>`
    : unconfirmed(stated) ? `<p class="notice">${t.unconfirmed}</p>` : '';
  const manual = r.station_status === 'rejected'
    ? `<p class="notice" role="alert">${t.rejectedStation}</p>`
    : r.station_source === 'manual' && !r.station_reviewed_at
      ? `<p class="notice">${t.manualStation}</p>`
      : '';
  const place = building + manual;
  const warn = place + (r.distance_m === null
    ? `<p class="notice">${t.noGps}</p>`
    : r.distance_m > FAR_M
      ? `<p class="notice">${t.far(r.distance_m)}</p>`
      : `<p>${t.near(r.distance_m)}</p>`);
  const gps = r.exif_lat !== null && r.exif_lon !== null
    ? `<a href="https://www.openstreetmap.org/?mlat=${r.exif_lat}&amp;mlon=${r.exif_lon}#map=19/${r.exif_lat}/${r.exif_lon}" target="_blank" rel="noopener">${r.exif_lat.toFixed(5)}, ${r.exif_lon.toFixed(5)}</a>`
    : '—';
  const img = `${STAGING_PREFIX}${encodeURIComponent(r.id)}/`;
  const cat = categoryOf(r);
  // tabindex: a click anywhere on the card gives it the focus the shortcuts act on.
  // Every size is published (main, thumb and full as the static links, the
  // largest on Panoramax): the card previews main.jpg (1024 px), opens the
  // largest on click, lists every size directly, and public/moderation.js
  // checks that they are all the same picture before enabling one-click or
  // bulk approval (data-staged, data-mismatch, data-unverified).
  const sizeLinks = `<a href="${img}thumb.jpg" target="_blank" rel="noopener">400 px</a> · <a href="${img}main.jpg" target="_blank" rel="noopener">1024 px</a> · <a href="${img}full.jpg" target="_blank" rel="noopener">2048 px</a> · <a href="${img}large.jpg" target="_blank" rel="noopener">${t.largest}</a>`;
  return `<article class="queue-item" tabindex="-1" data-staged="${img}" data-photo="${esc(r.id)}">
<a href="${img}large.jpg" target="_blank" rel="noopener" title="${t.full}"><img src="${img}main.jpg" alt="" loading="lazy"></a>
<div>
${why}${(['mismatch', 'unverified'] as const).map((k) => `<p class="notice" role="alert" data-${k} hidden>${t[k]} ${sizeLinks}</p>`).join('\n')}
<p class="hint"><strong>${t.sizes}:</strong> ${sizeLinks}</p>
<p data-plates role="status" hidden></p>
<p><strong>${t.station}:</strong> <a href="${stationPath(lang, r.station_id)}" target="_blank" rel="noopener">${esc(r.station_name ?? r.station_id)}</a> <span class="muted">${esc(r.station_id)}${r.operator ? ` · ${esc(r.operator)}` : ''}</span> · <a href="${lang === 'pt' ? '/admin/fotos' : '/en/admin/photos'}?${r.st_location ? `local=${encodeURIComponent(r.st_location)}` : `posto=${encodeURIComponent(r.station_id)}`}" target="_blank" rel="noopener">${t.allPhotos}</a></p>
<p><span class="chip">${categoryIcon(cat)} ${CATEGORY[cat].name[lang]}${isPart(r.part) ? ` · ${PART_NAME[r.part][lang]}` : ''}</span>${r.evse_compact ? ` <strong>${t.socket}:</strong> ${esc(r.evse_compact)}` : ''}${r.location_id ? ` <strong>${t.location}:</strong> <a href="${locationPath(lang, r.location_id)}" target="_blank" rel="noopener">${esc(r.location_name ?? r.location_id)}</a>` : ''}</p>
<p><strong>${t.sentBy}:</strong> <span lang="">${esc(r.credit ?? '—')}</span> · <strong>${t.sentAt}:</strong> ${esc(r.created_at.slice(0, 16).replace('T', ' '))}</p>
<p><strong>${t.takenAt}:</strong> ${esc(r.taken_at ? r.taken_at.slice(0, 16).replace('T', ' ') : t.unknown)} · <strong>${t.gps}:</strong> ${gps}</p>
${warn}
<div class="queue-actions">${approveForm(lang, r, sockets, siblings)}</div>
<details class="photo-drawer danger"><summary class="button danger-ghost compact">${t.reject}…</summary>
<form method="post" action="${DECIDE_ACTION}" class="reject-form drawer-body">
<p>${t.rejectNote} <strong>${modLabels(lang).noUndo}</strong></p>
<input type="hidden" name="photo" value="${esc(r.id)}">
<input type="hidden" name="action" value="reject">
<input type="hidden" name="lang" value="${lang}">
<label for="reason-${esc(r.id)}">${t.reason}</label>
<select id="reason-${esc(r.id)}" name="reason" required>${reasonOptions(lang, t.reasonPick)}</select>
<label for="note-${esc(r.id)}">${t.note}</label>
<input id="note-${esc(r.id)}" name="note" maxlength="200" autocomplete="off">
<button type="submit" class="button danger">${t.reject}</button></form></details>
</div>
</article>`;
}

// ?categoria=posto|tomada|chapa: the queue of one category.
export const queueFilter = (v: string | null): Movable | null => (isMovable(v) ? v : null);

export interface QueueData {
  rows: QueueRow[];
  // Pending photos per category, for the filter and the totals.
  counts: Partial<Record<Movable, number>>;
  sockets: QueueSocket[];
  siblings: QueueSibling[];
}

// The bulk bar: the form the cards' checkboxes belong to, «pick the first
// N», the button with the count, and the confirmation. All hidden without
// public/moderation.js, which keeps the count and opens the confirmation.
function bulkBar(lang: Lang, filter: Movable | null): string {
  const t = T[lang].bulk;
  return `<form id="bulk-approve" class="bulk-bar" method="post" action="${BULK_ACTION}" hidden>` +
    `<input type="hidden" name="lang" value="${lang}">` +
    (filter ? `<input type="hidden" name="categoria" value="${filter}">` : '') +
    `<label class="choice"><input type="checkbox" data-bulk-all> ${t.all}</label>` +
    `<button type="button" class="button" data-bulk-open disabled>${fill(t.button, { n: '0' })}</button>` +
    `<p class="hint">${t.note}</p>` +
    `<dialog class="bulk-dlg" id="bulk-confirm" aria-labelledby="bulk-title" aria-describedby="bulk-text">` +
    `<h1 id="bulk-title"></h1><p id="bulk-text">${t.text}</p><p class="notice" data-bulk-plates role="status" hidden></p>` +
    `<p class="bulk-actions"><button type="button" class="button secondary" data-bulk-cancel autofocus>${t.cancel}</button>` +
    ` <button type="submit" class="button" data-bulk-confirm></button></p>` +
    `</dialog></form>`;
}

function filterNav(lang: Lang, filter: Movable | null, counts: Partial<Record<Movable, number>>): string {
  const t = T[lang];
  const total = MOVABLE.reduce((n, c) => n + (counts[c] ?? 0), 0);
  const link = (c: Movable | null, label: string, n: number) =>
    `<a class="chip${c === filter ? ' ok' : ''}" href="${queuePath(lang)}?tipo=fotos${c ? `&amp;categoria=${c}` : ''}"${c === filter ? ' aria-current="page"' : ''}>${label} (${n})</a>`;
  return `<nav class="chips" aria-label="${esc(t.filter)}">${link(null, t.all, total)}` +
    MOVABLE.map((c) => link(c, CATEGORY[c].name[lang], counts[c] ?? 0)).join('') + '</nav>';
}

// The waiting photos as lines of «Por tratar» (src/inbox.ts). `failed`: why a
// bulk approve left each one behind.
export function queueRows(lang: Lang, d: QueueData, failed?: Map<string, BulkFailed>): InboxRow[] {
  const t = T[lang];
  return d.rows.map((r) => {
    const sib = r.st_location ? d.siblings.filter((x) => x.location_id === r.st_location) : [];
    const ids = new Set([r.station_id, ...sib.map((x) => x.id)]);
    const why = failed?.get(r.id);
    const where = r.distance_m === null ? t.noGps : r.distance_m > FAR_M ? t.far(r.distance_m) : t.near(r.distance_m);
    return {
      kind: 'fotos',
      tag: t.tag,
      title: esc(r.station_name ?? r.station_id),
      meta: `${CATEGORY[categoryOf(r)].name[lang]} · ${why ? t.bulk.why[why] : where}`,
      at: r.created_at,
      // Its own line, outside the closed card; in the bulk form by its id.
      // Hidden until public/moderation.js shows the bulk bar.
      pick: `<label class="bulk-pick" hidden><input type="checkbox" name="photo" value="${esc(r.id)}" form="bulk-approve" aria-label="${esc(`${t.bulk.pick}: ${r.station_name ?? r.station_id}`)}"></label>`,
      body: card(lang, r, d.sockets.filter((x) => ids.has(x.station_id)), sib, why),
    };
  });
}

// What a decision on a photo did, from the query string it came back with.
export function queueNotes(lang: Lang, q: URLSearchParams, shown: Set<string>): string[] {
  const t = T[lang];
  const out: string[] = [];
  const movedTo = q.get('mudou');
  const moved = isMovable(movedTo) ? t.moved(CATEGORY[movedTo].name[lang]) : '';
  const okKey = q.get('ok') ?? '';
  const ok = Object.hasOwn(t.ok, okKey) ? t.ok[okKey] : '';
  if (ok || moved) out.push(`<p class="notice ok" role="status">${[moved, ok].filter(Boolean).join(' ')}</p>`);
  const errKey = q.get('erro') ?? '';
  if (Object.hasOwn(t.errors, errKey)) out.push(`<p class="notice" role="alert">${esc(t.errors[errKey])}</p>`);
  if (q.has('lote')) {
    const mains = count(q.get('principais'));
    const unpublished = count(q.get('sem_link'));
    const failed = bulkFailures(q.get('falhou'));
    out.push(`<p class="notice ok" role="status">${[
      t.bulk.done(count(q.get('lote'))), mains ? t.bulk.mains(mains) : '', unpublished ? t.bulk.unpublished(unpublished) : '',
    ].filter(Boolean).join(' ')}</p>`);
    if (failed.size) {
      // A failed photo the page does not show (past the first QUEUE_LIMIT, or
      // decided since): its id and why, here, since it has no card.
      const rest = [...failed].filter(([id]) => !shown.has(id));
      out.push(`<div class="notice" role="alert"><p>${t.bulk.failed(failed.size)}</p>` +
        (rest.length ? `<ul>${rest.map(([id, why]) => `<li><code>${esc(id)}</code>: ${t.bulk.why[why]}</li>`).join('')}</ul>` : '') + '</div>');
    }
  }
  return out;
}

// Above the photos when only they show: the category filter and the bulk bar.
export function queueTools(lang: Lang, filter: Movable | null, d: QueueData): string {
  if (!d.rows.length) return filter ? filterNav(lang, filter, d.counts) : '';
  return [
    filterNav(lang, filter, d.counts),
    bulkBar(lang, filter),
    `<p class="hint">${T[lang].keys}</p>`,
    d.rows.length >= QUEUE_LIMIT ? `<p class="muted">${T[lang].more(QUEUE_LIMIT)}</p>` : '',
  ].filter(Boolean).join('\n');
}

// The words public/moderation.js needs, on any page with a waiting photo.
export function queueScript(lang: Lang): string {
  const t = T[lang];
  const msg = {
    order: MOVABLE,
    names: Object.fromEntries(MOVABLE.map((c) => [c, CATEGORY[c].name[lang]])),
    effects: Object.fromEntries(MOVABLE.map((c) => [c, CATEGORY[c].effect[lang]])),
    keep: t.keep, change: t.change, socketChange: t.socketChange, partChange: t.partChange, stationChange: t.stationChange, approve: t.approve, approveAs: t.approveAs,
    bulk: { limit: BULK_LIMIT, button: t.bulk.button, title: t.bulk.title, confirm: t.bulk.confirm },
    plates: t.plates,
  };
  return `<script type="application/json" id="queue-msg">${JSON.stringify(msg).replace(/</g, '\\u003c')}</script>`;
}

const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
const noStore = (body: string, status: number) =>
  new Response(body, { status, headers: { 'cache-control': 'no-store' } });

async function moderator(request: Request, env: PhotoEnv): Promise<SessionUser | null> {
  const user = await currentUser(request, env).catch(() => null);
  return user && canModerate(user.role) ? user : null;
}

// `cards: false`: only to count, without what the forms offer (every socket
// of the photos' locations, most of the rows a view reads).
export async function loadQueue(env: PhotoEnv, filter: Movable | null = null, cards = true): Promise<QueueData> {
  // D1 Free counts rows read: all three read only the pending photos (the
  // photos_status_created index) and, for the sockets, those stations' points
  // (the evses primary key starts with station_id).
  const { results } = await db(env).prepare(
    `SELECT p.id, p.station_id, s.name AS station_name, s.operator, p.evse_compact, p.kind, p.location_id, p.part,
            s.location_id AS st_location,
            (SELECT name FROM locations l WHERE l.id = coalesce(p.location_id, s.location_id)) AS location_name, p.credit,
            p.taken_at, p.exif_lat, p.exif_lon, p.distance_m, p.created_at, s.status AS station_status, s.source AS station_source, s.lifecycle AS station_lifecycle, s.reviewed_at AS station_reviewed_at
       FROM photos p JOIN stations s ON s.id = p.station_id
      WHERE p.status = 'pending'${filter ? ` AND ${categorySql('p')} = ?` : ''}
      ORDER BY p.created_at
      LIMIT ${QUEUE_LIMIT}`,
  ).bind(...(filter ? [filter] : [])).all<QueueRow>();
  const { results: byCategory } = await db(env).prepare(
    `SELECT ${categorySql('p')} AS category, COUNT(*) AS n FROM photos p WHERE p.status = 'pending' GROUP BY 1`,
  ).all<{ category: Movable; n: number }>();
  const rows = results ?? [];
  const counts = Object.fromEntries((byCategory ?? []).map((r) => [r.category, r.n]));
  if (!cards) return { rows, counts, sockets: [], siblings: [] };
  // The lists go as one JSON parameter: D1 takes 100 at most, and a full page
  // of photos in large hubs has more stations than that.
  // The other stations of each photo's location (stations_location index):
  // a few per location, and their sockets below.
  const locs = [...new Set(rows.map((r) => r.st_location).filter((x): x is string => !!x))];
  const siblings = locs.length
    ? (await db(env).prepare(
      `SELECT location_id, id, name FROM stations WHERE location_id IN (SELECT value FROM json_each(?)) ORDER BY location_id, name, id`,
    ).bind(JSON.stringify(locs)).all<QueueSibling>()).results ?? []
    : [];
  const stations = [...new Set([...rows.map((r) => r.station_id), ...siblings.map((x) => x.id)])];
  const sockets = stations.length
    ? (await db(env).prepare(
      `SELECT station_id, evse_compact, evse_id, connector, max_kw FROM evses
        WHERE station_id IN (SELECT value FROM json_each(?)) AND COALESCE(evse_compact, '') <> ''
        ORDER BY station_id, point_id`,
    ).bind(JSON.stringify(stations)).all<QueueSocket>()).results ?? []
    : [];
  return { rows, counts, sockets, siblings };
}

// A small count from the query string; anything else is 0.
const count = (v: string | null) => (/^\d{1,2}$/.test(v ?? '') ? Number(v) : 0);

// GET /admin/staging/{photo id}/{main|thumb|full|large}.jpg, moderators only:
// the queue must show every size that gets published. `large` is what goes to
// Panoramax: the 2048 px file for a photo that has no larger one.
export async function stagingImage(request: Request, env: PhotoEnv, rest: string, fetcher: Fetch = fetch): Promise<Response> {
  const m = rest.match(/^([0-9a-f-]{36})\/(main|thumb|full|large)\.jpg$/);
  if (!m) return noStore('not found', 404);
  if (!(await moderator(request, env))) return noStore('forbidden', 403);
  if (!env.STAGING) return noStore('not found', 404);
  const headers = { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
  const staged = (o: NonNullable<Awaited<ReturnType<ReturnType<typeof staging>['get']>>>) =>
    new Response(o.body, { headers: { ...headers, etag: o.httpEtag } });
  if (m[2] !== 'large') {
    const obj = await staging(env).get(`${m[1]}/${m[2]}.jpg`);
    if (obj) return staged(obj);
  }
  if (m[2] !== 'full' && m[2] !== 'large') return noStore('not found', 404);
  const row = await (env.DB as unknown as { prepare(q: string): { bind(...v: unknown[]): { first<T>(): Promise<T | null> } } })
    .prepare(`SELECT status, panoramax_id, large_sha256 FROM photos WHERE id = ? AND status IN ('pending', 'published', 'hidden')`)
    .bind(m[1]).first<{ status: string; panoramax_id: string | null; large_sha256: string | null }>();
  // Panoramax's file, never written back: a refusal or a removal landing while
  // it downloads would find its copy restored.
  const hd = async () => {
    const bytes = row?.panoramax_id ? await hdBytes(env, fetcher, row.panoramax_id).catch(() => null) : null;
    return bytes ? new Response(bytes, { headers }) : null;
  };
  if (m[2] === 'large') {
    // Only when the row says there is one: a move may have left a copy of the
    // original behind when the photo was blurred at 2048 px (src/relocate.ts).
    const kept = row?.large_sha256 ? await staging(env).get(largeKey(m[1])) : null;
    if (kept) return staged(kept);
    // Once approved, the larger file is only on Panoramax (sweepLarge in
    // src/photos.ts). Never the smaller one in its place without saying so:
    // the page that blurs would then replace the larger one for good.
    if (row?.large_sha256 && row.status !== 'pending') return await hd() ?? noStore('panoramax', 502);
    const full = await staging(env).get(fullKey(m[1]));
    if (full) return staged(full);
  }
  // A photo sent before the galleries has no 2048 px copy here: it went to
  // Panoramax on upload.
  return await hd() ?? noStore('not found', 404);
}

export async function decide(request: Request, env: PhotoEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return noStore('bad request', 400);
  }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  const back = (q: string) => redirect(`${queuePath(lang)}?${q}`, 303);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const action = form.get('action');
  const id = form.get('photo');
  if (typeof id !== 'string' || (action !== 'approve' && action !== 'reject')) return back('erro=bad');
  if (!env.PANORAMAX_TOKEN) return back('erro=closed');

  const photo = await db(env).prepare(
    `SELECT panoramax_set, station_id, evse_compact, kind, location_id, part FROM photos WHERE id = ? AND status = 'pending'`,
  ).bind(id).first<{
    panoramax_set: string | null; station_id: string; evse_compact: string | null; kind?: string | null;
    location_id?: string | null; part?: string | null;
  }>();
  if (!photo) return back('erro=stale');
  if (action === 'reject') {
    const reason = form.get('reason');
    if (!isReason(reason)) return back('erro=reason');
    const r = await rejectPhoto(env, fetcher, id, user.id, now, reason, cleanNote(form.get('note')));
    return back(r === true ? 'ok=reject' : `erro=${r}`);
  }
  if (form.get('sizes_ok') !== '1' && form.get('sizes_reviewed') !== '1') return back('erro=sizes');

  // A new category or socket first (src/move.ts). A move that fails stops
  // here, before anything is approved.
  let moved: Movable | null = null;
  const category = form.get('category');
  if (isMovable(category)) {
    const socket = form.get('socket');
    const formPart = form.get('part');
    const station = form.get('station');
    const part = category === 'local' && isPart(formPart) ? formPart : undefined;
    // «Local»: movePhoto's default, the photo's own location while its
    // station is still in it, else the station's location now.
    const target = category === 'tomada' ? (typeof socket === 'string' ? socket : '')
      : category === 'local' ? undefined
      // Another station of the same location; movePhoto refuses any other.
      : typeof station === 'string' && station ? station : photo.station_id;
    const same = category === categoryOf(photo)
      && (category !== 'tomada' || target === photo.evse_compact)
      && (category === 'tomada' || category === 'local' || target === photo.station_id)
      && (category !== 'local' || (part ?? 'overview') === photo.part);
    if (!same) {
      const m = await movePhoto(env, user, id, { category, target, part }, fetcher, now);
      if ('error' in m) return back(`erro=move_${MOVE_SHOWN.has(m.error) ? m.error : 'failed'}`);
      moved = category;
    }
  }
  const done = (q: string) => back(moved ? `mudou=${moved}&${q}` : q);

  let r: Approval;
  try {
    r = await approvePhoto(env, fetcher, id, user.id, now);
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    return done(err.exposed ? 'erro=approve_exposed' : 'erro=approve_failed');
  }
  if (r === 'panoramax') return done(moved ? 'erro=moved_panoramax' : 'erro=panoramax');
  if (r === 'duplicate') return done('erro=duplicate');
  if (r === 'stale') return done('erro=stale');
  if (r === 'publish') return done('ok=approve&erro=publish');
  return done(r === 'main' ? 'ok=main' : 'ok=approve');
}

// POST /admin/aprovar-varias: the ticked photos, approved one by one with
// approvePhoto, in the order sent. Each one stands alone: a photo that fails
// stays pending, and the page says which and why. A D1 error stops the loop
// (approvePhoto puts that photo's set back to owner-only; the next ones
// would only hit the same error): those left are reported as not tried.
export async function approveMany(request: Request, env: PhotoEnv, fetcher: Fetch = fetch, now = new Date()): Promise<Response> {
  if (!sameOrigin(request)) return noStore('forbidden', 403);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return noStore('bad request', 400);
  }
  const lang: Lang = form.get('lang') === 'en' ? 'en' : 'pt';
  // Back to the same category, where the photos that failed still are.
  const filter = queueFilter(String(form.get('categoria') ?? ''));
  const back = (q: string) => redirect(`${queuePath(lang)}?${filter ? `categoria=${filter}&` : ''}${q}`, 303);
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(queuePath(lang))}`, 303);
  if (!canModerate(user.role)) return noStore('forbidden', 403);
  const raw = form.getAll('photo');
  if (!raw.every((x): x is string => typeof x === 'string' && PHOTO_ID.test(x))) return back('erro=bad');
  const ids = [...new Set(raw)];
  if (ids.length === 0) return back('erro=bulk_none');
  if (ids.length > BULK_LIMIT) return back('erro=bulk_limit');
  const verified = new Set(form.getAll('verified').filter((x): x is string => typeof x === 'string' && PHOTO_ID.test(x)));
  if (!ids.every((id) => verified.has(id))) return back('erro=sizes');
  if (!env.PANORAMAX_TOKEN) return back('erro=closed');

  let approved = 0, mains = 0, unpublished = 0;
  const failed: [string, BulkFailed][] = [];
  let broken = false;
  for (const id of ids) {
    if (broken) {
      failed.push([id, 'skipped']);
      continue;
    }
    let r: Approval;
    try {
      r = await approvePhoto(env, fetcher, id, user.id, now);
    } catch (err) {
      failed.push([id, err instanceof ApprovalError && err.exposed ? 'exposed' : 'failed']);
      broken = true;
      continue;
    }
    if (r === 'stale' || r === 'panoramax' || r === 'duplicate') failed.push([id, r]);
    else {
      approved++;
      if (r === 'main') mains++;
      if (r === 'publish') unpublished++;
    }
  }
  const q = new URLSearchParams({ lote: String(approved) });
  if (mains) q.set('principais', String(mains));
  if (unpublished) q.set('sem_link', String(unpublished));
  if (failed.length) q.set('falhou', failed.map(([id, why]) => `${id}:${why}`).join(','));
  return back(q.toString());
}

// The ?falhou= of a bulk approve: photo id to why, only well-formed pairs.
export function bulkFailures(v: string | null): Map<string, BulkFailed> {
  const out = new Map<string, BulkFailed>();
  for (const pair of (v ?? '').split(',').slice(0, BULK_LIMIT)) {
    const [id, why] = pair.split(':');
    if (PHOTO_ID.test(id ?? '') && (BULK_FAILED as readonly string[]).includes(why)) out.set(id, why as BulkFailed);
  }
  return out;
}

// Approve one pending photo where it is: into the gallery of its station or
// location on Panoramax (src/galleries.ts), the row `published` with where it
// went, the author's points, and the main photo of its targets when they
// have none. Used by the single approve (after any move), the bulk approve,
// and the direct publish of staff and trusted uploads (src/photos.ts).
//   'approve' / 'main'  approved (and published as main photo);
//   'publish'           approved, but copying it to the static link failed;
//   'stale'             no longer pending (someone else decided);
//   'panoramax'         Panoramax said no: nothing changed;
//   'duplicate'         Panoramax has the same file in another photo.
// External requests: the gallery (its first photo only), the file and its
// completion, the purge in forgetPhoto; for a photo sent before the
// galleries, also its 2048 px file from Panoramax and its old set deleted: 6
// at most. A D1 refusal costs 2 more (the picture taken out again, for its
// sequence and the delete), and 4 more in the rare case another approval
// published it in the meantime (putBack). A D1 error throws; the caller decides.
export type Approval = 'approve' | 'main' | 'publish' | 'stale' | 'panoramax' | 'duplicate';
// D1 failed after the photo went into its gallery. exposed: taking it out
// again failed too, so the photo may be public while still pending (approving
// it again finds it in the gallery and only writes the row).
export class ApprovalError extends Error {
  readonly exposed: boolean;
  constructor(exposed: boolean, cause: unknown) {
    super(exposed ? 'approval failed; the photo may still be public' : 'approval failed; nothing changed', { cause });
    this.exposed = exposed;
  }
}
export async function approvePhoto(
  env: PhotoEnv, fetcher: Fetch, id: string, moderatorId: string, now: Date,
): Promise<Approval> {
  const photo = await db(env).prepare(
    // A station rejected before this began: nothing to send, nothing to clean
    // (the final write guard would refuse it only after the public send).
    `SELECT id, station_id, evse_compact, kind, location_id, part, credit, taken_at, created_at, panoramax_set, panoramax_id, large_sha256
       FROM photos WHERE id = ? AND status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM stations s WHERE s.id = photos.station_id AND s.status = 'rejected')`,
  ).bind(id).first<GalleryPhoto & { panoramax_set: string | null; panoramax_id: string | null }>();
  if (!photo) return 'stale';
  // A pending photo moved by a moderator may have left a picture of a failed
  // approval in a gallery it was in before (a move does not touch
  // Panoramax): it goes first, or Panoramax would refuse the same file here.
  if (!photo.panoramax_id && !(await leftoversGone(env, fetcher, photo, { former: true }).catch(() => false))) return 'panoramax';
  let sent: Awaited<ReturnType<typeof sendToGallery>>;
  try {
    sent = await sendToGallery(env, fetcher, photo, now);
  } catch (err) {
    if (err instanceof PanoramaxError && err.status === 409) return 'duplicate';
    return 'panoramax';
  }
  // The same file was already in the gallery: this photo's own picture from
  // an approval that failed halfway, or (the same file sent twice before
  // uploads checked it) another photo's, which stays as it is.
  if (sent.existing) {
    const other = await db(env).prepare('SELECT 1 AS x FROM photos WHERE panoramax_id = ? AND panoramax_id IS NOT NULL AND id <> ?')
      .bind(sent.picture_id, id).first();
    if (other) return 'duplicate';
  }
  // A rejection may have finished while the picture was being sent: it could
  // not see it, so taking it out is the last chance. One retry, and the id in
  // the logs if Panoramax keeps refusing (nothing else records it).
  const takeOut = async () => {
    if (await deletePicture(env, fetcher, sent.picture_id)) return true;
    if (await deletePicture(env, fetcher, sent.picture_id)) return true;
    console.warn(`approvePhoto ${id}: picture ${sent.picture_id} may still be in its gallery`);
    return false;
  };
  // A failed re-read counts as pending: D1 is then down, and nobody else
  // could decide.
  const status = () => db(env).prepare('SELECT status FROM photos WHERE id = ?').bind(id)
    .first<{ status: string }>().then((r) => r?.status ?? null, () => 'pending');

  let res: { meta: { changes: number } };
  try {
    // Only where the picture was sent for: a photo moved meanwhile belongs
    // to another gallery now, and the approval there clears this one. And not
    // on a station rejected meanwhile (no public page): the picture goes out
    // again below, like a stale one.
    res = await db(env).prepare(
      `UPDATE photos SET status = 'published', approved_by = ?, approved_at = ?, panoramax_set = ?, panoramax_id = ?
        WHERE id = ? AND status = 'pending' AND station_id = ? AND location_id IS ?
          AND NOT EXISTS (SELECT 1 FROM stations s WHERE s.id = photos.station_id AND s.status = 'rejected')`,
    ).bind(moderatorId, now.toISOString(), sent.upload_set, sent.picture_id, id, photo.station_id, photo.location_id ?? null).run();
  } catch (err) {
    // D1 refused the write (its daily limit lets reads through): the picture
    // comes out of the gallery again, so the photo is not public while the
    // row still says pending. Not when another approval won meanwhile: it
    // found this same picture in the gallery and published it.
    const st = await status();
    if (st === 'published') return 'stale';
    const gone = await takeOut();
    // Another approval may have published this same picture between the
    // read and the delete: then its row points at a picture that is gone,
    // and the photo goes into the gallery again under that row.
    if (gone && (await status()) === 'published') {
      await putBack(env, fetcher, photo, sent.picture_id, now);
      return 'stale';
    }
    if (st !== 'pending') return 'stale';
    throw new ApprovalError(!gone, err);
  }
  // Someone else decided meanwhile, or the photo moved: the picture leaves
  // the gallery, unless the row now names it (another approval found this
  // same picture and published it).
  // `changes` on D1 counts the rows its triggers wrote too: this UPDATE also
  // bumps the published-photo counter (photos_pub_count_update, migration
  // 0039), so a successful approval reports 2. One photo by id: > 0 is "it
  // changed".
  if (!(res.meta.changes > 0)) {
    const row = await db(env).prepare('SELECT panoramax_id FROM photos WHERE id = ?').bind(id)
      .first<{ panoramax_id: string | null }>().catch(() => null);
    if (row?.panoramax_id !== sent.picture_id) {
      const gone = await takeOut();
      // Another approval may have published this same picture between the
      // read and the delete: restore it under that row, as in the catch path.
      if (gone && (await status()) === 'published') {
        await putBack(env, fetcher, photo, sent.picture_id, now);
      }
    }
    return 'stale';
  }
  // A picture found in the gallery may be one a failed approval of this same
  // photo was taking out meanwhile: if it went before this write, it goes in
  // again. (If it goes after, that approval sees this row published and puts
  // it back itself.)
  if (sent.existing && await pictureGone(env, fetcher, sent.picture_id)) {
    await putBack(env, fetcher, photo, sent.picture_id, now);
  }
  // A photo sent before the galleries: its own hidden set is now empty.
  if (photo.panoramax_set && photo.panoramax_set !== sent.upload_set) await deleteSet(env, fetcher, photo.panoramax_set);
  // Points go to the author, not to the moderator (src/points.ts).
  await awardApproval(env.DB as unknown as PointsDb, id, now).catch(() => []);
  // Main photo of its socket and station when they have none (src/publish.ts).
  // The approval stands either way; a failed publish only loses the link.
  try {
    return (await publishMain(env, id, moderatorId, fetcher, now)).length ? 'main' : 'approve';
  } catch {
    return 'publish';
  }
}

// A published row whose picture an approval that failed took out of the
// gallery (approvePhoto): the photo goes in again, and the row gets the new
// picture only if it still names the old one. Anyone else who changed it
// meanwhile (a move, a removal) owns it, and the new picture goes. Best effort:
// a failure leaves the row as it was, for the moderators to see.
export async function putBack(env: PhotoEnv, fetcher: Fetch, photo: Parameters<typeof sendToGallery>[2], oldId: string, now: Date): Promise<void> {
  try {
    const sent = await sendToGallery(env, fetcher, photo, now);
    const [res] = await db(env).batch([
      db(env).prepare(
        `UPDATE photos SET panoramax_set = ?, panoramax_id = ? WHERE id = ? AND status = 'published' AND panoramax_id = ?`,
      ).bind(sent.upload_set, sent.picture_id, photo.id, oldId),
      db(env).prepare(
        `INSERT INTO import_state (key, value)
          SELECT 'relocate_pending', '1' WHERE changes() = 1
              ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
      ),
      db(env).prepare(EXPORT_GEN_IF_CHANGED_SQL),
    ]);
    // Nothing changed: another putBack may have written this very picture on
    // the row (one gallery holds a file once, so two putBacks of the same
    // photo get the same picture). It goes only when the row is now in
    // another gallery, where this picture can never be its.
    if ((res?.meta?.changes ?? 0) !== 1) {
      const row = await db(env).prepare('SELECT panoramax_set FROM photos WHERE id = ?').bind(photo.id)
        .first<{ panoramax_set: string | null }>();
      if (row && row.panoramax_set !== sent.upload_set) await deletePicture(env, fetcher, sent.picture_id);
    }
  } catch {
    // The row names a picture that is gone: the cron sends the photo again,
    // and keeps our copy of its file until then (src/relocate.ts).
    await markRelocating(env, photo.id).catch(warn(`putBack ${photo.id}`));
  }
}

// Reject one pending photo: the staging copies deleted, the row `removed`
// (and, for a photo sent before the galleries, its own hidden upload set
// deleted on Panoramax). true, or the error code for the page.
// Also used when a manual station is rejected (src/manualqueue.ts): its
// pending photos go with it, by the same path as a refusal in the queue.
export async function rejectPhoto(
  env: PhotoEnv, fetcher: Fetch, id: string, moderatorId: string, now: Date, reason: Reason, note: string | null,
): Promise<true | 'stale' | 'panoramax'> {
  const photo = await db(env).prepare(
    `SELECT id, station_id, evse_compact, kind, location_id, part, credit, taken_at, created_at, status, panoramax_set, panoramax_id, large_sha256
       FROM photos WHERE id = ? AND status = 'pending'`,
  ).bind(id).first<GalleryPhoto & { status: string; panoramax_set: string | null; panoramax_id: string | null }>();
  if (!photo) return 'stale';
  const gone: string[] = [];
  // An approval in flight may publish the photo with a picture this
  // rejection took for a leftover and deleted: it goes back in, under that
  // row. Checked whether the rejection then goes on or stops.
  const restore = async () => {
    if (!gone.length) return;
    const row = await db(env).prepare('SELECT status, panoramax_id FROM photos WHERE id = ?').bind(id)
      .first<{ status: string; panoramax_id: string | null }>();
    if (row?.status === 'published' && row.panoramax_id && gone.includes(row.panoramax_id)) {
      await putBack(env, fetcher, { ...photo, panoramax_id: null }, row.panoramax_id, now);
    }
  };
  if (!(await removeFromPanoramax(env, fetcher, photo, gone))) {
    await restore();
    return 'panoramax';
  }
  const removeStmt = db(env).prepare(
    `UPDATE photos SET status = 'removed', approved_by = ?, approved_at = ?, refused_by = ?, refusal_reason = ?, refusal_note = ?
      WHERE id = ? AND status = 'pending'`,
  ).bind(moderatorId, now.toISOString(), moderatorId, reason, note, id);
  // Record the staging cleanup obligation in the same D1 transaction as the
  // removal, so an interrupted request or R2 outage still leaves a marker for
  // the 6-hour sweepStaging cron to pick up.
  const [res] = await db(env).batch(env.STAGING ? [
    removeStmt,
    db(env).prepare(
      `INSERT OR IGNORE INTO import_state (key, value) SELECT ?, ? WHERE changes() = 1`,
    ).bind(STAGING_STALE_PREFIX + id, now.toISOString()),
  ] : [removeStmt]);
  if ((res?.meta?.changes ?? 0) !== 1) {
    await restore();
    return 'stale';
  }
  if (env.STAGING) {
    const keys = stagedKeys(id);
    const deleted = await staging(env).delete(keys).then(() => true, () =>
      staging(env).delete(keys).then(() => true, (err) => {
        warn(`moderation: delete staged ${id}`)(err);
        return false;
      }));
    if (deleted) {
      await db(env).prepare(`DELETE FROM import_state WHERE key = ?`)
        .bind(STAGING_STALE_PREFIX + id).run().catch(warn(`moderation: clear staged cleanup ${id}`));
    }
  }
  return true;
}
