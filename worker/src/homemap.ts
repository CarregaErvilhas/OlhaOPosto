// The map of the home page (Docs/arquitetura.md, *API e site*): the markup and
// the strings public/homemap.js reads from the page, so the script holds no
// translations and the page works without it (search and recent photos).
import { LEADS } from './types.ts';
import { locationPath } from './locations.ts';
import { NUMBER_LOCALE, PICTURES, androidAppPath, esc, photoPath, searchPath, stationPath, tripPath, uploadPath, withoutPhotoPath, type Lang } from './pages.ts';
import type { HomeStats } from './sites.ts';

// Our own basemap on R2, the one the postos site uses: current.json names the
// dated .pmtiles file; the glyphs and sprites live next to it.
export const MAPTILES = 'https://maptiles.ocarroeletrico.com';
// The search, when no station matches (public/nominatim.js).
export const NOMINATIM = 'https://nominatim.openstreetmap.org';

// The home page's CSP, from the page's usual one: the basemap is fetched and
// Nominatim asked (connect-src), MapLibre's worker is a file of ours (worker-src) and its
// stylesheet draws the control icons as data: images (img-src).
export const homeCsp = (base: string) => base
  .replace("connect-src 'self'", `connect-src 'self' ${MAPTILES} ${NOMINATIM}`)
  .replace('https://pictures.ocarroeletrico.com;', 'https://pictures.ocarroeletrico.com data:;')
  .replace("manifest-src 'self';", "manifest-src 'self'; worker-src 'self';");

