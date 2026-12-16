// Server-rendered HTML pages, in European Portuguese and in English. Pure
// functions of the rows (no Env), so they can be tested under Node. Every
// string from the database is third-party text (NAP names, addresses,
// operators): it only reaches the markup through esc(). That text is
// Portuguese whatever the page language, and English pages mark it as such
// (lang="pt-PT") so screen readers read it with the right voice.
import { homeMap, searchNotice } from './homemap.ts';
import type { HomeStats } from './sites.ts';
import { locationPath, type LocationHit } from './locations.ts';
import { LEADS, MAX_QUERY, fromLead, fromManual, goneButInService, manualPending, unconfirmed, underConstruction, type EvseMatch, type MainPhotos, type OwnPhoto, type PointRow, type RecentStation, type SearchRow, type StationRow } from './types.ts';
import type { AlertCounts, AlertKind } from './alerts.ts';
import { MEDALS, POINTS, SAME_TARGET_DAYS, type Medal, type RankingRow } from './points.ts';

// The brand as written. The apostrophes keep it out of every technical name
// (olhaoposto, or OlhaOPosto where case shows, so it is not read as Olhão),
// and screen readers get the spelled-out name.
export const BRAND = "olh'o'posto";
export const BRAND_SPOKEN = 'Olha o posto';
export const SITE = 'https://olhaoposto.ocarroeletrico.com';
export const PICTURES = 'https://pictures.ocarroeletrico.com';

// A static link as our own pages show it: with the main photo's id in the
// query. The link itself never changes, so a browser that saw the old photo
// would keep it for a day (max-age); a new query makes it fetch the new one.
// The Cache Rule leaves the query out of the edge's key, so this costs no R2
// read. Links meant to be copied stay without it.
export const shownPicture = (target: string, suffix: '' | '.thumb' | '.full', photoId?: string | null) =>
  `${PICTURES}/${encodeURIComponent(target)}${suffix}.jpg${photoId ? `?v=${encodeURIComponent(photoId.slice(0, 8))}` : ''}`;
export const PANORAMAX_URL = 'https://panoramax.ocarroeletrico.com';
// The lightbox names a photo (credit, page, removal request), so it shows that
// photo's own file at full size: the static link may by then be another one.
export const lightboxPicture = (target: string, photo: { photo_id?: string | null; panoramax_id?: string | null }) =>
  photo.panoramax_id
    ? `${PANORAMAX_URL}/api/pictures/${encodeURIComponent(photo.panoramax_id)}/hd.jpg`
    : shownPicture(target, '.full', photo.photo_id);
export const NAP_DASHBOARD = 'https://postos.ocarroeletrico.com';

export type Lang = 'pt' | 'en';
export const LANGS: readonly Lang[] = ['pt', 'en'];
const HTML_LANG: Record<Lang, string> = { pt: 'pt-PT', en: 'en' };
const OG_LOCALE: Record<Lang, string> = { pt: 'pt_PT', en: 'en_GB' };
export const NUMBER_LOCALE: Record<Lang, string> = { pt: 'pt-PT', en: 'en-GB' };

// The pt-PT URLs came first and never change; English lives under /en/.
export const homePath = (lang: Lang) => (lang === 'pt' ? '/' : '/en/');
export const stationPath = (lang: Lang, id: string) =>
  `${lang === 'pt' ? '/postos/' : '/en/stations/'}${encodeURIComponent(id)}`;
export const socketPath = (lang: Lang, evse: string) =>
  `${lang === 'pt' ? '/tomadas/' : '/en/sockets/'}${encodeURIComponent(evse)}`;
// The moderators' page with every photo of a station (src/stationadmin.ts).
export const stationAdminPath = (lang: Lang, id: string) =>
  `${lang === 'pt' ? '/admin/posto/' : '/en/admin/station/'}${encodeURIComponent(id)}`;
export const photoPath = (lang: Lang, id: string) => `${lang === 'pt' ? '/p/' : '/en/p/'}${encodeURIComponent(id)}`;
export const searchPath = (lang: Lang) => (lang === 'pt' ? '/pesquisa' : '/en/search');
export const privacyPath = (lang: Lang) => (lang === 'pt' ? '/privacidade' : '/en/privacy');
export const termsPath = (lang: Lang) => (lang === 'pt' ? '/condicoes' : '/en/terms');
export const licensingUrl = (lang: Lang) => (lang === 'pt' ? 'https://ocarroeletrico.com/licenciamento/' : 'https://ocarroeletrico.com/en/licensing/');
// The user guide (src/help.ts) and the moderators' manual (src/manual.ts).
export const helpPath = (lang: Lang) => (lang === 'pt' ? '/ajuda' : '/en/help');
export const manualPath = (lang: Lang) => (lang === 'pt' ? '/admin/manual' : '/en/admin/manual');
export const groupPath = (lang: Lang) => (lang === 'pt' ? '/grupo' : '/en/group');
export const accountPath = (lang: Lang) => (lang === 'pt' ? '/conta' : '/en/account');
export const uploadPath = (lang: Lang) => (lang === 'pt' ? '/enviar' : '/en/upload');
export const withoutPhotoPath = (lang: Lang) => (lang === 'pt' ? '/postos/sem-foto' : '/en/stations/without-photo');
export const rankingPath = (lang: Lang) => (lang === 'pt' ? '/ranking' : '/en/ranking');
export const socketAnchor =(compact: string) => `#t-${encodeURIComponent(compact)}`;

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// "Instalar app" (public/install.js): the steps for one kind of browser. `after`
// is a closing note; on the in-app block it introduces the link to copy.
interface InstallSteps { before: string[]; steps: string[]; after: string | null }

