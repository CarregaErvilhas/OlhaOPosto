// Stations without a photo: a page to pick one to photograph, searched by text
// and filtered by town or operator. The same list is GET /api/v1/stations?has_photo=false. A
// station counts as without a photo while its static link answers 404.
import { filterStations, noCase, searchStations, withoutPhotoFacets, type Env, type Facet, type NoPhotoFacets } from './data.ts';
import { BRAND, esc, layout, nap, stateLabel, stationPath, tripPath, uploadPath, withoutPhotoPath, type Lang } from './pages.ts';
import { ftsQuery, MAX_MUNICIPALITY, MAX_OPERATOR, MAX_QUERY, type SearchRow, type StationFilters } from './types.ts';
import { memo } from './memo.ts';
import { FACETS_KEY, type SitesEnv } from './sites.ts';

const FACETS_TTL = 600;

export const NOPHOTO_PAGE = 50;

// The query names follow the language of the page.
const PARAM = {
  pt: { q: 'q', town: 'concelho', operator: 'operador', after: 'depois' },
  en: { q: 'q', town: 'municipality', operator: 'operator', after: 'after' },
} as const;

const T = {
  pt: {
    title: 'Postos sem foto',
    desc: `Postos de carregamento em Portugal que ainda não têm foto no ${BRAND}.`,
    intro: (n: number) => `${n === 1 ? 'Há 1 posto' : `Há ${n} postos`} sem foto. Procura os da tua zona por localidade ou concelho, fotografa um e envia a foto: se for aprovada, passa a ser a foto principal do posto.`,
    trip: 'Jogar: uma volta por postos perto de ti',
    introAll: 'Todos os postos têm foto. Obrigado!',
    search: 'Pesquisar',
    searchHint: 'Código, nome, morada ou localidade.',
    town: 'Concelho',
    operator: 'Operador',
    any: 'Escreve para procurar',
    count: (n: number) => (n === 1 ? '1 sem foto' : `${n} sem foto`),
    filter: 'Filtrar',
    clear: 'Limpar filtros',
    send: 'Enviar foto',
    empty: 'Nenhum posto sem foto com estes filtros.',
    next: 'Mais postos',
    api: 'Em JSON, pela API:',
    unknownOperator: 'Operador desconhecido',
    noCode: 'sem código',
  },
  en: {
    title: 'Stations without a photo',
    desc: `Charging stations in Portugal that have no photo on ${BRAND} yet.`,
    intro: (n: number) => `${n === 1 ? '1 station has' : `${n} stations have`} no photo. Look for the ones in your area by town or municipality, photograph one and send the photo: once approved, it becomes the station's main photo.`,
    trip: 'Play: a round trip past stations near you',
    introAll: 'Every station has a photo. Thank you!',
    search: 'Search',
    searchHint: 'Code, name, address or place.',
    town: 'Municipality',
    operator: 'Operator',
    any: 'Type to look one up',
    count: (n: number) => `${n} without a photo`,
    filter: 'Filter',
    clear: 'Clear filters',
    send: 'Send a photo',
    empty: 'No station without a photo matches these filters.',
    next: 'More stations',
    api: 'As JSON, through the API:',
    unknownOperator: 'Unknown operator',
    noCode: 'no code',
  },
} as const;

export interface NoPhotoView {
  rows: SearchRow[];
  next: string | null;
  total: number;
  municipalities: Facet[];
  operators: Facet[];
  filters: StationFilters;
  // What the reader typed, shown back in the form.
  q: string;
  operatorText: string;
}

// In a link, an operator goes as `codigo:<id>`, or `nome:<name>` with no id: one
// operator's name may be another one's id. Older links have the id plain.
const BY_NAME = 'nome:';
const BY_CODE = 'codigo:';
// Room for the marks around a name («nome:…», «… (sem código)»).
const MAX_OPERATOR_TEXT = MAX_OPERATOR + 20;

const query = (lang: Lang, f: StationFilters, after?: string, text = '') => {
  const q = new URLSearchParams();
  if (text) q.set(PARAM[lang].q, text);
  if (f.municipality) q.set(PARAM[lang].town, f.municipality);
  const operator = f.opc ? BY_CODE + f.opc : f.operator && BY_NAME + f.operator;
  if (operator) q.set(PARAM[lang].operator, operator);
  if (after) q.set(PARAM[lang].after, after);
  const s = q.toString();
  return withoutPhotoPath(lang) + (s ? `?${s}` : '');
};