// Pairs are [one, many]; {n}, {k}, {name} and {f} are filled by the script.
const S = {
  pt: {
    title: 'Mapa das fotos',
    intro: 'Cada ponto é um sítio: um posto, ou um local com vários postos. Toca num para ver as fotos, enviar a que falta ou responder a uma pergunta.',
    filterLabel: 'Mostrar no mapa', all: 'Tudo', photo: 'Com fotos', missing: 'Faltam fotos', asks: 'Com perguntas', contrast: 'Alto contraste',
    nearMe: 'Perto de mim', locating: 'A procurar a tua localização…', locateFailed: 'Não foi possível saber a tua localização.', seePanel: 'Ver ficha',
    legend: 'Legenda',
    legendItems: ['Posto com fotos', 'Posto sem fotos', 'Local com fotos', 'Local sem fotos (o número são os postos lá dentro)', 'Com perguntas por responder'],
    note: 'Os pontos do mapa escolhem-se com o rato ou o dedo. Os mesmos sítios estão na pesquisa e em', noteLink: 'Postos que ainda não têm foto',
    side: 'Fotos recentes e sítio escolhido', hint: 'Toca num ponto do mapa para ver esse sítio aqui.',
    mapName: 'Mapa dos postos e locais, com e sem fotos',
    loading: 'A carregar o mapa…', saveData: 'Poupança de dados ligada: o mapa só carrega se pedires.', show: 'Mostrar mapa',
    failed: 'Não foi possível carregar o mapa.', retry: 'Tentar de novo', preparing: 'O mapa está a ser preparado. Tenta daqui a um minuto.',
    zoomIn: 'Aproximar', zoomOut: 'Afastar', attribution: 'Atribuição',
    gestureCtrl: 'Ctrl + roda para aproximar o mapa', gestureCmd: '⌘ + roda para aproximar o mapa', gestureTouch: 'Usa dois dedos para mover o mapa',
    back: '← Recentes', panelLoading: 'A carregar…', panelFailed: 'Não foi possível ler este sítio.',
    panelLight: 'Modo leve: a base de dados volta às 00:00 UTC. Os detalhes completos e o envio de fotos estão pausados até lá.',
    panelDown: 'Modo leve: a base de dados está temporariamente indisponível. Os detalhes completos e o envio de fotos voltam logo que ela responder.',
    staticPhoto: 'Abrir foto principal',
    station: 'Posto', underConstruction: 'Em construção', removed: 'Removido', gone: 'Pode já não existir', goneNotice: 'Este posto já não aparece na fonte dos dados e pode já não existir. Não contes com ele para carregar.', unconfirmed: 'Por confirmar', unconfirmedNotice: 'Pode não haver aqui nenhum posto. Não contes com ele para carregar.', notesFrom: 'Fonte: {name}, de {author}', hub: 'Hub', area: 'Estação de carregamento', unnamedStation: 'Posto sem nome', unnamedLocation: 'Local sem nome',
    noPhotos: 'Ainda sem fotos', noMain: 'Ainda sem foto principal', firstMain: 'A primeira passa a foto principal do posto',
    missingParts: 'Faltam:', parts: { overview: 'vista geral', entrance: 'entrada', signs: 'sinalética' },
    mainAlt: 'Foto principal de {name}', creditPage: 'Foto e crédito',
    photos: ['1 foto', '{n} fotos'], sockets: ['1 tomada', '{n} tomadas'],
    socketsMissing: ['1 sem foto', '{n} sem foto'], allSockets: 'todas com foto',
    locationPhotos: ['1 foto do local', '{n} fotos do local'],
    withPhoto: '{k} de {n} postos com foto', inAreas: ['numa estação', 'em {n} estações'],
    stations: ['1 posto', '{n} postos'], level: 'Piso {f}', outside: 'Fora das estações',
    send: 'Enviar', sendTo: 'Enviar foto: {name}', seeStations: 'Ver postos',
    sendFirst: 'Enviar a primeira foto', sendMore: 'Enviar mais fotos', sendLocation: 'Enviar foto do local', answer: 'Responder',
    viewStation: 'Ver o posto', viewLocation: 'Ver a página do local', viewPano: 'Ver no Panoramax',
    onMap: 'No mapa', backResults: '← Resultados', searching: 'A procurar…', found: ['1 posto encontrado', '{n} postos encontrados'], foundTop: 'Primeiros {n} postos encontrados',
    foundLocations: ['1 local encontrado', '{n} locais encontrados'], locationsN: ['1 local', '{n} locais'], foundBoth: '{k}; {s}', locationResult: 'Local',
    searchNotice: 'Com o mapa, se nenhum posto nem local corresponder, o texto é enviado ao Nominatim (OpenStreetMap) para procurar o sítio.',
    allResults: 'Ver todos na pesquisa', openSearch: 'Abrir a pesquisa', outsideMap: 'Essas coordenadas ficam fora do mapa, que só mostra Portugal.',
    placeShown: 'Nenhum posto nem local encontrado; mostramos o sítio: {name}', nothing: 'Nenhum posto, local nem sítio encontrado.',
    noStationFound: 'Nenhum posto ou local encontrado. Submete a pesquisa para procurar também o sítio no OpenStreetMap.',
    waitingMap: 'A pesquisa espera que carregues o mapa.',
    placeFailed: 'Nenhum posto nem local encontrado, e não foi possível procurar o sítio.',
    statsPhotos: ['{n} foto publicada', '{n} fotos publicadas'],
    statsSites: '{k} de {n} pontos no mapa com foto ({p}%)',
    game: 'Caça aos Postos', gameLead: 'Escolhe o tempo e vai ver os postos sem foto. A pé, de bicicleta ou motorizado, grátis.', play: 'Jogar', app: 'Instalar a app',
  },
  en: {
    title: 'Photo map',
    intro: 'Each point is a site: a station, or a location with several stations. Tap one to see its photos, send the missing one or answer a question.',
    filterLabel: 'Show on the map', all: 'All', photo: 'With photos', missing: 'Missing photos', asks: 'With questions', contrast: 'High contrast',
    nearMe: 'Near me', locating: 'Finding your location…', locateFailed: 'Could not get your location.', seePanel: 'See details',
    legend: 'Legend',
    legendItems: ['Station with photos', 'Station without photos', 'Location with photos', 'Location without photos (the number is the stations inside)', 'With questions to answer'],
    note: 'Points on the map are picked by mouse or touch. The same sites are in the search and in', noteLink: 'Stations that still have no photo',
    side: 'Recent photos and chosen site', hint: 'Tap a point on the map to see that site here.',
    mapName: 'Map of stations and locations, with and without photos',
    loading: 'Loading the map…', saveData: 'Data saver is on: the map only loads if you ask.', show: 'Show map',
    failed: 'The map could not be loaded.', retry: 'Try again', preparing: 'The map is being prepared. Try again in a minute.',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', attribution: 'Attribution',
    gestureCtrl: 'Ctrl + scroll to zoom the map', gestureCmd: '⌘ + scroll to zoom the map', gestureTouch: 'Use two fingers to move the map',
    back: '← Recent', panelLoading: 'Loading…', panelFailed: 'This site could not be read.',
    panelLight: 'Light mode: the database returns at 00:00 UTC. Full details and photo uploads are paused until then.',
    panelDown: 'Light mode: the database is temporarily unavailable. Full details and photo uploads return as soon as it responds.',
    staticPhoto: 'Open main photo',
    station: 'Station', underConstruction: 'Under construction', removed: 'Removed', gone: 'May no longer exist', goneNotice: 'This station is no longer in the source of its data and may no longer exist. Do not count on it to charge.', unconfirmed: 'To confirm', unconfirmedNotice: 'There may be no charger here. Do not count on it to charge.', notesFrom: 'Source: {name}, by {author}', hub: 'Hub', area: 'Charging area', unnamedStation: 'Unnamed station', unnamedLocation: 'Unnamed location',
    noPhotos: 'No photos yet', noMain: 'No main photo yet', firstMain: 'The first one becomes the station’s main photo',
    missingParts: 'Missing:', parts: { overview: 'overview', entrance: 'entrance', signs: 'signs' },
    mainAlt: 'Main photo of {name}', creditPage: 'Photo and credit',
    photos: ['1 photo', '{n} photos'], sockets: ['1 socket', '{n} sockets'],
    socketsMissing: ['1 without a photo', '{n} without a photo'], allSockets: 'all with a photo',
    locationPhotos: ['1 photo of the location', '{n} photos of the location'],
    withPhoto: '{k} of {n} stations with a photo', inAreas: ['in 1 charging area', 'in {n} charging areas'],
    stations: ['1 station', '{n} stations'], level: 'Level {f}', outside: 'Outside the charging areas',
    send: 'Send', sendTo: 'Send a photo: {name}', seeStations: 'See stations',
    sendFirst: 'Send the first photo', sendMore: 'Send more photos', sendLocation: 'Send a photo of the location', answer: 'Answer',
    viewStation: 'See the station', viewLocation: 'See the location page', viewPano: 'See on Panoramax',
    onMap: 'On the map', backResults: '← Results', searching: 'Searching…', found: ['1 station found', '{n} stations found'], foundTop: 'First {n} stations found',
    foundLocations: ['1 location found', '{n} locations found'], locationsN: ['1 location', '{n} locations'], foundBoth: '{k}; {s}', locationResult: 'Location',
    searchNotice: 'With the map, if no station or location matches, the text is sent to Nominatim (OpenStreetMap) to find the place.',
    allResults: 'See all in the search', openSearch: 'Open the search', outsideMap: 'Those coordinates are outside the map, which only shows Portugal.',
    placeShown: 'No station or location found; showing the place: {name}', nothing: 'No station, location or place found.',
    noStationFound: 'No station or location found. Submit the search to also look up the place on OpenStreetMap.',
    waitingMap: 'The search is waiting for you to load the map.',
    placeFailed: 'No station or location found, and the place could not be looked up.',
    statsPhotos: ['{n} published photo', '{n} published photos'],
    statsSites: '{k} of {n} map sites with a photo ({p}%)',
    game: 'Caça aos Postos', gameLead: 'Pick a time and go see the stations without a photo. On foot, by bike or motorised, free.', play: 'Play', app: 'Get the app',
  },
} as const;