const T = {
  pt: {
    theme: 'Tema',
    themeAuto: 'Automático',
    themeLight: 'Claro',
    themeDark: 'Escuro',
    footerData: 'Fotos CC BY-SA 4.0 · Dados dos postos: NAP Portugal (MOBI.E) e © contribuidores do OpenStreetMap (ODbL)',
    footerCode: 'Código (MIT)',
    toTop: 'Voltar ao topo',
    footerPrivacy: 'Privacidade',
    footerTerms: 'Condições',
    footerLicensing: 'Licenciamento',
    footerLicenseLine: 'Gratuito para condutores e comunidade. Uso comercial requer licença.',
    footerGroup: 'O grupo',
    footerHelp: 'Ajuda',
    installOpen: 'Instalar app',
    installBarTitle: 'olh\'o\'posto como app',
    installBarText: 'No ecrã principal, sem lojas nem downloads.',
    installBarAdd: 'Instalar',
    installLater: 'Agora não',
    installTitle: 'Instalar o olh\'o\'posto',
    installLede: 'Não há nada para descarregar: fica um ícone no ecrã principal e o site abre em ecrã inteiro, como as outras apps. Dá jeito para fotografar um posto quando estás lá.',
    installCopy: 'Copiar link',
    installCopied: 'Copiado',
    installClose: 'Fechar',
    installSteps: {
      'ios-safari': { before: [], steps: ['Toca em Partilhar <svg class="install-glyph" aria-hidden="true"><use href="#i-share"/></svg> na barra do Safari. Se não o vires, toca primeiro em ⋯.', 'Escolhe «Adicionar ao ecrã principal» (se não aparecer, desliza a lista para cima).', 'Toca em «Adicionar».'], after: 'Abriste o link dentro de outra app (WhatsApp, Gmail…)? Toca no ícone do Safari, em baixo, para abrir lá, e repete.' },
      'ios-other': { before: [], steps: ['Toca em Partilhar <svg class="install-glyph" aria-hidden="true"><use href="#i-share"/></svg>: está na barra de endereço ou no menu do browser (⋯ ou ☰).', 'Escolhe «Adicionar ao ecrã principal» e depois «Adicionar».'], after: 'Não encontras a opção? Abre esta página no Safari e repete.' },
      'in-app': { before: ['Estás no browser de outra app (Facebook, Instagram, Messenger…), que não instala sites.'], steps: ['Toca em ⋯ ou ⋮, em cima, e escolhe abrir no browser (Safari ou Chrome).', 'Lá, toca outra vez em «Instalar app», no fim da página.'], after: 'Ou copia o link e cola-o no browser:' },
      'android-firefox': { before: [], steps: ['Toca no menu ⋮ do Firefox.', 'Escolhe «Instalar» ou «Adicionar ao ecrã principal».', 'Confirma.'], after: null },
      'samsung': { before: [], steps: ['Se a barra de endereço mostrar o ícone de instalar, toca nele.', 'Senão, abre o menu ≡ (em baixo) e adiciona a página ao ecrã principal.'], after: null },
      'android': { before: [], steps: ['Toca no menu do browser (⋮, em cima à direita).', 'Escolhe «Instalar app» ou «Adicionar ao ecrã principal».', 'Confirma.'], after: 'Abriste o link dentro de outra app e o menu só deixa abrir no browser? Abre-o lá e repete.' },
      'desktop': { before: [], steps: ['Chrome e Edge: clica no ícone de instalar, à direita na barra de endereço.', 'Safari no Mac: menu Ficheiro → «Adicionar à Dock».', 'Firefox: se a tua versão não tiver a opção, usa um dos outros.'], after: 'No telemóvel é igual: abre o site lá e toca em «Instalar app».' },
    } as Record<string, InstallSteps>,
    ogImageAlt: `Pic, a mascote do ${BRAND}`,
    source: { nap: 'NAP', osm: 'OpenStreetMap', manual: 'Comunidade', lead: LEADS.name } as Record<string, string>,
    sourceLine: 'Fonte:',
    leadBy: (map: string, author: string) => `mapa ${map}, de ${author}`,
    unconfirmed: 'Por confirmar',
    unconfirmedGone: 'Saiu da lista por confirmar',
    unconfirmedNotice: 'Por confirmar: pode não haver aqui nenhum posto. Não contes com ele para carregar. Se passares por lá, envia uma foto ou deixa um comentário com o que viste.',
    unconfirmedGoneNotice: 'Este sítio saiu da lista dos postos por confirmar: pode já ter página com outro código, ou não haver aqui nenhum posto. Fica aqui com tudo o que tem.',
    notesTitle: 'O que falta confirmar',
    gone: (s: string) => `Saiu do ${s}`,
    building: 'Em construção',
    buildingGone: 'Obra fora do mapa',
    sockets: (n: number) => (n === 1 ? '1 tomada' : `${n} tomadas`),
    noPhotos: 'Sem fotos',
    goneNotice: (s: string) => `Este posto deixou de aparecer no ${s}. Fica aqui com tudo o que tem, mas pode já não existir.`,
    goneInServiceNotice: 'Este posto deixou de aparecer no NAP, mas o OpenStreetMap ainda o dá como ao serviço. Fica aqui com tudo o que tem.',
    buildingNotice: 'Em construção: pode ainda não carregar.',
    buildingGoneNotice: 'A obra deste posto saiu do OpenStreetMap: pode já ter aberto, ou ter parado. Fica aqui com tudo o que tem.',
    pendingNotice: 'Um moderador ainda vai confirmar este posto.',
    customers: 'Só para os clientes do local (hotel, loja, restaurante).',
    codes: 'Códigos MOBI.E:',
    reference: 'Referência:',
    noSockets: 'Ainda não temos a lista de tomadas deste posto.',
    ownHeading: 'Fotos enviadas',
    moreHeading: 'Outras fotos',
    sendMore: 'Enviar outra foto',
    ownAlt: (id: string, n: number) => `Foto ${n} do posto ${id}`,
    photosHeading: 'Fotos do posto',
    emptyTitle: 'Ainda não há fotos deste posto',
    emptySend: 'Envia a primeira',
    hasPhoto: 'Com foto',
    photoBy: 'Foto:',
    creditAlt: (code: string) => `Foto da tomada ${code}: ver o crédito`,
    socketAlt: (code: string) => `Foto da tomada ${code}`,
    askRemoval: 'Pedir remoção',
    lbPrev: 'Foto anterior',
    lbNext: 'Foto seguinte',
    lbClose: 'Fechar',
    lbCredit: 'Ver crédito e OSM',
    photoAlt: (id: string) => `Foto principal do posto ${id}`,
    locationAlt: (name: string) => `Vista geral de ${name}`,
    hint: 'A foto principal é escolhida pela comunidade. O link estático continua o mesmo quando ela muda.',
    linksTitle: 'Links estáticos',
    linksIntro: 'Para apps, mapas e o OSM. Devolvem 404 enquanto não houver foto principal.',
    linksLicense: 'Uso comercial em apps, sites ou produtos empresariais requer <a href="https://ocarroeletrico.com/licenciamento/" target="_blank" rel="noopener">licença comercial</a>.',
    size: 'Tamanho',
    stationLabel: 'Posto',
    copyStation: 'Copiar link: posto',
    copySocket: (code: string) => `Copiar link: tomada ${code}`,
    copied: 'Copiado.',
    copyFailed: 'Não foi possível copiar. O texto ficou selecionado: copia-o à mão.',
    socketsTitle: 'Tomadas',
    socketsIntro: 'Cada tomada com código EVSE tem o seu link.',
    noPhoto: 'sem foto',
    noEvse: 'Sem código EVSE no NAP: sem link de tomada',
    socketMore: 'Outras fotos desta tomada',
    platesHeading: 'Chapas',
    platesIntro: 'As placas de características dos carregadores: modelo, número de série, tensão, corrente e potência. Não são a foto principal nem têm link estático.',
    moderate: 'Moderar as fotos deste posto',
    socketSend: 'Enviar foto desta tomada',
    socketSendMore: 'Enviar outra foto desta tomada',
    socketComment: 'Comentar esta tomada',
    socketGone: 'já não está no NAP',
    unknownPlug: 'Ficha desconhecida',
    osmTitle: 'No OpenStreetMap',
    osmLinked: (el: string) => `Ligado ao elemento ${el}.`,
    osmView: 'Ver no OpenStreetMap',
    osmNone: 'Ainda não está ligado a um elemento do OpenStreetMap.',
    osmMap: 'Ver o sítio no mapa',
    gmapsTitle: 'No Google Maps',
    gmapsView: 'Ver no Google Maps',
    osmAddTitle: 'Acrescentar a foto principal ao OSM',
    osmAddIntro: 'Copia a etiqueta e cola-a no elemento do posto, no editor. À mão: não há bots nem edições automáticas.',
    osmAddPlaceNote: 'O posto ainda não está ligado a um elemento: procura-o no mapa ou cria-o.',
    osmTag: 'Etiqueta',
    copyTag: 'Copiar etiqueta',
    osmEditElement: 'Abrir o elemento no editor iD',
    osmEditPlace: 'Abrir o sítio no editor iD',
    alsoTitle: 'Ver também',
    alsoNap: 'Preços e estado das tomadas no NAP dashboard',
    alsoPano: 'A foto principal no mapa do Panoramax',
    dataTitle: 'Dados',
    dataJson: 'Em JSON, pela API',
    unknownOperator: 'Operador desconhecido',
    stationDesc: (id: string, operator: string | null, town: string | null) =>
      `Fotos e links estáticos do posto de carregamento ${id}${operator ? ` (${operator})` : ''}${town ? `, ${town}` : ''}.`,
    choiceTitle: (code: string) => `Tomada ${code}`,
    choiceDesc: (code: string) => `O código EVSE ${code} aparece em mais de um posto.`,
    choiceH1: 'Tomada em mais de um posto',
    choiceText: (code: string, n: number) => `O NAP publica o código ${code} em ${n} postos. Escolhe o certo:`,
    notFound: 'Não encontrado',
    notFoundDesc: 'Página não encontrada.',
    unavailableQuotaTitle: 'Temporariamente em modo leve',
    unavailableTitle: 'Base de dados indisponível',
    unavailableDesc: `O ${BRAND} está temporariamente em modo leve.`,
    unavailableQuota: `A base de dados do ${BRAND} atingiu o limite diário gratuito e volta a funcionar às 00:00 UTC. Até lá, as páginas de detalhe, o envio de fotos e a moderação estão pausados.`,
    unavailableGeneric: 'Não foi possível ler a base de dados neste momento. Tenta novamente dentro de instantes.',
    unavailableMapCta: 'Abrir o mapa (modo leve)',
    unavailableMapHint: 'O mapa na página inicial (incluindo o filtro «Faltam fotos») e os links estáticos das fotos continuam a funcionar sem base de dados.',
    unavailableStaticPhoto: 'Se este sítio já tiver foto principal, o link estático continua a funcionar:',
    homeLightNotice: 'Modo leve: a base de dados atingiu o limite diário gratuito e volta às 00:00 UTC. O mapa, a pesquisa básica e as fotos principais continuam a funcionar.',
    homeLightDown: 'Modo leve: a base de dados está temporariamente indisponível. O mapa, a pesquisa básica e as fotos principais continuam a funcionar. Tenta de novo daqui a pouco.',
    back: 'Voltar ao início',
    noStation: (id: string) => `Não há nenhum posto público com o código ${id}.`,
    noPublishedPhoto: (id: string) => `Não há nenhuma foto publicada com o código ${id}.`,
    noSocket: (code: string) => `Não há nenhuma tomada com o código EVSE ${code}.`,
    badStation: 'Código de posto inválido.',
    atLocation: 'Fica em',
    badSocket: 'Código EVSE inválido.',
    noPage: 'Esta página não existe.',
    homeTitle: `${BRAND} · fotos dos postos de carregamento`,
    homeDesc: 'Fotos comunitárias de postos e tomadas de carregamento em Portugal, com links estáticos pelo código do posto ou da tomada.',
    homeH1: 'Fotos dos postos de carregamento',
    homeText: 'Fotos comunitárias de postos e tomadas em Portugal, com um link estático por posto e por tomada. O envio de fotos está aberto: cada foto é desfocada no teu dispositivo e passa pela moderação.',
    homeExample: 'Exemplo:',
    homeExampleLink: 'posto EZC-AMD-00051',
    homeApi: 'API:',
    homeNoPhoto: 'Postos que ainda não têm foto',
    homeRecent: 'Últimos postos com fotos novas',
    and: 'e',
    searchLabel: 'Procurar um posto ou local',
    searchHint: 'Código do posto ou da tomada, referência OSM (way/…, node/…), nome do local (centro comercial, área de serviço), localidade, morada ou operador.',
    searchButton: 'Procurar',
    searchH1: 'Pesquisar postos e locais',
    searchTitle: (q: string) => `Pesquisa: ${q}`,
    searchDesc: 'Pesquisa de postos de carregamento e locais em Portugal por código, nome, localidade, morada ou operador.',
    results: (n: number, q: string) => (n === 1 ? `1 posto para «${q}»` : `${n} postos para «${q}»`),
    resultsTop: (n: number, q: string) => `Primeiros ${n} postos para «${q}»`,
    resultsCapped: () => `Há mais resultados. Acrescenta palavras para afinar.`,
    noResults: (q: string) => `Nenhum posto nem local encontrado para «${q}».`,
    addMissing: 'Não encontra o posto? Adicionar posto em falta',
    locationsH2: 'Locais', stationsH2: 'Postos',
    locationsFound: (n: number, q: string) => (n === 1 ? `1 local para «${q}»` : `${n} locais para «${q}»`),
    locationsTop: (n: number, q: string) => `Primeiros ${n} locais para «${q}»`,
    noStations: (q: string) => `Nenhum posto encontrado para «${q}».`,
    locationHub: 'Local · hub', locationArea: 'Local · estação de carregamento',
    locationPartOf: 'Faz parte de', locationUnnamed: 'Local sem nome',
    noResultsTip: 'Experimenta o código do posto (EZC-AMD-00051), a localidade ou o operador.',
    tooShort: 'Escreve pelo menos duas letras ou dois números.',
    accountTitle: 'Conta',
    accountDesc: `Iniciar sessão no ${BRAND} com a conta OpenStreetMap.`,
    loginIntro: 'Para enviar fotos, inicia sessão com a tua conta OpenStreetMap. Só guardamos o número e o nome da conta no OSM, nunca o email.',
    loginButton: 'Iniciar sessão com o OpenStreetMap',
    loginOff: 'O início de sessão ainda não está disponível. Abre com o envio de fotos.',
    privacyLink: 'Como tratamos estes dados.',
    signedIn: 'Sessão iniciada como',
    roleLabel: 'Papel:',
    roles: {
      contributor: 'contribuidor (as fotos passam pela moderação antes de aparecerem)',
      trusted: 'de confiança (as fotos aparecem logo)',
      moderator: 'moderador',
      admin: 'administrador',
    } as Record<string, string>,
    logout: 'Terminar sessão',
    uploadLink: 'Enviar fotos',
    manageUsers: 'Gerir utilizadores e papéis',
    takedowns: 'Pedidos de remoção',
    withoutMain: 'Sem foto principal',
    changedLocations: 'Locais que mudaram',
    placePhotos: 'Fotos de um local ou posto',
    missingStations: 'Postos fora do NAP',
    manualStations: 'Postos adicionados manualmente',
    moderationQueue: 'Fila de moderação',
    commentsQueue: 'Comentários',
    manual: 'Manual de moderação',
    alertsLabel: 'Novidades',
    alertsBell: (n: number) => (n === 1 ? '1 novidade na administração' : `${n} novidades na administração`),
    alertsNew: (n: number) => (n === 1 ? '1 nova' : `${n} novas`),
    alertsSince: (n: number) => (n === 1 ? '1 novidade desde a última vez que limpaste.' : `${n} novidades desde a última vez que limpaste.`),
    alertsClear: 'Limpar novidades',
    alertsNone: 'Sem novidades desde a última vez que limpaste.',
    navLabel: 'Navegação principal',
    footerNavLabel: 'Rodapé',
    skipToContent: 'Saltar para o conteúdo principal',
    myUploads: 'Os meus envios',
    myComments: 'Os meus comentários',
    myFeedback: 'As minhas avaliações',
    hubTitle: 'Moderação e gestão',
    hubTriage: 'Triagem',
    hubCatalogue: 'Catálogo e fotos',
    hubAlertsSummary: (n: number) => (n === 1 ? '1 novidade' : `${n} novidades`),
    staffDesc: {
      moderationQueue: 'Fotos pendentes de aprovação',
      withoutMain: 'Alvos com link estático a 404',
      commentsQueue: 'Pendentes ou denunciados',
      takedowns: 'Denúncias abertas no Panoramax',
      placePhotos: 'Reorganizar fotos em lote',
      missingStations: 'Desaparecidos ou fundidos',
      manualStations: 'Adicionados por pessoas, por rever',
      changedLocations: 'Alterações dos últimos imports',
      manageUsers: 'Papéis e permissões de acesso',
    } as Record<string, string>,
    loginErrors: {
      denied: 'O início de sessão foi cancelado no OpenStreetMap.',
      expired: 'O pedido expirou ou foi aberto noutro separador. Tenta outra vez.',
      failed: 'Não foi possível falar com o OpenStreetMap. Tenta outra vez daqui a pouco.',
    } as Record<string, string>,
  },
  en: {
    theme: 'Theme',
    themeAuto: 'Automatic',
    themeLight: 'Light',
    themeDark: 'Dark',
    footerData: 'Photos CC BY-SA 4.0 · Station data: NAP Portugal (MOBI.E) and © OpenStreetMap contributors (ODbL)',
    footerCode: 'Source code (MIT)',
    toTop: 'Back to top',
    footerPrivacy: 'Privacy',
    footerTerms: 'Terms',
    footerLicensing: 'Licensing',
    footerLicenseLine: 'Free for drivers and the community. Commercial use requires a licence.',
    footerGroup: 'The group',
    footerHelp: 'Help',
    installOpen: 'Install app',
    installBarTitle: 'olh\'o\'posto as an app',
    installBarText: 'On your home screen, no app store, no download.',
    installBarAdd: 'Install',
    installLater: 'Not now',
    installTitle: 'Install olh\'o\'posto',
    installLede: 'Nothing to download: you get an icon on your home screen and the site opens full screen, like your other apps. Handy for photographing a charger while you are there.',
    installCopy: 'Copy link',
    installCopied: 'Copied',
    installClose: 'Close',
    installSteps: {
      'ios-safari': { before: [], steps: ['Tap Share <svg class="install-glyph" aria-hidden="true"><use href="#i-share"/></svg> in Safari’s toolbar. If you can’t see it, tap ⋯ first.', 'Choose “Add to Home Screen” (scroll the list up if it isn’t there).', 'Tap “Add”.'], after: 'Opened the link inside another app (WhatsApp, Gmail…)? Tap the Safari icon at the bottom to open it there, then try again.' },
      'ios-other': { before: [], steps: ['Tap Share <svg class="install-glyph" aria-hidden="true"><use href="#i-share"/></svg>: it’s in the address bar or in the browser’s menu (⋯ or ☰).', 'Choose “Add to Home Screen”, then “Add”.'], after: 'Can’t find it? Open this page in Safari and try again.' },
      'in-app': { before: ['You’re in another app’s browser (Facebook, Instagram, Messenger…), which can’t install sites.'], steps: ['Tap ⋯ or ⋮ at the top and open the page in your browser (Safari or Chrome).', 'There, tap “Install app” again, at the bottom of the page.'], after: 'Or copy the link and paste it into your browser:' },
      'android-firefox': { before: [], steps: ['Tap Firefox’s ⋮ menu.', 'Choose “Install” or “Add to Home screen”.', 'Confirm.'], after: null },
      'samsung': { before: [], steps: ['If the address bar shows an install icon, tap it.', 'Otherwise open the ≡ menu (at the bottom) and add the page to the Home screen.'], after: null },
      'android': { before: [], steps: ['Tap the browser menu (⋮, top right).', 'Choose “Install app” or “Add to Home screen”.', 'Confirm.'], after: 'Opened the link inside another app and the menu only offers to open it in the browser? Do that, then try again.' },
      'desktop': { before: [], steps: ['Chrome and Edge: click the install icon at the right of the address bar.', 'Safari on a Mac: File menu → “Add to Dock”.', 'Firefox: if your version lacks the option, use one of the others.'], after: 'On your phone it’s the same: open the site there and tap “Install app”.' },
    } as Record<string, InstallSteps>,
    ogImageAlt: `Pic, the ${BRAND} mascot`,
    source: { nap: 'NAP', osm: 'OpenStreetMap', manual: 'Community', lead: LEADS.name } as Record<string, string>,
    sourceLine: 'Source:',
    leadBy: (map: string, author: string) => `the map ${map}, by ${author}`,
    unconfirmed: 'To confirm',
    unconfirmedGone: 'Off the to-confirm list',
    unconfirmedNotice: 'To confirm: there may be no charger here. Do not count on it to charge. If you go past, send a photo or leave a comment saying what you saw.',
    unconfirmedGoneNotice: 'This place left the list of stations to confirm: it may have a page under another code by now, or there may be no charger here. It stays here with everything it has.',
    notesTitle: 'What is to be confirmed',
    gone: (s: string) => `No longer in ${s === 'NAP' ? 'the NAP' : s}`,
    building: 'Under construction',
    buildingGone: 'Works off the map',
    sockets: (n: number) => (n === 1 ? '1 socket' : `${n} sockets`),
    noPhotos: 'No photos',
    goneNotice: (s: string) => `This station no longer appears in ${s === 'NAP' ? 'the NAP' : s}. It stays here with everything it has, but it may no longer exist.`,
    goneInServiceNotice: 'This station no longer appears in the NAP, but OpenStreetMap still maps it as in service. It stays here with everything it has.',
    buildingNotice: 'Under construction: it may not charge yet.',
    buildingGoneNotice: 'The works for this station left OpenStreetMap: it may have opened, or the works may have stopped. It stays here with everything it has.',
    pendingNotice: 'A moderator has yet to confirm this station.',
    customers: 'Only for the customers of the place (a hotel, a shop, a restaurant).',
    codes: 'MOBI.E codes:',
    reference: 'Reference:',
    noSockets: 'We do not have this station’s list of sockets yet.',
    ownHeading: 'Photos sent',
    moreHeading: 'More photos',
    sendMore: 'Send another photo',
    ownAlt: (id: string, n: number) => `Photo ${n} of station ${id}`,
    photosHeading: 'Station photos',
    emptyTitle: 'No photos of this station yet',
    emptySend: 'Send the first one',
    hasPhoto: 'Has a photo',
    photoBy: 'Photo:',
    creditAlt: (code: string) => `Photo of socket ${code}: see the credit`,
    socketAlt: (code: string) => `Photo of socket ${code}`,
    askRemoval: 'Ask for removal',
    lbPrev: 'Previous photo',
    lbNext: 'Next photo',
    lbClose: 'Close',
    lbCredit: 'Credit and OSM',
    photoAlt: (id: string) => `Main photo of station ${id}`,
    locationAlt: (name: string) => `Overview of ${name}`,
    hint: 'The community picks the main photo. The static link stays the same when it changes.',
    linksTitle: 'Static links',
    linksIntro: 'For apps, maps and OSM. They return 404 until there is a main photo.',
    linksLicense: 'Commercial use in business apps, sites or products requires a <a href="https://ocarroeletrico.com/en/licensing/" target="_blank" rel="noopener">commercial licence</a>.',
    size: 'Size',
    stationLabel: 'Station',
    copyStation: 'Copy link: station',
    copySocket: (code: string) => `Copy link: socket ${code}`,
    copied: 'Copied.',
    copyFailed: 'Couldn’t copy. The text is selected: copy it by hand.',
    socketsTitle: 'Sockets',
    socketsIntro: 'Each socket with an EVSE code has its own link.',
    noPhoto: 'no photo',
    noEvse: 'No EVSE code in the NAP: no socket link',
    socketMore: 'More photos of this socket',
    platesHeading: 'Rating plates',
    platesIntro: 'The chargers’ rating plates: model, serial number, voltage, current and power. They are never the main photo and have no static link.',
    moderate: 'Moderate the photos of this station',
    socketSend: 'Send a photo of this socket',
    socketSendMore: 'Send another photo of this socket',
    socketComment: 'Comment on this socket',
    socketGone: 'no longer in the NAP',
    unknownPlug: 'Unknown connector',
    osmTitle: 'On OpenStreetMap',
    osmLinked: (el: string) => `Linked to the element ${el}.`,
    osmView: 'View on OpenStreetMap',
    osmNone: 'Not linked to an OpenStreetMap element yet.',
    osmMap: 'Show on map',
    gmapsTitle: 'On Google Maps',
    gmapsView: 'View on Google Maps',
    osmAddTitle: 'Add the main photo to OSM',
    osmAddIntro: 'Copy the tag and paste it on the station’s element in the editor. By hand: no bots and no automatic edits.',
    osmAddPlaceNote: 'The station is not linked to an element yet: find it on the map or create it.',
    osmTag: 'Tag',
    copyTag: 'Copy tag',
    osmEditElement: 'Open the element in the iD editor',
    osmEditPlace: 'Open the place in the iD editor',
    alsoTitle: 'See also',
    alsoNap: 'Prices and socket status on the NAP dashboard',
    alsoPano: 'The main photo on the Panoramax map',
    dataTitle: 'Data',
    dataJson: 'As JSON, from the API',
    unknownOperator: 'Unknown operator',
    stationDesc: (id: string, operator: string | null, town: string | null) =>
      `Photos and static links for the charging station ${id}${operator ? ` (${operator})` : ''}${town ? `, ${town}` : ''}.`,
    choiceTitle: (code: string) => `Socket ${code}`,
    choiceDesc: (code: string) => `The EVSE code ${code} appears at more than one station.`,
    choiceH1: 'Socket at more than one station',
    choiceText: (code: string, n: number) => `The NAP lists the code ${code} at ${n} stations. Pick the right one:`,
    notFound: 'Not found',
    notFoundDesc: 'Page not found.',
    unavailableQuotaTitle: 'Temporarily in light mode',
    unavailableTitle: 'Database unavailable',
    unavailableDesc: `${BRAND} is temporarily in light mode.`,
    unavailableQuota: `${BRAND}’s database reached its daily free-tier limit and returns at 00:00 UTC. Until then, detail pages, photo uploads and moderation are paused.`,
    unavailableGeneric: 'The database could not be reached right now. Please try again in a moment.',
    unavailableMapCta: 'Open the map (light mode)',
    unavailableMapHint: 'The home page map (including the “Missing photos” filter) and static photo links keep working without the database.',
    unavailableStaticPhoto: 'If this site already has a main photo, its static link still works:',
    homeLightNotice: 'Light mode: the database reached its daily free-tier limit and returns at 00:00 UTC. The map, basic search and main photos still work.',
    homeLightDown: 'Light mode: the database is temporarily unavailable. The map, basic search and main photos still work. Try again shortly.',
    back: 'Back to home',
    noStation: (id: string) => `There is no public station with the code ${id}.`,
    noPublishedPhoto: (id: string) => `There is no published photo with the code ${id}.`,
    noSocket: (code: string) => `There is no socket with the EVSE code ${code}.`,
    badStation: 'Invalid station code.',
    atLocation: 'Located at',
    badSocket: 'Invalid EVSE code.',
    noPage: 'This page does not exist.',
    homeTitle: `${BRAND} · photos of charging stations`,
    homeDesc: 'Community photos of EV charging stations and sockets in Portugal, with static links by station or socket code.',
    homeH1: 'Photos of charging stations',
    homeText: 'Community photos of charging stations and sockets in Portugal, with one static link per station and per socket. Photo uploads are open: each photo is blurred on your device and moderated.',
    homeExample: 'Example:',
    homeExampleLink: 'station EZC-AMD-00051',
    homeApi: 'API:',
    homeNoPhoto: 'Stations that still have no photo',
    homeRecent: 'Latest stations with new photos',
    and: 'and',
    searchLabel: 'Find a station or location',
    searchHint: 'Station or socket code, OSM reference (way/…, node/…), location name (shopping centre, service area), town, address or operator.',
    searchButton: 'Search',
    searchH1: 'Search stations and locations',
    searchTitle: (q: string) => `Search: ${q}`,
    searchDesc: 'Search EV charging stations and locations in Portugal by code, name, town, address or operator.',
    results: (n: number, q: string) => (n === 1 ? `1 station for “${q}”` : `${n} stations for “${q}”`),
    resultsTop: (n: number, q: string) => `First ${n} stations for “${q}”`,
    resultsCapped: () => `There are more results. Add words to narrow it down.`,
    noResults: (q: string) => `No stations or locations found for “${q}”.`,
    addMissing: 'Station not listed? Add a missing station',
    locationsH2: 'Locations', stationsH2: 'Stations',
    locationsFound: (n: number, q: string) => (n === 1 ? `1 location for “${q}”` : `${n} locations for “${q}”`),
    locationsTop: (n: number, q: string) => `First ${n} locations for “${q}”`,
    noStations: (q: string) => `No stations found for “${q}”.`,
    locationHub: 'Location · hub', locationArea: 'Location · charging station',
    locationPartOf: 'Part of', locationUnnamed: 'Unnamed location',
    noResultsTip: 'Try the station code (EZC-AMD-00051), the town or the operator.',
    tooShort: 'Type at least two letters or numbers.',
    accountTitle: 'Account',
    accountDesc: `Sign in to ${BRAND} with your OpenStreetMap account.`,
    loginIntro: 'To upload photos, sign in with your OpenStreetMap account. We only keep the account number and name on OSM, never your email.',
    loginButton: 'Sign in with OpenStreetMap',
    loginOff: 'Signing in is not available yet. It opens with photo uploads.',
    privacyLink: 'How we handle this data.',
    signedIn: 'Signed in as',
    roleLabel: 'Role:',
    roles: {
      contributor: 'contributor (photos are moderated before they appear)',
      trusted: 'trusted (photos appear straight away)',
      moderator: 'moderator',
      admin: 'administrator',
    } as Record<string, string>,
    logout: 'Sign out',
    uploadLink: 'Upload photos',
    manageUsers: 'Manage users and roles',
    takedowns: 'Removal requests',
    withoutMain: 'Without a main photo',
    changedLocations: 'Changed locations',
    placePhotos: 'Photos of a location or station',
    missingStations: 'Stations missing from the NAP',
    manualStations: 'Manually added stations',
    moderationQueue: 'Moderation queue',
    commentsQueue: 'Comments',
    manual: 'Moderators’ manual',
    alertsLabel: 'News',
    alertsBell: (n: number) => (n === 1 ? '1 new item in the admin' : `${n} new items in the admin`),
    alertsNew: (n: number) => `${n} new`,
    alertsSince: (n: number) => (n === 1 ? '1 new item since you last cleared.' : `${n} new items since you last cleared.`),
    alertsClear: 'Clear news',
    alertsNone: 'Nothing new since you last cleared.',
    navLabel: 'Main navigation',
    footerNavLabel: 'Footer',
    skipToContent: 'Skip to main content',
    myUploads: 'My uploads',
    myComments: 'My comments',
    myFeedback: 'My ratings',
    hubTitle: 'Moderation and admin',
    hubTriage: 'Triage',
    hubCatalogue: 'Catalogue and photos',
    hubAlertsSummary: (n: number) => (n === 1 ? '1 new' : `${n} new`),
    staffDesc: {
      moderationQueue: 'Photos waiting for approval',
      withoutMain: 'Targets returning 404 on static links',
      commentsQueue: 'Pending or reported comments',
      takedowns: 'Open reports on Panoramax',
      placePhotos: 'Reorganise photos in batches',
      missingStations: 'Gone from NAP or merged',
      manualStations: 'Added by people, waiting for review',
      changedLocations: 'Changes from recent imports',
      manageUsers: 'Roles and access permissions',
    } as Record<string, string>,
    loginErrors: {
      denied: 'Signing in was cancelled on OpenStreetMap.',
      expired: 'The request expired or was opened in another tab. Try again.',
      failed: 'Could not reach OpenStreetMap. Try again in a little while.',
    } as Record<string, string>,
  },
} satisfies Record<Lang, unknown>;

