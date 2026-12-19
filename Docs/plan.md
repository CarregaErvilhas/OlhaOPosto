# Plano — o que falta construir

Diagrama e ecrãs: `Design/Fluxo-panoramax.html` e `Design/Ecras-panoramax.html`.

Este documento só tem o que ainda não existe. O que já está a funcionar (servidor Panoramax, import dos postos, páginas, pesquisa, API de leitura e de escrita com *tokens*, login OSM, condições de utilização e privacidade, o envio com HEIC, mapa, postos propostos e deteção de caras, a moderação, os pedidos de remoção, a troca da foto principal, os aliases, os pontos, o ranking, o pseudónimo e o servidor MCP) está em [`arquitetura.md`](arquitetura.md), com a operação em [`cloudflare.md`](cloudflare.md) e [`infra.md`](infra.md). Quando uma parte daqui fica feita, sai deste documento e passa para lá.

## Fases

1. **Panoramax.** Feito (em produção e federado em `api.panoramax.xyz`, [`arquitetura.md`](arquitetura.md) e [`infra.md`](infra.md)). Falta apenas fechar a conta mensal ([`infra.md`](infra.md), secção 9).
2. **O site para pessoas.** Falta:
- detetor de matrículas no browser (ver *Desfocagem*);
- confirmar num iPhone que o GPS de uma foto HEIC chega à página (o seletor do iOS pode converter para JPEG e tirar o GPS) e o tempo de CPU do envio em produção;
3. **Bot e agentes.** Bot do OSM (depois da conversa e aprovação da comunidade OSM Portugal).
4. **Desfocagem no servidor**, quando houver uma GPU a um custo razoável.

## Modelo de dados (D1)

Falta uma tabela:

| Tabela | Colunas principais | Notas |
| --- | --- | --- |
| `osm_edits` | `osm_element`, `key`, `value`, `photo_id`, `changeset`, `written_at` | O que o bot escreveu no OSM, para só alterar valores dele |

## OSM

- **Etiqueta:** só `panoramax=<uuid>`, que aponta para a foto no nosso servidor Panoramax (as imagens vêm do bucket R2 `panoramax`). O `osm_tags.photo_refs()` do NAP dashboard já a lê. Os links de `pictures.*` são para apps e mapas fora do OSM.
- **Que fotos:** só a principal de cada elemento. Promover outra foto torna-a a principal.
- **Bot** (`OlhaOPosto_bot`, fase 3), segundo o [código de conduta das edições automáticas](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct):
- conta dedicada, um *changeset* por dia, com etiquetas que o descrevem;
- só em elementos já ligados por `ref` ou `ref:EU:EVSE`; a foto de uma tomada vai para o ponto `man_made=charge_point`, se existir;
- só acrescenta; substitui apenas valores que ele próprio escreveu (registados em `osm_edits`). Se o elemento já tem outro `panoramax=`, a nova vai para a chave numerada seguinte (confirmar a convenção que o MapComplete usa);
- desligado até a comunidade aprovar. A aprovação não é opcional: sem ela, a conta pode ser bloqueada e as edições revertidas. Por isso a conversa começa já na fase 1.
- **Manual** (feito, `arquitetura.md`, *Links estáticos*): a página do posto e a página de crédito da foto principal oferecem o link para o iD e a etiqueta, sem precisar de aprovação nenhuma.

## API e llms.txt

A camada de serviço no Worker serve a página, a API REST e o servidor MCP ([`arquitetura.md`](arquitetura.md), *Servidor MCP*), para as regras (validação, licença, desfocagem, moderação) serem as mesmas para pessoas e para agentes: os *handlers* do `src/index.ts` são finos e a lógica está em funções (`src/photoapi.ts`, `src/data.ts`, `src/publish.ts`, `src/takedown.ts`). O que já existe está em [`api.md`](api.md).

### API REST (`/api/v1`)

Feita, em [`api.md`](api.md) (e em OpenAPI 3.1 em `/api/v1/openapi.json`).

### llms.txt

