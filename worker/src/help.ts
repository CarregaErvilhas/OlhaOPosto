// The user guide (/ajuda, /en/help): how to sign in, find a station, send a
// photo and what happens to it next. Fixed text, no database strings and no
// D1 reads, so it is plain markup and cached like the privacy page.
// Keep it true to the UI: the labels below are the ones the pages show, and
// the numbers come from the modules that enforce them. When a flow changes,
// this page changes in the same PR.
// pages.ts never imports this file (its footer uses helpPath from there), so
// there is no import cycle.
import { CATEGORY, PART_NAME } from './categories.ts';
import { COMMENTS_PER_DAY, COMMENT_MAX, myCommentsPath } from './comments.ts';
import { MAX_LEN, MIN_LEN } from './credit.ts';
import { BRAND, PICTURES, SITE, accountPath, androidAppPath, helpPath, layout, privacyPath, rankingPath, searchPath, termsPath, tripPath, uploadPath, withoutPhotoPath, type Lang } from './pages.ts';
import { DAILY_LIMIT, DAILY_LIMIT_OTHERS } from './photos.ts';
import { MEDALS, POINTS, SAME_TARGET_DAYS } from './points.ts';
import { REASONS, REASON_TEXT } from './reasons.ts';
import { DEADLINE_H } from './takedown.ts';
import { MAX_ACTIVE, TTL_DAYS } from './tokens.ts';
import { FAR_M, NEAR_DEFAULT_M } from './types.ts';

const MCP_URL = `${SITE}/mcp`;
// Connecting an assistant (#mcp): the button names are those in the official
// docs linked there, in English because that is all they give.
const CLAUDE_CONNECTORS = 'https://claude.ai/customize/connectors';
const CLAUDE_DOCS = 'https://claude.com/docs/connectors/custom/remote-mcp';
const CHATGPT_PLUGINS = 'https://chatgpt.com/plugins';
const CHATGPT_DOCS = 'https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt';
const CLAUDE_CODE_ADD = `claude mcp add --transport http --scope user olhaoposto ${MCP_URL}`;
const OSM_SIGNUP = 'https://www.openstreetmap.org/user/new';
const medal = (id: string) => MEDALS.find((m) => m.id === id)!.min;
const cat = (lang: Lang, c: keyof typeof CATEGORY) => `«${CATEGORY[c].name[lang]}»`;
const part = (lang: Lang, p: keyof typeof PART_NAME) => `«${PART_NAME[p][lang]}»`;
const reasons = (lang: Lang) => REASONS.map((r) => `<li>${REASON_TEXT[lang][r]}</li>`).join('\n');
const contributorLimit = DAILY_LIMIT.contributor;

function toc(items: [string, string][]): string {
  return `<nav aria-label="Índice"><ol>\n${items.map(([id, label]) => `<li><a href="#${id}">${label}</a></li>`).join('\n')}\n</ol></nav>`;
}

const PT_TOC: [string, string][] = [
  ['sessao', 'Iniciar sessão'],
  ['encontrar', 'Encontrar o posto'],
  ['enviar', 'Enviar uma foto'],
  ['categorias', 'As categorias'],
  ['consentimentos', 'O que confirmas ao enviar'],
  ['depois', 'Depois de enviar'],
  ['links', 'Fotos principais e links estáticos'],
  ['comentar', 'Comentar um posto, uma tomada ou um local'],
  ['conta', 'A tua conta: envios, pontos e nome'],
  ['mcp', 'Ligar um assistente de IA (MCP)'],
  ['tokens', 'Tokens de API'],
  ['errada', 'Uma foto na categoria errada'],
  ['remocao', 'Pedir a remoção de uma foto'],
  ['privacidade', 'Privacidade'],
];

const EN_TOC: [string, string][] = [
  ['sign-in', 'Signing in'],
  ['find', 'Finding the station'],
  ['send', 'Sending a photo'],
  ['categories', 'The categories'],
  ['consents', 'What you confirm when sending'],
  ['next', 'After you send'],
  ['links', 'Main photos and static links'],
  ['comment', 'Commenting on a station, socket or location'],
  ['account', 'Your account: uploads, points and name'],
  ['mcp', 'Connecting an AI assistant (MCP)'],
  ['tokens', 'API tokens'],
  ['wrong', 'A photo in the wrong category'],
  ['removal', 'Asking for a photo to be removed'],
  ['privacy', 'Privacy'],
];

