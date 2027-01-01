# API — `olhaoposto.ocarroeletrico.com/api/v1`

Documentação de uso da API do olh'o'posto. Atualizar sempre que uma rota mudar ou surgir. A descrição formal (OpenAPI 3.1) está em [`/api/v1/openapi.json`](https://olhaoposto.ocarroeletrico.com/api/v1/openapi.json); um teste garante que cada rota de `/api/v1` está lá. Os `GET` são públicos, com CORS aberto (`*`) e cache de 5 minutos (salvo indicação). As escritas pedem um *token* (`Authorization: Bearer oop_…`, criado na conta, ver *Tokens*) ou a sessão do site (*cookie*, só a partir das páginas do próprio site).

Base: `https://olhaoposto.ocarroeletrico.com/api/v1`

## Pesquisa

### `GET /stations?q=<texto>`

Pesquisa por texto (nome, morada, concelho, operador, ID ou referência OSM: `way/…`, `node/…`, `OSM-w…`, número ou URL).

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations?q=EZC+AMD'
```

Resposta: `{ "q": "...", "results": [ { "id", "name", "operator": { "id", "name" }, "address", "municipality", "region", "lat", "lon", "status" } ] }`.

### `GET /stations?lat=&lon=&radius=`

Pesquisa por proximidade. `radius` em metros (1 a 5000, inteiro).

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations?lat=38.7879&lon=-9.2268&radius=1000'
```

Resposta: `{ "lat", "lon", "radius", "results": [ { ...searchBody, "distance_m" } ] }`.

Não se pode combinar `q` com coordenadas (erro `q_or_coordinates`).

### Filtros: `opc`, `operator`, `municipality`, `has_photo`

Juntam-se à pesquisa por texto e por proximidade, ou usam-se sozinhos:

| Parâmetro | Faz |
| --- | --- |
| `opc` | Só os postos deste operador (o `operator.id`, por exemplo `EZC3`; sem distinguir maiúsculas) |
| `operator` | Só os postos com este nome de operador (o `operator.name` exato, sem distinguir maiúsculas), para os que não têm `operator.id` |
| `municipality` | Só os postos deste concelho (o nome exato, sem distinguir maiúsculas) |
| `has_photo` | `true`: só postos com foto principal; `false`: só os sem foto (o link estático do posto dá `404`) que ainda se podem fotografar: ficam de fora os que saíram da fonte, menos os que o OSM ainda dá como ao serviço. Aceita também `1` e `0` |

```bash
# os postos EZC sem foto
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations?opc=EZC3&has_photo=false&limit=50'
```

Só com filtros (sem `q` nem coordenadas) a lista vem por ordem de id, em páginas: `{ "results": [...], "next": "<id>" | null }`, e `?after=<next>` dá a página seguinte. Um filtro inválido dá `400 bad_filter`. A página [`/postos/sem-foto`](https://olhaoposto.ocarroeletrico.com/postos/sem-foto) (`/en/stations/without-photo`) mostra a mesma lista, com pesquisa por texto (`?q=`, as melhores 50, sem páginas) e filtros por concelho e operador (caixas de texto com sugestões; o operador aceita o nome ou o código).

### `GET /stations/{id}`

Posto e suas tomadas.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations/EZC-AMD-00051'
```

Resposta: `{ "id", "code", "name", "operator": { "id", "name" }, "address", "municipality", "region", "lat", "lon", "status", "osm", "location", "source", "codes", "reference", "access", "questions", "notes", "sourceCredit", "photo", "photos": [ ... ], "points": [ { "id", "evse", "compact", "connector", "kw", "dc", "status", "photo" } ], "updatedAt" }`.

Todos os postos são iguais e trazem as mesmas chaves. `source` diz só de onde vêm os dados: `nap`, `osm`, `community` (adicionado por uma pessoa, id `MAN-…`) ou `lead` (pista de um mapa da comunidade, id `CNF-…`). `codes` são os códigos MOBI.E, `reference` o que escreveu quem o adicionou e `access` quem o pode usar (`yes`, `customers`); vazios ou `null` quando a fonte não os traz.

`photo` é a foto principal do posto ou da tomada, ou `null` quando não há (ver *Objeto `photo`*, abaixo).

O Worker guarda a resposta 5 minutos em cada centro de dados (a do local também, abaixo), e limpa-a quando uma foto desse posto é aprovada, movida, trocada como principal, escondida ou retirada; ao browser vai com `Cache-Control: public, no-cache`, para mostrar logo fotos novas sem forçar atualização. Um id antigo responde `301` com CORS, para o browser o seguir a partir de outro site.

`photos` são as outras fotos enviadas pelo olh'o'posto e publicadas, as que não são principais de nada (no máximo 24): `[ { "id", "kind", "socket", "credit", "license", "attribution", "page", "thumb" } ]` (`socket` é o código EVSE compacto da tomada que a foto mostra, ou `null` para o posto em geral; `kind` é `photo`, ou `plate` para a chapa de um carregador, a placa de características, que nunca é a foto principal). Não têm link estático: `thumb` é a miniatura do Panoramax e `page` a página de crédito. Num posto sem mais fotos vem `[]`.

`location` é o local do posto (o hub, senão a estação de carregamento), ou `null`: `{ "id", "name", "page", "photo", "photos" }`. `photo` e `photos` são as fotos do local, iguais às do `GET /locations/{id}`, para um só pedido chegar. Mostram o sítio e não este posto em particular, por isso nunca vêm no `photos` do posto: junta as listas se as quiseres mostrar todas, nenhuma foto se repete.

**Postos em construção.** Um posto que o OpenStreetMap diz estar em obra e o NAP ainda não tem (id `OSM-w…` ou `OSM-n…`, o elemento OSM) traz também `"lifecycle": "construction"`, `"codes": ["ALM-00114", "ALM-00155"]` (os códigos MOBI.E que o OSM traz, pode ser vazio). Não carrega: não o apresentes como sítio para carregar. No resto é um posto como os outros, com foto principal, link estático, comentários e avaliações. Quando o NAP o publica, junta-se ao posto do NAP com tudo o que tem, o id antigo responde `301` e o link estático antigo fica com a última foto. Na pesquisa (`GET /stations?q=` e `?lat=&lon=`) também vêm com `lifecycle`.

**Postos só no OSM.** Um posto que o OpenStreetMap dá como ao serviço e o NAP não publica vem da mesma forma, com `"lifecycle": "operating"` e `"access"` (`yes`, ou `customers`: só para clientes do local, como um hotel). Carrega, segundo o OSM, mas não há preço nem estado ao vivo. Os `codes`, quando há, são o código MOBI.E que o NAP deixou de publicar. Um posto do NAP que saiu do NAP e que o OSM ainda dá como ao serviço traz `"inServiceOnOsm": true`.

**Acesso.** `"access": "customers"` vem em qualquer posto que o OpenStreetMap dá como só para clientes do local (um hotel, uma loja). Esses não vêm na pesquisa, nas listas nem em `GET /sites`: só pelo id, com as fotos. Um posto privado (`access=private`) responde `404`.

**Postos removidos.** Um posto que saiu do NAP ou do OSM e que o OpenStreetMap diz ter sido removido do local traz `"removedOnOsm": true` no `GET /stations/{id}` e na pesquisa, em vez de `lifecycle` ou `inServiceOnOsm`. Já não carrega: a página e as fotos ficam como histórico.

**Postos por confirmar.** Um sítio que alguém tem de ver no local traz `"lifecycle": "unconfirmed"` (ids `OSM-n…`, `OSM-w…` ou `CNF-…`). **Pode não haver lá nenhum posto: nunca o apresentes como sítio para carregar nem o contes como posto.** Aceita fotos, comentários e avaliações como os outros. Nas pistas (`"source": "lead"`), `sourceCredit` (`name`, `author`, `url`) é o mapa de onde vêm. Um do OSM que sai da lista passa a `missing_from_osm`, uma pista a `missing_from_list`. Quando um moderador junta uma pista a um posto, o id antigo responde `301`.

**Perguntas.** `questions` é o que alguém pode responder no local, em qualquer posto, com ou sem fotos (as já fechadas não vêm): `[ { "text": [ ... ], "hints": [ { "pt", "en" } ], "credit" } ]`. `text` vem em português, com as palavras de quem o escreveu, mas numa só linha e cortado aos 500 caracteres: não é uma cópia exata da origem. É texto de terceiros, escapa-o sempre. `hints` é o que explicar a quem responde. `credit` (`name`, `author`, `url`) é o mapa da comunidade de onde veio a pergunta, ou `null` se veio do OpenStreetMap: mostra-o com o link ao lado do texto. O autor autorizou os sites do grupo, incluindo esta API e o MCP; para outros usos, fala com ele. As respostas vão nos comentários do posto. `notes` traz só os textos.

### `GET /stations/{id}/comments`

Os comentários publicados de um posto, o mais recente primeiro. Vale para qualquer posto com página: do NAP, do OpenStreetMap (`OSM-…`) ou adicionado manualmente (`MAN-…`). `limit` de 1 a 50 (por omissão 20). Escrevem-se na página do posto; pela API, só a app Android (abaixo, [`POST /stations/{id}/comments`](#post-stationsidcomments)).

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations/EZC-AMD-00051/comments?limit=3'
```

Resposta: `{ "station", "count", "url", "results": [{ "id", "author", "text", "created_at", "socket" }] }`. `count` conta todos os publicados, também os que ficam fora do `limit`. `url` é a secção de comentários da página do posto. `text` é texto simples: mostra-o escapado, com as quebras de linha. `socket` é a tomada de que o comentário fala (`{ "id", "evse" }`, como em `points` do posto), ou `null` se for do posto em geral. Um id antigo responde `301`, como o posto. Cache de 5 minutos.

### `GET /locations?q=` e `GET /locations?lat=&lon=&radius=`

Locais ativos (hubs e estações de carregamento), por texto (nome, morada, concelho, ID ou elemento OSM) ou pelos postos públicos a menos de `radius` metros de um ponto (1 a 5000, 500 por omissão).

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/locations?lat=38.7879&lon=-9.2268&radius=1000'
```

Resposta: `{ "results": [ { "id", "level", "name", "address", "municipality", "hub": { "id", "name" } | null, "lat", "lon", "page" } ] }`, com `q` ou com `lat`, `lon` e `radius`. Por proximidade, cada local traz ainda `nearest` (`{ "id", "lat", "lon" }`, o posto dele mais perto do ponto) e `distance_m` (a distância a esse posto, não ao centro do local), do mais perto para o mais longe, e um hub aparece uma vez, sem as suas estações. Os erros são os da pesquisa de postos.

### `GET /locations/{id}/comments`

O mesmo para um local (`EST-…` ou `HUB-…`): `{ "location", "count", "url", "results" }`, sem `socket`. Só os comentários do próprio local, não os dos postos dele. Um local `dissolved` responde com os que tem; um redesenhado responde `301`.

### `GET /stations/{id}/feedback`

Classificação agregada (1–5 estrelas), relatos dos últimos 90 dias (`ok` vs `issue`), problemas mais reportados e detalhe por tomada. As avaliações enviam-se na página do posto (`url`, com conta OpenStreetMap), não pela API.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/stations/EZC-AMD-00051/feedback'
```

Resposta: `{ "station", "url", "window_days", "truncated", "stars": { "average", "count" }, "checkins": { "ok", "issue", "total" }, "top_tags": [{ "tag", "group", "count", "last_seen" }], "sockets": { "<point_id>": { "ok", "issue", "recent_issues_30d", "top_tags" } } }`. Um id antigo responde `301`, como o posto. `Cache-Control: public, no-cache` (absorvido por `memo` de 5 minutos no Worker).

### `GET /evses/{evse}`

Tomada pelo código EVSE (com ou sem `*`). Se o código repetir, responde `300` com `{ "error": "ambiguous", "candidates": [...] }`.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/evses/PTEDPELSB9005001'
```

Resposta: `{ "evse", "compact", "station": { "id", "name", "operator", "photo" }, "point": { ... }, "photo", "updatedAt" }`. `photo` é a da tomada e `station.photo` a do posto; cada uma pode ser `null`. Os `candidates` de um `300` têm a mesma forma.

### `GET /locations/{id}`

Um local: um hub (`HUB-w…`, `HUB-r…`) ou uma estação de carregamento (`EST-w…`). Resposta: `{ "id", "level", "name", "kind", "address", "municipality", "floor", "lat", "lon", "status", "successors", "osm", "stallsNotInNap", "hub", "stationAreas": [ { "id", "name", "floor", "page", "stations", "photo", "photos" } ], "stations", "answerAt", "photo", "photos", "page", "updatedAt" }`. `answerAt` são os `id` dos postos do local com perguntas em aberto (uma pergunta sobre vários vem num só).

`photo` é a vista geral do local, com o link estático `pictures.ocarroeletrico.com/<id do local>.jpg` (`target`, `photoId`, `credit`, `license`, `attribution`, `sizes`, `creditPage`), ou `null`. `photos` são as outras fotos do local (vista geral, entrada, sinalética), com a miniatura do Panoramax e a página de crédito. Num hub, cada estação em `stationAreas` traz também as suas `photo` e `photos`: um pedido chega para mostrar as fotos de um hub. Um local desfeito redesenhado responde `301`, com CORS.

### `GET /sites`

Todos os pontos do mapa, num só pedido: um por local (`HUB-…` ou `EST-…`, o nível de cima onde os postos estão) e um por posto público fora de um local, incluindo os postos em construção e os por confirmar (onde pode não haver nenhum posto). Um posto que saiu da fonte (`status` diferente de `active`) só cá está se tiver foto principal ou se o OSM ainda o der como ao serviço; a página e a API dele continuam a responder.

```json
{"generatedAt":"<ISO 8601>","sites":[["HUB-w100",38.75,-9.19,3,1,"Centro Comercial X"],["EZC-AMD-00051",38.7536,-9.2302,1,0,null]]}
```

Cada ponto é `[id, lat, lon, n, ph, nome]`, com um sétimo valor, `"unconfirmed"`, nos postos por confirmar, onde pode não haver nenhum posto, e um oitavo nos pontos com perguntas em aberto: os `id` dos postos onde se responde (o sétimo é então `null` se não houver nada a dizer). São as mesmas perguntas de `GET /missions`. Dos primeiros seis: o tipo vê-se pelo `id` (`HUB-w…`/`EST-w…`, e o mesmo com `r`, é um local; o resto, um posto); `lat` e `lon` com 5 casas; `n`, os postos públicos no ponto; `ph`, `1` se há uma foto principal (de um dos postos, do local ou de uma das estações dentro do hub); `nome`, o do local, senão o de um posto, senão `null`.

Verificado de hora a hora e refeito quando algo mudou (e pelo menos uma vez por dia); `generatedAt` é a última construção. Em cache 5 minutos, com `ETag` (`If-None-Match` responde `304`). Só logo a seguir ao primeiro deploy, enquanto o ficheiro é construído, pode responder `503` `not_ready`, com `Retry-After`.

### `GET /missions`

Os sítios que merecem uma visita, para uma foto ou uma resposta: a lista do jogo Cabo Solto. Mostra-a como vem: que sítios e perguntas existem, os nomes e os textos decidem-se aqui.

```json
{
  "v": 1, "generatedAt": "…",
  "credit": { "name": "…", "url": "…" },
  "hints": [ { "pt": "…", "en": "…" } ],
  "places": [
    { "id": "HUB-w1", "lat": 38.75, "lon": -9.19, "name": "Centro X", "photo": true,
      "asks": [ { "id": "EDP-LSB-00001", "lat": 38.7501, "lon": -9.19, "text": [ "…" ], "hints": [ 0 ] } ] },
    { "id": "CNF-7cc6e8869e", "lat": 38.01, "lon": -7.86, "name": { "pt": "Possível posto em Beja", "en": "Possible charger in Beja" },
      "maybe": true, "asks": [ { "id": "CNF-7cc6e8869e", "lat": 38.01, "lon": -7.86, "text": [ "…" ], "lead": true } ] }
  ]
}
```

- `v` muda quando o formato muda: recusa uma versão que não conheças.
- `photo`: falta a foto. `maybe`: pode não haver lá nenhum posto. As duas chaves só vêm quando são verdade.
- `asks[].id` é o posto da pergunta: a resposta vai nos comentários dele. `hints` são posições na lista `hints` do topo.
- `lead`: a pergunta vem do mapa de `credit`, a mostrar com o link ao lado do texto. As outras vêm do OpenStreetMap.
- Uma pergunta sobre vários postos vem uma só vez. Refeita com os pontos do mapa, com a mesma política de cache que `GET /sites` e um `ETag` próprio.

### Objeto `photo`

```json
{
  "target": "EZC-AMD-00051",
  "photoId": "0b1c2d3e-…",
  "credit": "Ana",
  "license": "CC-BY-SA-4.0",
  "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
  "attribution": "© Ana, CC BY-SA 4.0, via olh'o'posto",
  "sizes": {
    "thumb": { "url": "https://pictures.ocarroeletrico.com/EZC-AMD-00051.thumb.jpg", "maxPx": 400 },
    "main":  { "url": "https://pictures.ocarroeletrico.com/EZC-AMD-00051.jpg", "maxPx": 1024 },
    "full":  { "url": "https://pictures.ocarroeletrico.com/EZC-AMD-00051.full.jpg", "maxPx": 2048 }
  },
  "page": "https://olhaoposto.ocarroeletrico.com/postos/EZC-AMD-00051",
  "panoramax": "https://panoramax.ocarroeletrico.com/viewer?focus=map&map=19/…&pic=…",
  "report": "https://olhaoposto.ocarroeletrico.com/report?alvo=EZC-AMD-00051"
}
```

- `maxPx` é o lado maior, não a largura: a foto mantém a proporção.
- `attribution` é o texto pronto a colar ao lado da foto (a licença pede o crédito); é o mesmo texto do XMP de cada ficheiro, que aponta para a página de crédito da foto (`/p/{photo_id}`).
- `page` é a página do posto (com `#t-<tomada>` numa tomada); `panoramax` pode ser `null`; `report` abre o formulário de remoção já preenchido.
- Os URLs de imagem são estáveis: quando a foto principal muda, o URL continua o mesmo. `photoId` é a foto que está lá agora: quem mostra a imagem pode juntar `?v=<photoId>` ao link, e um browser que já tinha a antiga pede a nova (a chave da cache da Cloudflare ignora a *query*). Na `/evses/{evse}` não vem.

## Fotos principais

### `GET /me`

Para as páginas do próprio site: `{ "role", "moderator" }` da sessão (o *cookie*), ou `role: null` sem sessão. Nunca em cache; não lê *tokens*. A página do posto usa-o para mostrar «Moderar as fotos deste posto» a moderadores e administradores.

### `GET /main-photos`

Lista de todas as fotos principais publicadas (licença CC BY-SA 4.0), para sites que liguem ou copiem as miniaturas com o crédito (o NAP dashboard lê-a em cada refresh e liga aos links, sem copiar). A lista pode ter alguns minutos de atraso; uma foto removida sai logo da cópia do Worker.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/main-photos'
```

Resposta: `{ "license": "CC-BY-SA-4.0", "photos": [ { "target", "station": { "id", "code" }, "credit", "thumb", "main", "full", "page", "panoramax", "photoId", "publishedAt" } ] }`.

Os URLs de imagem apontam para `pictures.ocarroeletrico.com`. `photoId` é a foto que lá está agora: junta `?v=<photoId>` ao link onde o mostrares (ver *Objeto `photo`*).

## Fotos

### `GET /photos/{id}`

Uma foto: autor, licença, alvo, posto, tamanhos e id no Panoramax. O `id` é o que o `POST /photos` devolve e o que aparece em `/p/{id}`.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/photos/3f2b8d3e-0f0a-4c55-9c44-0a1c1b8d9e10'
```

```json
{
  "id": "3f2b8d3e-…",
  "origin": "olhaoposto",
  "target": "PTEZCEAMD000511",
  "socket": "PTEZCEAMD000511",
  "station": { "id": "EZC-AMD-00051", "code": "AMD-00051", "name": "…", "operator": { "id": "EZC3", "name": "…" }, "municipality": "Amadora", "lat": 38.7879, "lon": -9.2268 },
  "credit": "Ana",
  "license": "CC-BY-SA-4.0",
  "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
  "attribution": "© Ana, CC BY-SA 4.0, via olh'o'posto",
  "takenAt": "2026-11-20T10:15:00Z",
  "publishedAt": "2026-11-21T09:00:00.000Z",
  "isMain": true,
  "sizes": { "thumb": { "url": "…", "maxPx": 400 }, "main": { "url": "…", "maxPx": 1024 }, "full": { "url": "…", "maxPx": 2048 } },
  "page": "https://olhaoposto.ocarroeletrico.com/postos/EZC-AMD-00051#t-PTEZCEAMD000511",
  "creditPage": "https://olhaoposto.ocarroeletrico.com/p/3f2b8d3e-…",
  "panoramaxId": "…",
  "panoramax": "https://panoramax.ocarroeletrico.com/viewer?…",
  "report": "https://olhaoposto.ocarroeletrico.com/report?alvo=PTEZCEAMD000511"
}
```

- `target` é o posto, ou a tomada (o código sem `*`) quando a foto é de uma tomada; `socket` é `null` numa foto do posto em geral.
- `lat` e `lon` são as do posto. O GPS da própria foto nunca se publica.
- Só a foto principal tem os links estáticos de `pictures.*` e os tamanhos conhecidos. Qualquer outra foto publicada traz em `sizes` as imagens do próprio Panoramax (`thumb` e `main`, com `maxPx: null`).
- Uma foto publicada é pública. O autor e os moderadores, com *token* ou sessão, veem também as outras fotos deles (para seguir um envio): a resposta traz `status` (`pending`, `published`, `hidden` ou `removed`) e, numa recusa, `refusal: { reason, note }`, sem links de imagem, e não fica em cache. Para os outros, essas fotos dão `404`, como um id que não existe.

### `GET /photos.json`

Exportação completa para quem reutiliza as fotos: **todas** as fotos publicadas dos postos públicos, galeria incluída (não só as principais), cada uma como no `GET /photos/{id}`.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/photos.json'
```

Resposta: `{ "license", "licenseUrl", "count", "photos": [ … ] }`. Fica em cache um dia: lê-a uma vez por dia e larga as fotos que deixarem de vir na lista (foram removidas). Quando uma foto é removida o Worker pede o *purge* da lista, mas uma cópia noutra cache pode demorar até um dia a sair. O NAP dashboard continua a ler `/main-photos`, que é mais pequena.

## Ranking

### `GET /ranking?period=month|all`

Top de contribuidores (pontos). `period` opcional, por defeito `month`. Pode ter alguns minutos de atraso.

```bash
curl 'https://olhaoposto.ocarroeletrico.com/api/v1/ranking?period=month'
```

Resposta: `{ "period", "month" (só no mês, `YYYY-MM` UTC), "contributors": [ { "rank", "name", "points", "photos", "medal" } ] }`. `name` é o crédito (pseudónimo ou nome OSM), `medal` é `bronze`, `silver`, `gold` ou `null` (pelo total de sempre). Só contam fotos publicadas; quem saiu do ranking não aparece.

## Escrita

### Tokens

Quem tem sessão cria *tokens* na conta (`/conta`, `/en/account`): um nome, os âmbitos e a validade (30, 90 ou 365 dias), até 5 ativos. O *token* só aparece uma vez. Âmbitos:

| Âmbito | Dá acesso a | Quem o pode ter |
| --- | --- | --- |
| `photos:write` | `POST /photos`, `POST /photos/large`, `PATCH /photos/{id}`, `DELETE /photos/{id}` | Todas as contas (`PATCH` só moderadores/admins) |
| `selections:write` | `PUT /selections/{target}` | `moderator`, `admin` |
| `photos:send` | `POST /photos`, `POST /photos/large` | Só a app Android Cabo Solto, quando alguém entra nela; não se escolhe na conta |
| `comments:send` | `POST /stations/{id}/comments` | Como o anterior, e só se a app o pedir: a página de entrada di-lo |

O *token* age como a conta, com o papel e os limites dela, lidos em cada pedido. Erros: `401 sign_in_required` (*token* desconhecido, expirado ou revogado), `403 missing_scope`, `503 unavailable` (a base de dados não respondeu: o *token* continua bom, tenta mais tarde). Sem *token*, a sessão só vale a partir do próprio site (`403 cross_site`).

### `POST /stations/{id}/comments`

Um comentário num posto, que é como se responde às perguntas dele. O `{id}` é o da pergunta (`asks[].id` em `/missions`), não o do sítio. O *token* precisa de `comments:send`, que só o da app Android tem.

```bash
curl -X POST 'https://olhaoposto.ocarroeletrico.com/api/v1/stations/EZC-AMD-00051/comments' \
  -H 'authorization: Bearer oop_...' -H 'content-type: application/json' \
  -d '{"text":"Aceita cartão, no ecrã da direita."}'
```

Responde `201 { "id", "status": "pending"|"published", "station" }`, com as regras da página: texto simples até 1000 caracteres, 10 por conta em 24 horas, e à espera de um moderador enquanto uma conta de contribuidor não tiver um comentário publicado (as `trusted` e os moderadores publicam logo). `station` é o posto onde ficou, que é outro se o pedido mudou de id. O mesmo texto no mesmo posto, nas 24 horas seguintes, responde `200` com o comentário que já lá está: depois de uma resposta perdida, repete-se sem risco. Erros: `400 bad_body`, `400 bad_text` (vazio ou comprido demais), `404 bad_target` (não existe ou não aceita comentários), `413 payload_too_large`, `429 daily_limit`, `429 too_fast` (mais de 10 pedidos por minuto), `503 unavailable` (não se guardou nada).

### `POST /photos`

Envio de uma foto (multipart). Campos: `full`, `main`, `thumb` (JPEGs dos três tamanhos: lado maior até 2048, 1024 e 400 px, a mesma imagem, já desfocados e sem nenhum metadado), `meta` (JSON com `station`, `target`, `kind`, `location`, `part`, `taken_at`, `exif_lat`, `exif_lon`, `license: true`, `no_people: true`; `kind` é `photo` por omissão, ou `plate` para a chapa de um carregador, com `target` = o id do posto; para fotos de local, usar `kind: "photo"`, `target` = o id do posto, `location` = o id de um local a que esse posto pertence (o hub ou a zona onde está), e `part` = `overview`, `entrance` ou `signs`; `large`, opcional, é a resposta do `POST /photos/large`, abaixo) e, só com a sessão do site, `turnstile`.

```bash
curl -X POST 'https://olhaoposto.ocarroeletrico.com/api/v1/photos' \
  -H 'authorization: Bearer oop_...' \
  -F full=@2048.jpg -F main=@1024.jpg -F thumb=@400.jpg \
  -F 'meta={"station":"EZC-AMD-00051","target":"PTEZCEAMD000511","taken_at":"2026-11-20T10:15:00Z","exif_lat":38.7879,"exif_lon":-9.2268,"license":true,"no_people":true}'
```

Responde `201 { "id", "status": "pending"|"published" }`. Moderadores e administradores publicam sempre direto; contas `trusted` num posto ativo, exceto se o GPS da foto estiver a mais de 300 m dele. O GPS é só para a moderação, nunca publicado. Erros: `400 bad_photo` (EXIF ou outro metadado, tamanho, forma), `400 bad_target`, `400 bad_large` (não existe, é de outra conta ou já foi apagado), `400 consent_required`, `429 daily_limit` (50 por dia para contribuidores), `429 too_fast`, `409 duplicate`, `503 unavailable` (a base de dados não aceita escritas de momento, por exemplo o limite diário da D1; não se guardou nada, repete mais tarde).

### `POST /photos/large`

Opcional, para uma foto com mais de 2048 px: a mesma imagem do `full`, até 4096 px no lado maior e 6 MB, já desfocada e sem metadados. O corpo do pedido é o próprio JPEG. É o ficheiro que o Panoramax recebe em vez do `full`; os links estáticos continuam nos três tamanhos. Envia-se antes da foto:

```bash
curl -X POST 'https://olhaoposto.ocarroeletrico.com/api/v1/photos/large' \
  -H 'authorization: Bearer oop_...' -H 'content-type: image/jpeg' --data-binary @4096.jpg
```

Responde `201 { "large" }`: põe esse valor no `large` do `meta` e envia a foto logo a seguir. Um ficheiro cuja foto não chegue numa hora é apagado na limpeza seguinte, que corre de 6 em 6 horas. Erros: `400 bad_photo` (metadados, ou lado maior fora de 2049 a 4096 px), `413 too_large`, `429 too_fast`, `502 upload_failed`.

### `DELETE /photos/{id}`

Retirar uma foto. O autor retira as suas (à espera, publicadas ou ocultas); moderadores e administradores, qualquer uma. Usa o mesmo caminho dos pedidos de remoção: as cópias saem do armazenamento, a cache é purgada, a foto sai do Panoramax, e se era a principal o posto ou a tomada fica em «Sem foto principal» até um moderador escolher outra (a seguinte nunca passa a principal sozinha). Os pontos da foto deixam de contar.

```bash
curl -X DELETE 'https://olhaoposto.ocarroeletrico.com/api/v1/photos/3f2b8d3e-…' \
  -H 'authorization: Bearer oop_...'
```

Responde `200 { "removed": true }`. Um moderador a retirar a foto de outra pessoa pode mandar um corpo JSON `{ "reason": "privacy", "note": "…" }` (`reason`: `wrong_station`, `privacy`, `quality`, `duplicate`, `advertising` ou `other`, por omissão `other`; `note` até 200 caracteres): o autor vê-os em «os meus envios» e a decisão fica no histórico. Erros: `403 forbidden` (foto pública de outra pessoa), `404 not_found` (não existe, já foi retirada, ou não é tua e não é pública), `400 bad_reason`, `502 panoramax` (o Panoramax não respondeu; não se perdeu nada, repete).

### `PATCH /photos/{id}`

Mover uma foto para outra categoria (`posto`, `tomada`, `chapa`, `local`), alvo ou parte (`overview`, `entrance`, `signs`) dentro do mesmo posto ou local. Só para `moderator` ou `admin` (âmbito `photos:write`). Corpo JSON: `{ "category", "target", "part" }`.

### `PUT /selections/{target}`

Escolher a foto principal de um posto, tomada ou local ativo (`HUB-…`, `EST-…`). Corpo JSON: `{ "photo": "<id>" }`. A conta tem de ser `moderator` ou `admin`, e a foto tem de estar `published` e pertencer ao mesmo alvo (num local, apenas uma vista geral `overview`).

```bash
curl -X PUT 'https://olhaoposto.ocarroeletrico.com/api/v1/selections/EZC-AMD-00051' \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer oop_...' \
  -d '{ "photo": "uuid-da-foto" }'
```

Resposta: `{ "targets": ["EZC-AMD-00051"] }` (vazia se a foto não servir para esse alvo).

### `POST /report`

O formulário público de remoção (`/report`), não é uma API JSON: campos `alvo`, `motivo` (`face`, `plate`, `property`, `copyright`, `other`), `detalhes` e o `cf-turnstile-response` do widget, mesma origem. Responde `303` de volta ao formulário. O pedido vira uma denúncia no Panoramax (`/api/reports`). Ver [`cloudflare.md`](cloudflare.md), *Pedidos de remoção*.

## Servidor MCP

As mesmas leituras e escritas, como ferramentas para assistentes de IA, em `https://olhaoposto.ocarroeletrico.com/mcp` (nome `OlhaOPosto`, *Streamable HTTP*). Ler não precisa de login; escrever pede OAuth (o cliente regista-se sozinho e a pessoa autoriza com o login OSM) ou um *token* `oop_` no `Authorization`. Ferramentas, âmbitos e regras em [`arquitetura.md`](arquitetura.md), *Servidor MCP*. Os passos para o ligar no Claude, no ChatGPT, no Claude Code e noutros estão na [ajuda](https://olhaoposto.ocarroeletrico.com/ajuda#mcp).

```bash
curl -s https://olhaoposto.ocarroeletrico.com/mcp \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_photo_link","arguments":{"id":"EZC-AMD-00051"}}}'
```
