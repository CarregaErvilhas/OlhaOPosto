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
import { adminTabPath, inboxPath, modNav, placePhotosPath } from './modnav.ts';
import { BRAND, accountPath, helpPath, layout, manualPath, type Lang } from './pages.ts';
import { PLACE_MOVE_MAX, PLACE_PHOTO_LIMIT } from './placephotos.ts';
import { REASONS, REASON_TEXT } from './reasons.ts';
import { AUTO_HIDE_DAILY_CAP, DEADLINE_H } from './takedown.ts';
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
  ['tratar', 'Como funciona «Por tratar»'],
  ['aprovar', 'Como se aprova uma foto'],
  ['varias', 'Como se aprovam várias de uma vez'],
  ['recusar', 'Como se recusa uma foto'],
  ['corrigir', 'Como se corrige uma foto à espera'],
  ['remocoes', 'Como se decide um pedido de remoção'],
  ['comentarios', 'Como se moderam os comentários'],
  ['sem-principal', 'Como se escolhe a principal de um alvo sem principal'],
  ['errada', 'Como se trata um «Categoria errada?»'],
  ['desfeitos', 'Como se tratam as fotos de um local desfeito'],
  ['manuais', 'Como se revê um posto adicionado manualmente'],
  ['construcao', 'Como se tratam postos em construção e postos fora do NAP'],
  ['redesenhado', 'Como se confirma um local redesenhado'],
  ['sitio', 'Como se gere um sítio'],
  ['desfocar', 'Como se desfoca uma foto já publicada'],
  ['historico', 'Como se vê o histórico'],
  ['papeis', 'Como se muda o papel de uma conta'],
  ['sino', 'Como funciona o sino'],
  ['api', 'Moderar pela API ou pelo MCP'],
];

