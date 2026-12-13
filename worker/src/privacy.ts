// The privacy policy, in European Portuguese and English. Fixed text, no
// database strings, so it is plain markup. Keep it true to the code: when the
// Worker starts keeping something new (photos, GPS, API tokens, OAuth grants), this page
// changes in the same PR, before it goes live.
// pages.ts never imports this file (its footer uses privacyPath from there),
// so there is no import cycle.
import { BRAND, accountPath, homePath, layout, privacyPath, termsPath, type Lang } from './pages.ts';
import { DEADLINE_H, takedownFormPath } from './takedown.ts';

const CONTACT = 'info@ocarroeletrico.com';
const mail = `<a href="mailto:${CONTACT}">${CONTACT}</a>`;
const LINKS = {
  osmf: 'https://osmfoundation.org/wiki/Privacy_Policy',
  cfPrivacy: 'https://www.cloudflare.com/privacypolicy/',
  turnstilePrivacy: 'https://www.cloudflare.com/turnstile-privacy-policy/',
  cfDpa: 'https://www.cloudflare.com/cloudflare-customer-dpa/',
  cnpd: 'https://www.cnpd.pt/',
  history: 'https://github.com/CarregaErvilhas/OlhaOPosto/commits/main/worker/src/privacy.ts',
};

export const PRIVACY: Record<Lang, { title: string; description: string; body: string }> = {
  pt: {
    title: `Privacidade · ${BRAND}`,
    description: `Que dados o ${BRAND} trata, porquê, durante quanto tempo e como pedir que os apaguemos.`,
    body: `<h1>Privacidade</h1>
<p>O ${BRAND} mostra fotos e dados dos postos de carregamento em Portugal. Para ver o site não precisas de conta. Não há anúncios, análise de tráfego nem nada de terceiros nas páginas, salvo o que se diz abaixo para o envio de fotos.</p>
<p><strong>Responsável:</strong> O Carro Elétrico / Fernando Miguel, ${mail}.</p>

<h2>Ao visitar o site</h2>
<p>O site é servido pela Cloudflare. Cada pedido fica num registo técnico com o teu endereço IP, o que a Cloudflare deduz dele (por exemplo, país, região, cidade, código postal aproximado e operador de rede), o navegador, a hora e a página pedida, incluindo o texto de uma pesquisa. Os <i>cookies</i> não ficam no registo. Para travar abusos, a pesquisa e o início de sessão contam os pedidos de cada endereço IP durante um minuto, e o envio conta os de cada conta e os de cada endereço IP; esses contadores não são guardados.</p>
<p>Usamos estes registos só para encontrar erros e abusos (interesse legítimo, artigo 6.º, n.º 1, alínea f) do RGPD). Apagam-se sozinhos ao fim de 7 dias, no máximo.</p>
<p>Para ver o site não usamos <i>cookies</i>. Se escolheres um tema no seletor (claro ou escuro), o navegador guarda essa escolha no armazenamento local: fica só no teu navegador e nunca nos é enviada. O mesmo acontece com o filtro e o «Alto contraste» do mapa da página inicial. Se fechares o aviso «olh&#39;o&#39;posto como app», guarda também quando o fechaste, para não o mostrar durante 30 dias. As fontes, os estilos e os <i>scripts</i> vêm deste site; as fotos vêm de <code>pictures.ocarroeletrico.com</code>, que também é nosso, tal como o mapa base da página inicial (<code>maptiles.ocarroeletrico.com</code>). A página de entrada, as galerias dos postos e a página de crédito de cada foto mostram também imagens do nosso servidor Panoramax (<code>panoramax.ocarroeletrico.com</code>). Cada página de posto pergunta a este site se a tua sessão é de moderação (<code>/api/v1/me</code>), para mostrar ou não a ligação «Moderar as fotos deste posto»; sem sessão iniciada não vai nenhum <i>cookie</i>, e a resposta não fica guardada.</p>

<h2>Ao iniciar sessão</h2>
<p>A conta é a do OpenStreetMap. No OpenStreetMap autorizas o ${BRAND} a ler as preferências da conta, e recebemos só o número e o nome da conta. Não recebemos o teu email nem a tua palavra-passe, e não podemos editar o mapa em teu nome. Essa autorização serve uma vez e é revogada logo a seguir.</p>
<p>Guardamos o número e o nome da conta no OpenStreetMap (o nome atualiza-se em cada início de sessão), o teu papel no site (por exemplo, contribuidor) e as datas de criação da conta e do último início de sessão. Quando um moderador ou administrador muda o teu papel, guardamos quem o mudou e quando. Moderadores e administradores veem o nome, o papel e a data do último início de sessão de cada conta, para gerir os papéis. Da conta de um moderador ou administrador guardamos também quando limpou pela última vez as novidades do sino, para contar só o que chegou depois.</p>
<p>Se escolheres na tua <a href="${accountPath('pt')}">conta</a> um nome a mostrar (pseudónimo), guardamos esse nome, uma versão dele sem acentos nem maiúsculas para não deixar outra pessoa usar um nome igual, e a data da última mudança, para só permitir uma por dia. O pseudónimo passa a ser o teu nome no site e o crédito das tuas fotos, em vez do nome no OpenStreetMap, e é público como ele. Ao mudá-lo, ou ao voltares ao nome do OpenStreetMap, trocamos o nome de autor nas tuas fotos, no Panoramax e nos links estáticos; o nome antigo fica no histórico de etiquetas do Panoramax. O fundamento é prestar o serviço que pedes (artigo 6.º, n.º 1, alínea b) do RGPD).</p>
<p>Usamos estes <i>cookies</i>, todos necessários para a sessão, por isso não pedimos consentimento:</p>
<ul>
<li><code>__Host-oop_oauth</code>: dura 10 minutos, enquanto passas pelo OpenStreetMap;</li>
<li><code>__Host-oop_session</code>: mantém a sessão durante 30 dias, ou até a terminares. Na nossa base de dados fica só uma impressão digital (<i>hash</i>) dele, que não serve para abrir a sessão.</li>
<li><code>__Host-oop_staff</code>: só em contas de moderação ou administração, e só com o valor <code>1</code>; diz às páginas que perguntem a este site (<code>/conta/alertas.json</code>) quantas novidades há, para mostrar o sino. Dura como a sessão e apaga-se ao terminá-la; sozinho não dá acesso a nada.</li>
</ul>
<p>O fundamento é prestar o serviço que pedes ao criar a conta (artigo 6.º, n.º 1, alínea b) do RGPD). Os dados ficam enquanto tiveres conta. Por agora, para apagar a conta, escreve para ${mail}.</p>
<p>Ao iniciar sessão passas pelo site do OpenStreetMap, que trata os teus dados segundo a <a href="${LINKS.osmf}" target="_blank" rel="noopener">política de privacidade da OpenStreetMap Foundation</a>.</p>

<h2>Envio de fotos</h2>
<p>A página de envio trata a foto no teu dispositivo: abre-a (também as fotos HEIC, convertidas no dispositivo), lê a data e o GPS, procura caras para sugerir as zonas a desfocar, desfoca as zonas que confirmares por cima de caras e matrículas, e faz três tamanhos (2048, 1024 e 400 px) sem metadados. A foto original nunca é enviada, e a procura de caras corre no teu dispositivo, com um programa e um modelo servidos por este site. Para sugerir postos, a página arredonda o GPS a cerca de 100 metros e pede-nos os postos à volta desse ponto; esse pedido fica no registo técnico como qualquer outro.</p>
<p>Se abrires o mapa para escolher o posto, o teu navegador pede as imagens do mapa (os mosaicos) aos servidores do OpenStreetMap, que recebem o teu endereço IP e a zona do mapa que vês, segundo a <a href="${LINKS.osmf}" target="_blank" rel="noopener">política de privacidade da OpenStreetMap Foundation</a>. O mapa só abre se tocares no botão. O botão «Ir para a minha localização» pede ao navegador a tua posição; ela só serve para centrar o mapa, e o que nos chega é o centro do mapa arredondado a cerca de 100 metros, para listar os postos. Se escreveres uma morada ou localidade em «Ir para um local», o teu navegador envia esse texto ao <a href="https://nominatim.org/" target="_blank" rel="noopener">Nominatim</a> do OpenStreetMap, que recebe também o teu endereço IP, segundo a mesma política da OpenStreetMap Foundation; só quando carregas em «Ir» ou Enter. As coordenadas que escreveres são lidas no teu dispositivo e não vão para o Nominatim (nem nada que só tenha números e símbolos); o mapa passa para lá e, como em qualquer movimento do mapa, os mosaicos vêm do OpenStreetMap e o que nos chega é o centro do mapa arredondado a cerca de 100 metros.</p>
<p>Na página inicial, quando há mapa, a pesquisa mostra o resultado nele, que é o nosso mapa base e não os mosaicos do OpenStreetMap. O texto escrito vai à nossa pesquisa de postos e tomadas, e é comparado no teu dispositivo com os locais do mapa; só se nada corresponder é que o teu navegador o envia também ao <a href="https://nominatim.org/" target="_blank" rel="noopener">Nominatim</a> do OpenStreetMap, que recebe o teu endereço IP, segundo a <a href="${LINKS.osmf}" target="_blank" rel="noopener">política de privacidade da OpenStreetMap Foundation</a>, e só quando carregas em «Procurar» ou Enter. Coordenadas num formato que a página reconheça (como 38.72, -9.14) são lidas no teu dispositivo e não são enviadas, e texto sem letras nunca vai para o Nominatim.</p>
<p>Quando enviares, recebemos os três tamanhos e, à parte, a data e o GPS exato da foto, se os tiver. Guardamos:</p>
<ul>
<li>os três tamanhos (2048, 1024 e 400 px) num armazenamento privado;</li>
<li>depois de a foto ser aprovada, a de 2048 px também no nosso servidor Panoramax, na galeria do posto (ou do local, numa foto do local), com as coordenadas dessa galeria (as do posto ou do local, ou as de um ponto a poucos metros delas; nunca as do GPS da foto), a data da foto e o teu nome de autor (o nome no OpenStreetMap ou o teu pseudónimo);</li>
<li>na nossa base de dados: o posto ou a tomada (ou, numa foto do local, o hub ou a estação e a parte: vista geral, entrada ou sinalética), a data e o GPS da foto, a distância ao posto, uma impressão digital (SHA-256) do ficheiro de 2048 px, para recusar o mesmo ficheiro enviado duas vezes, o nome de autor, quem enviou, quando, e a data em que aceitaste a licença e as <a href="${termsPath('pt')}">condições de utilização</a>.</li>
</ul>
<p>Com o envio aberto, a página usa o Cloudflare Turnstile para confirmar que quem envia é uma pessoa e não um programa. O Turnstile corre no teu navegador, recolhe sinais técnicos (por exemplo, o endereço IP e características do navegador) e não usa <i>cookies</i>; recebemos só um código de uma utilização, que verificamos na Cloudflare junto com o teu endereço IP. O fundamento é o nosso interesse legítimo em travar envios automáticos (artigo 6.º, n.º 1, alínea f) do RGPD). Ver a <a href="${LINKS.turnstilePrivacy}" target="_blank" rel="noopener">política de privacidade do Turnstile</a>.</p>
<p>Até um moderador a aprovar, a foto só é visível para a moderação. Ao ser aprovada, fica pública com o nome de autor, a data e a licença CC BY-SA 4.0 (com autorização para dados ODbL), no nosso servidor Panoramax (federado na rede Panoramax, em <code>api.panoramax.xyz</code>, que indexa apenas os metadados e aponta para as imagens no nosso servidor) e nos links estáticos. O GPS da foto nunca é publicado: serve só aos moderadores para confirmar o posto, e fica enquanto a foto existir. Uma foto recusada é apagada do armazenamento privado (antes da aprovação não chega ao Panoramax); de uma foto recusada ou removida guardamos o motivo (de uma lista fixa), uma nota curta do moderador, a conta que decidiu e quando, para te mostrarmos porquê na página «Os meus envios» e para a moderação ter um histórico de decisões. Quando um moderador corrige a categoria de uma foto ou o posto ou tomada a que pertence, guardamos o antes e o depois, a conta que a mudou e quando, e mostramos-te a categoria nova em «Os meus envios». Só tu e os moderadores veem esses dados.</p>
<p>O fundamento é prestar o serviço que pedes ao enviar (artigo 6.º, n.º 1, alínea b) do RGPD). Contamos os envios por pessoa e por dia, para travar abusos. Para retirar uma foto tua, escreve para ${mail}.</p>

<h2>Pontos e ranking</h2>
<p>Cada foto aprovada dá pontos ao seu autor. Guardamos, por cada atribuição, a conta, a foto, os pontos, o motivo e a data. O <a href="/ranking">ranking</a> mostra publicamente o nome de autor, os pontos, o número de fotos aprovadas e a medalha. Podes sair do ranking na tua <a href="${accountPath('pt')}">conta</a>: deixas de aparecer, e os pontos continuam a contar só para ti. O fundamento é prestar o serviço que pedes ao enviar (artigo 6.º, n.º 1, alínea b) do RGPD).</p>

<h2><i>Tokens</i> de API</h2>
<p>Se criares um <i>token</i> de API na tua conta, guardamos o nome que lhe dás, o que pode fazer, as datas de criação, de validade e do último uso (no máximo uma vez por hora), e só uma impressão digital (<i>hash</i>) do <i>token</i>, que não serve para o usar. O <i>token</i> em claro aparece-te uma vez e não fica connosco. Um <i>token</i> revogado ou expirado apaga-se quando crias o seguinte, e todos se apagam com a conta. Os envios feitos com um <i>token</i> não passam pelo Turnstile e guardam-se como os outros envios.</p>

<h2>Agentes ligados (MCP)</h2>
<p>Se ligares um assistente de IA ao servidor MCP (<code>/mcp</code>) e o autorizares, guardamos o registo da aplicação (o nome e os endereços de retorno que ela própria indica), a autorização (a tua conta, a aplicação, o que pode fazer e a data) e os <i>tokens</i> que ela recebe, que valem uma hora e se renovam enquanto a usares. Os <i>tokens</i> ficam só como impressão digital (<i>hash</i>) e o que liga a autorização à tua conta fica cifrado. Tudo isto fica num armazenamento chave-valor da Cloudflare (Workers KV), não na base de dados dos postos. Uma autorização que não se use durante 30 dias caduca; desligar o agente na tua conta apaga-a logo, com os <i>tokens</i> dela. O registo de uma aplicação apaga-se ao fim de 90 dias (a aplicação regista-se de novo quando voltar). Ler pelo MCP não precisa de conta e não guarda nada, como a API. O que um agente envia guarda-se como os outros envios.</p>

<h2>Comentários</h2>
<p>Se comentares um posto, guardamos o texto, o posto, a tua conta, a data e o estado (à espera, publicado ou escondido), e, quando um moderador decide, quem decidiu e quando. O comentário publicado é público, com o teu pseudónimo ou o nome do OpenStreetMap e a data, nesta página e na API, que o site postos.ocarroeletrico.com usa para mostrar os mais recentes. Se denunciares um comentário, guardamos a denúncia (a tua conta, o comentário e a data), que só os moderadores veem, até um moderador decidir. Apagas os teus comentários em «Os meus comentários»: o texto sai logo, e a data fica mais 24 horas, só para contar no limite diário; apagar a conta apaga os comentários e as denúncias. O fundamento é prestar o serviço que pedes (artigo 6.º, n.º 1, alínea b) do RGPD) e o nosso interesse legítimo em moderar o que é publicado (alínea f)).</p>

<h2>«Categoria errada?»</h2>
<p>Na página de crédito de cada foto, o «Categoria errada?» deixa-te dizer, sem conta e sem deixar contacto, que a foto está na categoria errada e qual devia ser. Guardamos só a foto, a categoria que sugeres e a data, sem nada sobre quem enviou. Fica até um moderador a ver: apaga-se quando ele a fecha, e deixa de aparecer se a foto mudar para a categoria sugerida. O formulário usa o Cloudflare Turnstile como o envio de fotos, e o pedido conta para o limite de pedidos por endereço IP, que não é guardado. O fundamento é o nosso interesse legítimo em manter as fotos certas e em travar pedidos automáticos (artigo 6.º, n.º 1, alínea f) do RGPD).</p>

<h2>Pedidos de remoção</h2>
<p>Se uma foto te mostra a ti, a tua matrícula ou a tua casa, ou é uma foto tua publicada sem autorização, podes pedir que a retiremos no <a href="${takedownFormPath('pt')}">formulário de remoção</a>, sem conta e sem deixar contacto. A foto fica oculta logo que o pedido chega (no site, nos links estáticos e no nosso servidor Panoramax, saindo do catálogo federado na recolha seguinte) e um moderador decide em ${DEADLINE_H} horas se a apaga de vez ou a mantém.</p>
<p>O pedido fica como uma denúncia no nosso servidor Panoramax: a foto a que se refere, o motivo, o que escreveste no formulário (o código ou o link e os detalhes) e a data. Não escrevas nos detalhes o teu nome nem contactos. Se a foto for apagada, a denúncia apaga-se com ela. Se for mantida, a denúncia fica fechada junto da foto, como registo da decisão, enquanto a foto existir. Só os moderadores e administradores a veem. O formulário usa o Cloudflare Turnstile como o envio de fotos, e o pedido conta para o limite de pedidos por endereço IP, que não é guardado. O fundamento é cumprir os teus direitos sobre os teus dados (artigos 17.º e 21.º do RGPD) e o nosso interesse legítimo em travar pedidos automáticos (artigo 6.º, n.º 1, alínea f)).</p>

<h2>Onde ficam os dados</h2>
<p>A Zerops s.r.o. aloja por nossa conta o servidor Panoramax e a base de dados dele, na República Checa; as imagens desse servidor e o armazenamento privado dos envios ficam na Cloudflare.</p>
<p>A Cloudflare, Inc. trata os dados por nossa conta: alojamento, base de dados, armazenamento das fotos e registos técnicos. A base de dados fica na União Europeia. A Cloudflare é uma empresa dos Estados Unidos: os pedidos passam pelo centro de dados dela mais próximo de ti, e os registos técnicos podem ficar fora da União Europeia, com as garantias do <a href="${LINKS.cfDpa}" target="_blank" rel="noopener">acordo de tratamento de dados da Cloudflare</a>. Ver também a <a href="${LINKS.cfPrivacy}" target="_blank" rel="noopener">política de privacidade da Cloudflare</a>.</p>
<p>Não vendemos dados, não fazemos publicidade nem perfis, e não tomamos decisões automáticas sobre ti.</p>

<h2>Os teus direitos</h2>
<p>Podes pedir acesso, retificação, apagamento, limitação ou portabilidade dos teus dados, ou opor-te aos registos técnicos, escrevendo para ${mail}. Respondemos no prazo de um mês. Também podes apresentar queixa à <a href="${LINKS.cnpd}" target="_blank" rel="noopener">CNPD</a>.</p>

<h2>Dados dos postos</h2>
<p>Os dados dos postos vêm de fontes públicas (NAP Portugal/MOBI.E e OpenStreetMap) e descrevem equipamentos e operadores, não pessoas. Se encontrares aqui um dado pessoal que não devia estar, escreve-nos e retiramo-lo.</p>
<p>Com sessão iniciada, podes também adicionar um posto que não esteja no NAP nem no OpenStreetMap: guardamos o nome, a referência que escreveres, as coordenadas, a tua conta e a data. O posto é público, e os moderadores veem quem o adicionou e quando, para o reverem. O fundamento é prestar o serviço que pedes (artigo 6.º, n.º 1, alínea b) do RGPD).</p>

<h2>Alterações</h2>
<p>Quando esta política mudar, a versão nova fica nesta página. As versões anteriores estão no <a href="${LINKS.history}" target="_blank" rel="noopener">histórico do código</a>.</p>
<p><a href="${accountPath('pt')}">Conta</a> · <a href="${homePath('pt')}">Início</a></p>`,
  },
  en: {
    title: `Privacy · ${BRAND}`,
    description: `What data ${BRAND} handles, why, for how long, and how to ask us to delete it.`,
    body: `<h1>Privacy</h1>
<p>${BRAND} shows photos and data about EV charging stations in Portugal. You do not need an account to use the site. There are no ads, no analytics and nothing from third parties on the pages, apart from what is said below for photo uploads.</p>
<p><strong>Controller:</strong> O Carro Elétrico / Fernando Miguel, ${mail}.</p>

<h2>When you visit the site</h2>
<p>The site is served by Cloudflare. Each request is kept in a technical log with your IP address, what Cloudflare derives from it (for example, country, region, city, approximate postcode and network operator), your browser, the time and the page requested, including the text of a search. Cookies are not kept in the log. To stop abuse, search and sign-in count the requests from each IP address over one minute, and uploads count those of each account and of each IP address; these counters are not stored.</p>
<p>We use these logs only to find errors and abuse (legitimate interest, GDPR Article 6(1)(f)). They are deleted automatically after 7 days at most.</p>
<p>To browse the site we use no cookies. If you pick a theme in the picker (light or dark), your browser keeps that choice in local storage: it stays in your browser and is never sent to us. The same goes for the filter and the “High contrast” choice of the home page map. If you close the “olh&#39;o&#39;posto as an app” banner, it also keeps when you closed it, so it stays hidden for 30 days. Fonts, styles and scripts come from this site; photos come from <code>pictures.ocarroeletrico.com</code>, which is also ours, as is the home page’s basemap (<code>maptiles.ocarroeletrico.com</code>). The home page, the station galleries and each photo’s credit page also show images from our Panoramax server (<code>panoramax.ocarroeletrico.com</code>). Each station page asks this site whether your session moderates (<code>/api/v1/me</code>), to show or hide the «Moderate the photos of this station» link; signed out, no <i>cookie</i> is sent, and the answer is not stored.</p>

<h2>When you sign in</h2>
<p>The account is your OpenStreetMap account. On OpenStreetMap you allow ${BRAND} to read your account preferences, and we receive only the account number and name. We do not receive your email or your password, and we cannot edit the map on your behalf. That permission is used once and revoked straight away.</p>
<p>We keep your OpenStreetMap account number and name (the name is refreshed at each sign-in), your role on the site (for example, contributor) and the dates the account was created and last signed in. When a moderator or admin changes your role, we keep who changed it and when. Moderators and admins see each account’s name, role and last sign-in date, to manage roles. For a moderator or admin account we also keep when they last cleared the bell’s news, to count only what came in after.</p>
<p>If you choose a display name (pseudonym) on your <a href="${accountPath('en')}">account</a> page, we keep that name, a version of it without accents or case so nobody else can use the same name, and the date of the last change, to allow only one a day. The pseudonym becomes your name on the site and the credit on your photos, instead of your OpenStreetMap name, and it is public like that one. When you change it, or go back to your OpenStreetMap name, we swap the author name on your photos, on Panoramax and in the static links; the old name stays in Panoramax’s tag history. The legal basis is providing the service you ask for (GDPR Article 6(1)(b)).</p>
<p>We use these cookies, all needed for the session, so we do not ask for consent:</p>
<ul>
<li><code>__Host-oop_oauth</code>: lasts 10 minutes, while you go through OpenStreetMap;</li>
<li><code>__Host-oop_session</code>: keeps you signed in for 30 days, or until you sign out. Our database keeps only a fingerprint (hash) of it, which cannot be used to sign in.</li>
<li><code>__Host-oop_staff</code>: only on moderator or admin accounts, and only with the value <code>1</code>; it tells pages to ask this site (<code>/conta/alertas.json</code>) how much news there is, to show the bell. It lasts as long as the session and is deleted when you sign out; on its own it grants nothing.</li>
</ul>
<p>The legal basis is providing the service you ask for when you create the account (GDPR Article 6(1)(b)). The data is kept while you have an account. For now, to delete your account, write to ${mail}.</p>
<p>Signing in takes you through the OpenStreetMap site, which handles your data under the <a href="${LINKS.osmf}" target="_blank" rel="noopener">OpenStreetMap Foundation privacy policy</a>.</p>

<h2>Photo uploads</h2>
<p>The upload page handles the photo on your device: it opens it (HEIC photos too, converted on the device), reads its date and GPS, looks for faces to suggest the areas to blur, blurs the areas you confirm over faces and number plates, and makes three sizes (2048, 1024 and 400 px) without metadata. The original photo is never sent, and the face search runs on your device, with a program and a model served by this site. To suggest stations, the page rounds the GPS to about 100 metres and asks us for the stations around that point; that request goes into the technical log like any other.</p>
<p>If you open the map to choose the station, your browser asks OpenStreetMap’s servers for the map images (tiles), and they receive your IP address and the area of the map you look at, under the <a href="${LINKS.osmf}" target="_blank" rel="noopener">OpenStreetMap Foundation privacy policy</a>. The map only opens if you tap the button. The “Go to my location” button asks your browser for your position; it only centres the map, and what reaches us is the centre of the map rounded to about 100 metres, to list the stations. If you type an address or town in “Go to a place”, your browser sends that text to OpenStreetMap’s <a href="https://nominatim.org/" target="_blank" rel="noopener">Nominatim</a>, which also receives your IP address, under the same OpenStreetMap Foundation policy; only when you press “Go” or Enter. Coordinates you type are read on your device and are not sent to Nominatim (nor is anything made only of numbers and symbols); the map moves there, and then, as with any map move, the tiles come from OpenStreetMap and what reaches us is the map centre rounded to about 100 metres.</p>
<p>On the home page, when there is a map, the search shows what it finds on it, and that map is our own basemap, not OpenStreetMap’s tiles. The text you type goes to our search of stations and sockets, and is compared on your device with the locations on the map; only if nothing matches does your browser also send it to OpenStreetMap’s <a href="https://nominatim.org/" target="_blank" rel="noopener">Nominatim</a>, which receives your IP address, under the <a href="${LINKS.osmf}" target="_blank" rel="noopener">OpenStreetMap Foundation privacy policy</a>, and only when you press “Search” or Enter. Coordinates in a form the page recognises (such as 38.72, -9.14) are read on your device and not sent, and text without letters never goes to Nominatim.</p>
<p>When you send a photo, we receive the three sizes and, separately, the photo’s date and exact GPS, if it has them. We keep:</p>
<ul>
<li>the three sizes (2048, 1024 and 400 px) in private storage;</li>
<li>once the photo is approved, the 2048 px one also on our Panoramax server, in the station’s gallery (or the location’s, for a photo of the location), with that gallery’s coordinates (the station’s or the location’s, or those of a point a few metres from them; never the photo’s GPS), the photo’s date and your author name (your OpenStreetMap name or your pseudonym);</li>
<li>in our database: the station or socket (or, for a photo of the location, the hub or station area and the part: overview, entrance or signs), the photo’s date and GPS, the distance to the station, a fingerprint (SHA-256) of the 2048 px file, to refuse the same file sent twice, the author name, who sent it, when, and the date you accepted the licence and the <a href="${termsPath('en')}">terms</a>.</li>
</ul>
<p>With uploads open, the page uses Cloudflare Turnstile to confirm that the sender is a person and not a program. Turnstile runs in your browser, collects technical signals (for example, your IP address and browser characteristics) and uses no cookies; we receive only a single-use code, which we check with Cloudflare together with your IP address. The basis is our legitimate interest in stopping automated uploads (Article 6(1)(f) GDPR). See the <a href="${LINKS.turnstilePrivacy}" target="_blank" rel="noopener">Turnstile privacy addendum</a>.</p>
<p>Until a moderator approves it, the photo is visible only to moderators. Once approved, it becomes public with the author name, the date and the CC BY-SA 4.0 licence (with permission for ODbL data), on our Panoramax server (federated in the Panoramax network at <code>api.panoramax.xyz</code>, which indexes only the metadata and points to the images on our server) and through the static links. The photo’s GPS is never published: it only helps moderators confirm the station, and it is kept for as long as the photo exists. A rejected photo is deleted from the private storage (before approval it never reaches Panoramax); for a refused or removed photo we keep the reason (from a fixed list), a short note from the moderator, the account that decided and when, to show you why on the “My uploads” page and to give moderation a history of decisions. When a moderator corrects a photo’s category or the station or socket it belongs to, we keep the before and after, the account that changed it and when, and show you the new category on “My uploads”. Only you and the moderators see this data.</p>
<p>The legal basis is providing the service you ask for when you send it (Article 6(1)(b) GDPR). We count uploads per person per day to stop abuse. To take down one of your photos, write to ${mail}.</p>

<h2>Points and ranking</h2>
<p>Each approved photo earns points for its author. For each award we keep the account, the photo, the points, the reason and the date. The <a href="/en/ranking">ranking</a> shows publicly the author name, the points, the number of approved photos and the medal. You can leave the ranking from your <a href="${accountPath('en')}">account</a>: you no longer appear, and the points keep counting for you alone. The legal basis is providing the service you ask for when you send photos (GDPR Article 6(1)(b)).</p>

<h2>API tokens</h2>
<p>If you create an API token on your account page, we keep the name you give it, what it can do, the dates it was created, expires and was last used (at most once an hour), and only a fingerprint (hash) of the token, which cannot be used to sign in. The token in clear is shown to you once and not kept by us. A revoked or expired token is deleted when you create the next one, and all of them are deleted with the account. Uploads made with a token skip Turnstile and are kept like any other upload.</p>

<h2>Connected agents (MCP)</h2>
<p>If you connect an AI assistant to the MCP server (<code>/mcp</code>) and authorise it, we keep the application's registration (the name and return addresses it gives itself), the authorisation (your account, the application, what it can do and the date) and the tokens it receives, which last an hour and renew while you use it. Tokens are kept only as a fingerprint (hash) and the link to your account is encrypted. All of this is in a Cloudflare key-value store (Workers KV), not in the stations database. An authorisation unused for 30 days expires; disconnecting the agent on your account page deletes it at once, with its tokens. An application's registration is deleted after 90 days (the application registers again when it comes back). Reading through MCP needs no account and keeps nothing, like the API. What an agent uploads is kept like any other upload.</p>

<h2>Comments</h2>
<p>If you comment on a station, we keep the text, the station, your account, the date and the status (waiting, published or hidden), and, when a moderator decides, who decided and when. A published comment is public, with your pseudonym or OpenStreetMap name and the date, on this site and in the API, which postos.ocarroeletrico.com uses to show the latest ones. If you report a comment, we keep the report (your account, the comment and the date), seen only by moderators, until a moderator decides. You delete your comments in “My comments”: the text goes at once, and the date stays 24 more hours, only to count towards the daily limit; deleting the account deletes the comments and the reports. The legal basis is providing the service you ask for (GDPR Article 6(1)(b)) and our legitimate interest in moderating what is published (Article 6(1)(f)).</p>

<h2>«Wrong category?»</h2>
<p>On each photo’s credit page, «Wrong category?» lets you say, without an account and without leaving a contact, that the photo is in the wrong category and which one it should be. We keep only the photo, the category you suggest and the date, with nothing about who sent it. It stays until a moderator looks at it: it is deleted when they close it, and no longer shows once the photo moves to the suggested category. The form uses Cloudflare Turnstile like the photo upload, and the request counts towards the per-IP request limit, which is not stored. The legal basis is our legitimate interest in keeping the photos right and in stopping automated requests (GDPR Article 6(1)(f)).</p>

<h2>Removal requests</h2>
<p>If a photo shows you, your number plate or your home, or is a photo of yours published without your permission, you can ask us to take it down with the <a href="${takedownFormPath('en')}">removal form</a>, without an account and without leaving a contact. The photo is hidden as soon as the request arrives (on the site, the static links and our Panoramax server, leaving the federated catalog on the next harvest), and a moderator decides within ${DEADLINE_H} hours whether to delete it for good or keep it.</p>
<p>The request is kept as a report on our Panoramax server: the photo it is about, the reason, what you wrote in the form (the code or link and the details) and the date. Do not put your name or contacts in the details. If the photo is deleted, the report is deleted with it. If it is kept, the report stays closed next to the photo, as the record of the decision, for as long as the photo exists. Only moderators and admins see it. The form uses Cloudflare Turnstile like the photo upload, and the request counts towards the per-IP request limit, which is not stored. The legal basis is meeting your rights over your data (GDPR Articles 17 and 21) and our legitimate interest in stopping automated requests (Article 6(1)(f)).</p>

<h2>Where the data lives</h2>
<p>Zerops s.r.o. hosts our Panoramax server and its database on our behalf, in the Czech Republic; that server’s images and the private storage for uploads are with Cloudflare.</p>
<p>Cloudflare, Inc. processes the data on our behalf: hosting, database, photo storage and technical logs. The database is in the European Union. Cloudflare is a United States company: requests go through its data centre nearest to you, and technical logs may be kept outside the European Union, under the safeguards of the <a href="${LINKS.cfDpa}" target="_blank" rel="noopener">Cloudflare data processing agreement</a>. See also the <a href="${LINKS.cfPrivacy}" target="_blank" rel="noopener">Cloudflare privacy policy</a>.</p>
<p>We do not sell data, show ads or build profiles, and we make no automated decisions about you.</p>

<h2>Your rights</h2>
<p>You can ask for access, rectification, erasure, restriction or portability of your data, or object to the technical logs, by writing to ${mail}. We reply within one month. You can also complain to the Portuguese data protection authority, the <a href="${LINKS.cnpd}" hreflang="pt-PT" target="_blank" rel="noopener">CNPD</a>.</p>

<h2>Station data</h2>
<p>Station data comes from public sources (NAP Portugal/MOBI.E and OpenStreetMap) and describes equipment and operators, not people. If you find personal data here that should not be, write to us and we will remove it.</p>
<p>Signed in, you can also add a station that is neither in the NAP nor in OpenStreetMap: we keep the name, the reference you write, the coordinates, your account and the date. The station is public, and moderators see who added it and when, to review it. The legal basis is providing the service you ask for (GDPR Article 6(1)(b)).</p>

<h2>Changes</h2>
<p>When this policy changes, the new version is on this page. Earlier versions are in the <a href="${LINKS.history}" target="_blank" rel="noopener">code history</a>.</p>
<p><a href="${accountPath('en')}">Account</a> · <a href="${homePath('en')}">Home</a></p>`,
  },
};

export function privacyPage(lang: Lang): string {
  const p = PRIVACY[lang];
  return layout({
    lang,
    title: p.title,
    description: p.description,
    path: privacyPath(lang),
    alternates: { pt: privacyPath('pt'), en: privacyPath('en') },
    body: `<div class="page-msg prose">\n${p.body}\n</div>`,
  });
}