export const HELP: Record<Lang, { title: string; description: string; body: string }> = {
  pt: {
    title: `Ajuda · ${BRAND}`,
    description: `Como enviar fotos de postos de carregamento para o ${BRAND}: iniciar sessão, encontrar o posto, as categorias e o que acontece depois.`,
    body: `<h1>Ajuda</h1>
<p>O ${BRAND} junta fotos de postos e tomadas de carregamento em Portugal. Cada posto e cada tomada tem um link estático que mostra a foto principal. Ver o site não precisa de conta; para enviar fotos, sim.</p>
${toc(PT_TOC)}

<h2 id="sessao">Iniciar sessão</h2>
<ol>
<li>Precisas de uma conta no OpenStreetMap (OSM). Se não tens, <a href="${OSM_SIGNUP}" rel="noopener">cria uma no openstreetmap.org</a>: é grátis.</li>
<li>Carrega em «Conta», no topo de qualquer página, ou abre <a href="${uploadPath('pt')}">Enviar fotos</a>.</li>
<li>Carrega em «Iniciar sessão com o OpenStreetMap». O OSM pergunta se autorizas o ${BRAND}; aceita.</li>
<li>Voltas ao ${BRAND} com a sessão iniciada. A conta mostra o teu nome e o teu papel.</li>
</ol>
<p>Só guardamos o número e o nome da tua conta no OSM, nunca o email. Uma conta nova é «contribuidor»: as fotos passam pela moderação antes de aparecerem.</p>

<h2 id="encontrar">Encontrar o posto</h2>
<p>Há cinco maneiras:</p>
<ul>
<li><strong>Pela tua localização:</strong> na página de envio, «Usar a minha localização» mostra os postos (ou os locais) num raio de ${NEAR_DEFAULT_M} m de ti. A localização é arredondada a cerca de 100 m antes de sair do teu dispositivo.</li>
<li><strong>Pelo GPS da foto:</strong> se abrires uma foto com GPS sem teres escolhido o sítio, a página mostra o que está num raio de ${NEAR_DEFAULT_M} m do lugar onde foi tirada. É normal não ter GPS: muitos telemóveis tiram-no da foto antes de a entregarem ao browser.</li>
<li><strong>Pesquisa:</strong> escreve o código do posto (por exemplo EZC-AMD-00051) ou da tomada, a referência OSM (<code>way/…</code>, <code>node/…</code>, <code>OSM-w…</code> ou o número), a localidade, a morada ou o operador, em «Procurar um posto» na página de envio ou na <a href="${searchPath('pt')}">pesquisa</a>. Um código completo vai direto ao posto. Na pesquisa e no mapa da página inicial, o nome de um local (um centro comercial, uma área de serviço) mostra também o local, marcado «Local», com ligação para a página dele. O mapa só tem o nível de cima (o hub, ou a estação fora de um hub); as estações dentro de um hub estão na pesquisa. O código de um local (<code>HUB-w…</code>, <code>EST-w…</code>) vai direto a ele: no mapa, se lá estiver, senão à página dele.</li>
<li><strong>Mapa:</strong> na página de envio, «Escolher no mapa» abre o mapa do OpenStreetMap. Aproxima, carrega em «Ir para a minha localização» ou escreve uma morada, localidade ou coordenadas GPS em «Ir para um local», e toca no posto (ou no local, se for isso que vais mostrar). O mapa só abre se carregares no botão.</li>
<li><strong>Pela página do posto:</strong> «Envia a primeira», «Enviar outra foto» e «Enviar foto desta tomada» (numa tomada) abrem o envio com o posto já escolhido. Na página de um local, «Enviar uma foto do local» e «Enviar uma foto desta zona» (em cada zona de um hub) abrem-no com o local já escolhido.</li>
</ul>
<p>Não encontras o posto? Nem no NAP nem no OpenStreetMap: carrega em «Não encontras o posto? Adicionar posto em falta» (na pesquisa ou na página de envio). Procura a morada, põe o pino no mapa, escreve o nome e, se tiveres, uma referência. O posto só é criado quando enviares a primeira foto (sem foto, é descartado); um moderador revê-o depois.</p>
<p>Não sabes o que fotografar? A lista dos <a href="${withoutPhotoPath('pt')}">postos que ainda não têm foto</a> filtra por concelho e operador. Se tens uma hora livre, <a href="${tripPath('pt')}" target="_blank" rel="noopener">planeia uma volta</a>: diz de onde sais e quanto tempo tens, e escolhemos as paragens. No Android, há também <a href="${androidAppPath('pt')}" target="_blank" rel="noopener">uma app</a> que te avisa quando há um perto de ti ou mais à frente na estrada, e que envia as tuas fotos para aqui.</p>

<h2 id="enviar">Enviar uma foto</h2>
<p>Tudo o que mexe na foto acontece no teu telemóvel ou computador: o original nunca sai de lá. A página <a href="${uploadPath('pt')}">Enviar fotos</a> tem cinco passos:</p>
<ol>
<li><strong>1 · Sítio:</strong> primeiro diz de que é a foto: «Posto» (um carregador, uma tomada dele ou a chapa) ou «Local» (o sítio todo). A pesquisa, os resultados e o mapa mostram só postos ou só locais, conforme a escolha. Encontra o sítio (<a href="#encontrar">acima</a>) e toca nele: nenhum vem escolhido por ti. Depois vês o que já lá há: o local a que o posto pertence, as tomadas, os outros postos e as fotos publicadas. Se escolheres um posto e passares a «Local», fica escolhido o local desse posto; num local com zonas, podes escolher só uma. «Mudar de sítio» volta à pesquisa.</li>
<li><strong>2 · Foto:</strong> «Escolher a foto» ou, num computador, arrasta as fotos para a caixa à volta do botão. JPEG, PNG ou HEIC, até 40 MB. Escolhe o original da câmara: uma cópia guardada de um site ou de uma conversa costuma vir reduzida, e a página avisa quando a foto é pequena. Podes escolher várias, de uma vez ou aos poucos: o botão e a caixa juntam as novas à lista, sem repetir a mesma foto, e «Remover» tira uma da lista. Preenches uma de cada vez, e cada uma tem o seu sítio. Podes mudar de foto quando quiseres, carregando no nome dela na lista: o que já fizeste em cada uma fica guardado enquanto a página estiver aberta. A lista diz para onde vai cada foto e o que lhe falta. O sítio escolhido antes da primeira foto é o dela. A seguinte só o traz escolhido se o GPS mostrar que foi tirada perto; sem GPS, abre sem sítio, e «Usar o sítio da foto anterior» escolhe-o com um toque. Se o GPS da foto disser que foi tirada longe do sítio escolhido, a página avisa. Também podes começar pela foto e escolher o sítio depois.</li>
<li><strong>3 · O que mostra:</strong> num posto, escolhe um dos cartões (abaixo, <a href="#categorias">as categorias</a>); com ${cat('pt', 'tomada')}, escolhe também a tomada, pelo código EVSE do autocolante. Num local, escolhe a parte. Uma linha diz o que acontece à foto e o link estático que pode ganhar.</li>
<li><strong>4 · Privacidade:</strong> as caras e as matrículas são procuradas automaticamente e desfocadas. As zonas sugeridas têm um ponto de interrogação, como «Matrícula? 1». <strong>A procura pode falhar</strong>: deixa escapar algumas e às vezes toma um sinal por uma matrícula. Confirma cada zona, desliga as que não servirem e acrescenta as que faltarem com «Desenhar zona». Para as que ficam pequenas, ao fundo, amplia a foto com os botões + e −, com dois dedos ou com Ctrl (ou Cmd) e a roda do rato; «Foto inteira» volta ao início. Ampliar só muda o que vês, não o que é enviado. Toca numa zona para a ligar ou desligar. Arrasta-a para a mover, e puxa as pegas dos cantos para mudar o tamanho; com o dedo, se não tiver pegas, mantém-no quieto em cima dela até aparecerem. A lista abaixo também as liga, desliga e apaga. No fim, confirma que não há caras nem matrículas legíveis nessa foto. Se depois destapares, moveres ou encolheres uma zona, a página volta a pedir a confirmação. «Preencher a foto seguinte» passa à próxima a que falte alguma coisa.</li>
<li><strong>5 · Enviar:</strong> com várias fotos, a lista mostra para onde vai cada uma: confirma-a. Carrega na confirmação (<a href="#consentimentos">abaixo</a>) e em «Enviar a foto» ou «Enviar as fotos prontas». As prontas seguem todas, uma atrás da outra; as outras ficam na lista, com o que já preencheste. Deixa a página aberta até acabar. Se uma falhar, a página abre-a e diz porquê. «Ver os meus envios» mostra o estado de cada foto enviada. «Foto seguinte» passa à próxima por enviar; depois da última, «Enviar outra foto deste posto» (ou «deste local») abre o envio outra vez, já com o posto, a tomada ou o local da última foto enviada, e «Ver a página do posto» (ou «do local») abre a página dele, para veres como ficou. Para uma foto de outro sítio, abre <a href="${uploadPath('pt')}">Enviar fotos</a>.</li>
</ol>
<p>Limites: ${contributorLimit} fotos por dia para contribuidores, ${DAILY_LIMIT_OTHERS} para as outras contas. Seguem até 6 por minuto: com mais, a página espera e continua sozinha.</p>

<h2 id="categorias">As categorias</h2>
<p>A categoria diz o que a foto mostra e onde fica. Se te enganares, um moderador corrige-a.</p>
<ul>
<li><strong>${cat('pt', 'posto')}:</strong> ${CATEGORY.posto.hint.pt} ${CATEGORY.posto.effect.pt}</li>
<li><strong>${cat('pt', 'tomada')}:</strong> ${CATEGORY.tomada.hint.pt} ${CATEGORY.tomada.effect.pt} Só existe para tomadas com código EVSE no NAP.</li>
<li><strong>${cat('pt', 'chapa')}:</strong> ${CATEGORY.chapa.hint.pt} ${CATEGORY.chapa.effect.pt}</li>
<li><strong>${cat('pt', 'local')}:</strong> ${CATEGORY.local.hint.pt} Um local é um hub, como um centro comercial, ou a estação à volta dos carregadores. Escolhe-se logo no passo 1, em «De que é a foto?»; no passo 3 escolhes a parte:
<ul>
<li>${part('pt', 'overview')}: o sítio todo, como quem chega o vê. Pode passar a foto principal do local.</li>
<li>${part('pt', 'entrance')}: por onde se entra para chegar aos carregadores.</li>
<li>${part('pt', 'signs')}: as placas que levam aos carregadores.</li>
</ul>
A entrada e a sinalética ficam na página do local, em «Como encontrar os carregadores», sem link estático.</li>
</ul>

<h2 id="consentimentos">O que confirmas ao enviar</h2>
<p>São duas confirmações, uma em cada foto e outra para todas as que envias juntas:</p>
<ul>
<li>«Confirmo que não há caras nem matrículas legíveis nesta foto.» No passo 4, com a foto à vista.</li>
<li>«Tirei as fotos que vou enviar, aceito as condições de utilização e publico-as sob CC BY-SA 4.0, com autorização para dados derivados em ODbL.» Quer dizer: qualquer pessoa pode usar a foto, desde que indique o autor e a licença. As regras estão nas <a href="${termsPath('pt')}">condições de utilização</a>.</li>
</ul>

<h2 id="depois">Depois de enviar</h2>
<ul>
<li><strong>Moderação:</strong> a foto fica à espera de um moderador. Contas «de confiança» publicam logo num posto ativo, com ou sem GPS na foto; só vão para a moderação se o GPS disser que foi tirada a mais de ${FAR_M} m, ou se o posto não estiver ativo.</li>
<li><strong>Aprovada:</strong> fica pública no Panoramax, na galeria do posto (ou do local, numa foto do local), e aparece na página do posto, com o teu nome. Tem uma página própria, com o autor, a licença e o texto para quem a quiser usar.</li>
<li><strong>Categoria corrigida:</strong> o moderador pode mudar a categoria, a tomada ou o posto (no mesmo sítio) antes de aprovar. Vês «Categoria corrigida para…» nos teus envios.</li>
<li><strong>Recusada:</strong> a foto é apagada. Vês o motivo nos teus envios, e às vezes uma nota do moderador. Os motivos:
<ul>
${reasons('pt')}
</ul></li>
</ul>

<h2 id="links">Fotos principais e links estáticos</h2>
<p>Cada posto e cada tomada tem um link que nunca muda: <code>${PICTURES}/EZC-AMD-00051.jpg</code> para um posto, e o código EVSE sem asteriscos para uma tomada (<code>${PICTURES}/PTEZCEAMD000511.jpg</code>). Há três tamanhos: <code>.thumb.jpg</code> (400 px), <code>.jpg</code> (1024 px) e <code>.full.jpg</code> (2048 px). Apps, mapas e o OpenStreetMap usam estes links.</p>
<ul>
<li>O link mostra a <strong>foto principal</strong>. A primeira foto aprovada de um posto ou tomada que ainda não tem principal passa a ser a principal. Uma foto de tomada também passa a principal do posto, se o posto não tiver nenhuma.</li>
<li>Os moderadores podem trocar a principal por uma melhor. O link continua o mesmo; só muda a foto.</li>
<li>Sem foto principal, o link responde 404.</li>
<li>As outras fotos aparecem na página do posto, em «Outras fotos», e as chapas em «Chapas».</li>
</ul>

<h2 id="comentar">Comentar um posto, uma tomada ou um local</h2>
<p>No fim da página de cada posto e de cada local há uma caixa «Comentários», para o que é útil saber: o acesso, o horário, o estado das tomadas, onde estacionar. Precisas de iniciar sessão.</p>
<ul>
<li><strong>Posto:</strong> qualquer um com página: do NAP, só do OpenStreetMap (em construção ou ao serviço), adicionado manualmente ou por confirmar. Num posto «Por confirmar» pode não haver nada: diz o que viste, mesmo que seja isso.</li>
<li><strong>Tomada:</strong> na página do posto, carrega em «Comentar esta tomada» ou escolhe-a em «É sobre uma tomada?». O comentário fica no posto e diz de que tomada fala.</li>
<li><strong>Local:</strong> na página do local, para o que vale para o sítio todo. Um local que deixou de existir mostra os comentários que tem, mas não aceita novos.</li>
</ul>
<p>Até ${COMMENT_MAX} caracteres e ${COMMENTS_PER_DAY} comentários por dia. Enquanto não tiveres um comentário publicado, o que escreves espera por um moderador; com um publicado, ou numa conta de confiança, aparece logo. Vês o estado de todos, e apagas os teus, em <a href="${myCommentsPath('pt')}">«Os meus comentários»</a>. «Denunciar» avisa os moderadores de um comentário que não cumpre as <a href="${termsPath('pt')}#comentarios">condições</a>.</p>
<p>Num posto com perguntas por responder, a resposta é um comentário nesse posto. Também podes responder na app <a href="${androidAppPath('pt')}">Cabo Solto para Android</a>, com a mesma conta, as mesmas regras e o mesmo limite.</p>

<h2 id="conta">A tua conta: envios, pontos e nome</h2>
<p>Na <a href="${accountPath('pt')}">conta</a>:</p>
<ul>
<li><strong>Os meus envios:</strong> as tuas fotos e o estado de cada uma: à espera de um moderador, publicada, é a foto principal, recusada (com o motivo), removida, ou oculta à espera da decisão sobre um pedido de remoção.</li>
<li><strong>Pontos:</strong> +${POINTS.approved} por foto aprovada; +${POINTS.first_photo} pela primeira foto de um posto, tomada ou local; +${POINTS.refresh} quando a tua foto substitui uma principal com mais de 12 meses. +${POINTS.answer} por responder, num comentário, a uma dúvida em aberto sobre um posto. Várias fotos tuas no mesmo alvo em ${SAME_TARGET_DAYS} dias contam uma vez, e várias respostas também. Só conta o que está publicado.</li>
<li><strong>Medalhas:</strong> bronze com ${medal('bronze')} pontos, prata com ${medal('silver')}, ouro com ${medal('gold')}.</li>
<li><strong>Ranking:</strong> o <a href="${rankingPath('pt')}">ranking</a> do mês e de sempre. «Sair do ranking» tira-te da lista; os pontos continuam a contar.</li>
<li><strong>Nome a mostrar:</strong> o crédito das tuas fotos. Por defeito é o teu nome no OSM; podes escolher um pseudónimo, de ${MIN_LEN} a ${MAX_LEN} caracteres, diferente do de outra pessoa. Podes mudar uma vez por dia; as fotos já publicadas atualizam-se nas horas seguintes.</li>
</ul>

<h2 id="mcp">Ligar um assistente de IA (MCP)</h2>
<p>Cola este endereço no teu assistente e ele passa a procurar postos e fotos no ${BRAND}:</p>
<p><code>${MCP_URL}</code></p>
<p>Abri-lo no browser não mostra nada de útil: é para o assistente, não para ti. MCP é o nome da ligação entre assistentes de IA e outros sites. Os botões abaixo estão em inglês, como na documentação do Claude e do ChatGPT; no teu ecrã podem estar traduzidos.</p>

<h3 id="mcp-claude">Claude</h3>
<p>Funciona em todos os planos; o gratuito só aceita um conector personalizado. Numa conta Team ou Enterprise, é o dono da organização (<i>Owner</i>) quem o adiciona.</p>
<ol>
<li>No site ou na app para computador, abre os <a href="${CLAUDE_CONNECTORS}" rel="noopener">conectores do Claude</a> («Customize», «Connectors»).</li>
<li>Carrega em «Add» e depois em «Add custom connector».</li>
<li>Cola o endereço e carrega em «Continue».</li>
<li>Na forma de entrar, escolhe «Sign in when needed», se aparecer: só te pede a conta quando for precisa. Se não aparecer, escolhe «OAuth» e liga essa opção no menu dos três pontos, em «Other options».</li>
<li>Carrega em «Add» e, se aparecer, em «Connect».</li>
<li>Numa conversa, carrega em «+» e confirma que o conector está ligado.</li>
</ol>
<p><strong>No telemóvel:</strong> adiciona-o primeiro no computador ou no site. Depois aparece na app para iPhone e Android, com a mesma conta.</p>
<p>Se os ecrãs tiverem mudado, vê as <a href="${CLAUDE_DOCS}" rel="noopener">instruções do Claude</a>.</p>

<h3 id="mcp-chatgpt">ChatGPT</h3>
<p>Só se adiciona no site, não na app de telemóvel. Funciona numa conta gratuita. Numa conta de empresa ou de escola (Business, Enterprise ou Edu), pode ter de ser o administrador a adicioná-lo ou a autorizar-te.</p>
<ol>
<li>Abre os <a href="${CHATGPT_PLUGINS}" rel="noopener">Plugins do ChatGPT</a>.</li>
<li>Carrega em «+» e depois em «Add custom MCP server».</li>
<li>Dá-lhe um nome, por exemplo olhaoposto, e cola o endereço em «Server URL».</li>
<li>Na autenticação, escolhe «No authentication» para só ler, ou «OAuth» para entrares com a tua conta. Se começares só a ler e depois quiseres entrar, remove o plugin e adiciona-o outra vez com «OAuth».</li>
<li>Lê o aviso de risco, marca «I understand and want to continue» e carrega em «Create as a plugin».</li>
<li>Instala o plugin que apareceu. Numa conversa nova, escreve <code>@</code> e escolhe-o.</li>
</ol>
<p>Se os ecrãs tiverem mudado, vê as <a href="${CHATGPT_DOCS}" rel="noopener">instruções da OpenAI</a>.</p>

<h3 id="mcp-claude-code">Claude Code</h3>
<p>No terminal, corre:</p>
<p><code>${CLAUDE_CODE_ADD}</code></p>
<p>Para ler, está pronto. Para entrares com a tua conta, corre <code>claude mcp login olhaoposto</code> e segue os passos no browser.</p>

<h3 id="mcp-other">Outros assistentes</h3>
<p>Serve qualquer um que aceite servidores MCP remotos por <i>Streamable HTTP</i>. Procura «MCP», «Connectors» ou «Tools» nas definições, escolhe o tipo HTTP, se perguntar, e cola o endereço. Para ler, não precisas de autenticação. Para escrever, usa OAuth; se o programa não o tiver, usa um <a href="#tokens">token de API</a> no cabeçalho <code>Authorization: Bearer</code>.</p>

<h3 id="mcp-ask">O que podes pedir</h3>
<ul>
<li>«Que postos de Sintra ainda não têm foto? Dá-me o link para enviar uma foto de cada um.»</li>
<li>«Mostra-me a foto do posto ACC-GRD-00044 e diz-me quem a tirou.»</li>
<li>«O que dizem os comentários e as avaliações do posto ACC-GRD-00044?»</li>
</ul>

<h3 id="mcp-account">Quando precisas de conta</h3>
<p>Ler não pede conta nenhuma: postos, fotos, comentários, avaliações e ranking. Para mudar alguma coisa, como retirar uma foto tua, o assistente abre o ${BRAND}: entras com o OpenStreetMap, vês o que ele vai poder fazer e carregas em «Autorizar». Age em teu nome, com o teu papel e os teus limites, e nunca vê a tua palavra-passe.</p>
<p>Para lhe tirar o acesso, abre a <a href="${accountPath('pt')}#h-agents">conta</a> e, em «Agentes ligados (MCP)», carrega em «Desligar». Ele deixa de agir em teu nome, mas continua a poder ler, como qualquer pessoa. Para o tirar de vez, remove também o conector no assistente.</p>

<h3 id="mcp-photos">Enviar fotos: usa a página, não o chat</h3>
<p><strong>Anexar uma foto à conversa e pedir ao assistente que a envie não é um caminho fiável.</strong> O ${BRAND} só aceita a foto em três tamanhos JPEG, com caras e matrículas já desfocadas e sem metadados. O anexo do chat não chega cá sozinho: o assistente teria de preparar os três ficheiros e de os passar como texto ou de os pôr num link público.</p>
<p>Pede-lhe antes o link de envio do posto, que é <code>${SITE}${uploadPath('pt')}?posto=</code> seguido do código (<a href="${uploadPath('pt')}?posto=EZC-AMD-00051">exemplo</a>). Abre-o no telemóvel e escolhe a foto: a página procura as caras e as matrículas, tira os metadados e faz os três tamanhos por ti. Confirma tu o que ficou desfocado.</p>

<h2 id="tokens">Tokens de API</h2>
<p>Para enviar fotos a partir de um programa. Na conta, em «Tokens de API», dás um nome, escolhes o que o token pode fazer e a validade (${TTL_DAYS.join(', ')} dias) e carregas em «Criar token». O token aparece uma vez: copia-o logo. Até ${MAX_ACTIVE} ativos; «Revogar» desliga um. Age em teu nome, com o teu papel e os teus limites. Ler a API não precisa de token.</p>
<p>«Cabo Solto (Android)» nessa lista é a app Cabo Solto, onde entraste com a tua conta. Só pode enviar fotos e, desde a versão 0.8, comentar postos, que é como lá se responde às perguntas. Revogá-lo é o mesmo que sair na app.</p>

<h2 id="errada">Uma foto na categoria errada</h2>
<p>Viste uma foto de tomada marcada como posto, ou uma chapa na galeria errada? Abre a página da foto (carrega na foto) e carrega em «Categoria errada?». Escolhe a categoria certa e envia. Não precisas de conta e não guardamos quem enviou. Um moderador vê a marca e corrige a foto.</p>

<h2 id="remocao">Pedir a remoção de uma foto</h2>
<p>Se uma foto mostra a tua cara, a tua matrícula, a tua casa, ou é tua e foi publicada sem autorização:</p>
<ol>
<li>Carrega em «Pedir remoção» na página da foto ou do posto, ou no botão «Report» no visualizador do Panoramax. Todos abrem o mesmo <a href="/report">formulário de remoção</a>.</li>
<li>Diz que foto é (o código do posto ou da tomada, ou o link) e porquê.</li>
<li>Carrega em «Pedir remoção». Não precisas de conta nem de deixar contacto.</li>
</ol>
<p>A foto fica oculta logo que o pedido chega, e um moderador decide em ${DEADLINE_H} horas se a apaga de vez, a desfoca ou a mantém.</p>

<h2 id="privacidade">Privacidade</h2>
<ul>
<li>As caras e as matrículas são procuradas e desfocadas no teu dispositivo, e tu confirmas. O modelo que procura as matrículas é de ankandrew, com a licença GPL-3.0 (<a href="/models/README.txt" lang="en">origem</a> e <a href="/models/GPL-3.0.txt" lang="en">licença</a>, em inglês). Um moderador vê cada foto antes de a publicar, exceto as que são publicadas logo (as de moderadores e administradores e, nos casos descritos em «Moderação», as das contas «de confiança»): nessas, só tu confirmas.</li>
<li>Todo o EXIF sai da imagem antes do envio: GPS, data, câmara e número de série. O original nunca é enviado.</li>
<li>A data e o GPS da foto vão à parte. A data é publicada com a foto; o GPS é só para a moderação e nunca é publicado. O Panoramax recebe as coordenadas do posto ou do local (ou de um ponto a poucos metros, para não ficar por cima de outro), nunca as tuas.</li>
</ul>
<p>Tudo o que guardamos está na <a href="${privacyPath('pt')}">política de privacidade</a>.</p>`,
  },
  en: {
    title: `Help · ${BRAND}`,
    description: `How to send photos of charging stations to ${BRAND}: signing in, finding the station, the categories and what happens next.`,
    body: `<h1>Help</h1>
<p>${BRAND} collects photos of charging stations and sockets in Portugal. Each station and each socket has a static link that shows its main photo. You need no account to browse the site; you do to send photos.</p>
${toc(EN_TOC).replace('aria-label="Índice"', 'aria-label="Contents"')}

<h2 id="sign-in">Signing in</h2>
<ol>
<li>You need an OpenStreetMap (OSM) account. If you have none, <a href="${OSM_SIGNUP}" rel="noopener">create one on openstreetmap.org</a>: it is free.</li>
<li>Press “Account” at the top of any page, or open <a href="${uploadPath('en')}">Upload photos</a>.</li>
<li>Press “Sign in with OpenStreetMap”. OSM asks whether you authorise ${BRAND}; accept.</li>
<li>You come back to ${BRAND} signed in. The account page shows your name and role.</li>
</ol>
<p>We only keep your OSM account number and name, never your email. A new account is a “contributor”: photos are moderated before they appear.</p>

<h2 id="find">Finding the station</h2>
<p>There are five ways:</p>
<ul>
<li><strong>From your location:</strong> on the upload page, “Use my location” lists the stations (or the locations) within ${NEAR_DEFAULT_M} m of you. Your location is rounded to about 100 m before it leaves your device.</li>
<li><strong>From the photo’s GPS:</strong> if you open a photo with GPS before choosing the place, the page lists what is within ${NEAR_DEFAULT_M} m of where it was taken. Having no GPS is normal: many phones remove it from a photo before handing it to the browser.</li>
<li><strong>Search:</strong> type the station code (for example EZC-AMD-00051) or the socket code, the OSM reference (<code>way/…</code>, <code>node/…</code>, <code>OSM-w…</code> or the number), the town, the address or the operator, in “Find a station” on the upload page or in the <a href="${searchPath('en')}">search</a>. A full code goes straight to the station. In the search and on the home page map, a location’s name (a shopping centre, a service area) also shows the location, marked “Location”, linked to its page. The map only has the top level (the hub, or a charging station outside a hub); the charging stations inside a hub are in the search. A location’s code (<code>HUB-w…</code>, <code>EST-w…</code>) goes straight to it: on the map if it is there, otherwise to its page.</li>
<li><strong>Map:</strong> on the upload page, “Choose on the map” opens the OpenStreetMap map. Zoom in, press “Go to my location” or type an address, town or GPS coordinates in “Go to a place”, and tap the station (or the location, if that is what you will show). The map only opens if you press the button.</li>
<li><strong>From the station page:</strong> “Send the first one”, “Send another photo” and “Send a photo of this socket” (on a socket) open the upload page with the station already chosen. On a location page, “Send a photo of the location” and “Send a photo of this zone” (on each zone of a hub) open it with the location already chosen.</li>
</ul>
<p>Cannot find the station? Neither in the NAP nor in OpenStreetMap: press “Station not listed? Add a missing station” (in the search or on the upload page). Search an address, put the pin on the map, write the name and, if you have one, a reference. The station is only created when you send its first photo (without a photo, it is discarded); a moderator reviews it later.</p>
<p>Not sure what to photograph? The list of <a href="${withoutPhotoPath('en')}">stations that still have no photo</a> filters by municipality and operator. With an hour to spare, <a href="${tripPath('en')}" target="_blank" rel="noopener">plan a trip</a>: say where you start and how long you have, and we pick the stops. On Android, there is also <a href="${androidAppPath('en')}" target="_blank" rel="noopener">an app</a> that gives you a heads-up when one is nearby or ahead, and sends your photos here.</p>

<h2 id="send">Sending a photo</h2>
<p>Everything that touches the photo happens on your phone or computer: the original never leaves it. The <a href="${uploadPath('en')}">Upload photos</a> page has five steps:</p>
<ol>
<li><strong>1 · Place:</strong> first say what the photo is of: a “Station” (one charger, one of its sockets or its rating plate) or a “Location” (the whole place). The search, the results and the map then show only stations or only locations. Find the place (<a href="#find">above</a>) and tap it: none is chosen for you. You then see what is already there: the location the station belongs to, its sockets, the other stations and the published photos. If you choose a station and switch to “Location”, that station’s location is chosen; at a location with zones, you can choose just one. “Change the place” goes back to the search.</li>
<li><strong>2 · Photo:</strong> “Choose the photo” or, on a computer, drag the photos onto the box around the button. JPEG, PNG or HEIC, up to 40 MB. Choose the camera original: a copy saved from a website or a chat is usually reduced, and the page tells you when a photo is small. You can choose several, all at once or a few at a time: the button and the box add the new ones to the list, never the same photo twice, and “Remove” takes one off. You fill in one at a time, and each has its own place. You can switch photos whenever you like by pressing a name in the list: what you did to each one is kept while the page is open. The list says where each photo goes and what it still needs. The place chosen before the first photo is that photo’s. The next one only brings it already chosen if its GPS shows it was taken nearby; without GPS it opens with no place, and “Use the previous photo’s place” chooses it with one tap. If a photo’s GPS says it was taken far from the place chosen, the page tells you. You can also start with the photo and choose the place later.</li>
<li><strong>3 · What it shows:</strong> for a station, pick one of the cards (see <a href="#categories">the categories</a>); with ${cat('en', 'tomada')}, pick the socket too, by the EVSE code on its sticker. For a location, pick the part. A line says what happens to the photo and which static link it can get.</li>
<li><strong>4 · Privacy:</strong> faces and number plates are looked for automatically, and blurred. The suggested areas have a question mark, as in “Number plate? 1”. <strong>The search can go wrong</strong>: it misses some, and sometimes takes a sign for a number plate. Check each area, turn off the ones that are wrong and add any missing one with “Draw an area”. For the small ones in the background, enlarge the photo with the + and − buttons, with two fingers, or with Ctrl (or Cmd) and the mouse wheel; “Whole photo” goes back. Zooming only changes what you see, not what is sent. Tap an area to turn it on or off. Drag it to move it, and pull the handles at its corners to resize it; with a finger, if it has no handles, hold still on it until they appear. The list below also turns them on or off and deletes them. Then confirm there are no readable faces or number plates in that photo. If you later uncover, move or shrink an area, the page asks you to confirm again. “Fill in the next photo” moves to the next one with something missing.</li>
<li><strong>5 · Send:</strong> with several photos, the list shows where each one goes: check it. Press the confirmation (<a href="#consents">below</a>) and “Send the photo” or “Send the photos that are ready”. The ones that are ready all go, one after the other; the others stay in the list, with what you have filled in. Keep the page open until it ends. If one fails, the page opens it and says why. “See my uploads” shows the state of each photo sent. “Next photo” moves to the next one left to send; after the last one, “Send another photo of this station” (or “of this location”) opens the upload page again, with the station, socket or location of the last photo sent already chosen; for another place, open <a href="${uploadPath('en')}">Upload photos</a>.</li>
</ol>
<p>Limits: ${contributorLimit} photos a day for contributors, ${DAILY_LIMIT_OTHERS} for other accounts. They go up to 6 a minute: with more, the page waits and goes on by itself.</p>

<h2 id="categories">The categories</h2>
<p>The category says what the photo shows and where it goes. If you get it wrong, a moderator fixes it.</p>
<ul>
<li><strong>${cat('en', 'posto')}:</strong> ${CATEGORY.posto.hint.en} ${CATEGORY.posto.effect.en}</li>
<li><strong>${cat('en', 'tomada')}:</strong> ${CATEGORY.tomada.hint.en} ${CATEGORY.tomada.effect.en} Only for sockets with an EVSE code in the NAP.</li>
<li><strong>${cat('en', 'chapa')}:</strong> ${CATEGORY.chapa.hint.en} ${CATEGORY.chapa.effect.en}</li>
<li><strong>${cat('en', 'local')}:</strong> ${CATEGORY.local.hint.en} A location is a hub, such as a shopping centre, or the station area around the chargers. You choose it in step 1, under “What is the photo of?”; in step 3 you pick the part:
<ul>
<li>${part('en', 'overview')}: the whole place, as you see it arriving. It can become the location’s main photo.</li>
<li>${part('en', 'entrance')}: where you go in to reach the chargers.</li>
<li>${part('en', 'signs')}: the signs that lead to the chargers.</li>
</ul>
The entrance and the signs go on the location page, under “How to find the chargers”, with no static link.</li>
</ul>

<h2 id="consents">What you confirm when sending</h2>
<p>There are two confirmations, one on each photo and one for all the photos you send together:</p>
<ul>
<li>“I confirm there are no readable faces or number plates in this photo.” In step 4, with the photo in view.</li>
<li>“I took the photos I am sending, accept the terms of use and publish them under CC BY-SA 4.0, with permission for derived data under ODbL.” That means anyone may use the photo, as long as they credit the author and the licence. The rules are in the <a href="${termsPath('en')}">terms of use</a>.</li>
</ul>

<h2 id="next">After you send</h2>
<ul>
<li><strong>Moderation:</strong> the photo waits for a moderator. “Trusted” accounts publish straight away on an active station, with or without GPS in the photo; they are only moderated when the GPS says it was taken more than ${FAR_M} m away, or when the station is not active.</li>
<li><strong>Approved:</strong> it becomes public on Panoramax, in the station’s gallery (or the location’s, for a photo of the location), and shows on the station page with your name. It has its own page, with the author, the licence and the text for anyone who wants to reuse it.</li>
<li><strong>Category fixed:</strong> the moderator may change the category, the socket or the station (in the same place) before approving. You see “Category corrected to…” in your uploads.</li>
<li><strong>Rejected:</strong> the photo is deleted. You see the reason in your uploads, sometimes with a note from the moderator. The reasons:
<ul>
${reasons('en')}
</ul></li>
</ul>

<h2 id="links">Main photos and static links</h2>
<p>Each station and each socket has a link that never changes: <code>${PICTURES}/EZC-AMD-00051.jpg</code> for a station, and the EVSE code without asterisks for a socket (<code>${PICTURES}/PTEZCEAMD000511.jpg</code>). There are three sizes: <code>.thumb.jpg</code> (400 px), <code>.jpg</code> (1024 px) and <code>.full.jpg</code> (2048 px). Apps, maps and OpenStreetMap use these links.</p>
<ul>
<li>The link shows the <strong>main photo</strong>. The first approved photo of a station or socket that has no main photo yet becomes its main photo. A socket photo also becomes the station’s main photo if the station has none.</li>
<li>Moderators can swap the main photo for a better one. The link stays the same; only the photo changes.</li>
<li>Without a main photo, the link answers 404.</li>
<li>The other photos show on the station page under “More photos”, and rating plates under “Rating plates”.</li>
</ul>

<h2 id="comment">Commenting on a station, socket or location</h2>
<p>At the end of each station’s and each location’s page there is a “Comments” box, for what is useful to know: access, opening hours, the state of the sockets, where to park. You need to sign in.</p>
<ul>
<li><strong>Station:</strong> any with a page: from the NAP, only on OpenStreetMap (under construction or in service), added manually or to confirm. At a station “To confirm” there may be nothing: say what you saw, even if that is it.</li>
<li><strong>Socket:</strong> on the station page, press “Comment on this socket” or choose it under “Is it about a socket?”. The comment stays on the station and says which socket it is about.</li>
<li><strong>Location:</strong> on the location page, for what applies to the whole place. A location that no longer exists shows the comments it has but takes no new ones.</li>
</ul>
<p>Up to ${COMMENT_MAX} characters and ${COMMENTS_PER_DAY} comments a day. Until you have a published comment, what you write waits for a moderator; with one published, or on a trusted account, it shows at once. You see the state of them all, and delete your own, in <a href="${myCommentsPath('en')}">“My comments”</a>. “Report” tells the moderators about a comment that breaks the <a href="${termsPath('en')}#comentarios">terms</a>.</p>
<p>On a station with open questions, the answer is a comment on that station. You can also answer in the <a href="${androidAppPath('en')}">Cabo Solto app for Android</a>, with the same account, the same rules and the same limit.</p>

<h2 id="account">Your account: uploads, points and name</h2>
<p>On your <a href="${accountPath('en')}">account</a> page:</p>
<ul>
<li><strong>My uploads:</strong> your photos and the state of each: waiting for a moderator, published, the main photo, rejected (with the reason), removed, or hidden while a removal request is decided.</li>
<li><strong>Points:</strong> +${POINTS.approved} per approved photo; +${POINTS.first_photo} for the first photo of a station, socket or location; +${POINTS.refresh} when your photo replaces a main photo more than 12 months old. +${POINTS.answer} for answering, in a comment, an open question about a station. Several photos of yours on the same target within ${SAME_TARGET_DAYS} days count once, and so do several answers. Only what is published counts.</li>
<li><strong>Medals:</strong> bronze at ${medal('bronze')} points, silver at ${medal('silver')}, gold at ${medal('gold')}.</li>
<li><strong>Ranking:</strong> the <a href="${rankingPath('en')}">ranking</a> for the month and for all time. “Leave the ranking” takes you off the list; your points still count.</li>
<li><strong>Display name:</strong> the credit on your photos. By default it is your OSM name; you can choose a pseudonym, ${MIN_LEN} to ${MAX_LEN} characters, different from anyone else’s. You can change it once a day; photos already published update over the next hours.</li>
</ul>

<h2 id="mcp">Connecting an AI assistant (MCP)</h2>
<p>Paste this address into your assistant and it can search ${BRAND} for stations and photos:</p>
<p><code>${MCP_URL}</code></p>
<p>Opening it in your browser shows nothing useful: it is for the assistant, not for you. MCP is the name of the link between AI assistants and other sites.</p>

<h3 id="mcp-claude">Claude</h3>
<p>It works on every plan; the free one takes only one custom connector. On a Team or Enterprise account, an Owner of the organisation adds it.</p>
<ol>
<li>On the website or the desktop app, open <a href="${CLAUDE_CONNECTORS}" rel="noopener">Claude’s connectors</a> (“Customize”, “Connectors”).</li>
<li>Press “Add”, then “Add custom connector”.</li>
<li>Paste the address and press “Continue”.</li>
<li>For the sign-in, choose “Sign in when needed” if you see it: it only asks for your account when it needs one. If you do not, choose “OAuth” and turn that option on in the three-dot menu, under “Other options”.</li>
<li>Press “Add” and, if it shows, “Connect”.</li>
<li>In a chat, press “+” and check that the connector is on.</li>
</ol>
<p><strong>On your phone:</strong> add it on a computer or on the website first. It then shows in the iPhone and Android apps, with the same account.</p>
<p>If the screens have changed, see <a href="${CLAUDE_DOCS}" rel="noopener">Claude’s instructions</a>.</p>

<h3 id="mcp-chatgpt">ChatGPT</h3>
<p>You can only add it on the website, not in the phone app. It works on a free account. On a work or school account (Business, Enterprise or Edu), an admin may have to add it or give you permission.</p>
<ol>
<li>Open <a href="${CHATGPT_PLUGINS}" rel="noopener">ChatGPT’s Plugins</a>.</li>
<li>Press “+”, then “Add custom MCP server”.</li>
<li>Give it a name, for example olhaoposto, and paste the address into “Server URL”.</li>
<li>For authentication, choose “No authentication” to read only, or “OAuth” to sign in with your account. If you start by only reading and want to sign in later, remove the plugin and add it again with “OAuth”.</li>
<li>Read the risk warning, tick “I understand and want to continue” and press “Create as a plugin”.</li>
<li>Install the plugin that appears. In a new chat, type <code>@</code> and pick it.</li>
</ol>
<p>If the screens have changed, see <a href="${CHATGPT_DOCS}" rel="noopener">OpenAI’s instructions</a>.</p>

<h3 id="mcp-claude-code">Claude Code</h3>
<p>In the terminal, run:</p>
<p><code>${CLAUDE_CODE_ADD}</code></p>
<p>That is all you need to read. To sign in with your account, run <code>claude mcp login olhaoposto</code> and follow the steps in the browser.</p>

<h3 id="mcp-other">Other assistants</h3>
<p>Any that takes remote MCP servers over Streamable HTTP will do. Look for “MCP”, “Connectors” or “Tools” in the settings, choose the HTTP type if it asks, and paste the address. Reading needs no authentication. To write, use OAuth; if the program does not have it, use an <a href="#tokens">API token</a> in the <code>Authorization: Bearer</code> header.</p>

<h3 id="mcp-ask">What you can ask</h3>
<ul>
<li>“Which stations in Sintra still have no photo? Give me the link to send one for each.”</li>
<li>“Show me the photo of station ACC-GRD-00044 and tell me who took it.”</li>
<li>“What do the comments and ratings say about station ACC-GRD-00044?”</li>
</ul>

<h3 id="mcp-account">When you need an account</h3>
<p>Reading asks for no account: stations, photos, comments, ratings and the ranking. To change something, such as removing a photo of yours, the assistant opens ${BRAND}: you sign in with OpenStreetMap, see what it will be able to do and press “Authorise”. It acts as you, with your role and your limits, and never sees your password.</p>
<p>To take its access away, open your <a href="${accountPath('en')}#h-agents">account</a> and, under “Connected agents (MCP)”, press “Disconnect”. It stops acting as you but can still read, like anyone else. To be rid of it for good, remove the connector in the assistant too.</p>

<h3 id="mcp-photos">Sending photos: use the page, not the chat</h3>
<p><strong>Attaching a photo to the chat and asking the assistant to send it is not a reliable route.</strong> ${BRAND} only takes the photo in three JPEG sizes, with faces and number plates already blurred and no metadata. The chat attachment does not reach us by itself: the assistant would have to prepare the three files and pass them as text or put them behind a public link.</p>
<p>Ask it for the station’s upload link instead, which is <code>${SITE}${uploadPath('en')}?posto=</code> followed by the code (<a href="${uploadPath('en')}?posto=EZC-AMD-00051">example</a>). Open it on your phone and choose the photo: the page looks for faces and number plates, removes the metadata and makes the three sizes for you. Check what it blurred.</p>

<h2 id="tokens">API tokens</h2>
<p>To send photos from a program. On your account page, under “API tokens”, give it a name, choose what it may do and how long it lasts (${TTL_DAYS.join(', ')} days) and press “Create token”. The token shows once: copy it straight away. Up to ${MAX_ACTIVE} active; “Revoke” switches one off. It acts as you, with your role and limits. Reading the API needs no token.</p>
<p>“Cabo Solto (Android)” in that list is the Cabo Solto app, where you signed in with your account. It can only send photos and, since version 0.8, comment on stations, which is how questions are answered there. Revoking it is the same as signing out in the app.</p>

<h2 id="wrong">A photo in the wrong category</h2>
<p>Seen a socket photo marked as a station, or a plate in the wrong gallery? Open the photo’s page (press the photo) and press “Wrong category?”. Pick the right category and send. You need no account and we keep nothing about who sent it. A moderator sees the flag and fixes the photo.</p>

<h2 id="removal">Asking for a photo to be removed</h2>
<p>If a photo shows your face, your number plate, your home, or is yours and was published without permission:</p>
<ol>
<li>Press “Ask for removal” on the photo’s or the station’s page, or the “Report” button in the Panoramax viewer. They all open the same <a href="/en/report">removal form</a>.</li>
<li>Say which photo (the station or socket code, or the link) and why.</li>
<li>Press “Ask for removal”. You need no account and leave no contact.</li>
</ol>
<p>The photo is hidden as soon as the request arrives, and a moderator decides within ${DEADLINE_H} hours whether to delete it for good, blur it or keep it.</p>

<h2 id="privacy">Privacy</h2>
<ul>
<li>Faces and number plates are looked for and blurred on your device, and you check them. The model that looks for number plates is by ankandrew, under the GPL-3.0 licence (<a href="/models/README.txt">where it comes from</a> and <a href="/models/GPL-3.0.txt">the licence</a>). A moderator looks at every photo before it is published, except those published straight away (from moderators and admins and, in the cases described under “Moderation”, from “trusted” accounts): for those, only you check.</li>
<li>All EXIF leaves the image before sending: GPS, date, camera and serial number. The original is never sent.</li>
<li>The photo’s date and GPS are sent apart. The date is published with the photo; the GPS is for moderators only and never published. Panoramax gets the coordinates of the station or the location (or of a point a few metres away, so it does not sit on top of another), never yours.</li>
</ul>
<p>Everything we keep is in the <a href="${privacyPath('en')}">privacy policy</a>.</p>`,
  },
};

export function helpPage(lang: Lang): string {
  const p = HELP[lang];
  return layout({
    lang,
    title: p.title,
    description: p.description,
    path: helpPath(lang),
    alternates: { pt: helpPath('pt'), en: helpPath('en') },
    body: `<div class="page-msg prose">\n${p.body}\n</div>`,
  });
}