// Said in the hint of the home page's search, only where its script runs.
export const searchNotice = (lang: Lang) => ` <span class="map-hint">${esc(S[lang].searchNotice)}</span>`;

export const mapConfig = (lang: Lang) => ({
  lang,
  tiles: MAPTILES,
  pictures: PICTURES,
  paths: { station: stationPath(lang, ''), location: locationPath(lang, ''), photo: photoPath(lang, ''), upload: uploadPath(lang), search: searchPath(lang) },
  // Credited beside a lead's data wherever the map shows it (Docs/licenca.md).
  leads: LEADS,
  t: S[lang],
});

const CONTRAST_ICON = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>';
const NEAR_ICON = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="7"/></svg>';

function formatStats(lang: Lang, stats: HomeStats | null | undefined): string {
  if (!stats || stats.totalSites <= 0) return '';
  const t = S[lang];
  const locale = NUMBER_LOCALE[lang];
  const coveredCount = Math.min(Math.max(0, stats.sitesWithPhoto), stats.totalSites);
  const pct = Math.round((coveredCount / stats.totalSites) * 100).toLocaleString(locale);
  const covered = coveredCount.toLocaleString(locale);
  const total = stats.totalSites.toLocaleString(locale);
  const sitesPart = t.statsSites.replace('{k}', covered).replace('{n}', total).replace('{p}', pct);
  if (stats.photos === null || stats.photos <= 0) {
    return `<p class="map-stats"><span>${sitesPart}</span></p>`;
  }
  const photos = stats.photos.toLocaleString(locale);
  const photosPart = (stats.photos === 1 ? t.statsPhotos[0] : t.statsPhotos[1]).replace('{n}', photos);
  return `<p class="map-stats"><span>${photosPart}</span><span class="map-stats-sep" aria-hidden="true"> · </span><span>${sitesPart}</span></p>`;
}