export type Messages = typeof T.pt;
export const messages = (lang: Lang): Messages => T[lang];

export const CONNECTORS: Record<Lang, Record<string, string>> = {
  pt: {
    T2: 'Tipo 2',
    CCS: 'CCS',
    CHADEMO: 'CHAdeMO',
    iec60309x2single16: 'CEE 16 A (industrial)',
    domesticF: 'Doméstica (Schuko)',
    domesticG: 'Doméstica tipo G',
  },
  en: {
    T2: 'Type 2',
    CCS: 'CCS',
    CHADEMO: 'CHAdeMO',
    iec60309x2single16: 'CEE 16 A (industrial)',
    domesticF: 'Domestic (Schuko)',
    domesticG: 'Domestic type G',
  },
};

const REGIONS: Record<Lang, Record<string, string>> = {
  pt: { CONT: 'Portugal continental', AZO: 'Açores', MAD: 'Madeira' },
  en: { CONT: 'Mainland Portugal', AZO: 'Azores', MAD: 'Madeira' },
};

const kw = (lang: Lang, v: number | null) =>
  v === null ? null : `${v.toLocaleString(NUMBER_LOCALE[lang], { maximumFractionDigits: 1 })} kW`;

const plug = (lang: Lang, c: string | null) => (c ? CONNECTORS[lang][c] ?? c : T[lang].unknownPlug);