const EN_TOC: [string, string][] = [
  ['where', 'Where everything is'],
  ['todo', 'How “To do” works'],
  ['approve', 'How to approve a photo'],
  ['several', 'How to approve several at once'],
  ['reject', 'How to reject a photo'],
  ['fix', 'How to fix a waiting photo'],
  ['removals', 'How to decide a removal request'],
  ['comments', 'How to moderate comments'],
  ['no-main', 'How to choose the main photo of a target without one'],
  ['wrong', 'How to handle a “Wrong category?”'],
  ['dissolved', 'How to handle the photos of a dissolved location'],
  ['manuals', 'How to review a manually added station'],
  ['construction', 'How to handle stations under construction and stations missing from the NAP'],
  ['redrawn', 'How to confirm a redrawn location'],
  ['place', 'How to manage a place'],
  ['blur', 'How to blur a published photo'],
  ['history', 'How to see the history'],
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
<p>Na tua <a href="${accountPath('pt')}">conta</a>, e no topo de cada página de moderação, há três ligações:</p>
<ul>
<li>«Por tratar» (<a href="${inboxPath('pt')}">${inboxPath('pt')}</a>): tudo o que espera por uma decisão. O sino abre esta lista.</li>
<li>«Gerir um sítio» (<a href="${placePhotosPath('pt')}">${placePhotosPath('pt')}</a>): as fotos já publicadas de um posto ou de um local.</li>
<li>«Administração» (<a href="${adminTabPath('pt', 'users')}">${adminTabPath('pt', 'users')}</a>): utilizadores, histórico, comentários publicados, mudanças nos locais e este manual. Nada ali espera por ti.</li>
</ul>

<h2 id="tratar">Como funciona «Por tratar»</h2>
<ul>
<li>Os pedidos de remoção vêm primeiro, com as horas que faltam. O resto vem do mais antigo para o mais recente.</li>
<li>Carrega numa linha para a abrir. A primeira já vem aberta; podes ter várias abertas para comparar.</li>
<li>Os botões por cima filtram por tipo, com quantos casos há em cada um. Depois de uma decisão, voltas ao mesmo filtro.</li>
<li>A maioria das ações irreversíveis pede um segundo passo: o botão acaba em «…» e abre a confirmação (os formulários de junção de postos enviam logo).</li>
<li>Se o Panoramax não responder, a página avisa que não sabe se há pedidos de remoção. Não quer dizer que não haja.</li>
</ul>

<h2 id="aprovar">Como se aprova uma foto</h2>
<ol>
<li>Em «Por tratar», abre uma «Foto nova». O filtro «Fotos» mostra só fotos, até ${QUEUE_LIMIT} de cada vez, e filtra também por categoria.</li>
<li>Carrega na imagem (1024 px) para ver a foto no maior tamanho (até 4096 px), o que vai para o Panoramax, ou usa as ligações de tamanhos por cima do cartão.</li>
<li>Os tamanhos (400, 1024, 2048 px e, numa foto maior, um até 4096 px) são todos publicados. Se não forem a mesma imagem, ou se um deles não carregar e a verificação não puder ser feita, o cartão avisa, a foto fica fora da aprovação de várias e o botão «Aprovar» pede confirmação explícita de que abriste todos os tamanhos: abre cada um antes de decidir e, se um deles for outra foto, recusa-a.</li>
<li>Lê os avisos do cartão:
<ul>
<li>«Sem GPS» ou «A … m do posto: pode ser de outro» (a mais de ${FAR_M} m): confirma pela imagem que é este posto.</li>
<li>«Posto em construção»: vê as caras, as carrinhas e os letreiros com atenção.</li>
<li>«Posto adicionado manualmente»: confirma no mapa que o posto existe no sítio indicado antes de aprovar.</li>
<li>«Fotos publicadas aqui» abre as fotos já publicadas do local ou do posto, para comparar e evitar duplicados.</li>
</ul></li>
<li>Ao abrires uma foto, o teu browser procura matrículas nela e mostra, ampliadas, as que lhe parecem ser. É só uma ajuda: deixa escapar algumas, e também mostra matrículas já tapadas e, às vezes, sinais. Com a poupança de dados ligada no browser, não procura.</li>
<li>Confirma que não há caras nem matrículas legíveis. Se houver, recusa com «${REASON_TEXT.pt.privacy}»: uma foto à espera não se desfoca aqui, só <a href="#desfocar">uma já publicada</a>.</li>
<li>Confirma a categoria e, se for preciso, corrige-a (<a href="#corrigir">abaixo</a>).</li>
<li>Carrega em «Aprovar» (ou «Mudar para … e aprovar», se mudaste alguma coisa).</li>
</ol>
<p>O que acontece: a foto entra, pública, na galeria do posto no Panoramax (na do local, se for uma foto do local), o autor ganha os pontos e, se o alvo não tinha foto principal, a foto passa a principal. A mensagem diz «Foto aprovada e publicada como foto principal: o link estático já a mostra.» As fotos de moderadores e administradores publicam-se logo, sem passar pela fila. As das contas «de confiança» também, num posto ativo, com ou sem GPS; as que têm GPS a mais de ${FAR_M} m do posto vão para a fila.</p>
<p>«Esta foto já foi decidida por outra pessoa.» quer dizer que outro moderador chegou primeiro: nada a fazer.</p>

<h2 id="varias">Como se aprovam várias de uma vez</h2>
<ol>
<li>Abre o filtro «Fotos» e verifica cada foto como acima. Só as que podem ser aprovadas tal como estão: na aprovação em lote, cada foto fica na categoria em que está e o que mudares no cartão dela não conta.</li>
<li>Marca a caixa à esquerda de cada linha, ou «Escolher as primeiras ${BULK_LIMIT}» na barra por cima da lista. São no máximo ${BULK_LIMIT} de cada vez.</li>
<li>Carrega em «Aprovar selecionadas (n)» e confirma. Se em alguma puder haver uma matrícula, a linha dela e a confirmação dizem-no: abre o cartão antes de aprovares.</li>
</ol>
<p>Cada foto é aprovada como se carregasses no «Aprovar» dela. A mensagem diz quantas foram aprovadas e quantas passaram a principal. Uma foto que falhe (o Panoramax não respondeu ou já tem o mesmo ficheiro noutra foto, ou outro moderador decidiu primeiro) continua na fila, com o motivo na linha dela (ou na mensagem, se não estiver na página); as outras ficam aprovadas. Recusar não se faz em lote: cada recusa leva o seu motivo e não se desfaz.</p>

<h2 id="recusar">Como se recusa uma foto</h2>
<ol>
<li>No cartão da foto, carrega em «Recusar…» e escolhe o «Motivo da recusa»:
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

<h2 id="remocoes">Como se decide um pedido de remoção</h2>
<p>Os pedidos vêm do formulário de remoção e do botão «Report» do visualizador do Panoramax. Os de privacidade, desfocagem, conteúdo impróprio e direitos de autor ocultam logo a foto, até ao limite global de ${AUTO_HIDE_DAILY_CAP} ocultações automáticas por dia UTC; acima desse limite, os pedidos continuam a entrar aqui para revisão sem ocultar automaticamente. Tens ${DEADLINE_H} horas para decidir.</p>
<ol>
<li>Abre a linha «Remoção». O pedido mostra o posto, o motivo, o comentário, quando chegou, quanto tempo falta («Faltam … h» ou «Atrasada … h») e se a foto está «Oculta» ou «Ainda visível».</li>
<li>Carrega em «Ver no Panoramax» para ver a foto.</li>
<li>Decide:
<ul>
<li>«Remover…»: apaga a foto do Panoramax e do armazenamento privado. Se era a principal, o alvo aparece em «Por tratar», em «Foto principal».</li>
<li>«Desfocar»: quando basta tapar uma cara ou uma matrícula. Responde ao pedido e a foto volta a ficar pública, já desfocada (<a href="#desfocar">como se faz</a>).</li>
<li>«Manter»: fecha o pedido, volta a publicar a foto e preenche os links estáticos que ainda estiverem vazios.</li>
</ul></li>
</ol>
<p>Uma denúncia de uma sequência inteira, e não de uma foto, não se trata aqui: trata-se pela API do Panoramax.</p>

<h2 id="comentarios">Como se moderam os comentários</h2>
<p>Em «Por tratar» aparecem dois tipos: o primeiro comentário de cada conta (depois de um publicado, publicam direto) e os escondidos por três denúncias. Cada um diz de que posto ou local é, e a tomada quando a pessoa escolheu uma.</p>
<ol>
<li>O primeiro comentário: «Publicar» se cumpre as <a href="/condicoes#comentarios">condições</a>, senão «Esconder…».</li>
<li>Um denunciado: «Manter» publica-o de novo e apaga as denúncias; «Esconder…» é definitivo.</li>
</ol>
<p>Os últimos publicados, para veres o que entrou sem fila, estão em «Administração», «Comentários publicados». Também ali se escondem, e se aceita um comentário como resposta a uma dúvida («Aceitar resposta»). Na página do posto ou do local, o teu «Denunciar» esconde o comentário logo. Ninguém edita o texto de outra pessoa: ou fica, ou sai.</p>
<p>Juntar um posto a outro, ou confirmar um local redesenhado, leva os comentários para o novo. Rejeitar um posto adicionado manualmente esconde os comentários dele.</p>

<h2 id="sem-principal">Como se escolhe a principal de um alvo sem principal</h2>
<p>Quando uma foto principal é ocultada ou removida, o link estático passa a 404 e a seguinte <strong>nunca</strong> passa a principal sozinha. O mesmo acontece, raramente, quando a troca do crédito encontra uma cópia estragada: a principal sai e o alvo aparece em «Por tratar».</p>
<ol>
<li>Abre a linha «Sem foto principal». Mostra as outras fotos publicadas desse alvo. Abre «1024 px» para ver melhor.</li>
<li>Escolhe uma e carrega em «Tornar principal».</li>
</ol>
<p>Sem outras fotos não há nada a decidir: o alvo não conta, e fica fechado no fim do filtro «Foto principal» até ser aprovada uma nova, que passa a principal sozinha.</p>
<p>No fim do mesmo filtro, «Nunca tiveram foto principal» lista os alvos com fotos publicadas nos últimos 90 dias mas sem principal: a cópia para o link estático falhou (nas publicações diretas de antes das galerias, falhava sempre) ou ficou a meio. «Preencher» faz o que a aprovação teria feito, 10 alvos de cada vez: a primeira foto aprovada de cada um passa a principal. Também podes escolher outra à mão, com «Tornar principal».</p>

<h2 id="errada">Como se trata um «Categoria errada?»</h2>
<p>Os visitantes marcam fotos publicadas na categoria errada, sem conta. A linha diz a categoria atual e a sugerida.</p>
<ul>
<li>Se a sugestão está certa, carrega em «Mudar para …». Para uma tomada, ou se for a foto principal, o botão é «Abrir o sítio para mover»: lá escolhes a tomada, ou a substituta.</li>
<li>Se a categoria atual está certa, carrega em «Está certa: fechar».</li>
</ul>

<h2 id="desfeitos">Como se tratam as fotos de um local desfeito</h2>
<p>Quando o modelo da rede deixa de juntar um local, ele fica «desfeito». As fotos ${cat('pt', 'local')} dele aparecem em «Por tratar» como «Local desfeito» (até ${DISSOLVED_LIMIT}), também as que estão por aprovar.</p>
<ol>
<li>Vê de que local era a foto e onde está o posto agora.</li>
<li>Carrega em «Passar para …» para a levar para o local onde o posto está agora, com a mesma parte; ou em «Passar a foto do posto», se o posto já não está em nenhum local.</li>
</ol>
<p>Nada se move sozinho. O link estático do local desfeito continua com a última foto principal. Se o local voltar ao modelo, sai da lista sozinho.</p>

<h2 id="manuais">Como se revê um posto adicionado manualmente</h2>
<p>Quando alguém procura um posto e não o encontra no NAP nem no OSM, pode adicioná-lo ao mapa: procura a morada, põe o pino, escreve o nome (obrigatório) e uma referência (opcional). O posto fica logo disponível como qualquer outro (fotos, foto principal, comentários, avaliações), com um link <code>MAN-…</code>, e espera por uma decisão.</p>
<ol>
<li>Abre a linha «Posto manual». Mostra o nome, a referência, as coordenadas, quem o adicionou, quantas fotos tem e, quando há, uma «Sugestão» de posto do NAP ou do OSM que pode ser o mesmo.</li>
<li>Confirma no mapa, pela página do posto (link, coordenadas) ou pelas fotos, se o posto existe mesmo.</li>
<li>Decide:
<ul>
<li>«Manter o posto»: fica como está e sai da lista. Enquanto espera já funciona como qualquer outro.</li>
<li>«Rejeitar…»: o posto desaparece do site e as fotos por aprovar dele são recusadas. Só se não tiver fotos publicadas: remove-as primeiro, em «Gerir um sítio».</li>
<li>«Juntar a outro posto»: escreve o código do posto de destino (o do NAP, ou o do OSM) e carrega em «Juntar». As fotos, os comentários e as avaliações passam para o destino e o <code>MAN-…</code> antigo passa a responder 301.</li>
</ul></li>
</ol>

<h2 id="construcao">Como se tratam postos em construção e postos fora do NAP</h2>
<ul>
<li><strong>Fotos de postos em construção:</strong> modera-as como as outras, com o aviso do cartão em mente. Um posto em construção é um posto como os outros: tem foto principal, link estático, comentários e avaliações.</li>
<li><strong>Fusão automática:</strong> quando o NAP publica o posto, o import junta-o sozinho (mesmo elemento OSM e código), as fotos, os comentários e as avaliações passam para o posto do NAP e o código antigo redireciona. O link estático antigo continua com a última foto.</li>
<li><strong>Postos só no OSM:</strong> postos ao serviço que o NAP não publica (um Continente, um hotel). Modera as fotos como as outras; juntam-se ao posto do NAP da mesma maneira.</li>
<li><strong>Postos por confirmar:</strong> sítios onde pode haver um posto, para alguém ver no local. Os do OpenStreetMap (<code>OSM-…</code>) seguem as regras acima. Os do mapa «Caça aos Postos de Carregamento» (<code>CNF-…</code>) nunca se juntam sozinhos: aparecem em «Por tratar» quando têm fotos ou comentários e um posto a menos de 60 m, ou uma obra ao lado, e quando saem da lista com fotos ou comentários. Estar perto não chega: lê o que falta confirmar na página e só junta se for o mesmo posto. Podes juntá-los a um posto do NAP, do OSM ou adicionado manualmente (já mantido). Uma foto que mostra que não há lá nada também serve.</li>
<li><strong>Fusão à mão:</strong> abre a linha «Fora do NAP». Aparecem também os postos do OSM e os adicionados manualmente (já mantidos) com fotos ou comentários que podem ser um posto do NAP, ou que saíram do OSM, com uma marca que diz de onde vêm e, quando há, uma «Sugestão». Quando o NAP publica um posto por carregador, a sugestão é só um deles: escolhe o que a foto mostra. Confirma que é o mesmo posto, deixa ou escreve o «Código novo» e carrega em «Juntar ao posto do NAP». Se escreveres o código de um local (EST-w…, HUB-w…), a página mostra os postos de lá que podem receber a fusão: escolhe o que a foto mostra.</li>
<li><strong>Não é o mesmo posto:</strong> carrega em «Não é o mesmo posto» (ou «Fica como está», se não há sugestão). Sai da lista, e só volta se aparecer outra sugestão. Nada muda no posto.</li>
<li><strong>Posto removido:</strong> quando o OpenStreetMap diz que o posto foi removido do local, a linha traz a marca «Removido, segundo o OSM». Carrega em «Fica como está»: a página e as fotos ficam como histórico. Se a linha mostrar outro posto no mesmo sítio, compara-o com as fotos: só crias o alias se for a mesma máquina com outro código. Uma máquina nova não deve ficar com as fotos da antiga.</li>
<li><strong>Posto que mudou de código no NAP:</strong> na mesma linha, escreve o código do posto novo em «Código novo» e carrega em «Criar alias». O link antigo passa a responder 301 para o posto novo.</li>
</ul>

<h2 id="redesenhado">Como se confirma um local redesenhado</h2>
<p>«Local redesenhado» é um local desfeito cujos postos foram todos para um só local do mesmo nível. Quase sempre é o mesmo sítio, desenhado de novo no OSM.</p>
<ol>
<li>Abre os dois locais e vê se são o mesmo sítio. Em «Administração», «Mudanças nos locais» mostra o que cada import mudou nos últimos 30 dias (até ${CHANGES_LIMIT} mudanças).</li>
<li>Se são, carrega em «É o mesmo local…» e confirma. Se não são, em «Não é o mesmo local».</li>
</ol>
<p>O que acontece ao confirmar: o código antigo passa a redirecionar para o novo, as fotos ${cat('pt', 'local')} e os comentários passam para o novo, e o novo fica com a foto principal se ainda não tiver. O link estático antigo continua com a última foto. Não há botão para desfazer.</p>

<h2 id="sitio">Como se gere um sítio</h2>
<p>Tudo o que se faz a uma foto <strong>publicada</strong> está em «Gerir um sítio».</p>
<ol>
<li>Escreve o nome ou o código de um posto (EZC-AMD-00051) ou de um local (HUB-w…, EST-w…). Também lá chegas por «Moderar as fotos deste posto» na página pública (só aparece a moderadores) e por «Fotos publicadas aqui», em cada foto à espera.</li>
<li>As fotos aparecem por alvo, até ${PLACE_PHOTO_LIMIT}: o local, cada posto, cada tomada e as chapas. A principal vem primeiro, com a marca «Principal». Um local mostra as fotos de todos os seus postos.</li>
<li>Marca as fotos e escolhe o que fazer, na barra que fica no topo:
<ul>
<li>«Tornar principal» (uma foto): passa a ser a do link estático do seu alvo.</li>
<li>«Mover…» (até ${PLACE_MOVE_MAX} de cada vez): escolhe «Para» (a categoria) e, conforme a categoria, o posto, a tomada ou a parte.</li>
<li>«Remover…» (uma foto), com um motivo e uma nota opcional: apaga a foto do Panoramax e tira os pontos ao autor. Não se desfaz.</li>
</ul></li>
</ol>
<p><strong>Quando a foto é a principal,</strong> mover ou remover pergunta logo qual fica no lugar dela, e só avança depois de a escolheres. Se não houver outra, avisa que o link estático passa a dar 404 até chegar uma.</p>
<ul>
<li>Uma chapa, uma entrada e uma sinalética nunca são principais. Um local desfeito fica com a principal que tinha.</li>
<li>Mover só funciona dentro do mesmo sítio: o mesmo posto, ou outro posto do mesmo local.</li>
<li>Uma foto que muda de posto, ou entre ${cat('pt', 'local')} e o posto, passa também para a galeria do novo sítio no Panoramax, até 6 horas depois.</li>
<li>Se a mensagem disser que a cache da Cloudflare não foi limpa, o link ainda mostra a foto antiga durante algum tempo; o sistema tenta outra vez de 6 em 6 horas.</li>
<li>Se o Panoramax falhar numa remoção, a foto fica oculta e a página mostra outra vez o formulário, para a repetires.</li>
</ul>

<h2 id="desfocar">Como se desfoca uma foto já publicada</h2>
<p>Quando uma cara ou uma matrícula escapou. A foto fica com o mesmo autor, os mesmos pontos e os mesmos links.</p>
<ol>
<li>Carrega em «Desfocar», por baixo da foto em «Gerir um sítio» ou no pedido de remoção, ou em «Desfocar esta foto» na página da foto (só aparece a moderadores).</li>
<li>As matrículas são procuradas no teu browser quando a foto abre. As zonas sugeridas têm um ponto de interrogação, como «Matrícula? 1», e já estão desfocadas. <strong>A procura pode falhar</strong>: vê a foto toda, desliga com um toque o que não for uma matrícula e marca as que faltarem com «Desenhar zona». As caras marcas tu: aqui não são procuradas. O que vês é o que fica publicado.</li>
<li>Para as matrículas pequenas, ao fundo, amplia a foto: com os botões + e −, com dois dedos ou com Ctrl (ou Cmd) e a roda do rato. Ampliada, arrasta-a para a mover; enquanto desenhas uma zona, move-a com dois dedos. Quanto mais ampliada, mais pequena pode ser a zona. Cobre a matrícula toda com uma só zona e, no fim, vê a «Foto inteira» para confirmares que não escapou nenhuma.</li>
<li>Para acertar uma zona, arrasta-a, ou puxa as pegas dos cantos para mudar o tamanho. A zona que acabaste de desenhar já as tem; noutra, com o dedo, mantém-no quieto em cima dela até aparecerem. Um toque liga-a ou desliga-a.</li>
<li>Carrega em «Desfocar…» e confirma. Não se desfaz: o original é apagado do Panoramax, dos links estáticos e do armazenamento privado.</li>
<li>Espera pela mensagem «Feito». Costuma levar menos de um minuto, e a foto está oculta até lá. Se fechares a página, acaba sozinha dentro de cerca de uma hora.</li>
</ol>
<ul>
<li>Se entretanto chegar outro pedido de remoção, a foto fica oculta e o pedido aparece em «Por tratar». Ela pode já estar desfocada: vê aí a versão atual antes de decidires.</li>
<li>Um browser que já tinha aberto a foto pode mostrar a antiga até um dia. Quem a descarregou antes fica com ela.</li>
</ul>

<h2 id="historico">Como se vê o histórico</h2>
<p>Em «Administração», «Histórico» (<a href="${adminTabPath('pt', 'history')}">${adminTabPath('pt', 'history')}</a>) mostra quem decidiu o quê, e quando: fotos, comentários, postos, locais redesenhados e pedidos de remoção, ${DECISIONS_PAGE_SIZE} por página. Os pedidos de remoção, as marcas «Categoria errada?» fechadas e os «não é o mesmo» só estão lá desde que esta página os passou a guardar.</p>

<h2 id="papeis">Como se muda o papel de uma conta</h2>
<p>Os papéis:</p>
<ul>
<li><strong>contribuidor:</strong> o papel de uma conta nova; as fotos passam pela moderação.</li>
<li><strong>de confiança:</strong> as fotos de um posto ativo publicam-se sem moderação, mesmo sem GPS; se o GPS estiver a mais de ${FAR_M} m do posto, vão para a fila.</li>
<li><strong>moderador:</strong> tudo o que está neste manual; as fotos publicam-se sem moderação.</li>
<li><strong>administrador:</strong> o mesmo, e também nomear moderadores e administradores.</li>
</ul>
<ol>
<li>Em «Administração», abre «Utilizadores». As contas vêm da mais recente para a mais antiga; usa «Procurar pelo nome no OSM» para encontrar uma.</li>
<li>Na linha da conta, escolhe o papel em «Mudar para» e carrega em «Guardar».</li>
</ol>
<p>Um moderador só muda entre contribuidor e de confiança, e nunca mexe em moderadores nem administradores. Um administrador dá qualquer papel. Ninguém muda o próprio papel. Cada mudança fica registada em «Mudado por».</p>

<h2 id="sino">Como funciona o sino</h2>
<p>O número do sino é o de «Por tratar»: quantos casos esperam por uma decisão, o mesmo para todos os moderadores. Desce quando alguém decide, não quando o abres. Pode demorar até 5 minutos a acertar; abrir «Por tratar» acerta-o logo. As contas novas não contam, porque não pedem decisão.</p>

<h2 id="api">Moderar pela API ou pelo MCP</h2>
<p>Com um token de API criado na conta (ou um agente ligado pelo MCP), um moderador também pode:</p>
<ul>
<li>escolher a foto principal de um posto, tomada ou local: <code>PUT /api/v1/selections/{alvo}</code> com <code>{"photo": "…"}</code>, âmbito <code>selections:write</code>, ou a ferramenta MCP <code>set_primary_photo</code>;</li>
<li>mudar uma foto de categoria ou de alvo: <code>PATCH /api/v1/photos/{id}</code>, âmbito <code>photos:write</code>, ou <code>move_photo</code>;</li>
<li>remover uma foto, com motivo: <code>DELETE /api/v1/photos/{id}</code>, âmbito <code>photos:write</code>, ou <code>delete_photo</code>.</li>
</ul>
<p>As regras são as mesmas das páginas, com uma diferença: aqui ninguém pergunta quem substitui uma foto principal que sai. O alvo aparece em «Por tratar» até alguém escolher.</p>`,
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
<p>On your <a href="${accountPath('en')}">account</a> page, and on top of every moderation page, there are three links:</p>
<ul>
<li>“To do” (<a href="${inboxPath('en')}">${inboxPath('en')}</a>): everything that waits for a decision. The bell opens this list.</li>
<li>“Manage a place” (<a href="${placePhotosPath('en')}">${placePhotosPath('en')}</a>): the photos already published of a station or a location.</li>
<li>“Administration” (<a href="${adminTabPath('en', 'users')}">${adminTabPath('en', 'users')}</a>): users, history, published comments, location changes and this manual. Nothing there waits for you.</li>
</ul>

<h2 id="todo">How “To do” works</h2>
<ul>
<li>Removal requests come first, with the hours left. The rest comes from the oldest to the newest.</li>
<li>Press a line to open it. The first one is open already; you can keep several open to compare.</li>
<li>The buttons above filter by type, with how many there are of each. After a decision you come back to the same filter.</li>
<li>Most irreversible actions take a second step: the button ends in “…” and opens the confirmation (station merge forms submit straight away).</li>
<li>If Panoramax does not answer, the page says it does not know whether there are removal requests. It does not mean there are none.</li>
</ul>

<h2 id="approve">How to approve a photo</h2>
<ol>
<li>In “To do”, open a “New photo”. The “Photos” filter shows only photos, up to ${QUEUE_LIMIT} at a time, and also filters by category.</li>
<li>Press the preview (1024 px) to see the photo at its largest size (up to 4096 px), the one that goes to Panoramax, or use the size links at the top of the card.</li>
<li>All the sizes (400, 1024, 2048 px and, for a larger photo, one up to 4096 px) are published. If they are not the same picture, or one of them does not load and the check cannot run, the card warns you, the photo is left out of the bulk approval, and “Approve” requires ticking the confirmation that you opened every size: open each one before deciding and, if one of them is another photo, reject it.</li>
<li>Read the card’s warnings:
<ul>
<li>“No GPS” or “… m from the station: it may be another one” (more than ${FAR_M} m): check from the picture that it is this station.</li>
<li>“Station under construction”: look carefully at faces, vans and lettering.</li>
<li>“Manually added station”: check on the map that the station exists where it says before approving.</li>
<li>“Published photos here” opens the photos already published of the location or station, to compare and avoid duplicates.</li>
</ul></li>
<li>When you open a photo, your browser looks for number plates in it and shows, enlarged, what look like ones. It is only a help: it misses some, and it also shows plates that are already hidden and, sometimes, signs. With data saver on in the browser, it does not look.</li>
<li>Check there are no readable faces or number plates. If there are, reject with “${REASON_TEXT.en.privacy}”: a waiting photo is not blurred here, only <a href="#blur">one already published</a>.</li>
<li>Check the category and, if needed, fix it (<a href="#fix">below</a>).</li>
<li>Press “Approve” (or “Change to … and approve”, if you changed something).</li>
</ol>
<p>What happens: the photo goes, public, into the station’s gallery on Panoramax (the location’s, for a photo of the location), the author gets the points and, if the target had no main photo, the photo becomes its main photo. The message says “Photo approved and published as the main photo: the static link shows it now.” Photos from moderators and admins are published at once, without the queue. So are “trusted” accounts’ photos on an active station, with or without GPS; those with GPS more than ${FAR_M} m from the station go to the queue.</p>
<p>“Someone else already decided on this photo.” means another moderator got there first: nothing to do.</p>

<h2 id="several">How to approve several at once</h2>
<ol>
<li>Open the “Photos” filter and check each photo as above. Only the ones that can be approved as they are: in a bulk approve, each photo stays in the category it is in, and changes on its card do not count.</li>
<li>Tick the box to the left of each line, or “Pick the first ${BULK_LIMIT}” in the bar above the list. At most ${BULK_LIMIT} at a time.</li>
<li>Press “Approve selected (n)” and confirm. If any of them may have a number plate, its line and the confirmation say so: open the card before you approve.</li>
</ol>
<p>Each photo is approved as if you pressed its own “Approve”. The message says how many were approved and how many became the main photo. A photo that fails (Panoramax did not answer or already has the same file in another photo, or another moderator decided first) stays in the queue, with the reason on its line (or in the message, if it is not on the page); the others stay approved. There is no bulk reject: each rejection takes its own reason and cannot be undone.</p>

<h2 id="reject">How to reject a photo</h2>
<ol>
<li>On the photo’s card, press “Reject…” and pick the “Reason for refusing”:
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

<h2 id="removals">How to decide a removal request</h2>
<p>Requests come from the removal form and from the “Report” button in the Panoramax viewer. Those about privacy, blurring, inappropriate content and copyright hide the photo at once, up to the global cap of ${AUTO_HIDE_DAILY_CAP} automatic hides per UTC day; above that cap, reports still arrive here for review without automatic hiding. You have ${DEADLINE_H} hours to decide.</p>
<ol>
<li>Open the “Removal” line. It shows the station, the reason, the comment, when it came in, how long is left (“… h left” or “… h overdue”) and whether the photo is “Hidden” or “Still visible”.</li>
<li>Press “See on Panoramax” to look at the photo.</li>
<li>Decide:
<ul>
<li>“Remove…”: deletes the photo from Panoramax and from the private storage. If it was a main photo, the target shows in “To do”, under “Main photo”.</li>
<li>“Blur”: when hiding a face or a number plate is enough. It answers the request and the photo becomes public again, blurred (<a href="#blur">how to</a>).</li>
<li>“Keep”: closes the request, publishes the photo again and refills any static links still empty.</li>
</ul></li>
</ol>
<p>A report on a whole sequence, not one photo, is not handled here: handle it through the Panoramax API.</p>

<h2 id="comments">How to moderate comments</h2>
<p>“To do” shows two kinds: each account’s first comment (once one is published, they publish directly) and those hidden by three reports. Each says which station or location it is about, and the socket when the person chose one.</p>
<ol>
<li>A first comment: “Publish” if it meets the <a href="/en/terms#comentarios">terms</a>, otherwise “Hide…”.</li>
<li>A reported one: “Keep” publishes it again and deletes the reports; “Hide…” is final.</li>
</ol>
<p>The latest published, to see what came in without the queue, are in “Administration”, “Published comments”. They can be hidden there too, and a comment accepted as the answer to a question (“Accept answer”). On the station or location page, your own “Report” hides the comment at once. Nobody edits someone else’s text: it stays or it goes.</p>
<p>Merging a station into another, or confirming a redrawn location, takes the comments to the new one. Rejecting a manually added station hides its comments.</p>

<h2 id="no-main">How to choose the main photo of a target without one</h2>
<p>When a main photo is hidden or removed, the static link answers 404 and the next photo <strong>never</strong> becomes main on its own. The same happens, rarely, when a credit change finds a damaged copy: the main photo goes and the target shows up in “To do”.</p>
<ol>
<li>Open the “Without a main photo” line. It shows the other published photos of that target. Open “1024 px” for a closer look.</li>
<li>Pick one and press “Make main”.</li>
</ol>
<p>With no other photo there is nothing to decide: the target does not count, and stays closed at the foot of the “Main photo” filter until a new one is approved, which then becomes main on its own.</p>

<h2 id="wrong">How to handle a “Wrong category?”</h2>
<p>Visitors flag published photos in the wrong category, without an account. The line says the current and the suggested category.</p>
<ul>
<li>If the suggestion is right, press “Change to …”. For a socket, or when it is the main photo, the button is “Open the place to move it”: there you choose the socket, or the successor.</li>
<li>If the current category is right, press “It is right: close”.</li>
</ul>

<h2 id="dissolved">How to handle the photos of a dissolved location</h2>
<p>When the network model stops grouping a location, it is “dissolved”. Its ${cat('en', 'local')} photos show in “To do” as “Dissolved location” (up to ${DISSOLVED_LIMIT}), including those not approved yet.</p>
<ol>
<li>See which location the photo was of and where the station is now.</li>
<li>Press “Move to …” to take it to the location the station is in now, with the same part; or “Make it a station photo”, if the station is in no location any more.</li>
</ol>
<p>Nothing moves on its own. The dissolved location’s static link keeps its last main photo. If the location comes back to the model, it leaves the list by itself.</p>

<h2 id="manuals">How to review a manually added station</h2>
<p>When someone looks for a station and finds it neither in the NAP nor in OSM, they can add it to the map: search an address, put the pin, write the name (required) and a reference (optional). The station is usable at once like any other (photos, main photo, comments, ratings), with a <code>MAN-…</code> link, and waits for a decision.</p>
<ol>
<li>Open the “Manual station” line. It shows its name, reference, coordinates, who added it, how many photos it has and, when there is one, a “Suggestion” of a NAP or OSM station that may be the same.</li>
<li>Check on the map, from the station page (link, coordinates) or from its photos, that the station really exists.</li>
<li>Decide:
<ul>
<li>“Keep the station”: it stays as it is and leaves the list. While it waits it already works like any other.</li>
<li>“Reject…”: it disappears from the site and its pending photos are rejected. Only when it has no published photos: remove those first, in “Manage a place”.</li>
<li>“Merge into another station”: type the target station’s code (the NAP one, or the OSM one) and press “Merge”. The photos, comments and ratings move to the target and the old <code>MAN-…</code> answers 301.</li>
</ul></li>
</ol>

<h2 id="construction">How to handle stations under construction and stations missing from the NAP</h2>
<ul>
<li><strong>Photos of stations under construction:</strong> moderate them like the others, with the card’s warning in mind. A station under construction is a station like any other: it has a main photo, a static link, comments and ratings.</li>
<li><strong>Automatic merge:</strong> when the NAP publishes the station, the import merges it on its own (same OSM element and code), the photos, comments and ratings move to the NAP station and the old code redirects. The old static link keeps its last photo.</li>
<li><strong>Stations only on OSM:</strong> stations in service that the NAP does not publish (a Continente, a hotel). Moderate their photos like the others; they merge into the NAP station the same way.</li>
<li><strong>Stations to confirm:</strong> places that may have a charger, for someone to check on site. Those from OpenStreetMap (<code>OSM-…</code>) follow the rules above. Those from the map “Caça aos Postos de Carregamento” (<code>CNF-…</code>) never merge on their own: they show in “To do” when they have photos or comments and a station less than 60 m away, or works beside them, and when they leave the list with photos or comments. Being close is not enough: read what is to be confirmed on the page, and merge only if it is the same station. They can merge into a station from the NAP, from OSM or added manually (already kept). A photo showing there is nothing there is useful too.</li>
<li><strong>Merge by hand:</strong> open the “Not in the NAP” line. It also covers the stations from OSM and the manually added ones (already kept) with photos or comments that may be a NAP station, or that left OSM, with a mark that says where they come from and, when there is one, a “Suggestion”. When the NAP publishes one station per charger, the suggestion is only one of them: pick the one the photo shows. Check it is the same station, keep or type the “New code” and press “Merge into the NAP station”. If you type the code of a location (EST-w…, HUB-w…), the page shows the stations there that can take the merge: pick the one the photo shows.</li>
<li><strong>Not the same station:</strong> press “Not the same station” (or “Leave it as it is”, with no suggestion). It leaves the list, and only comes back if there is another suggestion. Nothing changes on the station.</li>
<li><strong>Station removed:</strong> when OpenStreetMap says the station was taken away, the line carries the mark “Removed, says OSM”. Press “Leave it as it is”: the page and photos stay as a record. If the line shows another station on the same spot, compare it with the photos: only create the alias if it is the same machine under another code. A new machine must not get the photos of the old one.</li>
<li><strong>A station whose code changed in the NAP:</strong> on the same line, type the new station’s code under “New code” and press “Create alias”. The old link then answers 301 to the new station.</li>
</ul>

<h2 id="redrawn">How to confirm a redrawn location</h2>
<p>A “Redrawn location” is a dissolved location whose stations all went to one location of the same level. It is almost always the same place, drawn again in OSM.</p>
<ol>
<li>Open both locations and see if they are the same place. In “Administration”, “Location changes” shows what each import changed over the last 30 days (up to ${CHANGES_LIMIT} changes).</li>
<li>If they are, press “It is the same location…” and confirm. If not, “Not the same location”.</li>
</ol>
<p>What happens when you confirm: the old code redirects to the new one, the ${cat('en', 'local')} photos and the comments move to the new one, and the new one takes the main photo if it has none. The old static link keeps its last photo. There is no undo button.</p>

<h2 id="place">How to manage a place</h2>
<p>Everything you can do to a <strong>published</strong> photo is in “Manage a place”.</p>
<ol>
<li>Type the name or the code of a station (EZC-AMD-00051) or of a location (HUB-w…, EST-w…). You also get there from “Moderate the photos of this station” on the public page (moderators only) and from “Published photos here” on each waiting photo.</li>
<li>The photos show by target, up to ${PLACE_PHOTO_LIMIT}: the location, each station, each socket and the plates. The main one comes first, marked “Main”. A location shows the photos of all its stations.</li>
<li>Tick the photos and choose what to do, in the bar that stays on top:
<ul>
<li>“Make main” (one photo): it becomes the one behind its target’s static link.</li>
<li>“Move…” (up to ${PLACE_MOVE_MAX} at a time): choose “To” (the category) and, depending on it, the station, the socket or the part.</li>
<li>“Remove…” (one photo), with a reason and an optional note: deletes the photo from Panoramax and takes the author’s points away. It cannot be undone.</li>
</ul></li>
</ol>
<p><strong>When it is the main photo,</strong> moving or removing it asks which one takes its place, and only goes on once you choose. With no other, it warns that the static link will answer 404 until one arrives.</p>
<ul>
<li>A plate, an entrance and signs are never main. A dissolved location keeps the main photo it had.</li>
<li>Moving only works within the same place: the same station, or another station of the same location.</li>
<li>A photo that changes station, or moves between ${cat('en', 'local')} and the station, also moves into the new place’s gallery on Panoramax, within 6 hours.</li>
<li>If the message says the Cloudflare cache was not cleared, the link still shows the old photo for a while; it is retried every 6 hours.</li>
<li>If Panoramax fails during a removal, the photo stays hidden and the page shows the form again, so you can repeat it.</li>
</ul>

<h2 id="blur">How to blur a published photo</h2>
<p>For a face or a number plate that was missed. The photo keeps its author, its points and its links.</p>
<ol>
<li>Press “Blur”, under the photo in “Manage a place” or on the removal request, or “Blur this photo” on the photo’s page (moderators only).</li>
<li>Number plates are looked for in your browser when the photo opens. The suggested areas have a question mark, as in “Number plate? 1”, and are already blurred. <strong>The search can go wrong</strong>: look at the whole photo, turn off with a tap anything that is not a number plate, and mark the missing ones with “Draw an area”. Faces you mark yourself: they are not looked for here. What you see is what will be public.</li>
<li>For small number plates in the background, enlarge the photo: with the + and − buttons, with two fingers, or with Ctrl (or Cmd) and the mouse wheel. When enlarged, drag it to move it; while you are drawing an area, move it with two fingers. The closer in, the smaller an area can be. Cover the whole plate with a single area and, at the end, look at the “Whole photo” to check none was missed.</li>
<li>To adjust an area, drag it, or pull the handles at its corners to resize it. The one you just drew already has them; on another one, with a finger, hold still on it until they appear. A tap turns it on or off.</li>
<li>Press “Blur…” and confirm. It cannot be undone: the original is deleted from Panoramax, from the static links and from the private storage.</li>
<li>Wait for the “Done” message. It usually takes less than a minute, and the photo is hidden until then. If you close the page, it finishes by itself within about an hour.</li>
</ol>
<ul>
<li>If another removal request comes in meanwhile, the photo stays hidden and the request shows in “To do”. It may already be blurred: check its current version there before you decide.</li>
<li>A browser that had the photo open may show the old one for up to a day. Whoever downloaded it before still has it.</li>
</ul>

<h2 id="history">How to see the history</h2>
<p>In “Administration”, “History” (<a href="${adminTabPath('en', 'history')}">${adminTabPath('en', 'history')}</a>) shows who decided what, and when: photos, comments, stations, redrawn locations and removal requests, ${DECISIONS_PAGE_SIZE} per page. Removal requests, closed “Wrong category?” flags and “not the same” answers are only there from when this page started keeping them.</p>

<h2 id="roles">How to change an account’s role</h2>
<p>The roles:</p>
<ul>
<li><strong>contributor:</strong> a new account’s role; photos are moderated.</li>
<li><strong>trusted:</strong> photos of an active station are published without moderation, even without GPS; with GPS more than ${FAR_M} m from the station, they go to the queue.</li>
<li><strong>moderator:</strong> everything in this manual; photos are published without moderation.</li>
<li><strong>administrator:</strong> the same, and also appointing moderators and admins.</li>
</ul>
<ol>
<li>In “Administration”, open “Users”. Accounts come most recent first; use “Search by OSM name” to find one.</li>
<li>On the account’s row, pick the role under “Change to” and press “Save”.</li>
</ol>
<p>A moderator only switches between contributor and trusted, and never touches moderators or admins. An admin gives any role. Nobody changes their own role. Each change is recorded under “Changed by”.</p>

<h2 id="bell">How the bell works</h2>
<p>The number on the bell is the one in “To do”: how many things wait for a decision, the same for every moderator. It goes down when someone decides, not when you open it. It can take up to 5 minutes to catch up; opening “To do” updates it at once. New accounts do not count, since they ask for no decision.</p>

<h2 id="api">Moderating through the API or the MCP</h2>
<p>With an API token created on the account page (or an agent connected through the MCP), a moderator can also:</p>
<ul>
<li>choose the main photo of a station, socket or location: <code>PUT /api/v1/selections/{target}</code> with <code>{"photo": "…"}</code>, scope <code>selections:write</code>, or the MCP tool <code>set_primary_photo</code>;</li>
<li>move a photo to another category or target: <code>PATCH /api/v1/photos/{id}</code>, scope <code>photos:write</code>, or <code>move_photo</code>;</li>
<li>remove a photo, with a reason: <code>DELETE /api/v1/photos/{id}</code>, scope <code>photos:write</code>, or <code>delete_photo</code>.</li>
</ul>
<p>The rules are those of the pages, with one difference: here nobody asks who takes the place of a main photo that leaves. The target shows in “To do” until someone chooses.</p>`,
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
    body: `${modNav(lang, 'manual')}\n<div class="page-msg prose">\n${t.body}\n</div>`,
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