O `/llms.txt` já descreve as páginas, a API de leitura e de escrita (com o OpenAPI), o servidor MCP, os links estáticos e as licenças, e as páginas HTML apontam para ele no cabeçalho `Link`. Falta uma página `.md` para cada parte (o que a [proposta](https://llmstxt.org/) pede para os links).

## Volta (o jogo)

A pessoa diz de onde sai, se vai a pé ou de carro e o tempo ou os quilómetros que tem; recebe uma volta com paragens, o que falta em cada uma (foto, resposta a uma dúvida) e os links para lá chegar e para contribuir. Corre no olh'o'posto e no Postos PT, e depois nos dois MCP (ohmigo e este).

Decidido:

- **Um só motor**, `volta.js` (sem DOM) e `volta-ui.js`/`volta.css`, no repositório `Brand` (parte `volta` do `check.py`). Cada site serve a sua cópia e põe só a moldura. Os MCP importam o `volta.js`.
- **Sem endpoint novo nem leituras na D1.** O motor junta dois ficheiros públicos: o `GET /api/v1/sites` (onde falta foto) e o `https://postos.ocarroeletrico.com/data/confirmar.json` (as dúvidas). A D1 não chega: só tem `notes` dos postos `unconfirmed`, e as dúvidas sobre postos que já tinham página ficam fora do `toConfirm`.
- **Sem filtro por potência ou tomada**, sem contrarrelógio. O tempo serve para planear.
- **Distâncias em linha reta com margem**, sempre apresentadas como aproximadas. O local de partida não sai do browser, nem vai no link de partilha.
- **Fotos e comentários enviam-se pelo site**, também a partir dos MCP. Cada MCP planeia a volta sozinho: um plano gratuito do Claude só aceita um conector.
- **As pistas `CNF-…`** levam sempre o crédito do Alexandre Moleiro ([`licenca.md`](licenca.md)).
- **Responder a uma dúvida dá pontos, menos do que uma foto.**

Por fazer, cada parte no seu PR:

1. `Brand`: motor, interface, testes. Precisa de uma *tag* nova antes de os sites a poderem usar.
2. Postos PT: página `volta.html`, com botão na `confirmar.html`.
3. Este site: página `/volta` e `/en/trip`, com o `postos.ocarroeletrico.com` no `connect-src` só dessa página.
4. Pontos por resposta. Por decidir: hoje uma foto vale no mínimo 1 e os pontos são inteiros. Falta também o servidor saber que o posto tem uma dúvida (o feed do NAP dashboard tem de as trazer para todos), e o `points` só aceita fotos (o `CHECK` de `reason` e os `JOIN photos` do ranking).
5. MCP: uma ferramenta de leitura em cada um, sobre o mesmo motor.

## Crédito

O pseudónimo já se escolhe na conta ([`arquitetura.md`](arquitetura.md), *Crédito*). Falta:

- **Seguir as mudanças de nome no OSM.** O `osm_name` atualiza-se em cada login, mas o `photos.credit` de quem não tem pseudónimo fica com o nome do envio. Ao detetar no login um nome OSM novo (e sem pseudónimo), fazer o mesmo que uma mudança de crédito (`changeCredit` em `src/credit.ts`).
- **Um nome OSM novo igual a um pseudónimo.** A unicidade só se verifica ao escolher o pseudónimo; quem cria depois uma conta OSM com esse nome fica com ele. Decidir se o login avisa a moderação.
- GitHub como segunda forma de entrar, para quando alguém o pedir.

## Desfocagem de caras e matrículas

**No browser.** A deteção de caras já pré-desenha as zonas ([`arquitetura.md`](arquitetura.md), *Fluxo de envio*). Falta o detetor de **matrículas**: um modelo com pesos de licença permissiva que se possa distribuir no browser (os YOLO da Ultralytics são AGPL-3.0, por isso não servem). Matrículas de carros a carregar são o caso comum; é a prioridade seguinte da desfocagem.

**Abuso:** um cliente alterado, ou um *token*, pode enviar fotos sem desfocar. A mitigação: só publicam direto os `trusted`, moderadores e administradores, todos promovidos à mão; o resto passa pela fila.

**No servidor, mais tarde (fase 4).** O Panoramax liga-se a um serviço de desfocagem por `API_BLUR_URL` (hoje vazio); o de produção é o [sgblur](https://gitlab.com/panoramax/server/sgblur) (código MIT, modelo YOLOv11 para caras e matrículas). A deteção pede uma GPU NVIDIA (a CPU não é recomendada em produção) e a imagem Docker tem cerca de 7 GB. O Zerops não tem GPU. Falta encontrar uma forma barata de o correr em escala (GPU à hora, Cloudflare, ou outro fornecedor) antes de o ligar.

## Moderação

- Moderadores: só o responsável do projeto no lançamento; a lista de moderadores da comunidade vem depois. Com um só moderador, o prazo de 72 h depende de ele estar disponível; como a foto fica oculta logo, o risco é atraso, não exposição.
- Apagar a conta a partir da própria conta (hoje é por email, como diz a política de privacidade).

## Custos

Orçamento: **10 €/mês** no total.

- **Panoramax no Zerops** (API, *workers*, PostgreSQL): o custo fixo maior, ainda por medir (ponto 6 do ensaio). Em repouso usa os mínimos (0,5 GB de RAM e 0,06 de 1 CPU no `pano`) e o pico de 20 fotos ficou abaixo de 1 GB. Se passar o orçamento, VPS pequena com o Docker Compose do Panoramax.
- **R2:** com 100k fotos, ~100 GB no bucket `panoramax` (mestre e tamanhos), ~125 GB em `pictures-staging` (os três tamanhos de cada foto, guardados enquanto ela existir) e ~25 GB em `pictures` (só as principais, três tamanhos), ~3,6 $/mês: 10 GB-mês grátis e depois 0,015 $/GB-mês, sem custos de tráfego ([preços R2](https://developers.cloudflare.com/r2/pricing)). As leituras de `pictures.*` são Classe B (10 milhões grátis por mês).
- **Workers e D1:** plano grátis. Como as fotos não passam pelo Worker, o limite de 100 000 pedidos/dia só conta para o site e a API em `olhaoposto.*`. Workers Paid (5 $/mês) só se o site ou a API o pedirem.

## Questões em aberto

- [ ] Lista de moderadores da comunidade.
- [ ] Como correr a desfocagem no servidor com GPU de forma barata, em escala.
- [ ] Modelo de deteção de matrículas para o browser, com pesos de licença permissiva.
- [ ] Conversa com a comunidade OSM Portugal (bot `OlhaOPosto_bot` e, se fizer sentido, o nome).
- [ ] Convenção do MapComplete para várias fotos no mesmo elemento (`panoramax:1=`?).
- [ ] Os mosaicos do mapa vêm do `tile.openstreetmap.org`, cuja política de uso aceita sites pequenos com atribuição. Se o uso crescer, passar para um fornecedor próprio ou mosaicos servidos por nós. O mesmo para a pesquisa de moradas no mapa, que usa o Nominatim público (no máximo um pedido por segundo, só ao submeter): se crescer, um proxy no Worker com Cache API ou outro geocodificador.