// A socket in a <select> (feedback and comments): plug, power and code.
export const socketOptionLabel = (lang: Lang, p: PointRow) =>
  [p.connector ? CONNECTORS[lang][p.connector] ?? p.connector : '', kw(lang, p.max_kw), p.evse_id ?? p.point_id].filter(Boolean).join(' · ');

// NAP text on an English page: escaped, and marked as Portuguese.
export const nap = (lang: Lang, v: string) => (lang === 'pt' ? esc(v) : `<span lang="pt-PT">${esc(v)}</span>`);

// OSM elements as the import stores them (node/123). Anything else is not linked.
const OSM_ELEMENT = /^(node|way|relation)\/(\d+)$/;

// The iD editor on the element if we know it, or on the position. A socket's
// photo always opens on the position: the NAP does not tell us which OSM
// element is the socket (only the station's, if linked).
export function osmEditUrl(row: { evse_compact: string | null; osm_ref: string | null; lat: number; lon: number }): { url: string; element: boolean } {
  const m = !row.evse_compact && row.osm_ref ? OSM_ELEMENT.exec(row.osm_ref) : null;
  if (m) return { url: `https://www.openstreetmap.org/edit?editor=id&${m[1]}=${m[2]}`, element: true };
  return { url: `https://www.openstreetmap.org/edit?editor=id#map=19/${row.lat}/${row.lon}`, element: false };
}

const ICON_CAMERA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M8 6l1.5-2h5L16 6"/></svg>';
const ICON_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
// The alert bell in the header (src/alerts.ts); alerts.js shows it.
const ICON_BELL = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_THEME_AUTO = '<svg class="theme-i-auto" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18V3z" fill="currentColor" stroke="none"/></svg>';
const ICON_THEME_LIGHT = '<svg class="theme-i-light" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
const ICON_THEME_DARK = '<svg class="theme-i-dark" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const ICON_COPY = '<svg class="idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/></svg>';
// Shown after a copy, so success is a shape change and not only a colour change.
const ICON_CHECK = '<svg class="done" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

interface Layout {
  lang: Lang;
  title: string;
  description: string;
  // Path of this page when it should be indexed: gives the canonical and og:url.
  path?: string;
  // The same page in each language, for hreflang and the language link.
  alternates?: Record<Lang, string>;
  // Where the language link goes when it is not an alternate (a search keeps its words).
  switchTo?: Record<Lang, string>;
  noindex?: boolean;
  body: string;
  script?: boolean;
  // A page-specific ES module from public/.
  module?: string;
  // schema.org JSON-LD, already serialised with < escaped.
  jsonld?: string;
  // The page's photo for link previews (Open Graph): the mascot when absent.
  image?: { url: string; alt: string };
  // Keep #install-bar hidden on load on active-task pages like /enviar.
  installDefer?: boolean;
}

// "Instalar app" (public/install.js shows what fits): a footer button, a banner
// for phones and the dialog with the steps for each kind of browser.
function installMarkup(t: typeof T.pt, defer = false): string {
  const blocks = Object.entries(t.installSteps).map(([hint, b]) => {
    const tag = hint === 'desktop' ? 'ul' : 'ol';
    const list = `<${tag} class="${hint === 'desktop' ? 'install-list' : 'install-steps'}">${b.steps.map((x) => `<li>${x}</li>`).join('')}</${tag}>`;
    const before = b.before.map((x) => `<p class="install-note">${x}</p>`).join('');
    const after = b.after ? `<p class="install-note">${b.after}</p>` : '';
    const copy = hint === 'in-app'
      ? `<p class="install-copy"><code data-install-url></code> <button class="install-btn" type="button" data-install-copy data-copied="${esc(t.installCopied)}">${t.installCopy}</button></p>`
      : '';
    return `  <div data-install-hint="${hint}" hidden>${before}${list}${after}${copy}</div>`;
  });
  return `<div class="install-bar" id="install-bar" data-install-key="oop-install"${defer ? ' data-install-defer' : ''} hidden>
  <img src="/icon-192.png" alt="" width="44" height="44">
  <p><strong>${t.installBarTitle}</strong> <span>${t.installBarText}</span></p>
  <button class="install-btn primary" type="button" data-install-open>${t.installBarAdd}</button>
  <button class="install-x" type="button" data-install-dismiss aria-label="${esc(t.installLater)}">×</button>
</div>
<dialog class="install-dlg" id="install-dialog" closedby="any" aria-labelledby="install-title">
  <svg hidden><symbol id="i-share" viewBox="0 0 24 24"><path d="M12 14V3M8 7l4-4 4 4M7 10H5v11h14V10h-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol></svg>
  <div class="install-tile" aria-hidden="true"><img src="/icon-192.png" alt="" width="64" height="64"><span>${BRAND}</span></div>
  <h2 id="install-title">${t.installTitle}</h2>
  <p class="install-lede">${t.installLede}</p>
${blocks.join('\n')}
  <p class="sr-only" role="status" data-install-status></p>
  <p class="install-actions"><button class="install-btn" type="button" data-install-close>${t.installClose}</button></p>
</dialog>`;
}

export function layout(p: Layout): string {
  const t = T[p.lang];
  const other: Lang = p.lang === 'pt' ? 'en' : 'pt';
  // PT/EN, both visible, each to this page in that language (brand/DESIGN.md).
  const langLink = (l: Lang) =>
    `<a href="${esc(p.switchTo?.[l] ?? p.alternates?.[l] ?? homePath(l))}" hreflang="${HTML_LANG[l]}" lang="${HTML_LANG[l]}"${l === p.lang ? ' aria-current="page"' : ''}>${l.toUpperCase()}</a>`;
  const head: string[] = [];
  if (p.noindex) head.push('<meta name="robots" content="noindex">');
  if (p.path) head.push(`<link rel="canonical" href="${esc(SITE + p.path)}">`);
  if (p.alternates) {
    for (const l of LANGS) head.push(`<link rel="alternate" hreflang="${HTML_LANG[l]}" href="${esc(SITE + p.alternates[l])}">`);
    head.push(`<link rel="alternate" hreflang="x-default" href="${esc(SITE + p.alternates.pt)}">`);
  }
  head.push(
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${BRAND}">`,
    `<meta property="og:title" content="${esc(p.title)}">`,
    `<meta property="og:description" content="${esc(p.description)}">`,
    `<meta property="og:locale" content="${OG_LOCALE[p.lang]}">`,
    `<meta property="og:locale:alternate" content="${OG_LOCALE[other]}">`,
    `<meta property="og:image" content="${esc(p.image?.url ?? `${SITE}/icon-512.png`)}">`,
    `<meta property="og:image:alt" content="${esc(p.image?.alt ?? t.ogImageAlt)}">`,
    // A photo gets the large card; the square mascot stays small.
    `<meta name="twitter:card" content="${p.image ? 'summary_large_image' : 'summary'}">`,
  );
  if (p.path) head.push(`<meta property="og:url" content="${esc(SITE + p.path)}">`);
  if (p.jsonld) head.push(`<script type="application/ld+json">${p.jsonld}</script>`);
  return `<!doctype html>
<html lang="${HTML_LANG[p.lang]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="text-scale" content="scale">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
${head.join('\n')}
<link rel="stylesheet" href="/site.css">
<link rel="stylesheet" href="/vizinho.css">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="apple-mobile-web-app-title" content="${BRAND}">
<meta name="theme-color" content="#F2B33D" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0F131A" media="(prefers-color-scheme: dark)">
<script src="/theme.js"></script>
<script src="/install.js" defer></script>
<script src="/vizinho.js" data-site="oop"${p.installDefer ? ' data-defer' : ''} defer></script>
<script src="/alerts.js" defer></script>
${p.script ? '<script src="/site.js" defer></script>\n' : ''}${p.module ? `<script type="module" src="${esc(p.module)}"></script>\n` : ''}</head>
<body>
<a class="skip" href="#main">${t.skipToContent}</a>
<header class="site-header" id="top">
  <div class="wrap">
    <a class="brand" href="${homePath(p.lang)}">
      <img src="/pic-icon.svg" alt="" width="34" height="34">
      <span class="brand-name"><span aria-hidden="true">${BRAND}</span><span class="sr-only" lang="pt-PT">${BRAND_SPOKEN}</span></span>
    </a>
    <div class="header-right">
      <nav class="site-nav" aria-label="${esc(t.navLabel)}">
        <a class="header-cta" href="${uploadPath(p.lang)}">${ICON_PLUS}<span>${t.uploadLink}</span></a>
        <a class="header-link" href="${accountPath(p.lang)}">${t.accountTitle}</a>
      </nav>
      <span class="nav-sep" aria-hidden="true"></span>
      <div class="header-controls">
        <a class="alerts-bell" href="${accountPath(p.lang)}#alertas" hidden data-one="${esc(t.alertsBell(1))}" data-many="${esc(t.alertsBell(2).replace('2', '{n}'))}">${ICON_BELL}<span class="alerts-n" aria-hidden="true"></span></a>
        <button type="button" class="theme-btn" id="theme" hidden data-auto="${esc(t.theme)}: ${esc(t.themeAuto)}" data-light="${esc(t.theme)}: ${esc(t.themeLight)}" data-dark="${esc(t.theme)}: ${esc(t.themeDark)}">${ICON_THEME_AUTO}${ICON_THEME_LIGHT}${ICON_THEME_DARK}</button>
        <div class="lang-switch">${LANGS.map(langLink).join('')}</div>
      </div>
    </div>
  </div>
</header>
<main id="main">
<div class="wrap">
${p.body}
</div>
</main>
<footer class="site-footer">
  <div class="wrap">
    <span>${t.footerData}</span>
    <span>${t.footerLicenseLine}</span>
    <nav class="footer-nav" aria-label="${esc(t.footerNavLabel)}">
      <a href="${helpPath(p.lang)}">${t.footerHelp}</a>
      <a href="${privacyPath(p.lang)}">${t.footerPrivacy}</a>
      <a href="${termsPath(p.lang)}">${t.footerTerms}</a>
      <a href="${licensingUrl(p.lang)}" target="_blank" rel="noopener">${t.footerLicensing}</a>
      <a href="${groupPath(p.lang)}">${t.footerGroup}</a>
      <a target="_blank" rel="noopener" href="https://github.com/CarregaErvilhas/OlhaOPosto">${t.footerCode}</a>
    </nav>
    <button class="linkbtn" type="button" data-install-open>${t.installOpen}</button>
  </div>
</footer>
<a class="to-top" href="#top" aria-label="${esc(t.toTop)}">${ICON_UP}</a>
${installMarkup(t, p.installDefer)}
</body>
</html>
`;
}