// A text box with the facets as suggestions (a datalist), so the reader types
// a few letters instead of scrolling hundreds of options. The box sends the
// label (the operator's name); noPhotoData turns it back into a filter.
const options = (lang: Lang, facets: Facet[]) =>
  facets.map((f) => `<option value="${esc(f.label)}">${esc(T[lang].count(f.n))}</option>`).join('');

function item(lang: Lang, r: SearchRow): string {
  const t = T[lang];
  const place = [r.address, r.municipality].filter(Boolean).join(', ');
  const line = [r.name, place].filter(Boolean).join(' · ');
  return `<li class="result">
    <a class="result-link" href="${stationPath(lang, r.id)}"><span class="mono">${esc(r.id)}</span>${line ? `<span class="result-name">${nap(lang, line)}</span>` : ''}</a>
    <div class="meta">${r.operator ? nap(lang, r.operator) : t.unknownOperator}${stateLabel(lang, r) ? ` · ${stateLabel(lang, r)}` : ''} · <a class="result-send" href="${uploadPath(lang)}?posto=${encodeURIComponent(r.id)}">${t.send}</a></div>
  </li>`;
}

export function noPhotoPage(lang: Lang, v: NoPhotoView): string {
  const t = T[lang];
  const p = PARAM[lang];
  const filtered = v.filters.opc !== undefined || v.filters.operator !== undefined || v.filters.municipality !== undefined || v.q !== '' || v.operatorText !== '';
  const box = (id: string, name: string, value: string, list: string, extra = '') =>
    `<input id="${id}" name="${name}" type="search" value="${esc(value)}" autocomplete="off" spellcheck="false"${list ? ` list="${id}-list" placeholder="${t.any}"` : ''}${extra}>`;
  const form = `<form class="search filters" action="${withoutPhotoPath(lang)}" method="get">
  <p><label for="f-q">${t.search}</label>
  ${box('f-q', p.q, v.q, '', ` maxlength="${MAX_QUERY}" aria-describedby="f-q-hint"`)}
  <span id="f-q-hint" class="hint">${t.searchHint}</span></p>
  <p><label for="f-town">${t.town}</label>
  ${box('f-town', p.town, v.filters.municipality ?? '', 'list', ` maxlength="${MAX_MUNICIPALITY}"`)}
  <datalist id="f-town-list">${options(lang, v.municipalities)}</datalist></p>
  <p><label for="f-op">${t.operator}</label>
  ${box('f-op', p.operator, v.operatorText, 'list', ` maxlength="${MAX_OPERATOR_TEXT}"`)}
  <datalist id="f-op-list">${options(lang, v.operators)}</datalist></p>
  <p><button type="submit" class="button">${t.filter}</button>${filtered ? ` <a href="${withoutPhotoPath(lang)}">${t.clear}</a>` : ''}</p>
</form>`;
  const list = v.rows.length
    ? `<ul class="results" role="list">\n  ${v.rows.map((r) => item(lang, r)).join('\n  ')}\n</ul>`
    : `<p>${t.empty}</p>`;
  const more = v.next ? `<p><a class="button secondary" href="${esc(query(lang, v.filters, v.next, v.q))}">${t.next}</a></p>` : '';
  const api = `/api/v1/stations?has_photo=false${v.q ? `&amp;q=${encodeURIComponent(v.q)}` : ''}${v.filters.opc ? `&amp;opc=${encodeURIComponent(v.filters.opc)}` : ''}${v.filters.operator ? `&amp;operator=${encodeURIComponent(v.filters.operator)}` : ''}${v.filters.municipality ? `&amp;municipality=${encodeURIComponent(v.filters.municipality)}` : ''}`;
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.desc,
    // A filtered or later page is a view of the same list.
    path: withoutPhotoPath(lang),
    alternates: { pt: withoutPhotoPath('pt'), en: withoutPhotoPath('en') },
    switchTo: { pt: query('pt', v.filters, undefined, v.q), en: query('en', v.filters, undefined, v.q) },
    body: `<div class="page-msg">
<h1>${t.title}</h1>
<p>${v.total ? t.intro(v.total) : t.introAll}</p>
<p><a href="${tripPath(lang)}" target="_blank" rel="noopener">${t.trip}</a></p>
${form}
${list}
${more}
<p class="hint">${t.api} <code>${api}</code></p>
</div>`,
  });
}

