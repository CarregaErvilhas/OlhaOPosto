// The upload page. Everything that touches the photo runs in the browser
// (public/upload.js): the original and its EXIF never reach the server. This
// file only renders the form and the messages the script needs. Until uploads
// open (src/photos.ts), the page prepares the photo and stops there.
import { BRAND, CONNECTORS, accountPath, esc, helpPath, layout, privacyPath, termsPath, uploadPath, withoutPhotoPath, type AccountView, type Lang } from './pages.ts';
import { uploadsPath } from './uploads.ts';
import { CATEGORY, MOVABLE, PARTS, PART_HINT, PART_NAME, categoryIcon, type Category } from './categories.ts';
import { LOCATION_ID } from './locations.ts';
import { MAX_STATION_NAME, MAX_STATION_REF, editNewStationPath, type ManualStationInput } from './addstation.ts';
import { FAR_M } from './types.ts';

// The URL the photos will get, for the "Link:" line.
const PICTURES_HOST = 'pictures.ocarroeletrico.com';

// The editor of the areas to blur (public/zones.js), the same here and on the
// page that blurs a published photo (src/blur.ts).
const ZOOM = {
  pt: {
    tools: 'Ampliação da foto', out: 'Reduzir', in: 'Ampliar', fit: 'Foto inteira',
    frame: 'Foto e zonas. Ampliada, a foto move-se com as setas.',
    hint: 'Para as caras e matrículas pequenas, amplia: com os botões, com dois dedos na foto ou com Ctrl (ou Cmd) e a roda do rato. Ampliada, arrasta a foto para a mover; enquanto desenhas uma zona, move-a com dois dedos. Com o teclado, + e - na foto ou numa zona ampliam e reduzem, e 0 mostra a foto inteira.',
    js: { zoomLevel: '{n}×', zoomSay: 'Ampliação: {n} vezes', zoomWhole: 'Foto inteira à vista' },
  },
  en: {
    tools: 'Photo zoom', out: 'Zoom out', in: 'Zoom in', fit: 'Whole photo',
    frame: 'Photo and areas. When enlarged, the arrow keys move the photo.',
    hint: 'For small faces and number plates, zoom in: with the buttons, with two fingers on the photo, or with Ctrl (or Cmd) and the mouse wheel. When enlarged, drag the photo to move it; while you are drawing an area, move it with two fingers. With the keyboard, + and - on the photo or on an area zoom in and out, and 0 shows the whole photo.',
    js: { zoomLevel: '{n}×', zoomSay: 'Zoom: {n} times', zoomWhole: 'Whole photo in view' },
  },
};
export const zoomHint = (lang: Lang) => ZOOM[lang].hint;
export const zoomMessages = (lang: Lang) => ZOOM[lang].js;

// What the search for faces and number plates says (foundText in
// public/detect.js) and what it calls the areas it suggests.
const SEARCH = {
  pt: {
    zoneFace: 'Cara? {n}', zonePlate: 'Matrícula? {n}',
    search: {
      detected: 'Zonas sugeridas, já desfocadas: {what}.',
      detectedNone: 'Não foi encontrado nada para desfocar.',
      one: { face: '1 cara', plate: '1 matrícula' }, many: { face: '{n} caras', plate: '{n} matrículas' }, and: ' e ',
      failed: {
        face: 'A procura de caras não funcionou neste dispositivo: marca-as tu.',
        plate: 'A procura de matrículas não funcionou neste dispositivo: marca-as tu.',
      },
      detectCheck: 'A procura pode falhar: confirma a foto toda, desliga o que não for cara nem matrícula e marca o que faltar.',
    },
  },
  en: {
    zoneFace: 'Face? {n}', zonePlate: 'Number plate? {n}',
    search: {
      detected: 'Suggested areas, already blurred: {what}.',
      detectedNone: 'Nothing to blur was found.',
      one: { face: '1 face', plate: '1 number plate' }, many: { face: '{n} faces', plate: '{n} number plates' }, and: ' and ',
      failed: {
        face: 'The search for faces did not work on this device: mark them yourself.',
        plate: 'The search for number plates did not work on this device: mark them yourself.',
      },
      detectCheck: 'The search can miss some: check the whole photo, turn off anything that is not a face or a number plate, and mark what is missing.',
    },
  },
};
export const searchMessages = (lang: Lang) => SEARCH[lang];

/** The photo with its areas, and the buttons that enlarge it. */
export function zoneStage(lang: Lang, preview: string): string {
  const t = ZOOM[lang];
  return `<div class="stage" id="stage">
  <div class="stage-frame" role="group" aria-label="${esc(t.frame)}">
    <div class="stage-photo">
      <canvas id="preview" role="img" aria-label="${esc(preview)}"></canvas>
      <div class="zones" id="zones"></div>
    </div>
  </div>
</div>
<div class="zoom-tools" id="zoom" role="group" aria-label="${esc(t.tools)}">
  <button type="button" class="button secondary" data-zoom="out" aria-label="${esc(t.out)}" title="${esc(t.out)}" aria-disabled="true"><span aria-hidden="true">−</span></button>
  <span class="zoom-level" aria-hidden="true">1×</span>
  <button type="button" class="button secondary" data-zoom="in" aria-label="${esc(t.in)}" title="${esc(t.in)}"><span aria-hidden="true">+</span></button>
  <button type="button" class="button secondary" data-zoom="fit" aria-disabled="true">${t.fit}</button>
  <span class="sr-only" role="status"></span>
</div>`;
}