function copyRow(id: string, base: string, label: string): string {
  return `<div class="copy-row">
          <code id="${esc(id)}" data-base="${esc(base)}">${esc(base)}.jpg</code>
          <button type="button" class="copy" data-target="${esc(id)}" aria-label="${esc(label)}">${ICON_COPY}${ICON_CHECK}</button>
        </div>`;
}

// Text to copy as it is (no size suffix: no data-base).
export function tagRow(id: string, text: string, label: string): string {
  return `<div class="copy-row">
          <code id="${esc(id)}">${esc(text)}</code>
          <button type="button" class="copy" data-target="${esc(id)}" aria-label="${esc(label)}">${ICON_COPY}${ICON_CHECK}</button>
        </div>`;
}

// Progressive native <dialog> lightbox (public/site.js). Without JS, every
// gallery link still opens its photo or credit page directly.
export function lightboxMarkup(lang: Lang): string {
  const t = T[lang];
  const deed = `https://creativecommons.org/licenses/by-sa/4.0/deed.${lang === 'pt' ? 'pt' : 'en'}`;
  return `<dialog class="lightbox-dlg" id="photo-lightbox" closedby="any" aria-labelledby="lb-caption" data-by="${esc(t.photoBy)}" data-deed="${deed}">
  <div class="lb-head">
    <span class="lb-count" id="lb-count" aria-live="polite" aria-atomic="true"></span>
    <button type="button" class="lb-btn" id="lb-close" aria-label="${esc(t.lbClose)}">×</button>
  </div>
  <figure class="lb-stage">
    <img id="lb-img" src="" alt="">
    <figcaption id="lb-caption" class="lb-caption"></figcaption>
  </figure>
  <div class="lb-foot">
    <div class="lb-nav">
      <button type="button" class="button secondary compact" id="lb-prev">${t.lbPrev}</button>
      <button type="button" class="button secondary compact" id="lb-next">${t.lbNext}</button>
    </div>
    <div class="lb-links">
      <a id="lb-page" href="" hidden>${t.lbCredit}</a>
      <a id="lb-report" href="" rel="nofollow" hidden>${t.askRemoval}</a>
    </div>
  </div>
</dialog>`;
}

// The thumbnail of a socket's main photo, linked to its credit page.
function thumb(lang: Lang, compact: string, main: MainPhotos[string]): string {
  const page = main.photo_id ? photoPath(lang, main.photo_id) : '';
  const report = `${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(main.photo_id ?? compact)}`;
  const lb = main.photo_id
    ? ` data-lb-src="${lightboxPicture(compact, main)}" data-lb-credit="${esc(main.credit ?? BRAND)}" data-lb-page="${page}" data-lb-report="${report}" data-lb-alt="${esc(T[lang].socketAlt(compact))}"`
    : '';
  const img = `<img class="thumb" src="${shownPicture(compact, '.thumb', main.photo_id)}" alt="${esc(T[lang].creditAlt(compact))}" width="64" height="48" loading="lazy"${lb}>`;
  return page ? `<a href="${page}">${img}</a>` : img;
}

function socketItem(lang: Lang, stationId: string, p: PointRow, i: number, main?: MainPhotos[string], others: OwnPhoto[] = [], issueBadge = '', comments = false): string {
  const t = T[lang];
  // Its other photos, small, each linked to its credit page.
  const more = others.length
    ? `\n        <ul class="socket-more" role="list" aria-label="${esc(t.socketMore)}">${others.map((o, k) => {
        const page = photoPath(lang, o.id);
        const report = `${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(o.id)}`;
        return `<li><a href="${page}"><img src="${PANORAMAX_URL}/api/pictures/${encodeURIComponent(o.panoramax_id)}/thumb.jpg" alt="${esc(t.ownAlt(p.evse_id ?? p.point_id, k + 2))}" width="64" height="64" loading="lazy" referrerpolicy="no-referrer" data-lb-src="${PANORAMAX_URL}/api/pictures/${encodeURIComponent(o.panoramax_id)}/sd.jpg" data-lb-credit="${esc(o.credit ?? BRAND)}" data-lb-page="${page}" data-lb-report="${report}"></a></li>`;
      }).join('')}</ul>`
    : '';
  const anchor = p.evse_compact ? ` id="t-${esc(p.evse_compact)}"` : '';
  const meta = [plug(lang, p.connector), kw(lang, p.max_kw), p.dc ? 'DC' : 'AC'];
  if (p.status === 'missing_from_nap') meta.push(t.socketGone);
  const code = p.evse_id
    ? `<div class="code mono">${esc(p.evse_id)}</div>`
    : `<div class="code mono">${esc(p.point_id)}</div><div class="meta">${t.noEvse}</div>`;
  const link = p.evse_compact
    ? copyRow(`l-t${i}`, `${PICTURES}/${encodeURIComponent(p.evse_compact)}`, t.copySocket(p.evse_id ?? p.point_id))
      + `\n        <a class="send-socket" href="${uploadPath(lang)}?posto=${encodeURIComponent(stationId)}&amp;tomada=${encodeURIComponent(p.evse_compact)}">${main ? t.socketSendMore : t.socketSend}</a>`
    : '';
  // The comment form below with this socket chosen (src/comments.ts). nofollow:
  // the same page under another URL, for nobody but the person commenting.
  const comment = comments
    ? `\n        <a class="comment-socket" href="${stationPath(lang, stationId)}?tomada=${encodeURIComponent(p.point_id)}#comentarios" rel="nofollow">${t.socketComment}</a>`
    : '';
  return `<li class="socket"${anchor}>
      ${main && p.evse_compact
        ? thumb(lang, p.evse_compact, main)
        : `<div class="thumb" aria-hidden="true">${t.noPhoto}</div>`}
      <div class="info">
        ${code}
        <div class="meta">${esc(meta.filter(Boolean).join(' · '))}${issueBadge ? ` ${issueBadge}` : ''}</div>
        ${link}${comment}${more}
      </div>
    </li>`;
}

// The licence of our photos, linked to its deed in the page's language.
const ccBySa = (lang: Lang) =>
  `<a href="https://creativecommons.org/licenses/by-sa/4.0/deed.${lang === 'pt' ? 'pt' : 'en'}" rel="license noopener" target="_blank">CC BY-SA 4.0</a>`;

// A grid of our published photos, each with its credit and licence: the
// station galleries and the location page.
export function photoList<P extends { id: string; credit: string | null; panoramax_id: string }>(
  lang: Lang, photos: P[], alt: (p: P, i: number) => string,
): string {
  const t = T[lang];
  return `<ul class="external-list" role="list">
        ${photos.map((p, i) => {
          const page = photoPath(lang, p.id);
          const report = `${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(p.id)}`;
          return `<li>
          <figure class="external-photo">
            <a href="${page}"><img src="${PANORAMAX_URL}/api/pictures/${encodeURIComponent(p.panoramax_id)}/thumb.jpg" alt="${esc(alt(p, i))}" width="400" height="300" loading="lazy" referrerpolicy="no-referrer" data-lb-src="${PANORAMAX_URL}/api/pictures/${encodeURIComponent(p.panoramax_id)}/sd.jpg" data-lb-credit="${esc(p.credit ?? BRAND)}" data-lb-page="${page}" data-lb-report="${report}"></a>
            <figcaption><span>${t.photoBy} <a href="${page}"><span lang="">${esc(p.credit ?? BRAND)}</span></a> · ${ccBySa(lang)}</span></figcaption>
          </figure>
        </li>`;
        }).join('\n        ')}
      </ul>`;
}

// Our published photos that are not a main photo (all of them, for a station
// under construction): Panoramax's thumbnail, linked to each photo's credit page.
function ownGallery(lang: Lang, stationId: string, photos: OwnPhoto[], heading = T[lang].ownHeading, key = 'own', intro = ''): string {
  if (!photos.length) return '';
  const t = T[lang];
  return `<section class="external" aria-labelledby="${key}-h">
      <h2 id="${key}-h">${heading}</h2>${intro ? `\n      <p class="hint">${intro}</p>` : ''}
      ${photoList(lang, photos, (_, i) => t.ownAlt(stationId, i + 1))}
    </section>`;
}

// The state of a station, the same words for every source: to confirm, being built, or gone
// from the source its data comes from. Null: nothing to say.
type Stated = { source?: string | null; status: string; lifecycle?: string | null };
const gone = (s: Stated) => s.status !== 'active';
const sourceName = (lang: Lang, s: Stated) => T[lang].source[s.source ?? 'nap'] ?? T[lang].source.nap;
export function stateLabel(lang: Lang, s: Stated): string | null {
  const t = T[lang];
  if (unconfirmed(s)) return gone(s) ? t.unconfirmedGone : t.unconfirmed;
  if (underConstruction(s)) return gone(s) ? t.buildingGone : t.building;
  return gone(s) ? t.gone(sourceName(lang, s)) : null;
}
function stateNotice(lang: Lang, s: Stated): string | null {
  const t = T[lang];
  if (unconfirmed(s)) return gone(s) ? t.unconfirmedGoneNotice : t.unconfirmedNotice;
  if (underConstruction(s)) return gone(s) ? t.buildingGoneNotice : t.buildingNotice;
  if (goneButInService(s)) return t.goneInServiceNotice;
  return gone(s) ? t.goneNotice(sourceName(lang, s)) : null;
}

