// The moderators' manual (/admin/manual, /en/admin/manual): every admin
// flow as a «como se faz X» recipe, with the labels the pages show.
// Moderators and admins only, like the other admin pages: without a session
// it sends to the OSM sign-in, a signed-in account that cannot moderate gets
// 403. noindex and out of the sitemap. The text is fixed: the only D1 read
// is the session check.
// Keep it true to the UI: when an admin flow changes, this page changes in
// the same PR. The numbers come from the modules that enforce them.
import { currentUser, page, type AuthEnv } from './auth.ts';
import { CATEGORY, MOVABLE, PART_NAME } from './categories.ts';
import { DECISIONS_PAGE_SIZE } from './decisions.ts';
import { DISSOLVED_LIMIT } from './dissolved.ts';
import { CHANGES_LIMIT } from './locationchanges.ts';
import { BULK_LIMIT, QUEUE_LIMIT, canModerate } from './moderation.ts';
import { BRAND, accountPath, helpPath, layout, manualPath, type Lang } from './pages.ts';
import { PLACE_MOVE_MAX, PLACE_PHOTO_LIMIT } from './placephotos.ts';
import { REASONS, REASON_TEXT } from './reasons.ts';
import { DEADLINE_H } from './takedown.ts';
import { FAR_M } from './types.ts';

const cat = (lang: Lang, c: keyof typeof CATEGORY) => `«${CATEGORY[c].name[lang]}»`;
const part = (lang: Lang, p: keyof typeof PART_NAME) => `«${PART_NAME[p][lang]}»`;
const keys = (lang: Lang) => MOVABLE.map((c, i) => `<kbd>${i + 1}</kbd> ${CATEGORY[c].name[lang]}`).join(', ');
const reasons = (lang: Lang) => REASONS.map((r) => `<li>${REASON_TEXT[lang][r]}</li>`).join('\n');
const parts = (lang: Lang) => [part(lang, 'overview'), part(lang, 'entrance'), part(lang, 'signs')].join(', ');

function toc(label: string, items: [string, string][]): string {
  return `<nav aria-label="${label}"><ol>\n${items.map(([id, t]) => `<li><a href="#${id}">${t}</a></li>`).join('\n')}\n</ol></nav>`;
}

const PT_TOC: [string, string][] = [
  ['onde', 'Onde está cada coisa'],
  ['aprovar', 'Como se aprova uma foto'],
  ['recusar', 'Como se recusa uma foto'],
  ['corrigir', 'Como se corrige uma foto à espera'],
  ['mover', 'Como se movem fotos publicadas'],
  ['posto', 'Como se modera um posto'],
  ['principal', 'Como se troca a foto principal'],
  ['sem-principal', 'Como se escolhe a principal de um alvo sem principal'],
  ['desfeitos', 'Como se tratam as fotos de um local desfeito'],
  ['mudados', 'Como se vê o que mudou nos locais e se confirma um redesenhado'],
  ['errada', 'Como se trata um «Categoria errada?»'],
  ['construcao', 'Como se tratam postos em construção e postos fora do NAP'],
  ['manuais', 'Como se revê um posto adicionado manualmente'],
  ['remocoes', 'Como se decide um pedido de remoção'],
  ['historico', 'Como se vê o histórico de decisões'],
  ['papeis', 'Como se muda o papel de uma conta'],
  ['sino', 'Como funciona o sino'],
  ['api', 'Moderar pela API ou pelo MCP'],
];

const EN_TOC: [string, string][] = [
  ['where', 'Where everything is'],
  ['approve', 'How to approve a photo'],
  ['reject', 'How to reject a photo'],
  ['fix', 'How to fix a waiting photo'],
  ['move', 'How to move published photos'],
  ['station', 'How to moderate one station'],
  ['main', 'How to swap the main photo'],
  ['no-main', 'How to choose the main photo of a target without one'],
  ['dissolved', 'How to handle the photos of a dissolved location'],
  ['changed', 'How to see what changed in locations and confirm a redrawn one'],
  ['wrong', 'How to handle a “Wrong category?”'],
  ['construction', 'How to handle stations under construction and stations missing from the NAP'],
  ['manuals', 'How to review a manually added station'],
  ['removals', 'How to decide a removal request'],
  ['history', 'How to see the decisions history'],
  ['roles', 'How to change an account’s role'],
  ['bell', 'How the bell works'],
  ['api', 'Moderating through the API or the MCP'],
];