// The boxes send what was typed: a picked suggestion, a few letters, or an
// operator code (older links, the API's opc). Matched against the facets
// ignoring case and accents: the same value or label first, then the only one
// that contains it. Nothing found: undefined.
const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export function facetOf(facets: Facet[], typed: string): Facet | undefined {
  const t = fold(typed);
  const exact = facets.find((f) => f.label === typed)
    ?? facets.find((f) => !f.name && fold(f.value) === t)
    ?? facets.find((f) => noCase(f.label) === noCase(typed))
    ?? facets.find((f) => fold(f.label) === t);
  if (exact) return exact;
  const some = facets.filter((f) => fold(f.label).includes(t) || fold(f.value).includes(t));
  return some.length === 1 ? some[0] : undefined;
}

// Reads the precomputed facets from R2 (built alongside sites.json by the
// hourly cron, zero D1 reads), falling back to D1 only when R2 is absent
// (tests) or before the first cron run after deploy.
async function loadFacets(env: SitesEnv): Promise<NoPhotoFacets> {
  const r2 = env.PICTURES as { get(key: string): Promise<{ text(): Promise<string> } | null> } | undefined;
  if (r2) {
    const obj = await r2.get(FACETS_KEY).catch(() => null);
    if (obj) {
      try {
        return JSON.parse(await obj.text()) as NoPhotoFacets;
      } catch {
        // Corrupt/unexpected payload: fall through to D1.
      }
    }
  }
  return withoutPhotoFacets(env);
}

// Reads the search and the filters in the page's own language, then the list
// and the facets. With text typed, the list is the best matches (no paging).
export async function noPhotoData(env: SitesEnv, lang: Lang, url: URL): Promise<NoPhotoView> {
  const p = PARAM[lang];
  const q = (url.searchParams.get(p.q) ?? '').trim().slice(0, MAX_QUERY);
  const town = (url.searchParams.get(p.town) ?? '').trim().slice(0, MAX_MUNICIPALITY);
  const typedOp = (url.searchParams.get(p.operator) ?? '').trim().slice(0, MAX_OPERATOR_TEXT);
  const after = (url.searchParams.get(p.after) ?? '').slice(0, 64);
  // Shared across every URL of the page in this data centre (src/memo.ts);
  // in production the value comes from R2 without reading D1 at all.
  const facets = await memo(url.origin, 'nophoto-facets', FACETS_TTL, () => loadFacets(env));
  // Two codes under one name, or a name that is another one's code (it
  // happens): the code, or having none, tells them apart.
  const seen = new Map<string, number>();
  for (const f of facets.operators) seen.set(f.label, (seen.get(f.label) ?? 0) + 1);
  const codes = new Set(facets.operators.filter((f) => !f.name).map((f) => fold(f.value)));
  // A name that starts like a link's mark (`codigo:…`) is offered as the link
  // writes it, or picking it would be read as that code.
  const marked = (f: Facet) => f.label.startsWith(BY_NAME) || f.label.startsWith(BY_CODE);
  facets.operators = facets.operators.map((f) => (marked(f) ? { ...f, label: (f.name ? BY_NAME : BY_CODE) + f.value }
    : seen.get(f.label)! > 1 || (f.name && codes.has(fold(f.label))) ? { ...f, label: `${f.label} (${f.name ? T[lang].noCode : f.value})` } : f));
  const filters: StationFilters = { hasPhoto: false };
  if (town) filters.municipality = facetOf(facets.municipalities, town)?.value ?? town;
  const named = typedOp.startsWith(BY_NAME) ? typedOp.slice(BY_NAME.length) : null;
  const code = typedOp.startsWith(BY_CODE) ? typedOp.slice(BY_CODE.length) : null;
  const op = named !== null ? facets.operators.find((f) => f.name && noCase(f.value) === noCase(named))
    : code !== null ? facets.operators.find((f) => !f.name && noCase(f.value) === noCase(code))
    : typedOp ? facetOf(facets.operators, typedOp) : undefined;
  if (op?.name) { filters.operator = op.value; filters.noOpc = true; }
  else if (op) filters.opc = op.value;
  else if (/^[A-Za-z0-9_-]{1,40}$/.test(code ?? typedOp)) filters.opc = code ?? typedOp;
  // A name that is no operator with stations left to photograph: nothing matches.
  const nothing = typedOp !== '' && filters.opc === undefined && filters.operator === undefined;
  const page = nothing
    ? { rows: [], next: null }
    : ftsQuery(q)
      ? { rows: await searchStations(env, q, NOPHOTO_PAGE, filters), next: null }
      : await filterStations(env, filters, NOPHOTO_PAGE, after);
  // The filters shown on the page do not carry hasPhoto: it is always false.
  const { hasPhoto: _, ...shown } = filters;
  return { ...page, ...facets, filters: shown, q, operatorText: op?.label ?? typedOp };
}