export interface StationFeedbackHtml {
  section: string;
  chip?: string;
  sockets?: Record<string, string>;
}

export function stationPage(
  lang: Lang, s: StationRow, points: PointRow[], mains: MainPhotos = {}, own: OwnPhoto[] = [],
  // The comments section, already rendered (src/comments.ts).
  comments = '',
  // The feedback section, chip and per-socket badges (src/feedback.ts).
  feedback?: StationFeedbackHtml,
): string {
  const t = T[lang];
  // The page is the same for every source: what shows depends on the data the
  // station has (sockets, photos, codes) and on its state, never on the source.
  const state = stateLabel(lang, s);
  const notice = stateNotice(lang, s);
  const main = mains[s.id];
  // Rating plates have their own gallery; the rest are photos of the station or a socket.
  const plates = own.filter((p) => p.kind === 'plate');
  const pics = own.filter((p) => p.kind !== 'plate');
  // No main photo to show: the photos it has go where that one would.
  const galleryAsMain = !main && pics.length > 0;
  const place = [s.address, s.municipality].filter(Boolean).join(', ');
  const subtitle = [s.name, place].filter(Boolean).join(' · ');
  const region = s.region ? REGIONS[lang][s.region] ?? s.region : null;
  const operator = s.operator ?? s.opc;
  const osm = s.osm_ref && OSM_ELEMENT.test(s.osm_ref)
    ? `<p>${t.osmLinked(`<code>${esc(s.osm_ref)}</code>`)}</p>
        <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/${esc(s.osm_ref)}">${t.osmView}</a>`
    : `<p>${t.osmNone}</p>
        <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${s.lat}&amp;mlon=${s.lon}#map=19/${s.lat}/${s.lon}">${t.osmMap}</a>`;
  const gmaps = Number.isFinite(s.lat) && Number.isFinite(s.lon)
    ? `<section class="card" id="gmaps">
      <h2>${t.gmapsTitle}</h2>
      <a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&amp;query=${s.lat},${s.lon}">${t.gmapsView}</a>
    </section>
    `
    : '';
  // Only the current main photo goes to OSM (Docs/plan.md, *OSM*): its tag and
  // the iD editor, by hand.
  const edit = osmEditUrl({ evse_compact: null, osm_ref: s.osm_ref, lat: s.lat, lon: s.lon });
  const osmAdd = main?.panoramax_id
    ? `
      <h3>${t.osmAddTitle}</h3>
      <p>${t.osmAddIntro}</p>
      <div class="label">${t.osmTag}</div>
      ${tagRow('osm-tag', `panoramax=${main.panoramax_id}`, t.copyTag)}
      <p><a class="button" target="_blank" rel="noopener" href="${esc(edit.url)}">${edit.element ? t.osmEditElement : t.osmEditPlace}</a></p>
      ${edit.element ? '' : `<p class="hint">${t.osmAddPlaceNote}</p>`}`
    : '';
  // The NAP dashboard only lists what the NAP publishes today; the Panoramax
  // viewer opens on a photo, so it only gets a link once there is one.
  const also = [
    s.status === 'active' && s.code && s.source !== 'osm' && !unconfirmed(s)
      ? `<li><a target="_blank" rel="noopener" href="${NAP_DASHBOARD}/?posto=${encodeURIComponent(s.code)}">${t.alsoNap}</a></li>`
      : '',
    main?.panoramax_id
      ? `<li><a target="_blank" rel="noopener" href="${PANORAMAX_URL}/viewer?focus=map&amp;map=19/${s.lat}/${s.lon}&amp;pic=${encodeURIComponent(main.panoramax_id)}&amp;lang=${lang}">${t.alsoPano}</a></li>`
      : '',
  ].filter(Boolean);
  // No photo of the station or its sockets yet, but its location has a main photo: its
  // thumbnail (the location's static link) under «Fica em», with its credit.
  const locationHref = s.location_id ? `${lang === 'pt' ? '/locais/' : '/en/locations/'}${encodeURIComponent(s.location_id)}` : '';
  const locationThumb = s.location_id && s.location_photo_id && !Object.keys(mains).length && !pics.length
    ? `
    <figure class="location-thumb">
      <a href="${locationHref}"><img src="${shownPicture(s.location_id, '.thumb', s.location_photo_id)}" alt="${esc(t.locationAlt(s.location_name ?? s.location_id))}" loading="lazy"></a>
      <figcaption>${t.photoBy} <a href="${photoPath(lang, s.location_photo_id)}"><span lang="">${esc(s.location_photo_credit ?? BRAND)}</span></a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.${lang === 'pt' ? 'pt' : 'en'}" rel="license noopener" target="_blank">CC BY-SA 4.0</a></figcaption>
    </figure>`
    : '';
  const codes = fromManual(s) ? [] : (s.codes ?? '').split(' ').filter(Boolean);
  const facts = [
    s.access === 'customers' ? t.customers : '',
    codes.length ? `${t.codes} ${codes.map((c) => `<code>${esc(c)}</code>`).join(', ')}` : '',
    fromManual(s) && s.codes ? `${t.reference} ${esc(s.codes)}` : '',
  ].filter(Boolean).map((f) => `\n      <p>${f}</p>`).join('');
  const source = fromLead(s)
    ? t.leadBy(`<a target="_blank" rel="noopener" href="${esc(LEADS.url)}">${nap(lang, LEADS.name)}</a>`, esc(LEADS.author))
    : sourceName(lang, s);
  // Third-party text, as written, with where it comes from beside it.
  const notes = s.notes
    ? `<section class="card" id="por-confirmar">
      <h2>${t.notesTitle}</h2>
      <ul class="plain-list">${s.notes.split('\n').map((n) => `<li>${nap(lang, n)}</li>`).join('')}</ul>
      <p class="hint">${t.sourceLine} ${source}</p>
    </section>
    `
    : '';
  const operatorData = [s.operator ? nap(lang, s.operator) : null, s.opc ? `(${esc(s.opc)})` : null].filter(Boolean).join(' ');
  const body = `<p class="operator">${operator ? nap(lang, operator) : t.unknownOperator}</p>
<div class="title-row">
  <div>
    <h1>${esc(s.id)}</h1>
    ${subtitle ? `<p class="subtitle">${nap(lang, subtitle)}</p>` : ''}
    ${s.location_id ? `<p class="subtitle">${t.atLocation} <a href="${locationHref}">${s.location_name ? nap(lang, s.location_name) : esc(s.location_id)}</a></p>` : ''}${locationThumb}
  </div>
  <div class="chips">
    ${state ? `<span class="chip warn">${state}</span>` : ''}
    ${points.length ? `<span class="chip">${t.sockets(points.length)}</span>` : ''}
    <span class="chip${main || pics.length ? ' ok' : ''}">${main || pics.length ? t.hasPhoto : t.noPhotos}</span>
    ${feedback?.chip ?? ''}
  </div>
</div>
${notice ? `<p class="notice">${notice}</p>\n` : ''}${manualPending(s) ? `<p class="notice">${t.pendingNotice}</p>\n` : ''}<div class="columns">
  <section class="photos">
    <h2 class="sr-only">${t.photosHeading}</h2>
    ${galleryAsMain ? ownGallery(lang, s.id, pics) : main
      ? `<figure class="main-photo">
      <a href="${shownPicture(s.id, '.full', main.photo_id)}" target="_blank" rel="noopener"><img src="${shownPicture(s.id, '', main.photo_id)}" alt="${esc(t.photoAlt(s.id))}" width="1024" height="768" fetchpriority="high" data-lb-src="${lightboxPicture(s.id, main)}" data-lb-credit="${esc(main.credit ?? BRAND)}" data-lb-page="${main.photo_id ? photoPath(lang, main.photo_id) : ''}" data-lb-report="${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(main.photo_id ?? s.id)}"></a>
      <figcaption>${t.photoBy} ${main.photo_id ? `<a href="${photoPath(lang, main.photo_id)}">` : ''}<span lang="">${esc(main.credit ?? BRAND)}</span>${main.photo_id ? '</a>' : ''} · <a href="https://creativecommons.org/licenses/by-sa/4.0/deed.${lang === 'pt' ? 'pt' : 'en'}" rel="license noopener" target="_blank">CC BY-SA 4.0</a> · <a href="${lang === 'pt' ? '/report' : '/en/report'}?alvo=${encodeURIComponent(s.id)}" rel="nofollow">${t.askRemoval}</a></figcaption>
    </figure>`
      : `<div class="empty-photo">
      ${ICON_CAMERA}
      <strong>${t.emptyTitle}</strong>
      <a href="${uploadPath(lang)}?posto=${encodeURIComponent(s.id)}">${t.emptySend}</a>
    </div>`}
    ${main || galleryAsMain ? `<p><a href="${uploadPath(lang)}?posto=${encodeURIComponent(s.id)}">${t.sendMore}</a></p>` : ''}
    <p class="hint">${t.hint}</p>
    ${galleryAsMain ? '' : ownGallery(lang, s.id, pics.filter((p) => !p.evse_compact), t.moreHeading, 'more')}
    ${ownGallery(lang, s.id, plates, t.platesHeading, 'plates', t.platesIntro)}
    <p class="mod-link" hidden><a href="${stationAdminPath(lang, s.id)}">${t.moderate}</a></p>
  </section>
  <div class="side">
    ${notes}<section class="card">
      <h2>${t.socketsTitle}</h2>
      ${points.length ? `<p>${t.socketsIntro}</p>
      <ul class="sockets" role="list">
    ${points.map((p, i) => socketItem(lang, s.id, p, i, p.evse_compact ? mains[p.evse_compact] : undefined, pics.filter((o) => p.evse_compact && o.evse_compact === p.evse_compact), feedback?.sockets?.[p.point_id] ?? '', Boolean(comments))).join('\n    ')}
      </ul>` : `<p class="muted">${t.noSockets}</p>`}
    </section>
    <section class="card">
      <h2>${t.linksTitle}</h2>
      <p>${t.linksIntro}</p>
      <div class="sizes" role="group" aria-label="${t.size}">
        <button type="button" data-size="thumb" aria-pressed="false">400 px</button>
        <button type="button" data-size="main" aria-pressed="true">1024 px</button>
        <button type="button" data-size="full" aria-pressed="false">2048 px</button>
      </div>
      <div class="links">
        <div>
          <div class="label">${t.stationLabel}</div>
          ${copyRow('l-s', `${PICTURES}/${encodeURIComponent(s.id)}`, t.copyStation)}
        </div>
      </div>
      <p class="muted">${t.linksLicense}</p>
      <p id="copy-status" class="sr-only" role="status" data-copied="${esc(t.copied)}" data-failed="${esc(t.copyFailed)}"></p>
    </section>
    <section class="card" id="osm">
      <h2>${t.osmTitle}</h2>
      ${osm}${osmAdd}
    </section>
    ${gmaps}${also.length ? `<section class="card">
      <h2>${t.alsoTitle}</h2>
      <ul class="also" role="list">
        ${also.join('\n        ')}
      </ul>
    </section>
    ` : ''}<section class="card">
      <h2>${t.dataTitle}</h2>
      <p>${operatorData}${region ? `${operatorData ? ' · ' : ''}${esc(region)}` : ''}</p>
      <p>${t.sourceLine} ${source}</p>${facts}
      <a target="_blank" rel="noopener" href="/api/v1/stations/${encodeURIComponent(s.id)}">${t.dataJson}</a>
    </section>
  </div>
</div>${feedback?.section ? `\n${feedback.section}` : ''}${comments ? `\n${comments}` : ''}\n${lightboxMarkup(lang)}`;
  return layout({
    lang,
    title: `${s.id}${s.name ? ` · ${s.name}` : ''} · ${BRAND}`,
    description: unconfirmed(s) ? notice ?? '' : t.stationDesc(s.id, s.operator, s.municipality),
    // There may be no charger: nobody should find it in a search engine as one.
    noindex: unconfirmed(s),
    path: stationPath(lang, s.id),
    alternates: { pt: stationPath('pt', s.id), en: stationPath('en', s.id) },
    body,
    script: true,
    module: feedback?.section ? '/feedback.js' : undefined,
    image: main
      ? { url: shownPicture(s.id, '', main.photo_id), alt: `${t.photoAlt(s.id)} · © ${main.credit ?? BRAND}, CC BY-SA 4.0` }
      : undefined,
  });
}