const T = {
  pt: {
    title: 'Enviar fotos',
    desc: `Enviar fotos de postos de carregamento para o ${BRAND}.`,
    intro: 'A foto é lida, desfocada e limpa no teu dispositivo. O original nunca é enviado.',
    needPhoto: 'Não sabes que posto fotografar?',
    needPhotoLink: 'Vê os postos que ainda não têm foto',
    help: 'Primeira vez? O guia explica cada passo, as categorias e o que acontece depois:',
    helpLink: 'Ajuda',
    off: 'O envio de fotos ainda não está aberto.',
    login: 'Para enviar fotos, inicia sessão com a tua conta OpenStreetMap.',
    loginButton: 'Iniciar sessão com o OpenStreetMap',
    privacyLink: 'Como tratamos os dados.',
    signedIn: 'Sessão iniciada como',
    account: 'Conta',
    building: 'Ainda em construção: a página prepara a foto, mas o envio ainda não está ligado. Nada sai do teu dispositivo.',
    moderated: 'Cada foto passa pela moderação antes de aparecer.',
    moderatedTrusted: `As tuas fotos aparecem logo, sem moderação. Só esperam por um moderador se o GPS da foto indicar mais de ${FAR_M} m do posto, ou se o posto não estiver ativo.`,
    moderatedStaff: 'As tuas fotos aparecem logo, sem moderação.',
    noScript: 'Esta página precisa de JavaScript: a foto é tratada no teu dispositivo, não no servidor.',
    loadFailed: 'Não foi possível abrir o formulário de envio. Verifica a ligação, ou experimenta um browser mais recente.',
    retry: 'Tentar de novo',
    stepPhoto: '2 · Foto',
    photoLabel: 'Escolher a foto',
    photoProgress: 'Progresso da leitura da foto',
    photoHint: 'JPEG, PNG ou HEIC, até 40 MB. Podes escolher várias, de uma vez ou aos poucos: preenches uma de cada vez, cada uma com o seu sítio, e envias juntas as que estiverem prontas. Se ainda não escolheste o sítio e a foto tiver GPS, mostramos os que estão perto.',
    dropHint: 'Ou arrasta as fotos para aqui.',
    stepCategory: '3 · O que mostra',
    categoryLegend: 'O que mostra esta foto?',
    stepPlace: '1 · Sítio',
    placeLegend: 'De que é a foto?',
    placeStation: 'Posto',
    placeStationHint: 'Um carregador: inteiro, uma tomada ou a chapa.',
    changePlace: 'Mudar de sítio',
    nearPhoto: 'Ver o que está perto da foto',
    resultsLabel: 'Resultados',
    searchButton: 'Procurar',
    addMissing: 'Não encontras o posto? Adicionar posto em falta',
    newStationBanner: 'Novo posto por criar:',
    newStationBannerHint: 'Só é criado quando enviares a foto. Se saíres sem enviar, o posto é descartado.',
    newStationEdit: 'Editar dados',
    newStationDiscard: 'Descartar',
    nsTitle: 'Novo posto em falta',
    nsIntro: 'O posto só é criado quando enviares a foto. Se cancelares ou saíres sem enviar, é descartado.',
    nsNameLabel: 'Nome do posto',
    nsNameHint: 'O nome pelo qual o conheces: o do carregador, do local ou da rua.',
    nsRefLabel: 'Referência (opcional)',
    nsRefHint: 'Um código MOBI.E, o código do carregador, o nome do operador ou outra referência.',
    nsPlaceLabel: 'Centrar o mapa numa morada',
    nsPlaceButton: 'Procurar',
    nsNearMe: 'Ir para a minha localização',
    nsMapLabel: 'Mapa para marcar o novo posto. Toca no lugar do posto para pôr o pino.',
    nsPinHint: 'Toca no mapa (ou arrasta o pino) para marcar o posto.',
    nsPinCenter: 'Pôr pino no centro do mapa',
    nsUse: 'Usar este posto',
    nsCancel: 'Cancelar',
    usePrevious: 'Usar o sítio da foto anterior:',
    nearMe: 'Usar a minha localização',
    nearMeNote: 'Pede a localização ao browser e arredonda-a a cerca de 100 m antes de procurar num raio de 500 m.',
    mapOpen: 'Escolher no mapa',
    mapNote: 'O mapa carrega os mosaicos do OpenStreetMap, que recebe o teu endereço IP, como qualquer site que os mostre. Só abre se tocares no botão. Não precisas do mapa: a pesquisa funciona sem ele, também com o teclado.',
    locate: 'Ir para a minha localização',
    placeLabel: 'Ir para um local',
    placeHint: 'Morada, localidade ou coordenadas GPS (38.72, -9.14). A morada é procurada no Nominatim do OpenStreetMap; as coordenadas são lidas no teu dispositivo e não vão para o Nominatim.',
    placeButton: 'Ir',
    mapLabel: 'Mapa dos postos ou dos locais. Toca num para o escolher.',
    partsLegend: 'Que parte do local?',
    targetsLegend: 'Qual é a tomada?',
    targetsHint: 'A do código EVSE no autocolante, que é o mesmo do NAP.',
    link: 'Link:',
    stepBlur: '4 · Privacidade',
    preview: 'Pré-visualização da foto, com as zonas desfocadas',
    draw: 'Desenhar zona',
    add: 'Acrescentar zona',
    detect: 'Procurar caras e matrículas',
    detectProgress: 'Progresso da procura de caras e matrículas',
    zoneListLabel: 'Zonas desfocadas',
    blurHint: 'As caras e as matrículas são procuradas automaticamente no teu dispositivo, e as zonas sugeridas têm um ponto de interrogação. A procura pode falhar: confirma cada uma e marca as que faltarem. Toca numa zona para a ligar ou desligar. Arrasta-a para a mover, e puxa as pegas dos cantos para mudar o tamanho; com o dedo, se não tiver pegas, mantém-no quieto em cima dela até aparecerem. A lista abaixo também as liga, desliga e apaga. Com o teclado: as setas movem a zona, Shift e setas mudam o tamanho, Delete apaga-a.',
    stepSend: '5 · Enviar',
    checklist: 'Antes de enviar',
    check1: 'Sai da imagem todo o EXIF: GPS, data, câmara e número de série.',
    check2: 'Vão à parte a data, que é publicada com a foto, e o GPS, que é só para a moderação e nunca é publicado.',
    check3: 'Tamanhos gerados: 2048, 1024 e 400 px e, se a foto for maior, um até 4096 px, para o Panoramax.',
    okPrivacy: 'Confirmo que não há caras nem matrículas legíveis nesta foto.',
    okLicense: 'Tirei as fotos que vou enviar, aceito as condições de utilização e publico-as sob CC BY-SA 4.0, com autorização para dados derivados em ODbL.',
    readTerms: 'Ler as condições de utilização',
    prepare: 'Preparar a foto',
    send: 'Enviar a foto',
    sendProgress: 'Progresso do envio da foto',
    next: 'Foto seguinte',
    nextToFill: 'Preencher a foto seguinte',
    sendListLabel: 'Fotos desta página e para onde vão',
    another: 'Enviar outra foto deste posto →',
    mine: 'Ver os meus envios',
    stationPage: 'Ver a página do posto →',
    // Read by upload.js; {name} is replaced there.
    js: {
      reading: 'A abrir a foto…',
      notJpeg: 'Não foi possível abrir esta foto. Escolhe um JPEG, PNG ou HEIC.',
      heicFailed: 'Não foi possível converter esta foto HEIC. Recarrega a página para tentar de novo, ou escolhe um JPEG ou PNG.',
      dropSkipped: 'Alguns ficheiros ficaram de fora: só JPEG, PNG ou HEIC.',
      dropNone: 'Nenhum dos ficheiros largados é JPEG, PNG ou HEIC.',
      heic: 'A converter a foto HEIC no teu dispositivo…',
      queue: 'Foto {n} de {all}.',
      queueDone: 'Já trataste todas as fotos que escolheste.',
      repeated: 'Já na lista, não repetida: {names}.',
      remove: 'Remover',
      removeName: 'Remover {name}',
      removed: '{name} saiu da lista.',
      itemOpen: 'aberta',
      itemSent: 'enviada',
      itemSending: 'a enviar',
      itemReady: 'pronta',
      itemFailed: 'não seguiu',
      missing: {
        open: 'por abrir', place: 'falta o sítio', category: 'falta o que mostra', socket: 'falta a tomada',
        faces: 'a procurar caras e matrículas', privacy: 'falta confirmar a privacidade',
      },
      facesLater: 'abre-a para procurar caras e matrículas',
      readyLast: 'A foto que falta enviar está pronta.',
      readyAll: 'As {n} fotos por enviar estão prontas.',
      readySome: '{n} de {all} prontas. As outras ficam na lista, com o que já preencheste.',
      sendOne: 'Enviar a foto pronta',
      sendMany: 'Enviar as {n} fotos prontas',
      sendNone: 'Enviar as fotos prontas',
      sendingOf: 'Foto {n} de {all} ({name}).',
      waiting: 'O site aceita 6 fotos por minuto: continua sozinho daqui a um minuto. Deixa a página aberta.',
      sentMany: '{n} fotos enviadas. Ficam à espera da moderação antes de aparecerem.',
      sentManyPublished: '{n} fotos enviadas e publicadas.',
      sentManyMixed: '{n} fotos enviadas. Já publicadas: {p}. À espera da moderação: {w}.',
      sentSome: '{n} de {all} enviadas.',
      waitPlace: 'O sítio que escolheste ainda está a carregar. Espera um pouco e volta a enviar.',
      notMade: 'Não foi possível preparar a foto neste dispositivo. Tenta outra vez.',
      waitFaces: 'A procura de caras e matrículas ainda não acabou. Espera um pouco e confirma a foto.',
      confirmPrivacy: 'Confirma que não há caras nem matrículas legíveis nesta foto (passo 4).',
      confirmLicense: 'Falta a confirmação de que tiraste as fotos e aceitas as condições.',
      openPhoto: 'Abrir {name}',
      gpsBadge: 'GPS detetado',
      noGpsBadge: 'Sem GPS',
      zoneDelete: 'Apagar',
      zoneDeleteName: 'Apagar zona {n}',
      zonesShort: '{on}/{all} zonas',
      zonesShortZero: 'Sem zonas',
      previous: 'O sítio da foto anterior: esta foi tirada perto.',
      previousPicked: 'O sítio da foto anterior.',
      anotherLocal: 'Enviar outra foto deste local →',
      detecting: 'A procurar caras e matrículas na foto…',
      mapLoading: 'A abrir o mapa…',
      mapFailed: 'Não foi possível abrir o mapa.',
      mapZoom: 'Aproxima o mapa para veres o que há.',
      locating: 'A procurar a tua localização…',
      locateFailed: 'Não foi possível saber a tua localização.',
      placeSearching: 'A procurar o local…',
      placeEmpty: 'Escreve uma morada, localidade ou coordenadas.',
      placeBadCoords: 'Coordenadas inválidas. Exemplo: 38.72, -9.14 ou 38°43\'12"N 9°8\'24"W.',
      placeNone: 'Não foi encontrado nenhum local em Portugal com esse nome.',
      placeFailed: 'Não foi possível procurar o local. Tenta outra vez.',
      placeFound: 'Mapa em: {name}.',
      tooBig: 'A foto tem mais de 40 MB. Escolhe outra.',
      smallPhoto: 'Esta foto é pequena ({w} × {h} px) e vai ficar com pouca definição. Se for uma cópia reduzida, junta o original em «Escolher a foto» e remove esta da lista.',
      preset: 'Do link que abriste.',
      redrawn: 'O link tinha o código antigo {id}: o local foi redesenhado no OSM.',
      linkFailed: 'Não deu para abrir o sítio do link. Recarrega a página para tentar de novo, ou procura-o.',
      linkUnknown: 'O sítio do link não existe ou já não tem postos. Procura outro.',
      noGps: 'A foto não tem GPS: não sabemos onde foi tirada. Escolhe o sítio.',
      gpsWiped: 'A foto chegou sem GPS: por privacidade, o Android não incluiu a localização. Escolhe o sítio.',
      gpsWipedPlaced: 'A foto chegou sem GPS: por privacidade, o Android não incluiu a localização. Não dá para a comparar com o sítio escolhido: confirma se é o certo.',
      placeFor: 'Para a foto {n} de {all}: {name}',
      kind: { station: 'Posto', hub: 'Local · hub', stationArea: 'Local · estação de carregamento', new: 'Posto novo' },
      find: {
        station: {
          search: 'Procurar um posto', hint: 'Código do posto, localidade, morada ou operador.',
          fromPhoto: 'Postos num raio de 500 m da foto:', fromDevice: 'Postos num raio de 500 m de ti:',
          noneNear: 'Não há postos num raio de 500 m. Procura o posto pelo código, localidade ou operador.',
          none: 'Nenhum posto encontrado.', found: 'Postos encontrados:', map: 'Postos nesta zona: {n}. Toca num para o escolher.',
        },
        location: {
          search: 'Procurar um local', hint: 'Nome do centro comercial, da área de serviço ou do parque, morada ou localidade.',
          fromPhoto: 'Locais num raio de 500 m da foto:', fromDevice: 'Locais num raio de 500 m de ti:',
          noneNear: 'Não há locais num raio de 500 m. Um posto sozinho não é um local: escolhe «Posto», ou procura o local pelo nome.',
          none: 'Nenhum local encontrado. Se só sabes o código de um posto, procura-o em «Posto» e muda depois para «Local».',
          found: 'Locais encontrados:', map: 'Locais nesta zona: {n}. Toca num para o escolher.',
        },
      },
      ofLocation: 'Postos deste local. Escolhe o da foto:',
      noLocation: 'O posto {id} não faz parte de nenhum local. Procura o local, ou volta a «Posto».',
      newNoLocation: 'Um posto novo não faz parte de nenhum local. Procura o local, ou volta a «Posto».',
      far: 'O GPS desta foto diz que foi tirada a {d} deste sítio. Confirma que é o certo.',
      partOf: 'Faz parte de',
      alone: 'Não faz parte de nenhum local.',
      thisStation: 'este posto',
      otherStations: 'Outros {n} postos neste local',
      otherStation: 'Outro posto neste local',
      allStations: 'Postos neste local ({n})',
      areas: 'Zonas',
      useArea: 'Escolher só esta zona',
      useHub: 'Escolher o local todo',
      floor: 'piso {f}',
      hasPhoto: 'Já tem foto',
      needsPhoto: 'Falta foto',
      photosCount: '{n} fotos publicadas',
      photosCountOne: '1 foto publicada',
      photosNone: 'Ainda sem fotos: a tua pode ser a primeira.',
      photoMain: 'Foto principal',
      photoOther: 'Outra foto',
      openStation: 'Abrir a página do posto',
      openLocation: 'Abrir a página do local',
      locationPage: 'Ver a página do local →',
      searching: 'A procurar…',
      tooShort: 'Escreve pelo menos duas letras ou dois números.',
      failed: 'Não foi possível falar com o servidor. Tenta outra vez.',
      building: 'Em construção',
      unconfirmed: 'Por confirmar: pode não haver lá nenhum posto',
      newStationIntro: 'Só é criado quando enviares a foto. Se saíres sem enviar, é descartado.',
      newStationNoLink: 'Ainda sem link: o posto é criado ao enviar a foto e fica à espera de revisão.',
      nsNeedName: 'Escreve o nome do posto.',
      nsTooLong: 'O nome ou a referência é demasiado longo.',
      nsNoCoords: 'Marca o posto no mapa antes de continuar.',
      nsOutside: 'Esse ponto fica fora do mapa de Portugal.',
      nsPinAt: 'Pino em',
      nsPlaceCentred: 'Mapa centrado. Toca no sítio do posto para pôr o pino.',
      nsNotFound: 'Não encontrei esse local. Tenta uma morada mais simples.',
      nsPlaceFailed: 'A pesquisa de moradas não respondeu. Podes pôr o pino no mapa à mão.',
      socket: 'Tomada {n}',
      chooseTarget: 'Escolhe o que mostra a foto: o posto, uma tomada ou a chapa.',
      chooseSocket: 'Escolhe a tomada da foto.',
      plateNoLink: 'As chapas ficam na galeria do posto, sem link estático.',
      partNoLink: 'A entrada e a sinalética ficam na página do local, sem link estático.',
      noOperator: 'operador desconhecido',
      noEvse: 'Este posto não tem tomadas com código EVSE no NAP: escolhe «Posto» ou «Chapa».',
      zone: 'Zona {n}',
      zoneOn: 'desfocada',
      zoneOff: 'desligada',
      zonesNone: 'Sem zonas. Desenha uma por cima de cada cara ou matrícula legível.',
      zonesCount: '{on} de {all} zonas desfocadas',
      drawing: 'Arrasta por cima da cara ou da matrícula.',
      chooseStation: 'Falta o sítio da foto: escolhe-o no passo 1.',
      preparing: 'A preparar…',
      ready: 'Pronta. O envio ainda não está ligado: nada saiu do teu dispositivo.',
      notClean: 'A foto preparada ainda tinha metadados e foi posta de lado. Tenta outra vez.',
      size: '{px} px: {w} × {h}, {kb} kB',
      download: 'Descarregar a versão de 2048 px',
      resultAlt: 'A foto preparada, em 400 px',
      sending: 'A enviar…',
      sent: 'Enviada. Fica à espera da moderação antes de aparecer.',
      sentPublished: 'Enviada e publicada.',
      errors: {
        uploads_closed: 'O envio está fechado neste momento.',
        turnstile: 'A verificação de segurança falhou ou ainda não terminou. Espera uns segundos e volta a enviar.',
        sign_in_required: 'A sessão terminou. Inicia sessão outra vez e volta a enviar.',
        daily_limit: 'Chegaste ao limite de envios de hoje. Tenta amanhã.',
        too_fast: 'Estás a enviar muito depressa. Espera um minuto e volta a enviar.',
        duplicate: 'Esta foto já foi enviada.',
        bad_target: 'O posto ou a tomada já não está disponível. Escolhe outro.',
        bad_station: 'Os dados do novo posto não são válidos. Revê o nome e o pino no mapa.',
        station_outside: 'O pino do novo posto fica fora do mapa de Portugal.',
        station_daily_limit: 'Já adicionaste demasiados postos hoje. Tenta outra vez amanhã.',
        upload_failed: 'Não foi possível guardar a foto. Tenta outra vez daqui a pouco.',
        unavailable: 'O serviço não consegue guardar fotos neste momento. Nada foi enviado; tenta outra vez mais tarde.',
        other: 'A foto não passou na verificação do servidor. Volta a escolhê-la.',
      },
    },
  },
  en: {
    title: 'Upload photos',
    desc: `Upload photos of charging stations to ${BRAND}.`,
    intro: 'The photo is read, blurred and cleaned on your device. The original is never sent.',
    needPhoto: 'Not sure which station to photograph?',
    needPhotoLink: 'See the stations that still have no photo',
    help: 'First time? The guide explains each step, the categories and what happens next:',
    helpLink: 'Help',
    off: 'Photo uploads are not open yet.',
    login: 'To upload photos, sign in with your OpenStreetMap account.',
    loginButton: 'Sign in with OpenStreetMap',
    privacyLink: 'How we handle the data.',
    signedIn: 'Signed in as',
    account: 'Account',
    building: 'Still being built: the page prepares the photo, but sending is not wired up yet. Nothing leaves your device.',
    moderated: 'Every photo is moderated before it appears.',
    moderatedTrusted: `Your photos appear straight away, without moderation. They only wait for a moderator when the photo’s GPS says more than ${FAR_M} m from the station, or when the station is not active.`,
    moderatedStaff: 'Your photos appear straight away, without moderation.',
    noScript: 'This page needs JavaScript: the photo is handled on your device, not on the server.',
    loadFailed: 'Couldn’t open the upload form. Check your connection, or try a newer browser.',
    retry: 'Try again',
    stepPhoto: '2 · Photo',
    photoLabel: 'Choose the photo',
    photoProgress: 'Photo loading progress',
    photoHint: 'JPEG, PNG or HEIC, up to 40 MB. You can pick several, all at once or a few at a time: you fill in one at a time, each with its own place, and send the ones that are ready together. If you have not chosen the place yet and the photo has GPS, we show what is nearby.',
    dropHint: 'Or drag your photos here.',
    stepCategory: '3 · What it shows',
    categoryLegend: 'What does this photo show?',
    stepPlace: '1 · Place',
    placeLegend: 'What is the photo of?',
    placeStation: 'Station',
    placeStationHint: 'One charger: the whole of it, a socket or the rating plate.',
    changePlace: 'Change the place',
    nearPhoto: 'See what is near the photo',
    resultsLabel: 'Results',
    searchButton: 'Search',
    addMissing: 'Station not listed? Add a missing station',
    newStationBanner: 'New station draft:',
    newStationBannerHint: 'Only created when you send the photo. If you leave without sending, the station is discarded.',
    newStationEdit: 'Edit details',
    newStationDiscard: 'Discard',
    nsTitle: 'New missing station',
    nsIntro: 'The station is only created when you send the photo. If you cancel or leave without sending, it is discarded.',
    nsNameLabel: 'Station name',
    nsNameHint: 'The name you know it by: the charger, the place or the street.',
    nsRefLabel: 'Reference (optional)',
    nsRefHint: 'A MOBI.E code, the charger code, the operator name or another reference.',
    nsPlaceLabel: 'Centre the map on an address',
    nsPlaceButton: 'Search',
    nsNearMe: 'Go to my location',
    nsMapLabel: 'Map to mark the new station. Tap the station’s spot to put the pin.',
    nsPinHint: 'Tap the map (or drag the pin) to mark the station.',
    nsPinCenter: 'Put pin at map centre',
    nsUse: 'Use this station',
    nsCancel: 'Cancel',
    usePrevious: 'Use the previous photo’s place:',
    nearMe: 'Use my location',
    nearMeNote: 'Asks the browser for your location and rounds it to about 100 m before looking within 500 m.',
    mapOpen: 'Choose on the map',
    mapNote: 'The map loads its tiles from OpenStreetMap, which receives your IP address, like any site that shows them. It only opens if you tap the button. You don’t need the map: the search works without it, with the keyboard too.',
    locate: 'Go to my location',
    placeLabel: 'Go to a place',
    placeHint: 'Address, town or GPS coordinates (38.72, -9.14). Addresses are looked up on OpenStreetMap’s Nominatim; coordinates are read on your device and never sent to Nominatim.',
    placeButton: 'Go',
    mapLabel: 'Map of the stations or the locations. Tap one to choose it.',
    partsLegend: 'Which part of the location?',
    targetsLegend: 'Which socket?',
    targetsHint: 'The one with the EVSE code on its sticker, the same as in the NAP.',
    link: 'Link:',
    stepBlur: '4 · Privacy',
    preview: 'Preview of the photo, with the blurred areas',
    draw: 'Draw an area',
    add: 'Add an area',
    detect: 'Look for faces and number plates',
    detectProgress: 'Progress of the search for faces and number plates',
    zoneListLabel: 'Blurred areas',
    blurHint: 'Faces and number plates are looked for automatically on your device, and the suggested areas have a question mark. The search can miss some: check every one and mark the ones it missed. Tap an area to turn it on or off. Drag it to move it, and pull the handles at its corners to resize it; with a finger, if it has no handles, hold still on it until they appear. The list below also turns them on or off and deletes them. With a keyboard: the arrow keys move the area, Shift and arrows resize it, Delete removes it.',
    stepSend: '5 · Send',
    checklist: 'Before sending',
    check1: 'All EXIF leaves the image: GPS, date, camera and serial number.',
    check2: 'Sent apart: the photo’s date, which is published with it, and its GPS, which is only for moderation and never published.',
    check3: 'Sizes made: 2048, 1024 and 400 px and, for a larger photo, one up to 4096 px, for Panoramax.',
    okPrivacy: 'I confirm there are no readable faces or number plates in this photo.',
    okLicense: 'I took the photos I am sending, accept the terms of use and publish them under CC BY-SA 4.0, with permission for derived data under ODbL.',
    readTerms: 'Read the terms of use',
    prepare: 'Prepare the photo',
    send: 'Send the photo',
    sendProgress: 'Photo upload progress',
    next: 'Next photo',
    nextToFill: 'Fill in the next photo',
    sendListLabel: 'Photos on this page and where they go',
    another: 'Send another photo of this station →',
    mine: 'See my uploads',
    stationPage: 'See the station page →',
    js: {
      reading: 'Opening the photo…',
      notJpeg: 'Couldn’t open this photo. Choose a JPEG, PNG or HEIC.',
      heicFailed: 'Couldn’t convert this HEIC photo. Reload the page to try again, or choose a JPEG or PNG.',
      dropSkipped: 'Some files were left out: JPEG, PNG or HEIC only.',
      dropNone: 'None of the dropped files is a JPEG, PNG or HEIC.',
      heic: 'Converting the HEIC photo on your device…',
      queue: 'Photo {n} of {all}.',
      queueDone: 'You have handled every photo you picked.',
      repeated: 'Already in the list, not added again: {names}.',
      remove: 'Remove',
      removeName: 'Remove {name}',
      removed: '{name} was removed from the list.',
      itemOpen: 'open',
      itemSent: 'sent',
      itemSending: 'sending',
      itemReady: 'ready',
      itemFailed: 'not sent',
      missing: {
        open: 'not opened', place: 'needs a place', category: 'needs what it shows', socket: 'needs the socket',
        faces: 'looking for faces and number plates', privacy: 'needs the privacy check',
      },
      facesLater: 'open it to look for faces and number plates',
      readyLast: 'The last photo left to send is ready.',
      readyAll: 'The {n} photos left to send are ready.',
      readySome: '{n} of {all} ready. The others stay in the list, with what you have filled in.',
      sendOne: 'Send the photo that is ready',
      sendMany: 'Send the {n} photos that are ready',
      sendNone: 'Send the photos that are ready',
      sendingOf: 'Photo {n} of {all} ({name}).',
      waiting: 'The site takes 6 photos a minute: it goes on by itself in a minute. Keep the page open.',
      sentMany: '{n} photos sent. They wait for moderation before they appear.',
      sentManyPublished: '{n} photos sent and published.',
      sentManyMixed: '{n} photos sent. Already published: {p}. Waiting for moderation: {w}.',
      sentSome: '{n} of {all} sent.',
      waitPlace: 'The place you chose is still loading. Wait a moment and send again.',
      notMade: 'Couldn’t prepare the photo on this device. Try again.',
      waitFaces: 'Still looking for faces and number plates. Wait a moment and check the photo.',
      confirmPrivacy: 'Confirm there are no readable faces or number plates in this photo (step 4).',
      confirmLicense: 'Confirm that you took the photos and accept the terms.',
      openPhoto: 'Open {name}',
      gpsBadge: 'GPS found',
      noGpsBadge: 'No GPS',
      zoneDelete: 'Delete',
      zoneDeleteName: 'Delete area {n}',
      zonesShort: '{on}/{all} areas',
      zonesShortZero: 'No areas',
      previous: 'The previous photo’s place: this one was taken nearby.',
      previousPicked: 'The previous photo’s place.',
      anotherLocal: 'Send another photo of this location →',
      detecting: 'Looking for faces and number plates in the photo…',
      mapLoading: 'Opening the map…',
      mapFailed: 'Couldn’t open the map.',
      mapZoom: 'Zoom in to see what is there.',
      locating: 'Finding your location…',
      locateFailed: 'Couldn’t get your location.',
      placeSearching: 'Looking up the place…',
      placeEmpty: 'Type an address, town or coordinates.',
      placeBadCoords: 'Invalid coordinates. Example: 38.72, -9.14 or 38°43\'12"N 9°8\'24"W.',
      placeNone: 'No place in Portugal found with that name.',
      placeFailed: 'Couldn’t look up the place. Try again.',
      placeFound: 'Map at: {name}.',
      tooBig: 'The photo is over 40 MB. Choose another.',
      smallPhoto: 'This photo is small ({w} × {h} px) and will look soft. If it is a reduced copy, add the original with “Choose the photo” and remove this one from the list.',
      preset: 'From the link you opened.',
      redrawn: 'The link had the old code {id}: the location was redrawn in OSM.',
      linkFailed: 'Could not open the place from the link. Reload the page to try again, or search for it.',
      linkUnknown: 'The place in the link does not exist or has no stations any more. Look for another.',
      noGps: 'The photo has no GPS: we do not know where it was taken. Choose the place.',
      gpsWiped: 'The photo arrived without GPS: for privacy, Android did not include its location. Choose the place.',
      gpsWipedPlaced: 'The photo arrived without GPS: for privacy, Android did not include its location. It cannot be compared with the place chosen: check that it is the right one.',
      placeFor: 'For photo {n} of {all}: {name}',
      kind: { station: 'Station', hub: 'Location · hub', stationArea: 'Location · charging station', new: 'New station' },
      find: {
        station: {
          search: 'Find a station', hint: 'Station code, town, address or operator.',
          fromPhoto: 'Stations within 500 m of the photo:', fromDevice: 'Stations within 500 m of you:',
          noneNear: 'No stations within 500 m. Find the station by code, town or operator.',
          none: 'No stations found.', found: 'Stations found:', map: 'Stations in this area: {n}. Tap one to choose it.',
        },
        location: {
          search: 'Find a location', hint: 'Name of the shopping centre, service area or car park, address or town.',
          fromPhoto: 'Locations within 500 m of the photo:', fromDevice: 'Locations within 500 m of you:',
          noneNear: 'No locations within 500 m. A station on its own is not a location: choose “Station”, or search for the location by name.',
          none: 'No locations found. If you only know a station’s code, find it under “Station” and then switch to “Location”.',
          found: 'Locations found:', map: 'Locations in this area: {n}. Tap one to choose it.',
        },
      },
      ofLocation: 'Stations of this location. Choose the one in the photo:',
      noLocation: 'Station {id} is not part of any location. Search for the location, or go back to “Station”.',
      newNoLocation: 'A new station is not part of any location. Search for the location, or go back to “Station”.',
      far: 'This photo’s GPS says it was taken {d} from this place. Check that it is the right one.',
      partOf: 'Part of',
      alone: 'Not part of any location.',
      thisStation: 'this station',
      otherStations: '{n} other stations at this location',
      otherStation: 'Another station at this location',
      allStations: 'Stations at this location ({n})',
      areas: 'Zones',
      useArea: 'Choose only this zone',
      useHub: 'Choose the whole location',
      floor: 'level {f}',
      hasPhoto: 'Has photo',
      needsPhoto: 'Needs photo',
      photosCount: '{n} published photos',
      photosCountOne: '1 published photo',
      photosNone: 'No photos yet: yours can be the first.',
      photoMain: 'Main photo',
      photoOther: 'Another photo',
      openStation: 'Open the station page',
      openLocation: 'Open the location page',
      locationPage: 'See the location page →',
      searching: 'Searching…',
      tooShort: 'Type at least two letters or numbers.',
      failed: 'Couldn’t reach the server. Try again.',
      building: 'Under construction',
      unconfirmed: 'To confirm: there may be no charger there',
      newStationIntro: 'Only created when you send the photo. If you leave without sending, it is discarded.',
      newStationNoLink: 'No link yet: the station is created when you send the photo and waits for review.',
      nsNeedName: 'Write the station’s name.',
      nsTooLong: 'The name or the reference is too long.',
      nsNoCoords: 'Mark the station on the map before continuing.',
      nsOutside: 'That point is outside the map of Portugal.',
      nsPinAt: 'Pin at',
      nsPlaceCentred: 'Map centred. Tap the station’s spot to put the pin.',
      nsNotFound: 'I could not find that place. Try a simpler address.',
      nsPlaceFailed: 'The address search did not answer. You can put the pin on the map by hand.',
      socket: 'Socket {n}',
      chooseTarget: 'Choose what the photo shows: the station, a socket or the rating plate.',
      chooseSocket: 'Choose the socket in the photo.',
      plateNoLink: 'Rating plates go to the station’s gallery, with no static link.',
      partNoLink: 'The entrance and the signs go to the location’s page, with no static link.',
      noOperator: 'unknown operator',
      noEvse: 'This station has no sockets with an EVSE code in the NAP: choose “Station” or “Plate”.',
      zone: 'Area {n}',
      zoneOn: 'blurred',
      zoneOff: 'off',
      zonesNone: 'No areas. Draw one over every readable face or number plate.',
      zonesCount: '{on} of {all} areas blurred',
      drawing: 'Drag over the face or the number plate.',
      chooseStation: 'The photo’s place is missing: choose it in step 1.',
      preparing: 'Preparing…',
      ready: 'Ready. Sending is not wired up yet: nothing has left your device.',
      notClean: 'The prepared photo still had metadata and was set aside. Try again.',
      size: '{px} px: {w} × {h}, {kb} kB',
      download: 'Download the 2048 px version',
      resultAlt: 'The prepared photo, at 400 px',
      sending: 'Sending…',
      sent: 'Sent. It waits for moderation before it appears.',
      sentPublished: 'Sent and published.',
      errors: {
        uploads_closed: 'Uploads are closed right now.',
        turnstile: 'The security check failed or has not finished yet. Wait a few seconds and send again.',
        sign_in_required: 'Your session ended. Sign in again and send it again.',
        daily_limit: 'You have reached today’s upload limit. Try tomorrow.',
        too_fast: 'You are sending too fast. Wait a minute and send again.',
        duplicate: 'This photo has already been sent.',
        bad_target: 'That station or socket is no longer available. Choose another.',
        bad_station: 'The new station’s details are not valid. Check the name and the pin on the map.',
        station_outside: 'The new station’s pin is outside the map of Portugal.',
        station_daily_limit: 'You have added too many stations today. Try again tomorrow.',
        upload_failed: 'Couldn’t store the photo. Try again in a little while.',
        unavailable: 'The service can’t store photos right now. Nothing was sent; try again later.',
        other: 'The photo did not pass the server’s checks. Choose it again.',
      },
    },
  },
} satisfies Record<Lang, unknown>;