// `recent` is the list of the latest photos (recentList, src/pages.ts): it sits
// beside the map until a site is chosen, and is all there is without a script.
// A site with questions, in the legend and in its filter.
const ASKS_SWATCH = 'station photo asks';

export function homeMap(lang: Lang, recent: string, stats?: HomeStats | null): string {
  const t = S[lang];
  const filter = (id: 'all' | 'photo' | 'missing' | 'asks') =>
    `<button type="button" data-filter="${id}" aria-pressed="${id === 'all'}">${id === 'asks' ? `<span class="pin ${ASKS_SWATCH}" aria-hidden="true"></span>` : ''}${t[id]}</button>`;
  const swatch = ['station photo', 'station', 'location photo', 'location', ASKS_SWATCH];
  const statsHtml = formatStats(lang, stats);
  return `<section id="mapa" class="home-map" aria-labelledby="mapa-h">
<div class="map-head">
  <div>
    <h2 id="mapa-h">${t.title}</h2>
    <p class="hint">${t.intro}</p>
  </div>
  <div class="map-tools">
    <div class="map-filter" role="group" aria-label="${t.filterLabel}">${filter('all')}${filter('photo')}${filter('missing')}${filter('asks')}</div>
    <button type="button" class="map-near" hidden>${NEAR_ICON} ${t.nearMe}</button>
    <button type="button" class="map-contrast" aria-pressed="false">${CONTRAST_ICON} ${t.contrast}</button>
  </div>
</div>
<p class="map-near-status hint" role="status"></p>
<div class="map-cols">
  <div class="map-col">
    <div class="map-game">
      <span class="map-game-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg></span>
      <p><strong>${t.game}</strong><span class="hint">${t.gameLead}</span></p>
      <a class="button game-app" href="${androidAppPath(lang)}" target="_blank" rel="noopener">${t.app}</a>
      <a class="button game-play" href="${tripPath(lang)}" target="_blank" rel="noopener">${t.play}</a>
    </div>
    <div class="map-box">
      <div class="map-canvas"></div>
      <div class="map-state">
        <p class="map-msg" role="status">${t.loading}</p>
        <button type="button" class="button map-load" hidden>${t.show}</button>
      </div>
    </div>
    <div class="map-peek" hidden></div>
    <ul class="map-legend" role="list" aria-label="${t.legend}">
${t.legendItems.map((label, i) => `      <li><span class="pin ${swatch[i]}" aria-hidden="true">${swatch[i].startsWith('location') ? '5' : ''}</span>${label}</li>`).join('\n')}
    </ul>${statsHtml ? `\n    ${statsHtml}` : ''}
    <p class="hint" id="map-note">${t.note} <a href="${withoutPhotoPath(lang)}">${t.noteLink}</a>.</p>
  </div>
  <aside class="map-side" aria-label="${t.side}">
    <div class="map-panel" aria-live="polite"></div>
    <div class="map-default">${recent}
      <p class="hint map-hint">${esc(t.hint)}</p>
    </div>
  </aside>
</div>
<script type="application/json" id="map-config">${JSON.stringify(mapConfig(lang)).replace(/</g, '\\u003c')}</script>
</section>`;
}