export function evseChoicePage(lang: Lang, code: string, matches: EvseMatch[]): string {
  const t = T[lang];
  const items = matches.map((m) =>
    `<li><a href="${stationPath(lang, m.station_id)}${socketAnchor(m.evse_compact)}">${esc(m.station_id)}</a>` +
    `${m.name ? ` · ${nap(lang, m.name)}` : ''}${m.operator ? ` · ${nap(lang, m.operator)}` : ''}</li>`).join('\n  ');
  return layout({
    lang,
    title: `${t.choiceTitle(code)} · ${BRAND}`,
    description: t.choiceDesc(code),
    // A list of links to the real pages: no use in a search index.
    noindex: true,
    alternates: { pt: socketPath('pt', code), en: socketPath('en', code) },
    body: `<div class="page-msg">
<h1>${t.choiceH1}</h1>
<p>${t.choiceText(`<code>${esc(code)}</code>`, matches.length)}</p>
<ul class="plain-list">
  ${items}
</ul>
</div>`,
  });
}

export function notFoundPage(lang: Lang, what: string): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.notFound} · ${BRAND}`,
    description: t.notFoundDesc,
    noindex: true,
    body: `<div class="page-msg">
<h1>${t.notFound}</h1>
<p>${esc(what)}</p>
<p><a href="${homePath(lang)}">${t.back}</a></p>
</div>`,
  });
}

// Friendly branded 503 page shown instead of Cloudflare's Error 1101 when D1
// hits its daily free-tier cap (or is briefly unreachable). Points visitors to
// the D1-free map on the home page and, when a station/location code was asked,
// links straight to its static R2 main photo.
export function unavailablePage(lang: Lang, opts: { quota?: boolean; target?: string } = {}): string {
  const t = T[lang];
  const heading = opts.quota ? t.unavailableQuotaTitle : t.unavailableTitle;
  const staticUrl = opts.target ? `${PICTURES}/${encodeURIComponent(opts.target)}.jpg` : null;
  const staticPart = staticUrl
    ? `<p>${t.unavailableStaticPhoto} <a class="mono" href="${staticUrl}">${esc(opts.target!)}</a></p>`
    : '';
  return layout({
    lang,
    title: `${heading} · ${BRAND}`,
    description: t.unavailableDesc,
    noindex: true,
    body: `<div class="page-msg">
<h1>${heading}</h1>
<p class="notice" role="status">${opts.quota ? t.unavailableQuota : t.unavailableGeneric}</p>
<p><a class="button" href="${homePath(lang)}">${t.unavailableMapCta}</a></p>
<p class="hint">${t.unavailableMapHint}</p>
${staticPart}
</div>`,
  });
}

// The admin lists, each with what came in since the bell was last cleared,
// and the button that clears it (src/alerts.ts). #alertas is where the bell
// in the header points.
type StaffLabel = 'moderationQueue' | 'manageUsers' | 'takedowns' | 'withoutMain' | 'missingStations' | 'manualStations' | 'commentsQueue' | 'placePhotos' | 'changedLocations';

const STAFF_ICONS: Record<StaffLabel, string> = {
  moderationQueue: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
  withoutMain: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  commentsQueue: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  takedowns: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>',
  placePhotos: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>',
  missingStations: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>',
  manualStations: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z"/><line x1="9" y1="10" x2="15" y2="10"/><line x1="12" y1="7" x2="12" y2="13"/></svg>',
  changedLocations: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>',
  manageUsers: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
};

const TRIAGE_LINKS: [AlertKind, Record<Lang, string>, StaffLabel][] = [
  ['queue', { pt: '/admin/fila', en: '/en/admin/queue' }, 'moderationQueue'],
  ['noMain', { pt: '/admin/sem-principal', en: '/en/admin/no-main' }, 'withoutMain'],
  ['comments', { pt: '/admin/comentarios', en: '/en/admin/comments' }, 'commentsQueue'],
  ['takedowns', { pt: '/admin/remocoes', en: '/en/admin/takedowns' }, 'takedowns'],
];

const CATALOGUE_LINKS: [AlertKind | null, Record<Lang, string>, StaffLabel][] = [
  [null, { pt: '/admin/fotos', en: '/en/admin/photos' }, 'placePhotos'],
  ['missing', { pt: '/admin/postos-fora-do-nap', en: '/en/admin/stations-missing' }, 'missingStations'],
  ['manual', { pt: '/admin/postos-manuais', en: '/en/admin/manual-stations' }, 'manualStations'],
  [null, { pt: '/admin/locais-mudados', en: '/en/admin/changed-locations' }, 'changedLocations'],
];

function hubItem(lang: Lang, kind: AlertKind | null, href: string, label: StaffLabel, alerts?: AlertCounts): string {
  const t = T[lang];
  const n = kind ? (alerts?.[kind] ?? 0) : 0;
  const badge = n ? `<span class="alert-badge">${t.alertsNew(n)}</span>` : '';
  return `<a class="hub-item${n ? ' has-alert' : ''}" href="${href}">
    <span class="hub-icon">${STAFF_ICONS[label]}</span>
    <span class="hub-text">
      <strong>${t[label]}</strong>
      <span>${t.staffDesc[label] ?? ''}</span>
    </span>
    ${badge}
    <span class="hub-chev" aria-hidden="true">›</span>
  </a>`;
}

function staffLinks(lang: Lang, alerts?: AlertCounts): string {
  const t = T[lang];
  const total = alerts ? Object.values(alerts).reduce((a, b) => a + b, 0) : 0;
  const usersN = alerts?.users ?? 0;
  const usersBadge = usersN ? ` <span class="alert-badge">${t.alertsNew(usersN)}</span>` : '';
  const summary = total
    ? `<span class="alerts-summary">${t.hubAlertsSummary(total)}</span>`
    : '';
  const clear = total
    ? `<form method="post" action="/conta/acao" class="hub-clear"><input type="hidden" name="lang" value="${lang}"><input type="hidden" name="action" value="clear_alerts"><button type="submit" class="button secondary compact" title="${esc(t.alertsSince(total))}">${t.alertsClear}</button></form>`
    : `<span class="hint">${t.alertsNone}</span>`;

  return `<section id="alertas" class="card mod-hub" aria-labelledby="h-mod-hub">
  <div class="mod-hub-head">
    <div class="mod-hub-title">
      <h2 id="h-mod-hub">${t.hubTitle}</h2>
      ${summary}
    </div>
    ${clear}
  </div>
  <div class="mod-hub-body">
    <h3 class="hub-group-label">${t.hubTriage}</h3>
    <div class="hub-grid">
      ${TRIAGE_LINKS.map(([kind, href, label]) => hubItem(lang, kind, href[lang], label, alerts)).join('\n      ')}
    </div>
    <h3 class="hub-group-label">${t.hubCatalogue}</h3>
    <div class="hub-grid cols-3">
      ${CATALOGUE_LINKS.map(([kind, href, label]) => hubItem(lang, kind, href[lang], label, alerts)).join('\n      ')}
    </div>
    <div class="hub-foot">
      <a class="button secondary compact" href="${lang === 'pt' ? '/admin/utilizadores' : '/en/admin/users'}">${STAFF_ICONS.manageUsers}<span>${t.manageUsers}${usersBadge}</span></a>
      <a class="button ghost compact" href="${manualPath(lang)}">${t.manual}</a>
    </div>
  </div>
</section>`;
}

export interface AccountView {
  name: string;
  role: string;
}

// The only page that knows who is signed in. It is never cached, so the
// station and search pages can stay public and cacheable.
export function accountPage(
  lang: Lang,
  // sections: the signed-in parts that need D1 (points, tokens), from src/account.ts.
  // alerts: what came in since the bell was last cleared (src/alerts.ts), moderators and admins only.
  p: { user: AccountView | null; enabled: boolean; error?: string; sections?: string; alerts?: AlertCounts },
): string {
  const t = T[lang];
  const here = accountPath(lang);
  const err = p.error ? t.loginErrors[p.error] : undefined;
  const errHtml = err ? `<p class="notice" role="alert">${esc(err)}</p>` : '';
  if (p.user) {
    const initial = esc(p.user.name.trim().charAt(0).toUpperCase() || '?');
    const roleText = esc(t.roles[p.user.role] ?? p.user.role);
    const body = `<div class="account-page">
  <h1 class="sr-only">${t.accountTitle}</h1>
  ${errHtml}
  <section class="card account-hero" aria-label="${esc(t.accountTitle)}">
    <div class="account-identity">
      <div class="account-avatar" aria-hidden="true">${initial}</div>
      <div class="account-who">
        <div class="account-name"><strong lang="">${esc(p.user.name)}</strong> <span class="chip ok">${roleText}</span></div>
        <p class="hint">${t.signedIn} <strong lang="">${esc(p.user.name)}</strong> · ${t.roleLabel} ${roleText}</p>
      </div>
    </div>
    <div class="account-quick">
      <a class="button compact" href="${uploadPath(lang)}">${ICON_PLUS}<span>${t.uploadLink}</span></a>
      <a class="button secondary compact" href="${lang === 'pt' ? '/conta/envios' : '/en/account/uploads'}">${t.myUploads}</a>
      <a class="button secondary compact" href="${lang === 'pt' ? '/conta/comentarios' : '/en/account/comments'}">${t.myComments}</a>
      <a class="button secondary compact" href="${lang === 'pt' ? '/conta/avaliacoes' : '/en/account/feedback'}">${t.myFeedback}</a>
    </div>
  </section>
  ${p.user.role === 'moderator' || p.user.role === 'admin' ? staffLinks(lang, p.alerts) : ''}
  ${p.sections ?? ''}
  <form method="post" action="/auth/logout?next=${encodeURIComponent(here)}" class="account-logout">
    <button type="submit" class="button secondary">${t.logout}</button>
  </form>
</div>`;
    return layout({
      lang,
      title: `${t.accountTitle} · ${BRAND}`,
      description: t.accountDesc,
      noindex: true,
      switchTo: { pt: accountPath('pt'), en: accountPath('en') },
      body,
    });
  }
  const parts: string[] = [`<h1>${t.accountTitle}</h1>`];
  if (errHtml) parts.push(errHtml);
  if (p.enabled) {
    // A link, not a form: the CSP's form-action 'self' would block the
    // redirect to openstreetmap.org that follows a form submission.
    parts.push(
      `<p>${t.loginIntro} <a href="${privacyPath(lang)}">${t.privacyLink}</a></p>`,
      `<p><a class="button" href="/auth/osm/login?next=${encodeURIComponent(here)}">${t.loginButton}</a></p>`,
    );
  } else {
    parts.push(`<p>${t.loginOff}</p>`);
  }
  return layout({
    lang,
    title: `${t.accountTitle} · ${BRAND}`,
    description: t.accountDesc,
    noindex: true,
    switchTo: { pt: accountPath('pt'), en: accountPath('en') },
    body: `<div class="page-msg">\n${parts.join('\n')}\n</div>`,
  });
}

// The search box: a plain GET form, so it works without JavaScript.
function searchForm(lang: Lang, q = '', notice = ''): string {
  const t = T[lang];
  return `<form class="search" action="${searchPath(lang)}" method="get" role="search">
  <label for="q">${t.searchLabel}</label>
  <div class="search-row">
    <input id="q" name="q" type="search" value="${esc(q)}" required minlength="2" maxlength="${MAX_QUERY}"
      autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-describedby="q-hint">
    <button type="submit">${t.searchButton}</button>
  </div>
  <p id="q-hint" class="hint">${t.searchHint}${notice}</p>