export interface UploadView {
  user: AccountView | null;
  enabled: boolean;
  // Uploads open: the form sends. Otherwise it only prepares.
  sending?: boolean;
  // Turnstile site key, only while sending is open.
  sitekey?: string;
  // ?posto=<id>: the station to pick first (a station page, the NAP dashboard).
  station?: string | null;
  // ?tomada=<EVSE>: the socket of that station to pick (a socket on a station page).
  socket?: string | null;
  // ?local=<HUB-…|EST-…>: the location the photo is of (a location page).
  location?: string | null;
  // ?novo=1&nome=…&lat=…&lon=…[&ref=…]: a draft manual station from /postos/adicionar.
  // Never written to D1 until a photo is actually submitted.
  newStation?: ManualStationInput | null;
}

// A station id or alias as the links carry it: NAP site ids (EZC-AMD-00051),
// MOBI.E codes, OPC-… ids. Anything else is ignored, not an error.
export function presetStation(raw: string | null): string | null {
  const v = (raw ?? '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9*_.-]{0,63}$/.test(v) ? v : null;
}

// A socket's EVSE code, in either form (PT*EZC*E*AMD*00051*1 or
// PTEZCEAMD000511), as the compact code the targets use. A few operators use
// dashes (PT*VIA*EMOBI-CSC-00189-3, see compactCode). Anything else: null.
export function presetSocket(raw: string | null): string | null {
  const v = (raw ?? '').trim().replace(/\*/g, '').toUpperCase();
  return /^[A-Z]{2}[A-Z0-9-]{3,62}$/.test(v) ? v : null;
}

// A hub or station area id as `?local=` carries it. Anything else: null. The
// page then asks the API whether the location is still there.
export function presetLocation(raw: string | null): string | null {
  const v = (raw ?? '').trim();
  return LOCATION_ID.test(v) ? v : null;
}

// Must match what the Worker expects back from siteverify (src/photos.ts).
export const TURNSTILE_ACTION = 'upload';

// JSON inside <script type="application/json">: a "</script>" in a string
// must not close the element.
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

const names = <K extends string>(lang: Lang, keys: readonly K[], of: (key: K) => Record<Lang, string>) =>
  Object.fromEntries(keys.map((k) => [k, of(k)[lang]]));

const card = (name: string, value: string, attrs: string, icon: Category, title: string, hint: string) =>
  `<label class="choice cat-card"><input type="radio" name="${name}" value="${value}"${attrs}>` +
  `${categoryIcon(icon)}<span class="choice-text"><strong>${title}</strong><span class="meta">${hint}</span></span></label>`;

// Step 1 asks first whether the photo is of a station or of a location: what
// the search lists, and what step 3 asks, follow from it (issue #277).
function placeCards(lang: Lang, location: boolean): string {
  const t = T[lang];
  return [
    card('place', 'station', location ? '' : ' checked', 'posto', t.placeStation, t.placeStationHint),
    card('place', 'location', location ? ' checked' : '', 'local', CATEGORY.local.name[lang], CATEGORY.local.hint[lang]),
  ].join('\n      ');
}

// The categories of a station's photo, one card each (src/categories.ts).
// «Local» is not one of them here: it was the choice of step 1.
function categoryCards(lang: Lang): string {
  return MOVABLE.filter((c) => c !== 'local')
    .map((c) => card('category', c, ' required', c, CATEGORY[c].name[lang], CATEGORY[c].hint[lang])).join('\n    ');
}

// `here`: this page with its link's target, where «Send another photo of this station» goes
// until a send sets the target of the photo sent (public/upload.js).
function form(
  lang: Lang, here: string, role: string, sending: boolean, sitekey?: string,
  station?: string | null, socket?: string | null, location?: string | null, newStation?: ManualStationInput | null,
): string {
  const t = T[lang];
  const effects = Object.fromEntries(MOVABLE.map((c) => [c, CATEGORY[c].effect[lang]]));
  const nsEditHref = newStation ? editNewStationPath(lang, newStation) : (lang === 'pt' ? '/postos/adicionar' : '/en/stations/add');
  // Who publishes at once: the same rule as submitPhoto (src/photos.ts).
  const moderated = role === 'moderator' || role === 'admin' ? t.moderatedStaff
    : role === 'trusted' ? t.moderatedTrusted : t.moderated;
  return `${sending ? `<p class="hint">${moderated}</p>` : `<p class="notice">${t.building}</p>`}
<noscript><p class="notice">${t.noScript}</p></noscript>
<script type="application/json" id="upload-msg">${scriptJson({ lang, host: PICTURES_HOST, canSend: sending, another: t.another, stationPage: t.stationPage, station: station ?? null, presetSocket: socket ?? null, location: location ?? null, newStation: newStation ?? null, effects, connectors: CONNECTORS[lang], farM: FAR_M, send: t.send, categories: names(lang, MOVABLE, (c) => CATEGORY[c].name), parts: names(lang, PARTS, (x) => PART_NAME[x]), ...zoomMessages(lang), ...searchMessages(lang), ...t.js })}</script>
<div id="upload-failed" class="notice" role="alert" hidden><p>${t.loadFailed}</p><p><a class="button" href="${esc(here)}">${t.retry}</a></p></div>
<script src="/upload-guard.js" async></script>
<div id="new-station-banner" class="notice" role="status"${newStation ? '' : ' hidden'}>
  <p><strong>${t.newStationBanner}</strong> <span id="new-station-banner-name">${esc(newStation?.name ?? '')}</span></p>
  <p class="hint">${t.newStationBannerHint}</p>
  <p class="zone-tools"><a id="new-station-edit" class="button secondary" href="${esc(nsEditHref)}">${t.newStationEdit}</a> <a id="new-station-discard" class="button secondary" href="${uploadPath(lang)}">${t.newStationDiscard}</a></p>
</div>
<form id="upload" class="upload" novalidate hidden>
<section class="card" id="step-place" aria-labelledby="h-place">
  <h2 id="h-place" tabindex="-1">${t.stepPlace}</h2>
  <p id="place-for" class="hint" hidden></p>
  <fieldset id="place-kinds">
    <legend>${t.placeLegend}</legend>
    <div class="choices cat-cards">
      ${placeCards(lang, Boolean(location))}
    </div>
  </fieldset>
  <div id="place-card" class="chosen-place" hidden>
    <h3 id="place-name" tabindex="-1"><span id="place-kind" class="chip ok"></span> <span id="place-title" lang="pt-PT"></span></h3>
    <p id="place-meta" class="meta" lang="pt-PT"></p>
    <p id="place-note" class="hint"></p>
    <div id="place-far" class="place-far" role="status"></div>
    <div id="place-tree" class="place-tree"></div>
    <div id="place-photos" class="place-photos"></div>
    <p class="zone-tools"><button type="button" id="place-change" class="button secondary" aria-expanded="false" aria-controls="place-find">${t.changePlace}</button></p>
  </div>
  <p id="station-intro" class="status" role="status"></p>
  <div id="place-find">
  <div id="previous-station" class="near-actions" hidden>
    <button type="button" id="use-previous" class="button secondary">${t.usePrevious} <span id="previous-name" lang="pt-PT"></span></button>
  </div>
  <ul id="place-list" class="place-list" role="list" aria-label="${esc(t.resultsLabel)}" hidden></ul>
  <div id="near-actions" class="near-actions" hidden>
    <button type="button" id="near-me" class="button">${t.nearMe}</button>
    <p class="hint">${t.nearMeNote}</p>
  </div>
  <div class="station-search">
    <label for="station-q" id="station-q-label">${t.js.find[location ? 'location' : 'station'].search}</label>
    <div class="search-row">
      <input id="station-q" type="search" minlength="2" autocomplete="off" autocapitalize="off" spellcheck="false"
        enterkeyhint="search" aria-describedby="station-q-hint">
      <button type="button" id="station-search" class="button secondary">${t.searchButton}</button>
    </div>
    <p id="station-q-hint" class="hint">${t.js.find[location ? 'location' : 'station'].hint}</p>
  </div>
  <p id="station-add" class="hint" hidden><a id="station-add-link" href="${lang === 'pt' ? '/postos/adicionar' : '/en/stations/add'}" data-base="${lang === 'pt' ? '/postos/adicionar' : '/en/stations/add'}">${t.addMissing}</a></p>
  <div id="new-station-panel" class="add-station-form" hidden>
    <fieldset id="new-station-fields" disabled>
      <legend>${t.nsTitle}</legend>
      <p class="hint">${t.nsIntro}</p>
      <div class="field">
        <label for="ns-name">${t.nsNameLabel}</label>
        <input id="ns-name" maxlength="${MAX_STATION_NAME}" autocomplete="off" aria-describedby="ns-name-hint">
        <p id="ns-name-hint" class="hint">${t.nsNameHint}</p>
      </div>
      <div class="field">
        <label for="ns-ref">${t.nsRefLabel}</label>
        <input id="ns-ref" maxlength="${MAX_STATION_REF}" autocomplete="off" aria-describedby="ns-ref-hint">
        <p id="ns-ref-hint" class="hint">${t.nsRefHint}</p>
      </div>
      <div class="place-search">
        <label for="ns-place-q">${t.nsPlaceLabel}</label>
        <div class="search-row">
          <input id="ns-place-q" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-describedby="ns-place-q-hint">
          <button type="button" id="ns-place-go" class="button">${t.nsPlaceButton}</button>
        </div>
        <p id="ns-place-q-hint" class="hint">${t.placeHint}</p>
        <p class="zone-tools"><button type="button" id="ns-near" class="button secondary" hidden>${t.nsNearMe}</button></p>
      </div>
      <p class="hint">${t.mapNote}</p>
      <div id="ns-map" class="map" role="region" aria-label="${esc(t.nsMapLabel)}"></div>
      <p class="zone-tools"><button type="button" id="ns-pin-center" class="button secondary" hidden>${t.nsPinCenter}</button></p>
      <p class="hint">${t.nsPinHint}</p>
      <p id="ns-pin-at" class="hint" aria-live="polite"></p>
      <p id="ns-status" class="status" role="status"></p>
      <p class="zone-tools"><button type="button" id="ns-use" class="button">${t.nsUse}</button> <button type="button" id="ns-cancel" class="button secondary">${t.nsCancel}</button></p>
    </fieldset>
  </div>
  <div class="station-map">
    <button type="button" id="map-open" class="button secondary">${t.mapOpen}</button>
    <p class="hint">${t.mapNote}</p>
    <div id="map-box" hidden>
      <div id="map" class="map" role="region" aria-label="${esc(t.mapLabel)}"></div>
      <div class="place-search">
        <label for="place-q">${t.placeLabel}</label>
        <div class="search-row">
          <input id="place-q" type="search" autocomplete="off" autocapitalize="off" spellcheck="false"
            enterkeyhint="go" aria-describedby="place-q-hint">
          <button type="button" id="place-go" class="button">${t.placeButton}</button>
        </div>
        <p id="place-q-hint" class="hint">${t.placeHint}</p>
      </div>
      <div class="zone-tools"><button type="button" id="locate" class="button secondary">${t.locate}</button></div>
      <p id="map-status" class="status" role="status"></p>
    </div>
  </div>
  </div>
</section>
<section class="card" id="step-photo" aria-labelledby="h-photo">
  <h2 id="h-photo">${t.stepPhoto}</h2>
  <div id="photo-drop" class="drop-zone">
    <label for="photo">${t.photoLabel}</label>
    <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/heic,image/heif,.heic,.heif,.jpg,.jpeg,.png" multiple required aria-describedby="photo-hint">
    <p class="drop-hint">${t.dropHint}</p>
  </div>
  <p id="photo-hint" class="hint">${t.photoHint}</p>
  <p id="drop-note" class="status" role="status"></p>
  <p id="photo-queue" class="hint" hidden></p>
  <ul id="photo-list" class="photo-list" role="list" hidden></ul>
  <progress id="photo-progress" class="upload-progress" aria-label="${esc(t.photoProgress)}" hidden></progress>
  <p id="photo-status" class="status" role="status"></p>
  <p id="photo-error" class="status error" role="alert"></p>
</section>
<div class="photo-steps" id="photo-steps">
<div id="photo-strip" class="photo-strip" hidden>
  <canvas id="strip-thumb" class="photo-thumb" aria-hidden="true"></canvas>
  <div class="photo-strip-info">
    <strong id="strip-name"></strong>
    <div class="photo-strip-meta">
      <span id="strip-gps" class="chip"></span>
      <span id="strip-zones" class="chip"></span>
    </div>
  </div>
</div>
<p id="photo-small" class="photo-small" role="status"></p>
<section class="card" id="step-category" aria-labelledby="h-category" hidden>
  <h2 id="h-category" tabindex="-1">${t.stepCategory}</h2>
  <fieldset id="categories">
    <legend>${t.categoryLegend}</legend>
    <div class="choices cat-cards" id="category-list">
    ${categoryCards(lang)}
    </div>
  </fieldset>
  <fieldset id="parts" hidden>
    <legend>${t.partsLegend}</legend>
    <div class="choices">
    ${PARTS.map((x) => `<label class="choice"><input type="radio" name="part" value="${x}"${x === 'overview' ? ' checked' : ''}>` +
      `<span class="choice-text"><span>${PART_NAME[x][lang]}</span><span class="meta">${PART_HINT[x][lang]}</span></span></label>`).join('\n    ')}
    </div>
  </fieldset>
  <fieldset id="targets" hidden>
    <legend>${t.targetsLegend}</legend>
    <p class="hint">${t.targetsHint}</p>
    <div class="choices" id="target-list"></div>
  </fieldset>
  <p id="target-note" class="hint"></p>
  <div id="target-summary" class="target-summary" hidden>
    <p id="target-effect"></p>
    <p class="hint">${t.link} <code id="target-link"></code></p>
  </div>
</section>
</div>
<section class="card" id="step-blur" aria-labelledby="h-blur" hidden>
  <h2 id="h-blur" tabindex="-1">${t.stepBlur}</h2>
  ${zoneStage(lang, t.preview)}
  <div class="zone-tools">
    <button type="button" id="draw" class="button secondary" aria-pressed="false">${t.draw}</button>
    <button type="button" id="add-zone" class="button secondary">${t.add}</button>
    <button type="button" id="detect" class="button secondary">${t.detect}</button>
  </div>
  <progress id="detect-progress" class="upload-progress" aria-label="${esc(t.detectProgress)}" hidden></progress>
  <p id="detect-status" class="status" role="status"></p>
  <p id="zone-summary" class="status" role="status"></p>
  <ul id="zone-list" class="zone-list" role="list" aria-label="${esc(t.zoneListLabel)}" hidden></ul>
  <p class="hint">${t.blurHint}</p>
  <p class="hint">${zoomHint(lang)}</p>
  <label class="choice confirm"><input type="checkbox" id="ok-privacy" name="ok_privacy" required> <span>${t.okPrivacy}</span></label>
  <p class="zone-tools"><button type="button" id="skip-photo" class="button secondary" hidden>${t.nextToFill}</button></p>
</section>
<section class="card" id="step-send" aria-labelledby="h-send" hidden>
  <h2 id="h-send" tabindex="-1">${t.stepSend}</h2>
  <ul id="send-list" class="photo-list" role="list" aria-label="${esc(t.sendListLabel)}" hidden></ul>
  <p id="send-count" class="hint" hidden></p>
  <div id="before-send">
  <h3>${t.checklist}</h3>
  <ul class="plain-list">
    <li>${t.check1}</li>
    <li>${t.check2}</li>
    <li>${t.check3}</li>
  </ul>
  <label class="choice confirm"><input type="checkbox" id="ok-license" name="ok_license" required> <span>${t.okLicense}</span></label>
  <p class="confirm-terms"><a href="${termsPath(lang)}" target="_blank" rel="noopener">${t.readTerms}</a></p>
  </div>
  ${sending && sitekey ? `<div class="cf-turnstile" data-sitekey="${esc(sitekey)}" data-action="${TURNSTILE_ACTION}" data-language="${lang === 'pt' ? 'pt-pt' : 'en'}" data-size="flexible" data-appearance="interaction-only"></div>
  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}
  <button type="submit" id="submit-photo" class="button">${sending ? t.send : t.prepare}</button>
  <progress id="send-progress" class="upload-progress" aria-label="${esc(t.sendProgress)}" max="100" value="0" hidden></progress>
  <p id="send-status" class="status" role="status"></p>
  <p id="send-error" class="status error" role="alert"></p>
  <div id="result" class="result-photo" hidden></div>
  <p class="zone-tools"><button type="button" id="next-photo" class="button" hidden>${t.next}</button></p>
  <p id="send-another" class="zone-tools" hidden><a id="station-page" class="button secondary" href="#">${t.stationPage}</a> <a id="another-photo" class="button" href="${esc(here)}">${t.another}</a></p>
  <p id="sent-links" hidden><a href="${uploadsPath(lang)}">${t.mine}</a></p>
</section>
</form>`;
}

export function uploadPage(lang: Lang, p: UploadView): string {
  const t = T[lang];
  const params = new URLSearchParams();
  if (p.newStation) {
    params.set('novo', '1');
    params.set('nome', p.newStation.name);
    if (p.newStation.ref) params.set('ref', p.newStation.ref);
    params.set('lat', String(p.newStation.lat));
    params.set('lon', String(p.newStation.lon));
  } else {
    if (p.location) params.set('local', p.location);
    if (p.station) params.set('posto', p.station);
    if (p.socket) params.set('tomada', p.socket);
  }
  const q = params.size ? `?${params}` : '';
  const here = uploadPath(lang) + q;
  const parts: string[] = [`<h1>${t.title}</h1>`, `<p>${t.intro}</p>`, `<p class="hint">${t.needPhoto} <a href="${withoutPhotoPath(lang)}">${t.needPhotoLink}</a>.</p>`,
    `<p class="hint">${t.help} <a href="${helpPath(lang)}">${t.helpLink}</a>.</p>`];
  let module: string | undefined;
  if (!p.enabled) {
    parts.push(`<p>${t.off}</p>`);
  } else if (!p.user) {
    // A link, not a form: see accountPage.
    parts.push(
      `<p>${t.login} <a href="${privacyPath(lang)}">${t.privacyLink}</a></p>`,
      `<p><a class="button" href="/auth/osm/login?next=${encodeURIComponent(here)}">${t.loginButton}</a></p>`,
    );
  } else {
    // The OSM name is the person's own text, in whatever language they chose.
    parts.push(
      `<p class="hint">${t.signedIn} <strong lang="">${esc(p.user.name)}</strong> · <a href="${accountPath(lang)}">${t.account}</a></p>`,
      form(lang, here, p.user.role, Boolean(p.sending), p.sitekey, p.station, p.socket, p.location, p.newStation),
    );
    module = '/upload.js';
  }
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.desc,
    noindex: true,
    switchTo: { pt: uploadPath('pt') + q, en: uploadPath('en') + q },
    module,
    installDefer: true,
    body: `<div class="upload-page">\n${parts.join('\n')}\n</div>`,
  });
}