const T = {
  pt: {
    title: 'Manual de moderação',
    description: `Como se faz cada tarefa de moderação no ${BRAND}.`,
    forbidden: 'Esta página é só para moderadores e administradores.',
    back: 'Voltar à conta',
    body: `<h1>Manual de moderação</h1>
<p>Receitas passo a passo para cada tarefa de moderação. Os nomes entre «» são os dos botões e das páginas. Para o que os contribuidores veem, há a <a href="${helpPath('pt')}">ajuda</a>.</p>
${toc('Índice', PT_TOC)}

<h2 id="onde">Onde está cada coisa</h2>
<p>Tudo começa na <a href="${accountPath('pt')}">conta</a>. Com papel de moderador ou administrador, aparecem estes botões:</p>
<ul>
<li>«Fila de moderação» (<a href="/admin/fila">/admin/fila</a>): fotos à espera. No fim tem também «Sem foto principal», «Fotos de locais desfeitos» e «Categoria errada? (visitantes)», e a ligação para o «Histórico de decisões».</li>
<li>«Gerir utilizadores e papéis» (<a href="/admin/utilizadores">/admin/utilizadores</a>).</li>
<li>«Pedidos de remoção» (<a href="/admin/remocoes">/admin/remocoes</a>).</li>
<li>«Sem foto principal» (<a href="/admin/sem-principal">/admin/sem-principal</a>).</li>
<li>«Postos fora do NAP» (<a href="/admin/postos-fora-do-nap">/admin/postos-fora-do-nap</a>).</li>
<li>«Postos adicionados manualmente» (<a href="/admin/postos-manuais">/admin/postos-manuais</a>).</li>
<li>«Locais que mudaram» (<a href="/admin/locais-mudados">/admin/locais-mudados</a>).</li>
<li>«Fotos de um local ou posto» (<a href="/admin/fotos">/admin/fotos</a>).</li>
<li>«Manual de moderação»: esta página.</li>
</ul>
<p>Há ainda a página de moderação de cada posto (<code>/admin/posto/{código}</code>): na página pública do posto, só para moderadores, aparece «Moderar as fotos deste posto».</p>
<p><strong>Três sítios para mudar uma foto de categoria ou de alvo,</strong> cada um para um caso:</p>
<ul>
<li>uma foto <strong>à espera</strong>: na fila, antes de aprovar (<a href="#corrigir">abaixo</a>);</li>
<li>várias fotos <strong>publicadas</strong> de um local ou posto, de uma vez: «Fotos de um local ou posto» (<a href="#mover">abaixo</a>);</li>
<li>uma foto publicada de um posto, ao lado das ações de foto principal e remoção: a página de moderação do posto (<a href="#posto">abaixo</a>).</li>
</ul>
<p>Mover só funciona dentro do mesmo sítio: o mesmo posto, ou outro posto do mesmo local. Uma foto de outro sítio recusa-se com o motivo «${REASON_TEXT.pt.wrong_station}».</p>

<h2 id="aprovar">Como se aprova uma foto</h2>
<ol>
<li>Abre a «Fila de moderação». As fotos vêm da mais antiga para a mais recente, até ${QUEUE_LIMIT} de cada vez. Os botões por cima filtram por categoria, com quantas há à espera em cada uma.</li>
<li>Carrega na miniatura para ver a foto em 2048 px, a que vai para o Panoramax.</li>
<li>Os três tamanhos (400, 1024 e 2048 px) são todos publicados. Se não forem a mesma imagem, ou se um deles não carregar e a verificação não puder ser feita, o cartão avisa e a foto fica fora da aprovação de várias: abre cada tamanho antes de decidir e, se um deles for outra foto, recusa-a.</li>
<li>Lê os avisos do cartão:
<ul>
<li>«Sem GPS» ou «A … m do posto: pode ser de outro» (a mais de ${FAR_M} m): confirma pela imagem que é este posto.</li>
<li>«Posto em construção»: vê as caras, as carrinhas e os letreiros com atenção.</li>
<li>«Posto adicionado manualmente»: confirma no mapa que o posto existe no sítio indicado antes de aprovar.</li>
<li>«Fotos publicadas aqui» abre as fotos já publicadas do local ou do posto, para comparar e evitar duplicados.</li>
</ul></li>
<li>Confirma que não há caras nem matrículas legíveis. Se houver, recusa com «${REASON_TEXT.pt.privacy}»: não há forma de desfocar aqui.</li>
<li>Confirma a categoria e, se for preciso, corrige-a (<a href="#corrigir">abaixo</a>).</li>
<li>Carrega em «Aprovar» (ou «Mudar para … e aprovar», se mudaste alguma coisa).</li>
</ol>
<p>O que acontece: a foto entra, pública, na galeria do posto no Panoramax (na do local, se for uma foto do local), o autor ganha os pontos e, se o alvo não tinha foto principal, a foto passa a principal. A mensagem diz «Foto aprovada e publicada como foto principal: o link estático já a mostra.» As fotos de moderadores e administradores publicam-se logo, sem passar pela fila. As contas «de confiança» também, mas só com GPS a ${FAR_M} m ou menos de um posto ativo.</p>
<p>«Esta foto já foi decidida por outra pessoa.» quer dizer que outro moderador chegou primeiro: nada a fazer.</p>

<h2 id="varias">Como se aprovam várias de uma vez</h2>
<ol>
<li>Verifica cada foto como acima. Só as que podem ser aprovadas tal como estão: na aprovação em lote, cada foto fica na categoria em que está e o que mudares no cartão dela não conta.</li>
<li>Marca «Escolher para aprovar» em cada uma, ou «Escolher as primeiras ${BULK_LIMIT}» na barra por cima da lista. São no máximo ${BULK_LIMIT} de cada vez.</li>
<li>Carrega em «Aprovar selecionadas (n)» e confirma.</li>
</ol>
<p>Cada foto é aprovada como se carregasses no «Aprovar» dela. A mensagem diz quantas foram aprovadas e quantas passaram a principal. Uma foto que falhe (o Panoramax não respondeu ou já tem o mesmo ficheiro noutra foto, ou outro moderador decidiu primeiro) continua na fila, com o motivo no cartão (ou na mensagem, se não estiver na página); as outras ficam aprovadas. Recusar não se faz em lote: cada recusa leva o seu motivo e não se desfaz.</p>

<h2 id="recusar">Como se recusa uma foto</h2>
<ol>
<li>No cartão da foto, em «Motivo da recusa», escolhe um:
<ul>
${reasons('pt')}
</ul></li>
<li>Se quiseres, escreve uma «Nota para o autor (opcional)», até 200 caracteres. O autor vê-a em «Os meus envios».</li>
<li>Carrega em «Recusar».</li>
</ol>
<p><strong>Atenção:</strong> recusar apaga a foto do armazenamento privado (ao Panoramax ela só chega quando aprovada). Não se desfaz. Uma foto do sítio certo mas na categoria, tomada ou posto errados <strong>não se recusa</strong>: corrige-se e aprova-se.</p>

<h2 id="corrigir">Como se corrige uma foto à espera</h2>
<p>No cartão da foto, antes de aprovar:</p>
<ol>
<li>Em «Categoria», escolhe o cartão certo. Atalhos no teclado: ${keys('pt')}. Os atalhos atuam na foto que tem o foco: carrega primeiro no cartão da foto. Não funcionam enquanto escreves na nota ou numa lista.
<ul>
<li>${cat('pt', 'tomada')} aparece desligado se o posto não tem tomadas com código EVSE.</li>
<li>${cat('pt', 'local')} aparece desligado se o posto não faz parte de um local.</li>
</ul></li>
<li>Conforme a categoria:
<ul>
<li>${cat('pt', 'tomada')}: escolhe a tomada em «Tomada». Se o local tem vários postos, as tomadas vêm agrupadas por posto.</li>
<li>${cat('pt', 'posto')} ou ${cat('pt', 'chapa')}: num local com vários postos, «Posto» deixa passar a foto para outro posto do mesmo local.</li>
<li>${cat('pt', 'local')}: escolhe a «Parte» (${parts('pt')}). Só a vista geral pode ser a principal do local.</li>
</ul></li>
<li>Lê «O que muda»: diz de onde para onde vai a foto e se pode passar a principal.</li>
<li>Carrega em «Mudar para … e aprovar».</li>
</ol>
<p>A mudança é feita primeiro; se falhar, nada é aprovado e a mensagem diz porquê. Se a mudança correr bem mas o Panoramax não responder, a foto fica mudada e continua na fila, por aprovar. O autor vê «Categoria corrigida para …».</p>

<h2 id="mover">Como se movem fotos publicadas</h2>
<ol>
<li>Abre «Fotos de um local ou posto». Também lá chegas por «Fotos publicadas aqui», em cada foto da fila, e por «Abrir o sítio para mover», nas marcas «Categoria errada?».</li>
<li>Escreve o código de um posto (EZC-AMD-00051) ou de um local (HUB-w…, EST-w…) e carrega em «Abrir». Um local mostra as fotos de todos os seus postos.</li>
<li>As fotos aparecem numa coluna por categoria, até ${PLACE_PHOTO_LIMIT}. As que são principais de algum alvo têm a marca «Principal de …».</li>
<li>Marca as fotos a mover, até ${PLACE_MOVE_MAX} de cada vez.</li>
<li>Em «Mover as escolhidas», escolhe «Para» (a categoria) e, conforme a categoria, «Posto», «Tomada» ou «Parte».</li>
<li>Carrega em «Mover». A mensagem diz quantas mudaram e quantas não (já estavam assim, ou o alvo é de outro sítio).</li>
</ol>
<p><strong>Atenção:</strong> mover uma foto principal para outro alvo tira-lhe o link estático. O alvo antigo fica em «Sem foto principal» até escolheres a seguinte. Se a foto passa para um alvo sem principal, passa a principal dele. Uma foto que muda de posto, ou entre «Local» e o posto, passa também para a galeria do novo sítio no Panoramax, até 6 horas depois.</p>

<h2 id="posto">Como se modera um posto</h2>
<ol>
<li>Abre a página pública do posto e carrega em «Moderar as fotos deste posto» (só aparece a moderadores), ou abre <code>/admin/posto/{código}</code>.</li>
<li>As fotos publicadas aparecem por alvo: «Posto em geral», cada tomada e «Chapas». A principal tem a marca «Principal».</li>
<li>Em cada foto podes:
<ul>
<li>«Tornar principal»: passa a ser a foto do link estático desse alvo.</li>
<li>«Mudar para» e «Mudar»: passa a foto para outro alvo do mesmo posto (o posto em geral, uma tomada ou as chapas). Não funciona na principal: torna outra principal primeiro.</li>
<li>«Remover», com um «Motivo» e uma «Nota (opcional)»: apaga a foto do Panoramax e tira os pontos ao autor. Na principal, o botão diz «Remover a principal» e o alvo fica sem foto principal (o link dá 404).</li>
</ul></li>
</ol>
<p>As chapas nunca são principais: só se removem ou mudam de alvo.</p>

<h2 id="principal">Como se troca a foto principal</h2>
<ol>
<li>Na página de moderação do posto, carrega em «Tornar principal» na foto melhor.</li>
<li>Só depois, se a antiga deve sair, remove-a com o motivo.</li>
</ol>
<p>Por esta ordem: remover primeiro deixa o posto ou a tomada sem foto principal até escolheres outra. Se a mensagem disser que a cache da Cloudflare não foi limpa, os links ainda mostram a antiga durante algum tempo; o sistema tenta outra vez de 6 em 6 horas.</p>
<p>A principal de um <strong>local</strong> (a vista geral de um hub ou estação) troca-se em «Fotos de um local ou posto»:</p>
<ol>
<li>Na página do local, carrega em «Moderar as fotos deste local» (só aparece a moderadores), ou abre «Fotos de um local ou posto» com o código do local (HUB-w…, EST-w…).</li>
<li>Na coluna ${cat('pt', 'local')}, cada vista geral que ainda não é a principal tem o botão «Tornar principal do local». A principal atual tem a marca «Principal de …».</li>
<li>Carrega no botão da vista geral melhor. O link estático do local passa a mostrá-la.</li>
</ol>
<p>Só vistas gerais de um local ativo: a entrada e a sinalética nunca são principais, e um local desfeito fica com a principal que tinha. A antiga continua publicada; se deve sair, remove-a depois na mesma página, com «Remover», um «Motivo» e uma «Nota (opcional)». As fotos de um local só se removem aí: não aparecem na página de moderação do posto. Se o Panoramax falhar, a foto fica oculta e a página mostra outra vez o formulário, para repetires a remoção.</p>

<h2 id="sem-principal">Como se escolhe a principal de um alvo sem principal</h2>
<p>Quando uma foto principal é ocultada ou removida, o link estático passa a 404 e a seguinte <strong>nunca</strong> passa a principal sozinha. O mesmo acontece, raramente, quando a troca do crédito encontra uma cópia estragada: a principal sai e o alvo aparece nesta lista.</p>
<ol>
<li>Abre «Sem foto principal» (também no fim da fila e dos pedidos de remoção).</li>
<li>Cada posto, tomada ou local mostra as outras fotos publicadas desse alvo. Abre «1024 px» para ver melhor.</li>
<li>Escolhe uma e carrega em «Tornar principal».</li>
</ol>
<p>Sem outras fotos, o alvo fica sem principal até chegar e ser aprovada uma nova, que passa a principal sozinha.</p>
<p>Na mesma página, «Nunca tiveram foto principal» lista os alvos com fotos publicadas nos últimos 90 dias mas sem principal: a cópia para o link estático falhou (nas publicações diretas de antes das galerias, falhava sempre) ou ficou a meio. «Preencher» faz o que a aprovação teria feito, 10 alvos de cada vez: a primeira foto aprovada de cada um passa a principal. Também podes escolher outra à mão, com «Tornar principal».</p>

<h2 id="desfeitos">Como se tratam as fotos de um local desfeito</h2>
<p>Quando o modelo da rede deixa de juntar um local, ele fica «desfeito». As fotos ${cat('pt', 'local')} dele aparecem no fim da fila, em «Fotos de locais desfeitos» (até ${DISSOLVED_LIMIT}), também as que estão por aprovar.</p>
<ol>
<li>Vê de que local era a foto e onde está o posto agora.</li>
<li>Carrega em «Passar para …» para a levar para o local onde o posto está agora, com a mesma parte; ou em «Passar a foto do posto», se o posto já não está em nenhum local.</li>
</ol>
<p>Nada se move sozinho. O link estático do local desfeito continua com a última foto principal. Se o local voltar ao modelo, sai da lista sozinho.</p>

<h2 id="mudados">Como se vê o que mudou nos locais e se confirma um redesenhado</h2>
<p>«Locais que mudaram» mostra o que cada import mudou nos últimos 30 dias, do mais recente para o mais antigo (até ${CHANGES_LIMIT} mudanças): novos, que voltaram, desfeitos, que mudaram de nome, sítio ou hub, e que ganharam ou perderam postos. Serve para perceber, antes de mexer nas fotos, porque um local mudou.</p>
<p>No topo aparece «Redesenhados no OSM?»: locais desfeitos cujos postos foram todos para um só local do mesmo nível. Quase sempre é o mesmo sítio, desenhado de novo no OSM.</p>
<ol>
<li>Abre os dois locais e confirma que são o mesmo sítio.</li>
<li>Carrega em «Confirmar: é o mesmo local».</li>
</ol>
<p>O que acontece: o código antigo passa a redirecionar para o novo, as fotos ${cat('pt', 'local')} passam para o novo com a mesma parte, e o novo fica com a foto principal se ainda não tiver. O link estático antigo continua com a última foto. Confirma só quando tens a certeza: não há botão para desfazer.</p>

<h2 id="errada">Como se trata um «Categoria errada?»</h2>
<p>Os visitantes marcam fotos publicadas na categoria errada, sem conta. As marcas aparecem no fim da fila, em «Categoria errada? (visitantes)», a mais antiga primeiro, com a categoria atual e a sugerida.</p>
<ol>
<li>Se a sugestão está certa, carrega em «Abrir o sítio para mover» e move a foto em «Fotos de um local ou posto» (<a href="#mover">acima</a>). A marca sai sozinha quando a foto passa para a categoria sugerida.</li>
<li>Se a categoria atual está certa, carrega em «Está certa: fechar».</li>
</ol>

<h2 id="comentarios">Como se moderam os comentários</h2>
<p>Os comentários dos postos, das tomadas e dos locais estão em «Comentários» (<a href="/admin/comentarios">/admin/comentarios</a>), com duas listas, e contam no sino. Cada um diz se é de um «Posto» ou de um «Local», com a ligação para lá, e a tomada quando a pessoa escolheu uma.</p>
<ol>
<li>No topo, o que espera por ti, o mais antigo primeiro: os comentários de contas que ainda não têm nenhum publicado (depois de um, publicam direto) e os escondidos por três denúncias.</li>
<li>O primeiro comentário: «Publicar» se cumpre as <a href="/condicoes#comentarios">condições</a>, senão «Esconder». Depois de um publicado, a conta comenta sem fila.</li>
<li>Um denunciado: «Manter» publica-o de novo e apaga as denúncias; «Esconder» é definitivo.</li>
<li>Em baixo, os últimos publicados, para veres o que entrou sem fila. «Esconder» também ali.</li>
</ol>
<p>Na página do posto ou do local, o teu «Denunciar» esconde o comentário logo, sem esperar por mais denúncias. Ninguém edita o texto de outra pessoa: ou fica, ou sai.</p>
<p>Juntar um posto a outro, ou confirmar um local redesenhado, leva os comentários para o novo. Rejeitar um posto adicionado manualmente esconde os comentários dele.</p>

<h2 id="construcao">Como se tratam postos em construção e postos fora do NAP</h2>
<ul>
<li><strong>Fotos de postos em construção:</strong> modera-as como as outras, com o aviso da fila em mente. Um posto em construção é um posto como os outros: tem foto principal, link estático, comentários e avaliações.</li>
<li><strong>Fusão automática:</strong> quando o NAP publica o posto, o import junta-o sozinho (mesmo elemento OSM e código), as fotos, os comentários e as avaliações passam para o posto do NAP e o código antigo redireciona. O link estático antigo continua com a última foto.</li>
<li><strong>Postos só no OSM:</strong> postos ao serviço que o NAP não publica (um Continente, um hotel). Modera as fotos como as outras; juntam-se ao posto do NAP da mesma maneira.</li>
<li><strong>Postos por confirmar:</strong> sítios onde pode haver um posto, para alguém ver no local. Os do OpenStreetMap (<code>OSM-…</code>) seguem as regras acima. Os do mapa «Caça aos Postos de Carregamento» (<code>CNF-…</code>) nunca se juntam sozinhos: aparecem em «Postos fora do NAP» quando têm fotos ou comentários e um posto a menos de 60 m, ou uma obra ao lado, e quando saem da lista com fotos ou comentários. Estar perto não chega: lê o que falta confirmar na página e só junta se for o mesmo posto. Podes juntá-los a um posto do NAP, do OSM ou adicionado manualmente (já mantido). Uma foto que mostra que não há lá nada também serve.</li>
<li><strong>Fusão à mão:</strong> abre «Postos fora do NAP». Aparecem também os postos do OSM e os adicionados manualmente (já mantidos) com fotos ou comentários que podem ser um posto do NAP, ou que saíram do OSM, com uma marca que diz de onde vêm e, quando há, uma «Sugestão». Quando o NAP publica um posto por carregador, a sugestão é só um deles: escolhe o que a foto mostra. Confirma que é o mesmo posto, deixa ou escreve o «Código novo» e carrega em «Juntar ao posto do NAP».</li>
<li><strong>Posto que mudou de código no NAP:</strong> na mesma página, escreve o código do posto novo em «Código novo» e carrega em «Criar alias». O link antigo passa a responder 301 para o posto novo.</li>
</ul>

<h2 id="manuais">Como se revê um posto adicionado manualmente</h2>
<p>Quando alguém procura um posto e não o encontra no NAP nem no OSM, pode adicioná-lo ao mapa: procura a morada, põe o pino, escreve o nome (obrigatório) e uma referência (opcional). O posto fica logo disponível como qualquer outro (fotos, foto principal, comentários, avaliações), com um link <code>MAN-…</code>, e espera por uma decisão.</p>
<ol>
<li>Abre «Postos adicionados manualmente» na conta. Cada posto mostra o nome, a referência, as coordenadas, quem o adicionou, quantas fotos tem e, quando há, uma «Sugestão» de posto do NAP ou do OSM que pode ser o mesmo.</li>
<li>Confirma no mapa, pela página do posto (link, coordenadas) ou pelas fotos, se o posto existe mesmo.</li>
<li>Decide:
<ul>
<li>«Manter como manual»: o posto fica como está e sai da fila. Enquanto espera já funciona como qualquer outro.</li>
<li>«Rejeitar»: o posto desaparece do site e as fotos por aprovar dele são recusadas. Só se não tiver fotos publicadas: remove-as primeiro, na página de moderação do posto.</li>
<li>«Juntar a outro posto»: escreve o código do posto de destino (o do NAP, ou o do OSM) e carrega em «Juntar». As fotos, os comentários e as avaliações passam para o destino e o <code>MAN-…</code> antigo passa a responder 301.</li>
</ul></li>
</ol>

<h2 id="remocoes">Como se decide um pedido de remoção</h2>
<p>Os pedidos vêm do formulário de remoção e do botão «Report» do visualizador do Panoramax. Os de privacidade, desfocagem, conteúdo impróprio e direitos de autor já ocultaram a foto. Tens ${DEADLINE_H} horas para decidir.</p>
<ol>
<li>Abre «Pedidos de remoção». Cada pedido mostra o posto, o motivo, o comentário, quando chegou, quanto tempo falta («Faltam … h» ou «Atrasada … h») e se a foto está «Oculta» ou «Ainda visível».</li>
<li>Carrega em «Ver no Panoramax» para ver a foto.</li>
<li>Decide:
<ul>
<li>«Remover»: apaga a foto do Panoramax e do armazenamento privado. Se era a principal, o alvo vai para «Sem foto principal», mais abaixo na mesma página.</li>
<li>«Manter»: fecha o pedido, volta a publicar a foto e preenche os links estáticos que ainda estiverem vazios.</li>
</ul></li>
</ol>
<p>Uma denúncia de uma sequência inteira, e não de uma foto, não se trata neste painel: trata-se pela API do Panoramax.</p>

<h2 id="historico">Como se vê o histórico de decisões</h2>
<p>No fim da fila, «Histórico de decisões» (<a href="/admin/decisoes">/admin/decisoes</a>) mostra quem aprovou, recusou ou moveu cada foto, quando e com que motivo, ${DECISIONS_PAGE_SIZE} por página («Mais recentes», «Mais antigas»). As remoções por pedido de remoção não aparecem aqui: ficam nas denúncias do Panoramax.</p>

<h2 id="papeis">Como se muda o papel de uma conta</h2>
<p>Os papéis:</p>
<ul>
<li><strong>contribuidor:</strong> o papel de uma conta nova; as fotos passam pela moderação.</li>
<li><strong>de confiança:</strong> as fotos com GPS a ${FAR_M} m ou menos de um posto ativo publicam-se sem moderação.</li>
<li><strong>moderador:</strong> tudo o que está neste manual; as fotos publicam-se sem moderação.</li>
<li><strong>administrador:</strong> o mesmo, e também nomear moderadores e administradores.</li>
</ul>
<ol>
<li>Abre «Gerir utilizadores e papéis». As contas vêm da mais recente para a mais antiga; usa «Procurar pelo nome no OSM» para encontrar uma.</li>
<li>Na linha da conta, escolhe o papel em «Mudar para» e carrega em «Guardar».</li>
</ol>
<p>Um moderador só muda entre contribuidor e de confiança, e nunca mexe em moderadores nem administradores. Um administrador dá qualquer papel. Ninguém muda o próprio papel. Cada mudança fica registada em «Mudado por».</p>

<h2 id="sino">Como funciona o sino</h2>
<p>O sino no topo das páginas conta o que chegou desde a última vez que o limpaste, em sete listas: fotos à espera na fila, comentários à espera ou denunciados, contas novas, pedidos de remoção abertos, alvos que ficaram sem principal, postos fora do NAP com fotos e postos adicionados à mão por rever. «Locais que mudaram» não entra.</p>
<ol>
<li>Carrega no sino: vais para a conta, que mostra quantas novidades há ao lado de cada lista.</li>
<li>Trata o que for preciso.</li>
<li>Carrega em «Limpar novidades».</li>
</ol>
<p>Limpar só põe a contagem a zero: não decide nada nas listas.</p>

<h2 id="api">Moderar pela API ou pelo MCP</h2>
<p>Com um token de API criado na conta (ou um agente ligado pelo MCP), um moderador também pode:</p>
<ul>
<li>escolher a foto principal de um posto, tomada ou local: <code>PUT /api/v1/selections/{alvo}</code> com <code>{"photo": "…"}</code>, âmbito <code>selections:write</code>, ou a ferramenta MCP <code>set_primary_photo</code>;</li>
<li>mudar uma foto de categoria ou de alvo: <code>PATCH /api/v1/photos/{id}</code>, âmbito <code>photos:write</code>, ou <code>move_photo</code>;</li>
<li>remover uma foto, com motivo: <code>DELETE /api/v1/photos/{id}</code>, âmbito <code>photos:write</code>, ou <code>delete_photo</code>.</li>
</ul>
<p>As regras são as mesmas das páginas: o mesmo sítio, as mesmas principais.</p>`,
  },
  en: {
    title: 'Moderators’ manual',
    description: `How each moderation task is done on ${BRAND}.`,
    forbidden: 'This page is only for moderators and admins.',
    back: 'Back to account',
    body: `<h1>Moderators’ manual</h1>
<p>Step-by-step recipes for each moderation task. The names in quotes are those of the buttons and pages. For what contributors see, there is the <a href="${helpPath('en')}">help</a>.</p>
${toc('Contents', EN_TOC)}

<h2 id="where">Where everything is</h2>
<p>Everything starts on your <a href="${accountPath('en')}">account</a> page. With a moderator or admin role, these buttons show:</p>
<ul>
<li>“Moderation queue” (<a href="/en/admin/queue">/en/admin/queue</a>): photos waiting. At its foot it also has “Without a main photo”, “Photos of dissolved locations” and “Wrong category? (visitors)”, and the link to the “Decisions history”.</li>
<li>“Manage users and roles” (<a href="/en/admin/users">/en/admin/users</a>).</li>
<li>“Removal requests” (<a href="/en/admin/takedowns">/en/admin/takedowns</a>).</li>
<li>“Without a main photo” (<a href="/en/admin/no-main">/en/admin/no-main</a>).</li>
<li>“Stations missing from the NAP” (<a href="/en/admin/stations-missing">/en/admin/stations-missing</a>).</li>
<li>“Manually added stations” (<a href="/en/admin/manual-stations">/en/admin/manual-stations</a>).</li>
<li>“Changed locations” (<a href="/en/admin/changed-locations">/en/admin/changed-locations</a>).</li>
<li>“Photos of a location or station” (<a href="/en/admin/photos">/en/admin/photos</a>).</li>
<li>“Moderators’ manual”: this page.</li>
</ul>
<p>Each station also has its moderation page (<code>/en/admin/station/{code}</code>): on the public station page, for moderators only, “Moderate the photos of this station” shows.</p>
<p><strong>Three places to change a photo’s category or target,</strong> each for one case:</p>
<ul>
<li>a <strong>waiting</strong> photo: in the queue, before approving (<a href="#fix">below</a>);</li>
<li>several <strong>published</strong> photos of a location or station, at once: “Photos of a location or station” (<a href="#move">below</a>);</li>
<li>one published photo of a station, next to the main-photo and removal actions: the station’s moderation page (<a href="#station">below</a>).</li>
</ul>
<p>Moving only works within the same place: the same station, or another station of the same location. A photo of another place is rejected with the reason “${REASON_TEXT.en.wrong_station}”.</p>

<h2 id="approve">How to approve a photo</h2>
<ol>
<li>Open the “Moderation queue”. Photos come oldest first, up to ${QUEUE_LIMIT} at a time. The buttons above filter by category, with how many are waiting in each.</li>
<li>Press the thumbnail to see the photo at 2048 px, the one that goes to Panoramax.</li>
<li>All three sizes (400, 1024 and 2048 px) are published. If they are not the same picture, or one of them does not load and the check cannot run, the card warns you and the photo is left out of the bulk approval: open each size before deciding and, if one of them is another photo, reject it.</li>
<li>Read the card’s warnings:
<ul>
<li>“No GPS” or “… m from the station: it may be another one” (more than ${FAR_M} m): check from the picture that it is this station.</li>
<li>“Station under construction”: look carefully at faces, vans and lettering.</li>
<li>“Manually added station”: check on the map that the station exists where it says before approving.</li>
<li>“Published photos here” opens the photos already published of the location or station, to compare and avoid duplicates.</li>
</ul></li>
<li>Check there are no readable faces or number plates. If there are, reject with “${REASON_TEXT.en.privacy}”: there is no way to blur here.</li>
<li>Check the category and, if needed, fix it (<a href="#fix">below</a>).</li>
<li>Press “Approve” (or “Change to … and approve”, if you changed something).</li>
</ol>
<p>What happens: the photo goes, public, into the station’s gallery on Panoramax (the location’s, for a photo of the location), the author gets the points and, if the target had no main photo, the photo becomes its main photo. The message says “Photo approved and published as the main photo: the static link shows it now.” Photos from moderators and admins are published at once, without the queue. So are “trusted” accounts’ photos, but only with GPS ${FAR_M} m or less from an active station.</p>
<p>“Someone else already decided on this photo.” means another moderator got there first: nothing to do.</p>

<h2 id="several">How to approve several at once</h2>
<ol>
<li>Check each photo as above. Only the ones that can be approved as they are: in a bulk approve, each photo stays in the category it is in, and changes on its card do not count.</li>
<li>Tick “Pick to approve” on each one, or “Pick the first ${BULK_LIMIT}” in the bar above the list. At most ${BULK_LIMIT} at a time.</li>
<li>Press “Approve selected (n)” and confirm.</li>
</ol>
<p>Each photo is approved as if you pressed its own “Approve”. The message says how many were approved and how many became the main photo. A photo that fails (Panoramax did not answer or already has the same file in another photo, or another moderator decided first) stays in the queue, with the reason on its card (or in the message, if it is not on the page); the others stay approved. There is no bulk reject: each rejection takes its own reason and cannot be undone.</p>

<h2 id="reject">How to reject a photo</h2>
<ol>
<li>On the photo’s card, under “Reason for refusing”, pick one:
<ul>
${reasons('en')}
</ul></li>
<li>If you like, write a “Note for the author (optional)”, up to 200 characters. The author sees it in “My uploads”.</li>
<li>Press “Reject”.</li>
</ol>
<p><strong>Careful:</strong> rejecting deletes the photo from the private storage (it only reaches Panoramax once approved). It cannot be undone. A photo of the right place but in the wrong category, socket or station is <strong>not rejected</strong>: fix it and approve it.</p>

<h2 id="fix">How to fix a waiting photo</h2>
<p>On the photo’s card, before approving:</p>
<ol>
<li>Under “Category”, pick the right card. Keyboard shortcuts: ${keys('en')}. They act on the photo that has the focus: press the photo’s card first. They do not work while you type in the note or a list.
<ul>
<li>${cat('en', 'tomada')} is greyed out if the station has no sockets with an EVSE code.</li>
<li>${cat('en', 'local')} is greyed out if the station is not part of a location.</li>
</ul></li>
<li>Depending on the category:
<ul>
<li>${cat('en', 'tomada')}: pick the socket under “Socket”. If the location has several stations, the sockets are grouped by station.</li>
<li>${cat('en', 'posto')} or ${cat('en', 'chapa')}: in a location with several stations, “Station” moves the photo to another station of the same location.</li>
<li>${cat('en', 'local')}: pick the “Part” (${parts('en')}). Only the overview can be the location’s main photo.</li>
</ul></li>
<li>Read “What changes”: it says where the photo goes and whether it can become a main photo.</li>
<li>Press “Change to … and approve”.</li>
</ol>
<p>The change is made first; if it fails, nothing is approved and the message says why. If the change works but Panoramax does not answer, the photo stays changed and in the queue, not approved. The author sees “Category corrected to …”.</p>

<h2 id="move">How to move published photos</h2>
<ol>
<li>Open “Photos of a location or station”. You also get there from “Published photos here” on each photo in the queue, and from “Open the place to move it” on the “Wrong category?” flags.</li>
<li>Type the code of a station (EZC-AMD-00051) or of a location (HUB-w…, EST-w…) and press “Open”. A location shows the photos of all its stations.</li>
<li>The photos show in a column per category, up to ${PLACE_PHOTO_LIMIT}. The ones that are the main photo of a target are marked “Main photo of …”.</li>
<li>Tick the photos to move, up to ${PLACE_MOVE_MAX} at a time.</li>
<li>Under “Move the chosen ones”, pick “To” (the category) and, depending on it, “Station”, “Socket” or “Part”.</li>
<li>Press “Move”. The message says how many moved and how many did not (already so, or the target is elsewhere).</li>
</ol>
<p><strong>Careful:</strong> moving a main photo to another target takes its static link away. The old target goes to “Without a main photo” until you choose the next one. If the photo moves to a target without a main photo, it becomes that target’s main photo. A photo that changes station, or moves between “Location” and the station, also moves into the new place’s gallery on Panoramax, within 6 hours.</p>

<h2 id="station">How to moderate one station</h2>
<ol>
<li>Open the public station page and press “Moderate the photos of this station” (moderators only), or open <code>/en/admin/station/{code}</code>.</li>
<li>The published photos show by target: “Station in general”, each socket and “Rating plates”. The main one is marked “Main”.</li>
<li>On each photo you can:
<ul>
<li>“Make main”: it becomes the photo behind that target’s static link.</li>
<li>“Move to” and “Move”: moves the photo to another target of the same station (the station in general, a socket or the rating plates). Not on the main photo: make another one main first.</li>
<li>“Remove”, with a “Reason” and a “Note (optional)”: deletes the photo from Panoramax and takes the author’s points away. On the main photo the button says “Remove the main photo” and the target is left without a main photo (the link answers 404).</li>
</ul></li>
</ol>
<p>Rating plates are never main photos: they can only be removed or moved.</p>

<h2 id="main">How to swap the main photo</h2>
<ol>
<li>On the station’s moderation page, press “Make main” on the better photo.</li>
<li>Only then, if the old one should go, remove it with a reason.</li>
</ol>
<p>In this order: removing first leaves the station or socket without a main photo until you choose another. If the message says the Cloudflare cache was not cleared, the links still show the old photo for a while; it is retried every 6 hours.</p>
<p>A <strong>location’s</strong> main photo (the overview of a hub or station area) is swapped in “Photos of a location or station”:</p>
<ol>
<li>On the location page, press “Moderate the photos of this location” (moderators only), or open “Photos of a location or station” with the location’s code (HUB-w…, EST-w…).</li>
<li>In the ${cat('en', 'local')} column, each overview that is not the main photo yet has the button “Make it the location’s main photo”. The current main is marked “Main photo of …”.</li>
<li>Press the button on the better overview. The location’s static link shows it from then on.</li>
</ol>
<p>Only overviews of an active location: the entrance and the signs are never main, and a dissolved location keeps the main photo it had. The old one stays published; if it should go, remove it afterwards on the same page, with “Remove”, a “Reason” and a “Note (optional)”. A location’s photos are only removed there: they do not show on the station’s moderation page. If Panoramax fails, the photo stays hidden and the page shows the form again, so you can repeat the removal.</p>

<h2 id="no-main">How to choose the main photo of a target without one</h2>
<p>When a main photo is hidden or removed, the static link answers 404 and the next photo <strong>never</strong> becomes main on its own. The same happens, rarely, when a credit change finds a damaged copy: the main photo goes and the target shows up in this list.</p>
<ol>
<li>Open “Without a main photo” (also at the foot of the queue and of the removal requests).</li>
<li>Each station, socket or location shows the other published photos of that target. Open “1024 px” for a closer look.</li>
<li>Pick one and press “Make main”.</li>
</ol>
<p>With no other photo, the target stays without a main photo until a new one arrives and is approved, which then becomes main on its own.</p>

<h2 id="dissolved">How to handle the photos of a dissolved location</h2>
<p>When the network model stops grouping a location, it is “dissolved”. Its ${cat('en', 'local')} photos show at the foot of the queue, under “Photos of dissolved locations” (up to ${DISSOLVED_LIMIT}), including those not approved yet.</p>
<ol>
<li>See which location the photo was of and where the station is now.</li>
<li>Press “Move to …” to take it to the location the station is in now, with the same part; or “Make it a station photo”, if the station is in no location any more.</li>
</ol>
<p>Nothing moves on its own. The dissolved location’s static link keeps its last main photo. If the location comes back to the model, it leaves the list by itself.</p>

<h2 id="changed">How to see what changed in locations and confirm a redrawn one</h2>
<p>“Changed locations” shows what each import changed over the last 30 days, newest first (up to ${CHANGES_LIMIT} changes): new, back, dissolved, changed name, place or hub, and gained or lost stations. Use it to understand why a location changed before touching its photos.</p>
<p>At the top, “Redrawn in OSM?” lists dissolved locations whose stations all went to one location of the same level. It is almost always the same place, drawn again in OSM.</p>
<ol>
<li>Open both locations and check they are the same place.</li>
<li>Press “Confirm: same location”.</li>
</ol>
<p>What happens: the old code redirects to the new one, the ${cat('en', 'local')} photos move to the new one with the same part, and the new one takes the main photo if it has none. The old static link keeps its last photo. Confirm only when you are sure: there is no undo button.</p>

<h2 id="wrong">How to handle a “Wrong category?”</h2>
<p>Visitors flag published photos in the wrong category, without an account. The flags show at the foot of the queue, under “Wrong category? (visitors)”, oldest first, with the current and the suggested category.</p>
<ol>
<li>If the suggestion is right, press “Open the place to move it” and move the photo in “Photos of a location or station” (<a href="#move">above</a>). The flag goes by itself once the photo is in the suggested category.</li>
<li>If the current category is right, press “It is right: close”.</li>
</ol>

<h2 id="comments">How to moderate comments</h2>
<p>Comments on stations, sockets and locations are in “Comments” (<a href="/en/admin/comments">/en/admin/comments</a>), with two lists, and count in the bell. Each says whether it is about a “Station” or a “Location”, with the link, and the socket when the person chose one.</p>
<ol>
<li>At the top, what waits for you, oldest first: the comments of accounts with none published yet (after one, they publish directly) and those hidden by three reports.</li>
<li>A first comment: “Publish” if it meets the <a href="/en/terms#comentarios">terms</a>, otherwise “Hide”. Once one is published, the account comments without the queue.</li>
<li>A reported one: “Keep” publishes it again and deletes the reports; “Hide” is final.</li>
<li>Below, the latest published, to see what came in without the queue. “Hide” works there too.</li>
</ol>
<p>On the station or location page, your own “Report” hides the comment at once, without waiting for more reports. Nobody edits someone else’s text: it stays or it goes.</p>
<p>Merging a station into another, or confirming a redrawn location, takes the comments to the new one. Rejecting a manually added station hides its comments.</p>

<h2 id="construction">How to handle stations under construction and stations missing from the NAP</h2>
<ul>
<li><strong>Photos of stations under construction:</strong> moderate them like the others, with the queue’s warning in mind. A station under construction is a station like any other: it has a main photo, a static link, comments and ratings.</li>
<li><strong>Automatic merge:</strong> when the NAP publishes the station, the import merges it on its own (same OSM element and code), the photos, comments and ratings move to the NAP station and the old code redirects. The old static link keeps its last photo.</li>
<li><strong>Stations only on OSM:</strong> stations in service that the NAP does not publish (a Continente, a hotel). Moderate their photos like the others; they merge into the NAP station the same way.</li>
<li><strong>Stations to confirm:</strong> places that may have a charger, for someone to check on site. Those from OpenStreetMap (<code>OSM-…</code>) follow the rules above. Those from the map “Caça aos Postos de Carregamento” (<code>CNF-…</code>) never merge on their own: they show in “Stations missing from the NAP” when they have photos or comments and a station less than 60 m away, or works beside them, and when they leave the list with photos or comments. Being close is not enough: read what is to be confirmed on the page, and merge only if it is the same station. They can merge into a station from the NAP, from OSM or added manually (already kept). A photo showing there is nothing there is useful too.</li>
<li><strong>Merge by hand:</strong> open “Stations missing from the NAP”. It also lists the stations from OSM and the manually added ones (already kept) with photos or comments that may be a NAP station, or that left OSM, with a mark that says where they come from and, when there is one, a “Suggestion”. When the NAP publishes one station per charger, the suggestion is only one of them: pick the one the photo shows. Check it is the same station, keep or type the “New code” and press “Merge into the NAP station”.</li>
<li><strong>A station whose code changed in the NAP:</strong> on the same page, type the new station’s code under “New code” and press “Create alias”. The old link then answers 301 to the new station.</li>
</ul>

<h2 id="manuals">How to review a manually added station</h2>
<p>When someone looks for a station and finds it neither in the NAP nor in OSM, they can add it to the map: search an address, put the pin, write the name (required) and a reference (optional). The station is usable at once like any other (photos, main photo, comments, ratings), with a <code>MAN-…</code> link, and waits for a decision.</p>
<ol>
<li>Open “Manually added stations” on your account. Each station shows its name, reference, coordinates, who added it, how many photos it has and, when there is one, a “Suggestion” of a NAP or OSM station that may be the same.</li>
<li>Check on the map, from the station page (link, coordinates) or from its photos, that the station really exists.</li>
<li>Decide:
<ul>
<li>“Keep as manual”: it stays as it is and leaves the queue. While it waits it already works like any other.</li>
<li>“Reject”: it disappears from the site and its pending photos are rejected. Only when it has no published photos: remove those first, from the station’s moderation page.</li>
<li>“Merge into another station”: type the target station’s code (the NAP one, or the OSM one) and press “Merge”. The photos, comments and ratings move to the target and the old <code>MAN-…</code> answers 301.</li>
</ul></li>
</ol>

<h2 id="removals">How to decide a removal request</h2>
<p>Requests come from the removal form and from the “Report” button in the Panoramax viewer. Those about privacy, blurring, inappropriate content and copyright have already hidden the photo. You have ${DEADLINE_H} hours to decide.</p>
<ol>
<li>Open “Removal requests”. Each shows the station, the reason, the comment, when it came in, how long is left (“… h left” or “… h overdue”) and whether the photo is “Hidden” or “Still visible”.</li>
<li>Press “See on Panoramax” to look at the photo.</li>
<li>Decide:
<ul>
<li>“Remove”: deletes the photo from Panoramax and from the private storage. If it was a main photo, the target goes to “Without a main photo”, further down the same page.</li>
<li>“Keep”: closes the request, publishes the photo again and refills any static links still empty.</li>
</ul></li>
</ol>
<p>A report on a whole sequence, not one photo, is not handled in this panel: handle it through the Panoramax API.</p>

<h2 id="history">How to see the decisions history</h2>
<p>At the foot of the queue, “Decisions history” (<a href="/en/admin/decisions">/en/admin/decisions</a>) shows who approved, refused or moved each photo, when and with what reason, ${DECISIONS_PAGE_SIZE} per page (“Newer”, “Older”). Removals by removal request are not here: they live in the Panoramax reports.</p>

<h2 id="roles">How to change an account’s role</h2>
<p>The roles:</p>
<ul>
<li><strong>contributor:</strong> a new account’s role; photos are moderated.</li>
<li><strong>trusted:</strong> photos with GPS ${FAR_M} m or less from an active station are published without moderation.</li>
<li><strong>moderator:</strong> everything in this manual; photos are published without moderation.</li>
<li><strong>administrator:</strong> the same, and also appointing moderators and admins.</li>
</ul>
<ol>
<li>Open “Manage users and roles”. Accounts come most recent first; use “Search by OSM name” to find one.</li>
<li>On the account’s row, pick the role under “Change to” and press “Save”.</li>
</ol>
<p>A moderator only switches between contributor and trusted, and never touches moderators or admins. An admin gives any role. Nobody changes their own role. Each change is recorded under “Changed by”.</p>

<h2 id="bell">How the bell works</h2>
<p>The bell at the top of the pages counts what came in since you last cleared it, in seven lists: photos waiting in the queue, comments waiting or reported, new accounts, open removal requests, targets left without a main photo, stations missing from the NAP with photos and manually added stations awaiting review. “Changed locations” is not counted.</p>
<ol>
<li>Press the bell: it takes you to your account page, which shows the news next to each list.</li>
<li>Handle what needs handling.</li>
<li>Press “Clear news”.</li>
</ol>
<p>Clearing only resets the count: it decides nothing in the lists.</p>

<h2 id="api">Moderating through the API or the MCP</h2>
<p>With an API token created on the account page (or an agent connected through the MCP), a moderator can also:</p>
<ul>
<li>choose the main photo of a station, socket or location: <code>PUT /api/v1/selections/{target}</code> with <code>{"photo": "…"}</code>, scope <code>selections:write</code>, or the MCP tool <code>set_primary_photo</code>;</li>
<li>move a photo to another category or target: <code>PATCH /api/v1/photos/{id}</code>, scope <code>photos:write</code>, or <code>move_photo</code>;</li>
<li>remove a photo, with a reason: <code>DELETE /api/v1/photos/{id}</code>, scope <code>photos:write</code>, or <code>delete_photo</code>.</li>
</ul>
<p>The rules are those of the pages: the same place, the same main photos.</p>`,
  },
};

export function manualPage(lang: Lang): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.description,
    noindex: true,
    switchTo: { pt: manualPath('pt'), en: manualPath('en') },
    body: `<div class="page-msg prose">\n${t.body}\n</div>`,
  });
}

function forbiddenPage(lang: Lang): string {
  const t = T[lang];
  return layout({
    lang,
    title: `${t.title} · ${BRAND}`,
    description: t.title,
    noindex: true,
    body: `<div class="page-msg">\n<h1>${t.title}</h1>\n<p>${t.forbidden}</p>\n<p><a href="${accountPath(lang)}">${t.back}</a></p>\n</div>`,
  });
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } });

export async function manualHtml(lang: Lang, request: Request, env: AuthEnv, headers: Record<string, string>): Promise<Response> {
  const user = await currentUser(request, env).catch(() => null);
  if (!user) return redirect(`/auth/osm/login?next=${encodeURIComponent(manualPath(lang))}`);
  if (!canModerate(user.role)) return page(lang, forbiddenPage(lang), 403, headers);
  return page(lang, manualPage(lang), 200, headers);
}