</form>`;
}

// Thumbnails from Panoramax (the static links are the main photo's, which may
// not be the new one), each linked to its credit page, with the authors named.
function recentList(lang: Lang, stations: RecentStation[]): string {
  if (!stations.length) return '';
  const t = T[lang];
  return `
<section class="recent" aria-labelledby="recent-h">
<h2 id="recent-h">${t.homeRecent}</h2>
<ul role="list">
${stations.map((s) => {
    const line = [s.name, s.municipality].filter(Boolean).join(' · ');
    const authors = [...new Set(s.photos.map((p) => p.credit ?? BRAND))];
    const state = stateLabel(lang, s);
    const chip = state ? ` <span class="chip warn">${state}</span>` : '';
    return `<li>
  <a class="mono" href="${stationPath(lang, s.id)}">${esc(s.id)}</a>${chip}
  ${line ? `<div>${nap(lang, line)}</div>` : ''}
  <ul class="recent-photos" role="list">${s.photos.map((p, i) => `<li><a href="${photoPath(lang, p.id)}"><img src="${PANORAMAX_URL}/api/pictures/${encodeURIComponent(p.panoramax_id)}/thumb.jpg" alt="${esc(t.ownAlt(s.id, i + 1))}" width="72" height="72" loading="lazy" referrerpolicy="no-referrer"></a></li>`).join('')}</ul>
  <div class="meta">${t.photoBy} ${authors.map((a) => `<span lang="">${esc(a)}</span>`).join(', ')} · ${ccBySa(lang)}</div>
</li>`;
  }).join('\n')}
</ul>
</section>`;
}

export function homePage(lang: Lang, recent: RecentStation[] = [], lightMode: false | 'quota' | 'down' = false, stats: HomeStats | null = null): string {
  const t = T[lang];
  const notice = lightMode ? `<p class="notice" role="status">${lightMode === 'quota' ? t.homeLightNotice : t.homeLightDown}</p>\n` : '';
  return layout({
    lang,
    title: t.homeTitle,
    description: t.homeDesc,
    path: homePath(lang),
    alternates: { pt: homePath('pt'), en: homePath('en') },
    module: '/homemap.js',
    body: `<div class="page-msg">
<h1>${t.homeH1}</h1>
${notice}<p>${t.homeText}</p>
${searchForm(lang, '', searchNotice(lang))}
<p>${t.homeExample} <a href="${stationPath(lang, 'EZC-AMD-00051')}">${t.homeExampleLink}</a>.</p>
</div>
${homeMap(lang, recentList(lang, recent), stats)}
<div class="page-msg">
<p>${t.homeApi} <code>/api/v1/stations?q=</code>, <code>/api/v1/stations/{id}</code> ${t.and} <code>/api/v1/evses/{evse}</code>.</p>
<p><a href="${withoutPhotoPath(lang)}">${t.homeNoPhoto}</a> · <a href="${rankingPath(lang)}">${lang === 'pt' ? 'Ranking de contribuidores' : 'Contributor ranking'}</a></p>
</div>`,
  });
}

function resultItem(lang: Lang, r: SearchRow): string {
  const t = T[lang];
  const place = [r.address, r.municipality].filter(Boolean).join(', ');
  const line = [r.name, place].filter(Boolean).join(' · ');
  return `<li class="result">
    <a class="result-link" href="${stationPath(lang, r.id)}"><span class="mono">${esc(r.id)}</span>${line ? `<span class="result-name">${nap(lang, line)}</span>` : ''}</a>
    <div class="meta">${[r.operator ? nap(lang, r.operator) : t.unknownOperator, stateLabel(lang, r)].filter(Boolean).join(' · ')}</div>
  </li>`;
}

// A location (hub or station area) in the results: its name links to its
// page, the kicker says it is a location and not a station, and the id is
// there for whoever looks for the code.
function locationItem(lang: Lang, l: LocationHit): string {
  const t = T[lang];
  const place = [l.address, l.municipality].filter(Boolean).join(', ');
  const name = l.name ? nap(lang, l.name) : place ? nap(lang, place) : t.locationUnnamed;
  const line = l.name && place ? `<div>${nap(lang, place)}</div>` : '';
  const hub = l.hub_id ? ` · ${t.locationPartOf} <a href="${locationPath(lang, l.hub_id)}">${l.hub_name ? nap(lang, l.hub_name) : esc(l.hub_id)}</a>` : '';
  return `<li class="result result-location">
    <span class="chip">${l.level === 'hub' ? t.locationHub : t.locationArea}</span>
    <a href="${locationPath(lang, l.id)}">${name}</a>
    ${line}
    <div class="meta"><span class="mono">${esc(l.id)}</span>${hub}</div>
  </li>`;
}

// q is what the person typed (already trimmed); results is null when q had no
// searchable word. Locations, when any match, come first in their own list.
// Not indexed: a search page is a list of links to the real ones.
export function searchPage(
  lang: Lang, q: string, results: SearchRow[] | null, limit: number,
  locations: LocationHit[] = [], locationLimit = limit,
): string {
  const t = T[lang];
  const query = (l: Lang) => (q ? `${searchPath(l)}?q=${encodeURIComponent(q)}` : searchPath(l));
  let body: string;
  if (results === null) {
    body = q ? `<p>${t.tooShort}</p>` : '';
  } else if (results.length === 0 && locations.length === 0) {
    body = `<p>${t.noResults(esc(q))}</p>\n<p>${t.noResultsTip}</p>`;
  } else {
    const capped = results.length >= limit;
    const stations = results.length
      ? `<p>${capped ? t.resultsTop(limit, esc(q)) : t.results(results.length, esc(q))}</p>
<ul class="results" role="list">
  ${results.map((r) => resultItem(lang, r)).join('\n  ')}
</ul>${capped ? `\n<p class="hint">${t.resultsCapped()}</p>` : ''}`
      : `<p>${t.noStations(esc(q))}</p>`;
    if (!locations.length) {
      body = stations;
    } else {
      const locCapped = locations.length >= locationLimit;
      body = `<section aria-labelledby="loc-h">
<h2 id="loc-h">${t.locationsH2}</h2>
<p>${locCapped ? t.locationsTop(locationLimit, esc(q)) : t.locationsFound(locations.length, esc(q))}</p>
<ul class="results" role="list">
  ${locations.map((l) => locationItem(lang, l)).join('\n  ')}
</ul>
</section>
<section aria-labelledby="st-h">
<h2 id="st-h">${t.stationsH2}</h2>
${stations}
</section>`;
    }
  }
  return layout({
    lang,
    title: `${q ? t.searchTitle(q) : t.searchH1} · ${BRAND}`,
    description: t.searchDesc,
    noindex: true,
    switchTo: { pt: query('pt'), en: query('en') },
    body: `<div class="page-msg">
<h1>${t.searchH1}</h1>
${searchForm(lang, q)}
${body}
<p class="hint"><a href="${lang === 'pt' ? '/postos/adicionar' : '/en/stations/add'}${q ? `?nome=${encodeURIComponent(q)}` : ''}">${t.addMissing}</a></p>
</div>`,
  });
}

const MEDAL_NAMES: Record<Lang, Record<Medal, string>> = {
  pt: { gold: 'Ouro', silver: 'Prata', bronze: 'Bronze' },
  en: { gold: 'Gold', silver: 'Silver', bronze: 'Bronze' },
};

export const medalBadge = (lang: Lang, m: Medal | null) =>
  m ? `<span class="medal medal-${m}">${MEDAL_NAMES[lang][m]}</span>` : '';

const RANKING_T = {
  pt: {
    month: 'Ranking do mês', all: 'Ranking de sempre', seeAll: 'Ver de sempre', seeMonth: 'Ver do mês',
    desc: `Quem mais contribuiu com fotos de postos para o ${BRAND}.`,
    empty: 'Ainda não há pontos.',
    cols: ['#', 'Nome', 'Medalha', 'Fotos', 'Pontos'],
    caption: (p: string) => `${p}: os 50 primeiros`,
    rulesH: 'Como se ganham pontos',
    rules: [
      `${POINTS.approved} ponto por foto aprovada.`,
      `+${POINTS.first_photo} pela primeira foto de um posto ou de uma tomada.`,
      `+${POINTS.refresh} por substituir uma foto principal com mais de 12 meses.`,
      `Várias fotos tuas do mesmo posto ou tomada em ${SAME_TARGET_DAYS} dias contam uma vez.`,
      `Medalhas pelo total de sempre: bronze com ${MEDALS[2].min} pontos, prata com ${MEDALS[1].min}, ouro com ${MEDALS[0].min}. Não há prémios.`,
    ],
    optOut: 'Podes sair do ranking na tua conta; as fotos continuam a contar pontos.',
  },
  en: {
    month: "This month's ranking", all: 'All-time ranking', seeAll: 'All-time', seeMonth: 'This month',
    desc: `Who has contributed the most station photos to ${BRAND}.`,
    empty: 'No points yet.',
    cols: ['#', 'Name', 'Medal', 'Photos', 'Points'],
    caption: (p: string) => `${p}: top 50`,
    rulesH: 'How points are earned',
    rules: [
      `${POINTS.approved} point per approved photo.`,
      `+${POINTS.first_photo} for the first photo of a station or socket.`,
      `+${POINTS.refresh} for replacing a main photo older than 12 months.`,
      `Several photos of yours of the same station or socket within ${SAME_TARGET_DAYS} days count once.`,
      `Medals from the all-time total: bronze at ${MEDALS[2].min} points, silver at ${MEDALS[1].min}, gold at ${MEDALS[0].min}. There are no prizes.`,
    ],
    optOut: 'You can leave the ranking from your account; your photos still earn points.',
  },
};

export function rankingPage(lang: Lang, period: 'month' | 'all', rows: RankingRow[]): string {
  const t = RANKING_T[lang];
  const h1 = period === 'month' ? t.month : t.all;
  const other = period === 'month' ? 'all' : 'month';
  const [cRank, cName, cMedal, cPhotos, cPoints] = t.cols;
  const table = rows.length === 0
    ? `<p>${t.empty}</p>`
    : `<div class="table-wrap"><table class="ranking">
<caption class="sr-only">${esc(t.caption(h1))}</caption>
<thead><tr><th scope="col">${cRank}</th><th scope="col">${cName}</th><th scope="col">${cMedal}</th><th scope="col" class="num">${cPhotos}</th><th scope="col" class="num">${cPoints}</th></tr></thead>
<tbody>
${rows.map((r, i) => `<tr><td>${i + 1}</td><th scope="row" lang="">${esc(r.name)}</th><td>${medalBadge(lang, r.medal)}</td><td class="num">${r.photos}</td><td class="num">${r.points}</td></tr>`).join('\n')}
</tbody>
</table></div>`;
  const switchTo = { pt: `${rankingPath('pt')}?period=${period}`, en: `${rankingPath('en')}?period=${period}` };
  return layout({
    lang,
    title: `${h1} · ${BRAND}`,
    description: t.desc,
    path: `${rankingPath(lang)}?period=${period}`,
    alternates: switchTo,
    body: `<div class="page-msg">
<h1>${h1}</h1>
<p><a href="${rankingPath(lang)}?period=${other}">${period === 'month' ? t.seeAll : t.seeMonth}</a></p>
${table}
<h2>${t.rulesH}</h2>
<ul>${t.rules.map((r) => `<li>${r}</li>`).join('')}</ul>
<p class="hint">${t.optOut} <a href="${accountPath(lang)}">${lang === 'pt' ? 'Conta' : 'Account'}</a>.</p>
</div>`,
  });
}
