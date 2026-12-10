# Arquitetura — o que está a funcionar

Este documento descreve o olh'o'posto tal como existe hoje. O que ainda falta construir, e o design dessas partes, está em [`plan.md`](plan.md). Os detalhes de operação estão em [`infra.md`](infra.md) (servidor Panoramax no Zerops) e em [`cloudflare.md`](cloudflare.md) (R2, Worker, D1 e o import dos postos). As licenças estão em [`licenca.md`](licenca.md).

## Estado

- **Fase 1 (Panoramax):** o servidor está em produção em `panoramax.ocarroeletrico.com`, federado na rede Panoramax (`api.panoramax.xyz`, instância `olhoposto`), com o ensaio feito. Falta a conta mensal ([`infra.md`](infra.md), secção 9).
- **Fase 2 (o site para pessoas):** quase feita. Funcionam as páginas, a pesquisa, a API, o login OSM, o envio, a moderação, a foto principal, as chapas, os postos em construção, os pontos, o crédito, os *tokens*, o MCP e os pedidos de remoção (secções abaixo). O que falta (o detetor de matrículas, entre outros) está no [`plan.md`](plan.md).
- **Envio aberto:** Turnstile, limites de pedidos e 50 fotos por dia para contribuidores ([`cloudflare.md`](cloudflare.md), secção 4).
- **Papéis:** mudam-se em `/admin/utilizadores`; quem pode dar qual está em [`moderadores.md`](moderadores.md).
- **Deploy:** cada push para `main` que mexa em `worker/` publica o Worker pelo Workers Builds; o Panoramax faz deploy pelo webhook do Zerops. O que está publicado na Cloudflare está no [`cloudflare.md`](cloudflare.md), secção 1.

## Objetivo

Um servidor **Panoramax** próprio, só para postos de carregamento, guarda as fotos. Um **Worker da Cloudflare** (`olhaoposto`) faz o resto: a lista de postos do NAP, os links estáticos pelo ID oficial, a escolha da foto principal, o envio, a moderação, o ranking, a API e o MCP. Exemplo de link: `https://pictures.ocarroeletrico.com/TRK-VNT-00005.jpg`.

Requisitos (da proposta inicial do projeto):

- Servidor que aloja as fotos e gera links estáticos.
- Upload obrigatoriamente associado a um posto (`OPC-XXXXXXXXXX`) ou a uma tomada (`PT-OPC-E-YYYYYYYYY`).
- O posto tem de existir; pesquisa por referência, morada ou coordenadas. Postos novos entram numa fila de revisão humana (decidido depois: os postos vêm do NAP e do OpenStreetMap, e não se propõem no site).
- Quando há várias fotos, escolher qual alimenta cada link estático.
- Links por posto (`/OPC-XXXXXXXXXX.jpg`) e por tomada (`/PTOPCEYYYYYYYYY.jpg`), usáveis por qualquer app ou mapa (OSM, NAP dashboard).

Princípios:

- **URL estável, conteúdo trocável**: o link nunca muda; muda apenas a foto que ele aponta.
- **Dados oficiais como base**: postos e EVSE vêm do NAP/Mobi.E; o OSM serve de complemento.
- **Privacidade por defeito**: desfocagem de caras e matrículas e remoção do EXIF antes de publicar.
- **Licença aberta obrigatória** (CC BY-SA 4.0, com autorização ODbL), para poder ser usada no OSM.
- **Saída fácil**: dados exportáveis, código aberto e fotos num servidor Panoramax federado, para a comunidade não depender de uma pessoa ou conta.

Responsável (RGPD): O Carro Elétrico. Passar para uma associação fica como saída futura.

## Nomes e domínios

- **Marca:** "olh'o'posto" (lê-se "Olha o posto"). Só apresentação: logótipo, títulos e `display_name` da app OAuth do OSM. Leitores de ecrã: "Olha o posto" (`aria-label` dos SVG e texto escondido no cabeçalho). No código, `BRAND` e `BRAND_SPOKEN` em `worker/src/pages.ts`. Ficheiros e cores em `Design/marca/`.
- **Repositório:** `CarregaErvilhas/OlhaOPosto`.
- **Slug técnica:** `OlhaOPosto` onde as maiúsculas se mantêm e alguém o lê (conta de serviço e produtor no Panoramax, etiquetas `OlhaOPosto|…`, User-Agent, nome do servidor MCP, título dos *upload sets*), para não se ler "Olhão". `olhaoposto` em minúsculas só onde tem de ser ou onde as maiúsculas se perdem: subdomínio e URLs, nome do Worker, pacote npm, `photos.origin`. Os apóstrofos nunca entram num identificador técnico.
- **Nomes que ficam `pictures`:** o bucket R2 `pictures` (e `pictures.ocarroeletrico.com`, o host dos links estáticos), o `pictures-staging` e a D1 `pictures`. São internos ou já estão em links, e mudar a D1 obriga a criar outra base.

| Host | O que serve hoje | Como |
| --- | --- | --- |
| `olhaoposto.ocarroeletrico.com` | Páginas dos postos e pesquisa (pt-PT e inglês), API `/api/v1` (leitura aberta, escrita com sessão ou *token*), privacidade e condições de utilização, login OSM, conta, envio, moderação, ranking, `sitemap.xml`, `robots.txt`, `llms.txt` | Worker `olhaoposto` + D1 ([`cloudflare.md`](cloudflare.md), secção 4) |
| `pictures.ocarroeletrico.com` | Links estáticos (`/<id>.jpg` e tamanhos): a foto principal de cada posto e tomada, ou `404` | Custom domain do bucket R2 `pictures`, servido pela CDN **sem Worker** ([`cloudflare.md`](cloudflare.md), secção 3) |
| `panoramax.ocarroeletrico.com` | Servidor Panoramax (API, visualizador, imagens), federado em `api.panoramax.xyz` (instância `olhoposto`) | Zerops, com o bucket R2 `panoramax` como armazenamento ([`infra.md`](infra.md)) |

O `pictures.*` não tem Worker à frente de propósito: um Worker corre antes da cache, por isso cada pedido contaria para o limite dos Workers mesmo com a foto em cache. Uma Cache Rule no `pictures.*` dá um Edge TTL longo; um *cache miss* é uma leitura Classe B no R2 (10 milhões grátis por mês).

## Componentes

```mermaid
flowchart TB
  CLI(["Pessoas, apps, mapas, agentes MCP"])
  ACC["Cloudflare Access (/admin*)"]
  OSM[("OSM OAuth (PKCE S256)")]
  TS["Cloudflare Turnstile"]

  subgraph CF["Cloudflare Edge"]
    WK(["Worker olhaoposto (olhaoposto.*)<br/>HTML PT/EN, /api/v1, /mcp (OAuth),<br/>upload, moderação, comentários, remoções,<br/>sitemap, cron 6h,<br/>cron horário (ficheiro do mapa, se mudou)"])
    KV[("KV: OAUTH_KV<br/>clientes e grants MCP")]
    D1[("D1: pictures (EU)<br/>stations, locations, evses, users, sessions,<br/>photos, selections, photo_moves, photo_flags,<br/>comments, comment_reports, points,<br/>api_tokens, station_aliases, purge_queue")]
    STG[("R2: pictures-staging (privado)<br/>cópias 2048 + 1024 + 400 px")]
    PIC[("R2: pictures (pictures.*)<br/>links estáticos públicos, sem Worker")]
  end

  subgraph GHA["GitHub Actions (horário :23)"]
    IMP(["import-stations.yml<br/>lê chargers.json (proximacentauri.*)"])
  end

  subgraph ZE["Zerops: Panoramax (panoramax.*)"]
    PANO(["API gunicorn + picture-worker<br/>+ cron horário db refresh"])
    PDB[("PostgreSQL 18 + PostGIS")]
    PR2[("R2: panoramax (privado)<br/>originais e tamanhos")]
  end
  FED[("Catálogo federado Panoramax<br/>api.panoramax.xyz")]

  CLI --> WK
  CLI -- /admin* --> ACC --> WK
  CLI --> PIC
  WK <--> OSM
  WK --> TS
  WK <--> KV
  WK <--> D1
  WK <--> STG
  WK -- aprovação / chooseMain --> PIC
  WK -- service account + report header --> PANO
  PANO <--> PDB
  PANO --> PR2
  PANO -- metadados (harvester) --> FED
  IMP -- Wrangler D1 API --> D1
```

O Worker fala com o Panoramax com a conta de serviço `OlhaOPosto`: ao aprovar uma foto, põe-na na galeria do posto ou do local (um *upload set* público por sítio; *Galerias no Panoramax*, abaixo), tira-a de lá quando é removida, e trata as denúncias dos pedidos de remoção ([`cloudflare.md`](cloudflare.md), secção 4). Até ser aprovada, uma foto não chega ao Panoramax.

## Porque o Panoramax

**Porque o Panoramax.** Dá de graça o armazenamento e os tamanhos das imagens, a licença por servidor, as etiquetas por foto, uma API de envio, os pedidos de remoção e a federação: as fotos aparecem no mapa geral do Panoramax e o OSM aponta para elas com `panoramax=<uuid>`, a etiqueta que a comunidade já usa. Não há servidor Panoramax em Portugal; o da OSM França só aceita envios de fora de França para testes, e o do MapComplete só aceita envios pelo MapComplete.

**Porque um servidor só para postos.** Um "Panoramax PT" geral, aberto a fotos de rua de qualquer pessoa, faria de nós o responsável RGPD por tudo, com terabytes de armazenamento e moderação muito maior. Este servidor só recebe fotos de postos, enviadas pelo olh'o'posto. Só se chama "Panoramax PT" se a OSM Portugal e a equipa do Panoramax concordarem, e pode crescer para isso mais tarde.

**Sem logins no Panoramax.** O olh'o'posto envia tudo com uma única conta de serviço (`OlhaOPosto`, que não é admin); o registo no Panoramax está fechado, como no servidor do MapComplete. Os contribuidores só entram no olh'o'posto, com OSM. Isto garante que só entram fotos de postos e que a moderação é a do olh'o'posto. O visualizador, as páginas das fotos e a API de leitura do Panoramax continuam públicos. O que se perde (o envio pelo Panoramax e as apps dele, a página "as minhas fotos" do Panoramax) não faz falta ou é refeito no olh'o'posto.

O servidor está configurado para isto: licença CC BY-SA 4.0, envio só com token, fotos `owner-only` por omissão (as galerias são públicas por opção do Worker, e uma foto ocultada por um pedido de remoção volta a `owner-only`), sem desfocagem no servidor. Configuração e resultados do ensaio em [`infra.md`](infra.md), secções 4 e 9.

**Federação e etiquetas.** O servidor está federado no catálogo global do Panoramax (`api.panoramax.xyz`, instância `olhoposto`): o *harvester* recolhe periodicamente apenas os metadados STAC (as coordenadas da galeria, autor, data, licença, etiquetas e os URLs das imagens), enquanto os ficheiros ficam no nosso servidor (`panoramax.ocarroeletrico.com`). Assim as fotos aprovadas aparecem no mapa geral do Panoramax e são devolvidas pela pesquisa federada a partir de `panoramax=<uuid>` no OpenStreetMap. Cada foto enviada leva etiquetas `chave=valor` ([sintaxe](https://docs.panoramax.fr/tags/syntax/)): `OlhaOPosto|site`, `OlhaOPosto|author` (mostrado também como produtor no STAC pelo `author_override.py`), e, quando aplicável, `osm|ref:EU:EVSE`, `OlhaOPosto|kind=plate` e `OlhaOPosto|location`.

## Postos e tomadas

A lista de postos válidos vem do NAP (fonte oficial): mais de 8 900 locais e 19 700 pontos.

**Sincronização.** O olh'o'posto lê o `chargers.json` que o NAP dashboard publica em `https://proximacentauri.ocarroeletrico.com/chargers.json` (o mesmo modelo da rede do site e do ohmigo), de hora a hora, pelo GitHub Actions, e faz *upsert* na D1: postos novos entram como `active`, postos que desaparecem passam a `missing_from_nap` (nunca são apagados, para os links e as fotos continuarem a funcionar). O mesmo import traz os postos em construção do OpenStreetMap (abaixo). Corre de hora a hora e não faz nada quando o feed não mudou. Funcionamento e travões em [`cloudflare.md`](cloudflare.md), secção 5.

**Chave dos links.** O posto usa o `id` do local (`EZC-AMD-00051`: prefixo do operador + código), que é único e é o formato `OPC-XXXXXXXXXX` da proposta inicial. A tomada usa o código EVSE do NAP sem os `*` (`PTEZCEAMD000511`), vindo do campo `evse` de cada ponto do feed. Pontos sem código EVSE no NAP não têm link de tomada.

**Armadilhas de IDs** (do [gotchas.md](https://github.com/CarregaErvilhas/nap-dashboard/blob/main/references/gotchas.md) do NAP dashboard):

- Juntar pelo `site_external_id` do NAP. O `point_external_id` (`PT*op*[E]*reg*num*tom`) não é fiável como chave: às vezes traz `ELSB` em vez de `LSB` e tem entre 3 e 7 segmentos.
- O código EVSE não é garantidamente único: já houve um operador a publicar o mesmo em dois postos. Por isso a chave das tomadas é (`station_id`, `point_id`) e o código tem um índice simples.
- Os EVSE do MOBI.Data aparecem em vários formatos (`ABF-00011-01`, `PT-EDP-EABF-00008-1`) e centenas são só números (`97`).
- O `ref:EU:EVSE` do OSM está rigorosamente igual ao código EVSE do NAP, por isso a junção faz-se pelo código tal como vem, sem normalizar nem tirar zeros à esquerda.

**Tabelas na D1** (`worker/migrations/`):

| Tabela | Colunas principais | Notas |
| --- | --- | --- |
| `stations` | `id` (PK, ex. `EZC-AMD-00051`), `code`, `opc`, `operator`, `name`, `address`, `municipality`, `region`, `lat`, `lon`, `source` (`nap`, `osm`), `status` (`active`, `missing_from_nap`, `missing_from_osm`, `merged`), `osm_ref`, `codes`, `lifecycle` (`construction`, `operating`), `osm_stalls`, `access` (`yes`, `customers`), `location_id`, `area_id`, `updated_at` | `name` é o do NAP; sem nome no NAP, o `name` do OSM que o feed traz. `osm` = posto só no OSM, em construção ou ao serviço (`lifecycle`; id `OSM-w…`/`OSM-n…`, `codes` = os códigos MOBI.E que o OSM traz, separados por espaços, `osm_stalls` = os `charge_point` dele). Num posto do NAP, `lifecycle = 'operating'` só quando saiu do NAP e o OSM ainda o dá como ao serviço. `merged` não é público: o id responde `301` pelo alias |
| `locations` | `id` (PK, `HUB-…` / `EST-…`), `level` (`hub`, `station_area`), `name`, `place_type`, `osm_element`, `hub_id`, `floor`, `address`, `lat`, `lon`, `status` (`active`, `dissolved`), `updated_at` | Locais (hubs e estações) vindos do modelo da rede do NAP dashboard (*Locais*, abaixo) |
| `location_successors` | `old_id`, `new_id` (PK) | Para onde foram os postos de um local `dissolved` |
| `location_changes` | `imported_at`, `location_id` (PK), `change` | Registo dos últimos 30 dias de alterações de locais por import |
| `location_aliases` | `old_id` (PK), `new_id` (FK), `created_by`, `created_at` | Locais redesenhados no OSM: o id antigo responde `301` para o novo |
| `evses` | `station_id` (FK) + `point_id` (PK), `evse_id` (forma original com `*`), `evse_compact` (sem `*`, índice simples), `connector`, `max_kw`, `dc`, `status` | Uma linha por ponto/tomada. O `point_id` do MOBI.Data repete-se entre postos |
| `stations_fts` | Índice FTS5 de `id`, `code`, `name`, `address`, `municipality`, `operator`, `opc`, `codes` | Para a pesquisa. Só o índice: o texto fica em `stations`, e três *triggers* mantêm-no a par, por isso o import não muda |
| `locations_fts` | Índice FTS5 de `id`, `name`, `address`, `municipality`, `osm_element` de `locations` | Para a pesquisa de locais (migração `0037`). Como a `stations_fts`: só o índice, mantido por três *triggers* |
| `import_state` | `key`, `value` | O `generatedAt` do último feed importado; o do último feed cujos postos entraram com os locais recusados, seguido da hora da escrita (`stations_applied`, que o *cron* do mapa também lê: uma nova corrida do mesmo feed que corrija um posto muda-o na mesma); e a reserva da primeira construção do ficheiro do mapa (`sites_first_build`); e até onde o *cron* já limpou o `pictures-staging` (`staging_swept`) |
| `users` | `id` (UUID nosso), `osm_uid` (único), `osm_name`, `osm_key`, `pseudonym`, `pseudonym_key` (único), `pseudonym_changed_at`, `role` (`contributor`, `trusted`, `moderator`, `admin`), `ranking_opt_out`, `promoted_by`, `promoted_at`, `license_accepted_at`, `alerts_seen_at`, `created_at`, `last_login_at` | Só do login OSM: sem email. Os `*_key` são os nomes sem acentos, maiúsculas nem pontuação, para a unicidade do pseudónimo (*Crédito*, abaixo) |
| `sessions` | `token_hash` (PK, SHA-256 do *cookie*), `user_id` (FK), `created_at`, `expires_at` | Uma cópia da tabela não abre sessões. As expiradas saem no login seguinte |
| `photos` | `id` (UUID), `origin`, `station_id` (FK), `evse_compact` (nulo = foto geral), `kind` (`photo` ou `plate`, a chapa de um carregador; ver *Chapas*), `location_id` e `part` (uma foto do local: o hub ou a estação, e `overview`, `entrance` ou `signs`; ver *Categorias das fotos*), `uploader_id` (FK), `panoramax_set` (a galeria, ou o *upload set* próprio de uma foto de antes das galerias), `panoramax_id`, `full_sha256`, `taken_at`, `exif_lat`, `exif_lon`, `distance_m`, `license`, `credit`, `author_tag_old`, `status` (`uploading`, `failed`, `pending`, `published`, `hidden`, `removed`), `approved_by`, `approved_at`, `refusal_reason`, `refusal_note`, `refused_by`, `created_at` | Uma linha por envio. O GPS do EXIF é só para a moderação, nunca publicado. `uploading` e `failed` são envios a meio ou falhados. `author_tag_old`: a etiqueta de autor que falta trocar no Panoramax depois de uma mudança de crédito. `full_sha256`: o SHA-256 do ficheiro de 2048 px, para recusar o mesmo ficheiro enviado duas vezes. `panoramax_set` e `panoramax_id` só ficam preenchidos quando a foto é aprovada. `origin` é sempre `olhaoposto`; os outros valores do `CHECK` e as colunas `external_ref`, `external_src` e `source_url` ficam sem uso (tirá-los reescrevia a tabela) |
| `selections` | `target` (PK), `station_id` (FK), `photo_id` (FK), `chosen_by`, `chosen_at`, `published_at`, `credit_pending`, `lost_at`, `cleanup_at`, `cleanup_by` | Qual foto cada link estático serve. `INSERT OR IGNORE` torna a primeira aprovação atómica. `credit_pending`: as três cópias ainda têm o crédito antigo no XMP. `lost_at` marca um alvo que perdeu a principal (migração `0015`), para o distinguir de um que nunca teve. Numa principal perdida, `credit_pending = 1` reserva o alvo enquanto as cópias antigas são apagadas, e `cleanup_at`/`cleanup_by` (migração `0038`) dão a limpeza a um só executor |
| `galleries` | `kind` (`station` ou `location`) e `ref` (PK), `upload_set`, `lat`, `lon`, `created_at` | A galeria de cada posto e de cada local no Panoramax (*Galerias no Panoramax*, abaixo; migração `0031`): o *upload set* e o ponto onde ficam as fotos dela |
| `photo_moves` | `id`, `photo_id` (FK), `from_category`, `from_station`, `from_socket`, `to_category`, `to_station`, `to_socket`, `moved_by` (FK), `moved_at`, `tags_synced_at` | Uma linha por foto movida por um moderador (*Categorias das fotos*, abaixo; migração `0023`). Alimenta o histórico de decisões e o «Categoria corrigida» do autor; `tags_synced_at` nulo quer dizer que as etiquetas do Panoramax ainda não mudaram e o *cron* tenta de novo |
| `photo_flags` | `photo_id` (PK, FK), `suggested`, `flagged_at` | Marcas «Categoria errada?» enviadas por visitantes (uma por foto; migração `0028`) |
| `purge_queue` | `url` (PK), `queued_at`, `attempts`, `last_error` | Links estáticos cuja cópia antiga ainda está na cache do `pictures.*`: uma troca da principal cuja purga falhou (migração `0020`, que também pôs na fila, uma vez, todos os links com principal). O *cron* tenta de novo até a Cloudflare aceitar |
| `station_aliases` | `old_id` (PK), `new_id` (FK), `created_by`, `created_at` | Re-keys do NAP: o link antigo responde `301` para o novo |
| `points` | `id` (autoincrement), `user_id` (FK), `photo_id` (FK), `points`, `reason` (`approved`, `first_photo`, `refresh`), `month`, `created_at` | Gamificação (*Pontos e ranking*, abaixo). Uma linha por atribuição; só contam as de fotos `published` |
| `api_tokens` | `id`, `user_id` (FK), `token_hash` (único, SHA-256), `prefix`, `name`, `scopes`, `created_at`, `expires_at`, `last_used_at`, `revoked_at` | *Tokens* de API: uma cópia da tabela não abre nada |
| `comments` | `id` (UUID), `station_id` (FK), `user_id` (FK, `ON DELETE CASCADE`), `body` (até 1000), `status` (`pending`, `published`, `reported`, `hidden`), `created_at`, `decided_by` (FK), `decided_at` | Comentários dos postos (*Comentários*, abaixo; migração `0029`) |
| `comment_reports` | `comment_id` + `user_id` (PK, ambos FK com `ON DELETE CASCADE`), `reported_at` | Uma denúncia por conta e comentário; três escondem-no até um moderador decidir |
| `review_queue` | `id`, `kind` (`new_station`), `station_id` (FK), `payload` (JSON), `submitted_by`, `status` (`pending`, `approved`, `rejected`), `decided_by`, `decided_at`, `note`, `created_at` | Vazia: era das propostas de postos, que saíram. As fotos têm o estado em `photos`, e os pedidos de remoção vivem no Panoramax |

## Postos em construção

Para haver fotos de um posto antes de ele abrir (as mais difíceis de arranjar depois). Um posto em construção é o que o OpenStreetMap diz estar em obra e o NAP ainda não tem. O OSM passa a ser a fonte só destes, e o NAP manda logo que os publica. Os planeados (sem obra à vista) ficam de fora.

- **Origem:** o array `planned` do feed do NAP dashboard, só os `lifecycle: "construction"`. Uma chave `planned` em falta (corrida sem o passo do OSM) não muda nada; uma lista vazia passa-os todos a `missing_from_osm`, com travão.
- **Id:** o elemento OSM, `OSM-w1551836005` (`n` para um nó, `w` para uma *way*), o mesmo que o NAP dashboard usa. `osm_ref` guarda `way/1551836005`, e `codes` os códigos MOBI.E que vêm do `ref` e do nome (`ALM-00114 ALM-00155`), que também entram na pesquisa.
- **Página** (`/postos/OSM-w…`): faixa «Em construção segundo o OpenStreetMap», os códigos, as fotos aprovadas em galeria (miniatura do Panoramax, ligada à página de crédito), sem tomadas, sem links estáticos, sem link para o NAP dashboard, `noindex` e fora do `sitemap.xml`. Na pesquisa e na página de envio aparecem marcados, depois dos do NAP. Ficam fora de `/postos/sem-foto` e do `has_photo=false` (não têm link estático por preencher). A API e o MCP trazem `lifecycle: "construction"`, os `codes` e as `photos`.
- **Fotos:** como noutro posto (as `trusted` publicam direto a ≤300 m), mas **sem foto principal nem link estático** até à fusão: o `publishMain` e o `chooseMain` recusam um posto `osm`. Assim um link estático nunca muda de chave. A fila de moderação marca estas fotos para uma revisão mais atenta (trabalhadores, carrinhas com o nome da empresa).
- **Fusão automática** (no import, `src/merge.ts`): o posto do NAP tem o mesmo elemento OSM (`osm.element`) e o código dele está nos `codes` (ou não há códigos). Olha para todos os postos em construção da D1, também os que já saíram do feed. Faz o alias (`OSM-w…` → id do NAP, `301`), passa as fotos para o posto do NAP, marca a etiqueta do Panoramax para trocar (`photos.site_tag_old`) e põe o posto em construção a `merged`. Um posto novo que já bate com um do NAP nem entra.
- **Depois da fusão** (o *cron* de 6 em 6 horas, `src/construction.ts`, porque o import só escreve na D1): se o posto do NAP não tinha principal, a primeira foto aprovada passa a principal dele, como numa aprovação; e a etiqueta `OlhaOPosto|site` troca para o id do NAP no Panoramax.
- **Fusão manual:** a página `/admin/postos-fora-do-nap` lista também os postos em construção com fotos que saíram do OSM ou que têm um posto do NAP parecido (mesmo elemento ou um dos códigos, a qualquer distância, porque há postos com as coordenadas erradas no NAP e certas no OSM; ou a menos de 60 m), com a sugestão. A fusão automática nunca usa a distância. O moderador junta-os com as mesmas instruções da fusão automática.
- **Nunca são apagados.** Um que sai do OSM sem entrar no NAP passa a `missing_from_osm` e fica com a página e as fotos.

## Postos só no OSM

Postos que o OpenStreetMap dá como abertos e ao serviço e que o NAP não publica: redes fora do MOBI.E que o NAP nunca recebeu (um Continente, um Supercharger), postos de hotéis e lojas só para clientes, e postos do MOBI.E que saíram do NAP. Funcionam como os em construção (`source = 'osm'`, id do elemento OSM, sem tomadas, sem principal nem link estático, fusão no posto do NAP), com outro texto.

- **Origem:** o array `operating` do feed (o NAP dashboard aplica a regra da comunidade OSM: `amenity=charging_station` com `access=yes` ou `customers` e `motorcar=yes`; um nó sem mais nada, uma área só com um `man_made=charge_point` ao serviço lá dentro), com `lifecycle = 'operating'` e `access`. O import lê `planned` e `operating` como uma só lista: um posto em construção que abre muda de `lifecycle` e fica com o id e as fotos. Sem a chave `operating` (feed antigo) não marca nenhum destes como `missing_from_osm`.
- **Página:** marca «Ao serviço, só no OSM» e o aviso de que não há preço nem estado ao vivo; com `access = 'customers'`, diz que é só para clientes do local. A API e o MCP trazem `lifecycle: "operating"` e `access`.
- **Fusão:** a dos em construção, mas o elemento do posto do NAP pode ser o da área ou o de um dos `charge_point` (`osm_stalls`), porque o NAP liga quase todos os Continente a um `charge_point`. Quando bate com vários postos do NAP (o Continente publica um por carregador), não junta sozinho, mesmo que um código aponte para um deles: vai para «Postos fora do NAP», com a sugestão. A fusão lê os `charge_point` e os códigos do feed dessa corrida, e os guardados na D1 só para um posto que já saiu do feed. A mesma regra vale para os em construção.
- **Saiu do NAP:** se o elemento, um `charge_point` ou um código bate com um posto do NAP `missing_from_nap`, não se cria página nova. O posto do NAP fica com as fotos e passa a `lifecycle = 'operating'` («o OpenStreetMap ainda o dá como ao serviço»; `inServiceOnOsm` na API). Volta a `NULL` quando regressa ao NAP ou sai da lista do OSM; o import recusa limpar mais de metade de 10 ou mais marcas de uma vez. Um posto do OSM que já tinha página (um em construção que abriu) junta-se ao posto do NAP, com as fotos e o alias, como numa fusão, mas só quando há um único candidato. Com vários, ficam todos marcados e a fusão fica para os moderadores. O elemento só conta se os códigos não discordarem, como na fusão automática.

## Locais

Os postos juntam-se em dois níveis, os dois vindos do OpenStreetMap: a **estação** (`EST-w…`, a área `amenity=charging_station` à volta dos carregadores, por exemplo os 15 postos do Auchan Cascais) e o **hub** (`HUB-w…` ou `HUB-r…`, um lugar como um centro comercial ou uma área de serviço, com várias estações ou postos, por exemplo o Centro Comercial Colombo). O **local** de um posto é o nível de cima que existir. Quem os decide é o NAP dashboard (`stationAreas` e `hubs` no modelo da rede), com as regras do [`Docs/hubs.md` do Architecture](https://github.com/CarregaErvilhas/Architecture/blob/main/Docs/hubs.md); o olh'o'posto não os define nem edita os nomes.

- **Import** (`scripts/lib/locations.ts`, no mesmo `scripts/import-stations.ts`): a tabela `locations` (nível, nome, tipo de lugar, elemento OSM, o hub de uma estação, o piso, a morada de um hub sem nome, os lugares que o NAP não publica) e, por posto, `stations.location_id` (o local) e `stations.area_id` (a estação, a zona dentro de um hub). Um feed sem as duas chaves não mexe em nada. Um local que sai do modelo passa a `dissolved` e nunca se apaga. Nesse momento o import guarda em `location_successors` os locais para onde foram os postos dele, porque depois os postos já só apontam para o local novo; um local que volta ao modelo perde essa lista. O import recusa dissolver mais de 20 % dos locais de uma vez, e também mais de 20 % de um só nível (um modelo feito sem os lugares do OSM perde todos os hubs, que são cerca de 12 % dos locais); `--allow-mass-missing` para passar.
- **Página** `/locais/{id}` (`/en/locations/{id}`): o nome, num hub com estações as zonas (as estações, com o operador e o piso, e os outros postos), e num hub sem estações ou numa estação só «Postos». Cada posto é um cartão com a miniatura da foto principal (o link estático do posto, com o crédito e a licença), o nome, o operador e as tomadas; essa foto nunca passa a vista geral do local; o elemento OSM, a ligação ao postos e, com foto principal, o link para ela no mapa do Panoramax. A página de um posto diz «Fica em» com o link para o local e, enquanto o posto não tem fotos (nem principal, do posto ou de uma tomada, nem outras, nem externas) e o local tem vista geral principal, mostra por baixo a miniatura dessa vista (o link estático do local, `{id_do_local}.thumb.jpg`, ligada à página do local, com o crédito e a licença); o link estático do posto não muda. Um local `dissolved` fica com a página, `noindex`, e diz para que locais foram os postos. As fotos: a vista geral em cima (a principal e as outras), «Como encontrar os carregadores» à parte (a entrada e a sinalética), as não principais na mesma grelha da página do posto, com o crédito e a licença de cada uma, e, num local ativo, as partes que ainda não têm foto («Fotos que faltam»).
- **Pesquisa:** a `/pesquisa` (`/en/search`) mostra, por cima dos postos, os locais ativos cujo nome, morada, localidade, código ou elemento OSM correspondem (`searchLocations`, tabela `locations_fts`), cada um marcado «Local · hub» ou «Local · estação de carregamento», com a ligação para a página dele e, numa estação dentro de um hub, «Faz parte de» com o hub; uma estação cujo hub aparece antes dela fica de fora. Um código de local escrito por inteiro (`HUB-w…`, `EST-w…`) vai direto à página. A pesquisa do mapa da página inicial procura os locais nos pontos que já tem (só o nível de cima: o hub, ou a estação fora de um hub), pelas mesmas regras de palavras, sem pedido. A pesquisa da API (`GET /api/v1/stations?q=`), a do MCP (`search_stations`), a do envio e a dos postos sem foto continuam só com postos.
- **API e MCP:** `GET /api/v1/locations/{id}` e a ferramenta `get_location` (`locationBody`, o mesmo JSON, com `successors` num local `dissolved`); o `GET /api/v1/stations/{id}` e o `get_station` trazem `location` (`id`, `name`, `page`) ou `null`.

- **Fotos do local** (a categoria `local`, abaixo): a vista geral publicada passa a principal do local, com o link estático `pictures.ocarroeletrico.com/HUB-w….jpg` (ou `EST-…`, e `.thumb`/`.full`), pelas mesmas regras dos postos. Um moderador troca-a por outra vista geral em «Fotos de um local ou posto» (*Categorias das fotos*, abaixo), ou pelo `PUT /api/v1/selections/{id do local}` e o `set_primary_photo` do MCP. A página do local mostra-a, com o link, as outras fotos do local (vista geral, entrada, sinalética) e «Enviar uma foto do local» (e, num hub, «Enviar uma foto desta zona» em cada zona), que abrem o envio com `?local=<id>` (`/enviar?local=HUB-w…` ou `EST-w…`; `/en/upload?local=…` em inglês); a API e o `get_location` trazem `photo` e `photos`. Uma foto do local nunca aparece como principal nem na galeria do posto onde foi tirada: as leituras de `selections` por posto deixam de fora os alvos `HUB-`/`EST-`, e a galeria do posto as fotos com `location_id`.

- **Fotos de um local que se desfaz** (`src/dissolved.ts`): o link estático do local continua a servir a última principal, porque o link nunca muda. Mover essa foto não o tira (`src/move.ts`), e nenhuma outra foto passa a principal de um local `dissolved` (`src/publish.ts`), que também não aparece em «Sem foto principal». As fotos «Local» dele, por aprovar ou publicadas, aparecem no fim da fila de moderação, em «Fotos de locais desfeitos». Cada uma vai, com a mesma parte, para o local onde o posto está agora, ou passa a foto do posto se o posto já não estiver em nenhum local. Nada se move sozinho, e a lista é uma consulta: um local que volta ao modelo sai dela. A consulta parte do índice `photos_location`, que só tem as fotos «Local», e não lê a tabela `locations` inteira.
- **Locais que mudaram** (`src/locationchanges.ts`, `/admin/locais-mudados`, ligado na conta dos moderadores, sem sino): cada import escreve em `location_changes` uma linha por local que mudou, com a mudança mais forte (novo, voltou, desfeito, mudou o nome, o sítio ou o hub, ganhou ou perdeu postos). A página mostra os últimos 30 dias por import, do mais recente para o mais antigo, até 300 linhas, lidas pela ordem da chave primária.
- **Locais redesenhados no OSM** (`src/locationaliases.ts`, migração `0027`): um elemento novo no OSM é um ID novo, por isso o import desfaz o local antigo e os postos vão para o novo. Quando todos os postos de um local desfeito foram para um só local do mesmo nível, aparece em «Redesenhados no OSM?», no topo de `/admin/locais-mudados`. Um moderador confirma (`POST /admin/local-alias`, mesma origem; o par é verificado na D1, nunca tirado do formulário) e então, numa transação, grava `location_aliases` e passa as fotos «Local» para o local novo, com a mesma parte. O novo fica com a foto principal do antigo se ainda não tiver nenhuma. O ID antigo responde `301` na página e na API, como os aliases dos postos. O link estático antigo fica com a última foto. Só se procura o alias de um local `dissolved`, por isso as páginas dos locais ativos não leem nada a mais. Um local que volta ao modelo perde o alias. O sucessor de uma estação é a estação nova do posto, quando a tem (uma estação redesenhada dentro de um hub), e não o hub.

Uma estação que fica dentro de um hub novo não se desfaz: continua ativa, como zona do hub, e as fotos «Local» dela ficam com ela (o posto continua com `area_id` nela). O hub novo começa sem vista geral.

## Site e API

O Worker serve as páginas dos postos em pt-PT (`/postos/{id}`) e em inglês (`/en/stations/{id}`), a procura de uma tomada pelo código EVSE (`/tomadas/{evse}`, `/en/sockets/{evse}`), os locais (`/locais/{id}`, `/en/locations/{id}`), a pesquisa de postos (`/pesquisa`, `/en/search`, também no formulário da página inicial), a API de leitura (`/api/v1/stations?q=`, `/api/v1/stations?lat=&lon=`, `/api/v1/stations/{id}`, `/api/v1/locations/{id}`, `/api/v1/evses/{evse}`, `/api/v1/photos/{id}`, `/api/v1/photos.json`, `/api/v1/main-photos`, `/api/v1/sites`, `/api/v1/ranking`, e a descrição em OpenAPI 3.1, `/api/v1/openapi.json`), a lista dos postos sem foto (`/postos/sem-foto`, `/en/stations/without-photo`), a ajuda para quem envia fotos (`/ajuda`, `/en/help`; `src/help.ts`), a política de privacidade (`/privacidade`), as condições de utilização (`/condicoes`), o ranking (`/ranking`), o servidor MCP (`/mcp`, abaixo), o `sitemap.xml`, o `robots.txt` e o `llms.txt`. As páginas HTML levam o cabeçalho `Link: </llms.txt>; rel="describedby"; type="text/markdown"`, para os agentes encontrarem o `llms.txt`. Em todas, o `theme.js` mostra a ligação flutuante «Voltar ao topo» depois de um ecrã de *scroll* (as páginas curtas nunca a mostram), acima do aviso «Instalar app» quando este está aberto.

A página inicial mostra os três postos com as fotos publicadas mais recentes (data de aprovação), cada um com até quatro miniaturas do Panoramax ligadas às páginas de crédito, os autores e a licença. Só entram fotos do olh'o'posto, sem as chapas; sem fotos, a secção não aparece.

**Os pontos do mapa** (`GET /api/v1/sites`; `src/sites.ts`) são a lista que o mapa da página inicial carrega de uma vez. Há um ponto por local (o nível de cima onde os postos estão, `stations.location_id`, ativo) e um por posto público fora de um local, incluindo os postos em construção (sinalizados no painel como em construção, para facilitar o envio de fotos); um posto dentro de um local nunca aparece sozinho. O formato é compacto, `{"generatedAt","sites":[[id,lat,lon,n,ph,nome],…]}`: o tipo vê-se pelo `id` (`HUB-`/`EST-` seguido do elemento OSM é um local), as coordenadas levam 5 casas, `n` conta os postos públicos do ponto e `ph` diz se há foto. «Ter foto» é o mesmo que na lista dos postos sem foto: uma foto principal publicada. Num local conta a principal do próprio local, a de uma das estações dentro do hub ou a de um dos seus postos; fotos que não são principais (entrada, sinalética) não contam. Um posto só no OSM nunca tem principal, por isso fica sem foto mesmo com fotos na página. O nome é o do local, ou, num local sem nome, o primeiro (por ordem) dos nomes dos seus postos; pode ser `null`. Um *cron* do Worker verifica de hora a hora se algo mudou (um import, uma fusão, uma principal publicada ou perdida, uma foto oculta) e só então refaz o ficheiro, por isso uma foto nova ou retirada demora em regra até uma hora (mais a cache) a mudar a cor do ponto; uma vez por dia refaz sempre. O `generatedAt` diz quando o ficheiro foi construído, não quando foi verificado ([`cloudflare.md`](cloudflare.md), secção 4).

**O mapa da página inicial** (`src/homemap.ts` escreve o HTML e os textos; `public/homemap.js` e as funções puras de `public/mapsites.js` correm no browser). A página funciona sem *script*, com a pesquisa e as fotos recentes; o mapa só se carrega depois do `load` da página, numa caixa de altura fixa, e com a poupança de dados ligada só quando a pessoa toca em «Mostrar mapa». Usa o MapLibre GL, o PMTiles e o estilo claro do Protomaps, copiados para `public/vendor/`, sobre o nosso mapa base (`maptiles.ocarroeletrico.com`: `current.json` diz o `.pmtiles` em uso; as letras e os ícones estão no mesmo sítio), sem mosaicos de terceiros. A proteção contra *hotlinking* da zona recusa os ícones do mapa base a páginas de fora do domínio, também às de desenvolvimento local.

Os pontos vêm de `GET /api/v1/sites`, pedido uma vez. Um posto é um círculo e um local um quadrado com o número de postos; azul escuro com fotos, amarelo sem nenhuma. Abaixo do zoom 10,5 são todos pontos pequenos. O filtro (Tudo, Com fotos, Faltam fotos; por omissão Tudo) e o «Alto contraste» (preto e branco, cheio ou vazio, formas 1,5 vezes maiores; ligado de início quando o sistema pede mais contraste) ficam guardados no browser. Tocar num ponto troca as fotos recentes, ao lado do mapa (por baixo no telemóvel), pelo painel do sítio, feito com `GET /api/v1/stations/{id}` ou `GET /api/v1/locations/{id}`, com o botão de enviar já com o posto (`?posto=`) ou o local (`?local=`); num hub, cada estação tem o seu. Os pontos escolhem-se com o rato ou o dedo; por teclado, os mesmos sítios estão na pesquisa e em «Postos que ainda não têm foto».

Com o mapa pronto (ou a carregar, e então a pesquisa espera por ele), a pesquisa da página inicial mexe no mapa em vez de abrir `/pesquisa`; sem mapa (falha, poupança de dados sem «Mostrar mapa», sem *script*), o formulário continua a ser um `GET` normal, e o mesmo acontece se a nossa API falhar. Por esta ordem: coordenadas são lidas no dispositivo (`public/coords.js`) e o mapa passa para lá, ou avisa se ficam fora do mapa; `GET /api/v1/stations?q=` abre logo o posto quando o único resultado é o `id` escrito, ou enquadra e lista os resultados ao lado do mapa, com ligação para a pesquisa; os locais do mapa cujo nome ou código corresponde vêm primeiro na lista, marcados «Local», e um código de local escrito por inteiro abre logo esse local; sem postos nem locais e sem espaços, tenta `GET /api/v1/evses/{evse}`; só depois pergunta ao Nominatim (`public/nominatim.js`, partilhado com o envio: só ao submeter, no máximo um pedido por segundo, só Portugal, e nunca texto sem letras) e mostra o sítio; a dica da caixa de pesquisa avisa disso, onde há *script*. Cada foto recente tem o botão «No mapa», que abre o posto e centra o mapa nele (com a poupança de dados ou depois de uma falha, pede o mapa). Um posto dentro de um local não tem ponto próprio: o painel é o do posto, o mapa centra-se nas suas coordenadas e o anel marca o local. «← Resultados», «← Recentes» e o Escape recuam um nível de cada vez.

Com o login OSM há a conta (`/conta`: nome a mostrar, pontos, medalha, sair do ranking, *tokens* de API), a página de envio (`/enviar`), a fila de moderação e os painéis de administração (`/admin/…`). O manual de moderação (`/admin/manual`, `/en/admin/manual`; `src/manual.ts`) explica cada painel em receitas passo a passo; como os outros painéis, sem sessão leva ao login OSM, a quem não modera dá `403`, é `noindex` e fica fora do `sitemap.xml`, e está ligado na conta dos moderadores. A ajuda é texto fixo, sem leituras da D1, ligada no rodapé de todas as páginas e na página de envio, e entra no `sitemap.xml`. As duas mudam no mesmo PR que mudar o fluxo que descrevem. A escrita na API (`POST /api/v1/photos`, `PATCH /api/v1/photos/{id}`, `DELETE /api/v1/photos/{id}`, `PUT /api/v1/selections/{target}`) aceita a sessão, só a partir do próprio site, ou um *token* (`Authorization: Bearer oop_…`) com o âmbito certo. Rotas, cabeçalhos, acessibilidade e cache em [`cloudflare.md`](cloudflare.md), secção 4.

O sino de novidades (`src/alerts.ts`) é só para moderação e administração. Conta o que chegou desde a última vez que a pessoa o limpou (`users.alerts_seen_at`; a primeira visita marca agora) nas seis listas da administração: fotos à espera na fila, comentários pendentes/denunciados, contas novas, denúncias abertas no Panoramax, alvos que ficaram sem principal e postos fora do NAP com fotos (que saíram ou receberam fotos depois da marca). Como as páginas públicas estão em cache, o cabeçalho traz o sino vazio e escondido; o `public/alerts.js` pede `GET /conta/alertas.json` (`{ total }`, `no-store`) só se houver o *cookie* `__Host-oop_staff=1`, que a conta põe ou tira em cada visita e o logout apaga. O *cookie* não dá acesso: a resposta confirma a sessão e o papel. O sino leva à conta, que mostra cada contagem ao lado da sua lista e o botão «Limpar novidades».

## Fluxo de envio

Tudo o que mexe na foto original acontece no browser: o servidor nunca recebe o original nem os metadados. A página `/enviar`:

1. Abre uma ou várias fotos, JPEG ou HEIC (o HEIC pelo browser ou pelo libheif em WebAssembly), que se vão juntando a uma lista de onde também se podem tirar, e trata-as uma de cada vez.
2. Lê o GPS e a data do EXIF e sugere os postos a 500 m. Sem GPS: pesquisa por texto ou mapa (OpenStreetMap, só se a pessoa o abrir). O posto da foto anterior fica sugerido para a seguinte.
3. Procura caras no dispositivo (MediaPipe, BlazeFace) e pré-desenha as zonas; a pessoa confirma, desliga ou acrescenta zonas, também para as matrículas, e cada zona leva um mosaico.
4. Gera 2048, 1024 e 400 px sem metadados e envia-os, com a data e o GPS à parte. O Worker volta a verificar tudo (também que o mesmo ficheiro de 2048 px não foi já enviado, pelo SHA-256 em `photos.full_sha256`) e guarda os três em `pictures-staging`. A de 2048 px só vai para o Panoramax quando a foto é aprovada (*Galerias no Panoramax*, abaixo).

Moderadores e administradores publicam sempre logo (na fila aprovariam a própria foto). Uma reserva em `selections` que nunca chegou a ser publicada (`published_at` e `lost_at` a `NULL`) há mais de 5 minutos conta como abandonada: a aprovação seguinte e o «Preencher» tomam-na, e a lista de «Nunca tiveram foto principal» (abaixo) mostra-a mesmo depois dos 7 dias (índice `selections_unpublished`, migração `0032`). Contas `trusted` publicam logo quando a foto foi tirada a 300 m ou menos de um posto `active`; o resto fica `pending` para a fila (`/admin/fila`), que avisa das fotos sem GPS ou longe do posto. Quem envia aceita as condições de utilização e a licença no primeiro envio (`license_accepted_at`).

**O que se faz com o GPS do EXIF.** Sugere o posto e sinaliza fotos longe dele (`distance_m`, e o aviso na fila). Fica só na D1, para a moderação; a API pública mostra a data, nunca as coordenadas de quem tirou a foto. O Panoramax recebe as coordenadas da galeria: as do posto ou do local, ou um ponto a poucos metros delas.

## Galerias no Panoramax

O visualizador do Panoramax foi feito para sequências de rua: passa de uma foto para a seguinte da mesma sequência com as setas. O Worker (`src/galleries.ts`) põe cada foto aprovada num *upload set* por sítio, e cada *upload set* dá uma sequência: a **galeria** do posto ou do local. Assim, quem abre uma foto no mapa vê as outras do mesmo sítio (a principal, as tomadas, as chapas) com as setas, mesmo estando todas no mesmo ponto.

- **Uma galeria por posto e por local** (tabela `galleries`, migração `0031`): uma foto «Local» vai para a do seu local (hub ou estação), qualquer outra para a do seu posto. Os títulos são `OlhaOPosto <id do posto ou do local>`. Nasce na primeira foto aprovada desse sítio. Se duas aprovações a criarem ao mesmo tempo, fica a primeira linha escrita e a outra apaga o seu *upload set*, ainda vazio.
- **Posição:** todas as fotos de uma galeria ficam num só ponto, fixado quando ela nasce: o do posto ou do local, ou, se outra galeria já estiver a menos de 2 m, o primeiro ponto livre à volta, de 3 em 3 m, começando a norte (`placeGallery`). É isso que separa no mapa o local dos seus postos, e dois postos com as mesmas coordenadas no NAP. Uma mudança de coordenadas no import não move a galeria.
- **Ordem:** o ficheiro chama-se `<ordem>-<id da foto>.jpg` e o *upload set* ordena por nome: no posto, primeiro as fotos do posto, depois as tomadas, depois as chapas; no local, a vista geral, a entrada e a sinalética. Uma foto que muda de categoria no mesmo posto fica onde estava na ordem.
- **Só fotos aprovadas:** até lá, os três tamanhos esperam no `pictures-staging`. Aprovar (`approvePhoto` em `src/moderation.ts`, também a publicação direta do envio) junta o ficheiro de 2048 px ao *upload set* da galeria e completa-o outra vez; o Panoramax reaproveita a sequência que já tinha. O *upload set* é criado público, sem divisões por distância ou tempo e sem apagar fotos no mesmo ponto como duplicadas. Recusar não toca no Panoramax. Assim nenhuma foto por decidir fica numa sequência pública.
- **Remover** uma foto (pedido de remoção, o autor, um moderador) apaga só essa foto da galeria. **Ocultar** muda só a visibilidade dessa foto.
- **Mudar de galeria** (um moderador move a foto para outro posto do mesmo local, ou entre «Local» e o posto): o Panoramax não passa uma foto de uma sequência para outra, por isso o *cron* (`src/relocate.ts`, 2 fotos de cada vez) apaga a foto antiga e envia-a de novo, a partir da cópia de 2048 px do `pictures-staging`, para a galeria certa, com as etiquetas de onde estava quando a leu; uma mudança feita entretanto fica para o *cron* das etiquetas. Fica com outro id no Panoramax: a foto deixou de ser a principal dos alvos que tinha, por isso nenhuma etiqueta `panoramax=` no OSM devia apontar para ela. Nunca uma foto com uma denúncia aberta (apagá-la apagava a denúncia); as seguintes passam-lhe à frente. Uma foto ocultada a meio disto fica oculta, e a nova cópia é apagada; se o Panoramax não a deixar apagar, a linha passa a apontar para ela, oculta, para uma remoção a apagar depois.
- **Fusões e locais redesenhados:** quando um posto em construção se junta ao posto do NAP (`src/merge.ts`) ou um local passa a outro (`src/locationaliases.ts`), a galeria muda de nome se o novo ainda não tiver nenhuma; se tiver, o *cron* passa as fotos para a dele.
- **Fotos de antes das galerias:** cada uma tinha um *upload set* só dela. As que estão à espera de aprovação vão para a galeria quando aprovadas, a partir da cópia do Panoramax, e o *upload set* antigo é apagado. As publicadas mudam pelo `worker/scripts/galleries.ts`, corrido à mão uma vez ([`infra.md`](infra.md), *Galerias: mudar as fotos antigas*), que mantém o id de cada foto, porque as etiquetas `panoramax=` já postas no OSM apontam para ele. As ocultas ficam onde estão até um moderador decidir.

## Links estáticos

O URL é o ID e nunca muda. Só há link estático para fotos enviadas pelo olh'o'posto. A resolução código → foto acontece **na escrita, não no pedido**: quando um moderador aprova uma foto e o alvo (a tomada, ou o posto para uma foto do posto em geral) ainda não tem principal, o Worker (`src/publish.ts`) regista-a na tabela `selections` e copia três tamanhos para o bucket `pictures`. Uma foto de uma tomada também passa a principal do posto, se o posto não tiver nenhuma. As três cópias vêm do `pictures-staging`; de uma foto enviada antes das galerias, a de 2048 px vem do Panoramax, sem o EXIF que o Panoramax lhe escreve, e fica também no `pictures-staging` a partir daí. Cada cópia leva um XMP com o autor, a licença CC BY-SA 4.0 e o link da página de crédito da foto (`/p/{photo_id}`; o R2 não manda cabeçalhos próprios), sem GPS, e `Cache-Control: public, max-age=86400`. As cópias publicadas antes da página de crédito existir continuam a apontar para a página do posto até serem publicadas outra vez. A página do posto mostra a foto principal com o crédito, e as miniaturas das tomadas; ambas ligam à página de crédito. As outras fotos publicadas do posto e das tomadas (as que não são principais) aparecem por baixo, em «Outras fotos», com a miniatura do Panoramax ligada à página de crédito. Um moderador ou administrador pode trocar a principal (`PUT /api/v1/selections/{target}`): o Worker copia a foto nova por cima das três chaves e faz *purge* desses URLs. Sem a purga, a cache do `pictures.*` continuava a servir a foto antiga até 30 dias, com o crédito da nova: se a Cloudflare recusar (ou faltarem os segredos), os URLs vão para a `purge_queue`, o *cron* tenta de novo de 6 em 6 horas, a resposta diz `cachePending: true` e o motivo em `cacheError` (no painel do posto, uma mensagem), e o erro da Cloudflare fica nos registos do Worker. As nossas páginas mostram as imagens com `?v=` e o início do id da foto principal: a Cache Rule não conta a *query string*, por isso a Cloudflare serve a mesma cópia, mas o browser, que guarda a imagem um dia, vai buscar a nova logo que a página muda (5 minutos no máximo). Os links para copiar ficam sem isso.

Quando a principal é ocultada ou removida (pedido de remoção), as três chaves saem logo do `pictures` e o link passa a `404`: a privacidade vem primeiro. A seguinte **nunca passa a principal sozinha**, porque pode estar mal desfocada, ser de outra tomada ou simplesmente pior. A linha de `selections` fica, com `lost_at` preenchido e `published_at` a `NULL`, e o alvo aparece na lista «Sem foto principal» (`/admin/sem-principal`, e no fim da fila de moderação e do painel de remoções; `src/mains.ts`), com as outras fotos publicadas do mesmo alvo: do posto em geral para um posto, dessa tomada para uma tomada. Um moderador ou administrador escolhe uma e carrega em «Tornar principal» (`POST /admin/principal`, que usa o mesmo caminho do `PUT /api/v1/selections/{target}`). Sem escolha, o link fica `404`. Uma foto nova desse alvo, quando aprovada, preenche-o como a qualquer alvo sem principal; o mesmo faz a própria foto, se o moderador a mantiver.

A mesma página lista, em «Nunca tiveram foto principal», os alvos sem linha nenhuma em `selections` que têm fotos publicadas nos últimos 7 dias (o índice `photos_approved_at` limita a leitura), e as reservas abandonadas: sobretudo publicações diretas de antes das galerias, cuja cópia de 2048 px vinha do `hd.jpg` do Panoramax, que logo a seguir ao envio ainda não estava pronto. «Preencher» (`POST /admin/principal/preencher`) corre o `publishMain` da primeira foto aprovada de cada alvo, até 10 alvos preenchidos e 15 tentativas por pedido (os que falharam ficam no início da lista, e o clique seguinte começa depois deles), como a aprovação teria feito (uma foto de tomada preenche também o posto, que aparece na lista com ela, mas só para o «Preencher»). «Tornar principal» também os aceita e reserva o alvo antes das cópias, para dois moderadores não o preencherem ao mesmo tempo.

| URL (`pictures.ocarroeletrico.com`) | Devolve |
| --- | --- |
| `/EZC-AMD-00051.jpg` | Foto principal do posto (1024 px) |
| `/EZC-AMD-00051.thumb.jpg` | 400 px |
| `/EZC-AMD-00051.full.jpg` | 2048 px |
| `/PTTRKEVNT0000501.jpg` (e `.thumb.jpg`, `.full.jpg`) | Foto principal da tomada |

- **Sem query strings.** O R2 ignora-as, por isso cada tamanho tem a sua chave.
- **Galerias e metadados** ficam na API: `olhaoposto.ocarroeletrico.com/api/v1/stations/{id}`.
- **Lista das fotos principais:** `olhaoposto.ocarroeletrico.com/api/v1/main-photos`, com o autor, os três tamanhos, a página do posto e o id da foto no Panoramax.
- **No site postos (NAP dashboard):** as nossas fotos não são copiadas. O refresh lê o `main-photos` e o `photos.json` e põe no modelo da rede os links: o `pictures.*` das principais (com `?v=<id da foto>`) e a miniatura do nosso Panoramax das outras. Ao abrir um posto ou um local, o site pede também o `GET /api/v1/stations/{id}` e o `GET /api/v1/locations/{id}` ao vivo, por isso uma foto aprovada aparece em minutos, sem esperar pelo refresh. As do OSM e do Commons continuam copiadas para `postos.ocarroeletrico.com/photos/`.
- **Exportação completa:** `olhaoposto.ocarroeletrico.com/api/v1/photos.json`, todas as fotos publicadas (a galeria também, não só as principais), cada uma com a licença, o autor, o alvo, o posto e a sua posição, os tamanhos e o id no Panoramax. Em cache um dia; para quem reutiliza as fotos. Uma foto individual: `GET /api/v1/photos/{id}`.
- **Postos sem foto:** `GET /api/v1/stations?has_photo=false` (com `opc` e `municipality`) e a página `/postos/sem-foto`, ligada da página inicial e da página de envio. Um posto conta como sem foto enquanto o link estático dele der `404`.
- **Retirar uma foto:** `DELETE /api/v1/photos/{id}` (o autor, ou um moderador) usa o mesmo caminho dos pedidos de remoção (`removePhoto` em `src/takedown.ts`): o posto fica em «Sem foto principal» se perde a principal, e os pontos da foto deixam de contar.
- **Ligações entre os sites:** a página de cada posto aponta para o NAP dashboard (`postos.ocarroeletrico.com/?posto={código}`, só para postos que o NAP ainda publica), para o OpenStreetMap, para o Google Maps nas coordenadas do posto e, quando há foto principal, para ela no mapa do Panoramax (`/viewer?focus=map&map=19/{lat}/{lon}&pic={id}`).
- **Sem foto:** o R2 responde `404`, para cada app decidir o que mostrar.
- **Pré-visualização nas redes sociais:** a página de um posto com foto principal, a de um local com vista geral (e a página de crédito de cada foto) põe essa foto no `og:image`, com o autor e a licença no `og:image:alt`, e pede o cartão grande (`twitter:card` `summary_large_image`). Sem foto principal do próprio posto (só de uma tomada, ou um posto em construção), fica a mascote. As redes guardam a pré-visualização em cache, por isso, quando a principal muda, a antiga pode continuar a aparecer durante uns dias.
- **Cache:** Edge TTL de 30 dias e `404` nunca em cache na Cache Rule, sem query strings na chave ([`cloudflare.md`](cloudflare.md), secção 3).

**Página de crédito** (`/p/{photo_id}`, `/en/p/{photo_id}`; `src/photopage.ts`): a foto, o autor (`photos.credit`), a data (a da foto, ou a da aprovação), a licença CC BY-SA 4.0 com o link do texto, o posto ou a tomada que mostra, o texto de atribuição pronto a copiar e os links para a página do posto, para o Panoramax e para o pedido de remoção. Só existe para fotos publicadas de postos públicos: uma foto pendente, oculta ou retirada dá `404`. A foto principal vem de `pictures.*`; outra foto publicada vem do Panoramax. Vai para o `sitemap.xml` com a imagem e leva JSON-LD `ImageObject` (licença, autor, `acquireLicensePage`), para o Google Imagens mostrar a licença.

**Acrescentar ao OSM** (só na foto principal atual de um posto ou tomada, sem bot nem edição automática): o link abre o editor iD no elemento ligado ao posto (`osm_ref`) ou, se não houver ou se a foto for de uma tomada, no sítio do posto, e mostra a etiqueta `panoramax=<id>` para copiar. A página do posto mostra o mesmo no cartão «No OpenStreetMap» quando o posto tem foto principal: a etiqueta da principal do posto, com botão de copiar, e um botão para o iD (no elemento, ou no sítio com o aviso de que o posto ainda não está ligado). As fotos das tomadas ficam só na página de crédito. Numa foto de um local, o elemento é o do local (a área da estação ou o lugar do hub, `locations.osm_element`), nunca o do posto onde foi tirada; a página do local mostra a etiqueta da vista geral no mesmo cartão, com um botão para a área no iD. Num local desfeito nenhuma das duas páginas mostra a etiqueta.

## Chapas

A chapa de um carregador é a placa de características: modelo, número de série, tensão, corrente e potência nominais. Em inglês, *rating plate*. É uma foto com `kind = 'plate'` (migração `0019`), sempre do posto em geral (`evse_compact` nulo): um posto pode ter vários carregadores e o NAP não diz que tomada está em qual.

- **Envio:** na página de envio é a terceira escolha de «O que mostra esta foto?», ao lado de «Posto em geral» e das tomadas. Na API e no MCP, `kind: "plate"` no `meta` (ou no `submit_photo`), com `target` = o id do posto. Passa pela mesma moderação, desfocagem e Panoramax (etiqueta `OlhaOPosto|kind=plate`).
- **Nunca é principal:** o `publishMain`, o `chooseMain`, a fusão dos postos em construção e a lista de «Sem foto principal» só aceitam `kind = 'photo'`. Por isso não há link estático de uma chapa, e o princípio do URL estável fica igual.
- **Galeria:** a página do posto mostra-as em «Chapas», à parte das «Outras fotos»; a API e o MCP trazem-nas em `photos` com `kind: "plate"`, e o `photos.json` também. Várias por posto. Na página de moderação do posto têm secção própria e só se removem (com motivo: duplicada, qualidade fraca…).
- **Pontos:** contam como um alvo à parte das fotos do mesmo posto (a regra dos 30 dias e a primeira foto do alvo olham para o `kind`).

## Categorias das fotos

Uma foto tem uma categoria, que diz o que mostra e a que alvo pertence. A lista está em `src/categories.ts` (nome em pt e en, ícone, cor, nível do alvo e se pode ser principal), como os motivos de recusa em `src/reasons.ts`:

| Categoria | Alvo | Pode ser principal |
| --- | --- | --- |
| `posto` | o posto | Sim |
| `tomada` | a tomada (código EVSE); também o posto, se ele não tiver principal | Sim |
| `chapa` | o posto (ver *Chapas*) | Nunca |
| `local` | o hub ou a estação do posto (`location_id`), com a parte (`part`) | Só a vista geral (`overview`) |

A categoria **não é uma coluna**: vem das que já dizem onde a foto está. Um `location_id` preenchido é `local`, `kind = 'plate'` é `chapa`, um `evse_compact` preenchido é `tomada`, o resto é `posto`. Assim nada pode discordar, e uma categoria nova não obriga a reconstruir a tabela `photos` (o que gastaria escritas da D1; a migração `0024` só acrescenta colunas, sem escrever linhas). A API e o MCP trazem `category` em cada foto, ao lado do `kind`, e `location` e `part` numa foto do local.

**Uma foto do local** é do sítio todo: a vista geral, a entrada ou a sinalética. Fica no posto onde foi tirada (`station_id`), mas no Panoramax vai para a galeria do local, nunca para a do posto, com as etiquetas `OlhaOPosto|site` (o posto, que o visualizador e as fusões dos postos em construção leem) e `OlhaOPosto|location` (o local). Só se envia para o local do próprio posto (o hub, ou a estação). Nos pontos, o alvo é o local: a primeira foto de um local conta como a primeira de um posto, de qualquer posto dele, e a regra dos 30 dias vale para o local inteiro.

**Mover uma foto** (`src/move.ts`, `movePhoto`): um moderador muda a categoria ou o alvo de uma foto que está à espera, publicada ou oculta, com `PATCH /api/v1/photos/{id}` (`{"category", "target"}`, *scope* `photos:write`) ou a ferramenta MCP `move_photo`. Antes, uma foto na categoria errada era recusada com `wrong_station` e enviada outra vez. O que acontece:

- **Só dentro do mesmo sítio:** o mesmo posto, ou outro posto do mesmo local (`stations.location_id`). Uma foto de outro sítio continua a ser recusada com `wrong_station`. Um código de tomada que o NAP repete em vários postos resolve-se pelo posto da foto ou pelo seu local; se não der, a resposta é `409 ambiguous_target` com os postos candidatos.
- **As principais que deixa:** se a foto era a principal de um alvo que já não representa, as três cópias saem do R2, os URLs são purgados (ou vão para a `purge_queue`) e o alvo passa a «Sem foto principal», como numa remoção. Uma foto de tomada movida para outra tomada do mesmo posto continua a principal do posto. A D1 muda primeiro, numa só transação: se a recusar (o limite diário de escritas), nada muda e a resposta é `503 unavailable`. Se depois o R2 falhar, a resposta diz `storageError` e as cópias antigas continuam a mostrar esta foto até um moderador escolher a próxima principal, que escreve por cima das mesmas chaves.
- **As principais que ganha:** uma foto publicada passa a principal de um alvo novo que não tenha nenhuma, como numa aprovação (`publishMain`).
- **Panoramax:** as etiquetas `OlhaOPosto|site`, `OlhaOPosto|kind` e `osm|ref:EU:EVSE` mudam logo; o que falhar fica em `photo_moves` e o *cron* repete, por ordem, cada foto à espera da sua mudança anterior. Uma foto publicada que muda de galeria (outro posto, ou entre «Local» e o posto) passa para a nova no *cron* seguinte, até 6 horas depois, com outro id no Panoramax (*Galerias no Panoramax*, abaixo). Uma foto por aprovar ainda não está no Panoramax: vai logo para a galeria certa quando for aprovada.
- **Pontos:** ficam com a foto. O ranking soma as fotos publicadas, e as regras da primeira foto e dos 30 dias leem onde a foto está agora.
- **Registo:** cada mudança fica em `photo_moves`, aparece no histórico de decisões («Movida», com a categoria antes e depois) e o autor vê «Categoria corrigida para X» em «Os meus envios».

**No envio** (`/enviar`), a categoria é o passo 2, antes do posto: quatro cartões (Posto, Tomada, Chapa e, só depois de escolher um posto que faz parte de um local, Local), cada um com o ícone, o nome e a frase de `src/categories.ts`, sem escolha por omissão. O passo 3, «Ligar a», escolhe o posto como antes; com «Tomada», pede também a tomada. Por baixo, uma linha diz o que acontece à foto (se pode passar a principal, ou se nunca passa) e o link estático que ganha. O pedido ao Worker não mudou: o `upload.js` traduz a categoria nos campos `target` e `kind` de sempre.

**«Categoria errada?»** (`src/flags.ts`, migração `0028`): na página de crédito de cada foto, um visitante diz, sem conta, que a foto está na categoria errada e qual devia ser (`/categoria-errada?foto=`, `/en/wrong-category?foto=`; `POST /categoria-errada`). Contra abuso: mesma origem, o Turnstile (ação `category`), o limite por IP `FLAG_LIMIT` e uma só marca por foto em `photo_flags`: fica a primeira sugestão, e a mesma foto marcada outra vez não escreve nada. Não se guarda nada sobre quem enviou (só a foto, a categoria sugerida e a data). Os moderadores veem as marcas no fim da fila de moderação, com um botão para abrir o sítio em «Fotos de um local ou posto» e outro para fechar a marca (`POST /admin/categoria-errada`). Uma foto que já mudou para a categoria sugerida, ou que deixou de estar publicada, sai da lista sozinha.

**«Fotos de um local ou posto»** (`src/placephotos.ts`, `/admin/fotos?posto=` ou `?local=`, com um campo para o código; ligada na conta dos moderadores e em cada foto da fila): as fotos publicadas de um posto, ou de todos os postos de um local, numa coluna por categoria. Cada foto diz se é a principal de algum alvo. O moderador escolhe várias e move-as juntas (`POST /admin/fotos/mover`, mesma origem, até 10 de cada vez): para outra categoria, tomada, posto do mesmo local ou parte. Cada uma passa pelo `movePhoto`, que continua a recusar outro sítio; a página diz quantas mudaram e quantas não. Na coluna «Local», cada vista geral do local ativo que ainda não é a principal tem «Tornar principal do local» (`POST /admin/fotos/principal`, mesma origem, pelo `chooseMain`; o local vem da foto na D1): é a única página onde a principal de um local muda. A página de um local ativo leva o link escondido «Moderar as fotos deste local», que o `site.js` mostra aos moderadores, como na página do posto. Lê os postos do local pelos índices `stations_location` e `stations_area`, as fotos pelo `photos_station` (até 200), as tomadas pela chave primária de `evses` e as principais pelo `selections_station`.

**Na fila de moderação** (`/admin/fila`):

- Um filtro por categoria (`?categoria=posto|tomada|chapa|local`), com quantas fotos há à espera em cada uma.
- Cada foto traz a categoria escolhida pelo autor e, com «Tomada», a tomada. O moderador muda-as antes de aprovar; o quadro «O que muda» diz o efeito e o botão passa a «Mudar para X e aprovar». O `POST /admin/decidir` chama o `movePhoto` primeiro e só aprova se a mudança correr bem. Se o Panoramax falhar depois disso, a foto fica movida e na fila.
- Atalhos (`public/moderation.js`), na foto que tem o foco: 1 Posto, 2 Tomada, 3 Chapa, 4 Local.
- Num posto que faz parte de um local, a foto pode ir para outro posto do mesmo local: «Posto» para uma foto de posto ou de chapa, e as tomadas dos outros postos aparecem agrupadas por posto. O `movePhoto` recusa um posto de outro sítio (`other_place`).
- O `wrong_station` passa a ser só para fotos de outro sítio.
- A fila lê da D1 só as fotos à espera (o índice `photos_status_created`), os outros postos dos locais delas (o índice `stations_location`) e as tomadas desses postos (a chave primária de `evses` começa no `station_id`).

## Publicação e gestão de fotos

- **Publicação direta:** moderadores e administradores publicam logo no envio, com ou sem GPS. Contas `trusted` publicam logo quando o posto está `active` e a foto foi tirada a ≤300 m dele. Caso contrário (contributor, ou `trusted` sem GPS ou a >300 m) fica `pending` para a fila.
- **Trocar a principal:** `PUT /api/v1/selections/{target}` com `{ "photo": "<id>" }` (moderador ou administrador; sessão ou *token* `selections:write`) copia os 3 tamanhos por cima e faz *purge* da cache.
- **Aliases (re-key):** quando o NAP muda o código de um posto, o antigo fica `missing_from_nap`. Um moderador cria o alias em `/admin/postos-fora-do-nap`; o link antigo responde `301` para o novo. O alias corre as mesmas instruções da fusão de um posto em construção (`MERGE_SQL` em `src/merge.ts`, numa só transação com o alias em `src/aliases.ts`): as fotos, a galeria e os comentários passam para o novo posto (a galeria só quando o novo ainda não tem nenhuma; se tiver, fica onde está e o *cron* muda cada foto elegível para a dele, *Galerias no Panoramax*), e as principais das tomadas que o novo posto tem com o mesmo código também. O que fica no Panoramax (a etiqueta do posto, a galeria de cada foto) e a principal do posto, se o novo não tiver (sem linha em `selections`: uma principal perdida fica para um moderador), ficam para o *cron* (`src/construction.ts`, `src/relocate.ts`).
- **Motivo de recusa:** recusar uma foto na fila (`/admin/fila`) exige um motivo de uma lista fixa (`wrong_station`, `privacy`, `quality`, `duplicate`, `advertising`, `other`, em `src/reasons.ts`) e aceita uma nota curta. Guarda-se em `photos.refusal_reason`, `refusal_note` e `refused_by`. Uma remoção pelo painel `/admin/remocoes` guarda o motivo da denúncia convertido para a mesma lista, sem `refused_by`.
- **Os meus envios:** `/conta/envios` (`/en/account/uploads`), ligada da conta: as fotos do próprio autor, com miniatura (só dele), posto, data, estado (à espera, publicada, principal, recusada, removida, oculta) e o motivo em linguagem simples. Paginada, 20 por página.
- **Histórico de decisões:** `/admin/decisoes` (`/en/admin/decisions`), para moderadores: quem aprovou ou recusou fotos, quando e porquê, da mais recente para a mais antiga. As remoções por denúncia não entram (vivem no Panoramax).

## Pedidos de remoção

Assentam nas denúncias do próprio Panoramax (`src/takedown.ts`). O formulário `/report` (com Turnstile; o botão «Report» do nosso `/viewer` abre-o) cria a denúncia e oculta logo as nossas cópias. Os moderadores decidem no painel `/admin/remocoes`. Uma regra WAF só deixa passar as denúncias que vêm do Worker, e um *cron* de 6 em 6 horas (e o painel, ao abrir) repete as ocultações que falharam a meio. Uma principal oculta ou removida sai logo do `pictures` (*Links estáticos*, acima). Detalhe em [`cloudflare.md`](cloudflare.md), secção 4.

## Comentários

Texto livre de quem tem conta, sobre um posto do NAP (`src/comments.ts`, migração `0029`, tabelas `comments` e `comment_reports`). Aparecem no fim da página do posto e, os três mais recentes, no site postos, que os lê pela API (`GET /api/v1/stations/{id}/comments`).

- **Escrever** (`POST /comentarios`): só com sessão. Um visitante sem sessão vai para o login e volta à página. Texto simples até 1000 caracteres, escapado na página e com as quebras de linha pelo CSS. Nunca há links clicáveis. Até 10 por conta em 24 horas. Não há comentários em postos em construção, que se juntam a outro.
- **Moderação**: o primeiro comentário de cada conta fica `pending` até um moderador o publicar. Depois de um publicado, ou numa conta `trusted` ou acima, publicam logo. A página `/admin/comentarios` mostra os que esperam e os últimos publicados, e o sino conta os novos.
- **Denúncias** (`POST /comentarios/denunciar`): uma por conta e comentário. Com três de contas diferentes, o comentário fica `reported` (escondido) até um moderador o manter (apaga as denúncias) ou o esconder (`hidden`, definitivo). A denúncia de um moderador esconde logo.
- **Do autor**: «Os meus comentários» (`/conta/comentarios`) mostra todos, com o estado, e apaga-os: o texto sai logo (`deleted`), a linha um dia depois (o *cron* de 6 em 6 horas), para apagar não abrir lugar no limite diário. Apagar a conta apaga os comentários e as denúncias (`ON DELETE CASCADE`). Não se editam: apaga-se e escre-se de novo, para um texto publicado não mudar depois de moderado.
- **Junções e renomeações** de postos levam os comentários (`MERGE_SQL`). A API segue os ids antigos com `301`.
- **Custo na D1**: a página do posto e a API leem os comentários publicados desse posto pelo índice `comments_station`. A API passa pelo `memo` (5 minutos, apagado neste centro de dados a cada escrita). A lista de moderação e o sino leem só os abertos, pelo índice parcial `comments_open`. Escritas: no máximo 10 por conta e por dia.

## Pontos e ranking

- **Pontos**, só para fotos aprovadas e sempre para o autor da foto: +1 por foto, +3 pela primeira foto de um posto ou tomada, +2 quando a foto passa a principal no lugar de uma com mais de 12 meses. A mesma pessoa no mesmo alvo em 30 dias conta uma vez.
- **Só fotos publicadas contam:** uma foto ocultada ou retirada (pedido de remoção, batota) deixa de dar pontos sem se apagar nada.
- **Medalhas**, pelo total de sempre: bronze com 10 pontos, prata com 50, ouro com 200. Sem prémios.
- **Ranking:** `/ranking` (do mês e de sempre), em tabela, com o nome de crédito, a medalha, as fotos e os pontos; `/api/v1/ranking?period=month|all`. Quem sai do ranking na conta deixa de aparecer, e os pontos continuam a contar para si.

## Crédito

O crédito de uma foto é o nome de quem a enviou: por defeito o nome no OSM; se a pessoa escolher um **pseudónimo** («nome a mostrar», na conta), esse. Vai em todo o lado: nas páginas dos postos, no ranking, na API (`photos.credit`), na etiqueta `OlhaOPosto|author` do Panoramax (que o nosso servidor mostra como autor da foto, `infra.md`, «Autor das fotos no Panoramax») e no XMP das três cópias em `pictures`. O `uploader_id` fica sempre, para a moderação.

- **Regras** (`src/credit.ts`): de 2 a 40 caracteres depois de normalizar (NFC, espaços colapsados, sem caracteres de controlo nem invisíveis); letras, números, espaços e pontuação simples (`. , ' ’ ( ) ! ? & + _ -`); nada que pareça um link (`://`, `www.`, `palavra.palavra`); alguns nomes reservados (o do site, `admin`, `moderador`…).
- **Unicidade:** não pode ser igual ao nome OSM nem ao pseudónimo de outra conta, comparando sem acentos, maiúsculas, espaços nem pontuação (`João Silva` = `joao_silva`). O próprio nome OSM, noutra grafia, é da pessoa. Um índice único em `pseudonym_key` apanha dois pedidos ao mesmo tempo.
- **Uma mudança por dia** (24 horas desde a última, `pseudonym_changed_at`), contando também voltar ao nome OSM.
- **Mudar o crédito** escreve numa transação o nome novo em `users`, o `photos.credit` de todas as fotos da pessoa e as marcas do que falta refazer: `selections.credit_pending` (as cópias de cada foto principal) e `photos.author_tag_old` (a etiqueta no Panoramax). Um primeiro lote corre logo a seguir (`waitUntil`) e o *cron* de 6 em 6 horas continua até não haver marcas. As cópias reescrevem-se no próprio `pictures` (só o XMP muda, com escrita condicional pelo *etag*, para não pisar uma principal nova) e são purgadas (uma cópia que já não é um JPEG limpo não se reescreve: a principal sai, as três cópias são apagadas e purgadas, ou vão para a `purge_queue`, e o alvo passa a «Sem foto principal»; até a limpeza acabar a linha fica reservada, com `credit_pending = 1` e um só executor (`cleanup_at`/`cleanup_by`), para nenhuma principal nova escrever por cima); a etiqueta troca-se com um `PATCH /api/pictures/{id}` que apaga o valor antigo e o novo e acrescenta o novo, por isso repetir é inofensivo. As cópias que outras pessoas já fizeram ficam com o nome antigo, e o histórico de etiquetas do Panoramax guarda-o.

## Tokens de API

Na conta, cada pessoa cria *tokens* (até 5 ativos) com um nome, os âmbitos (`photos:write`; `selections:write` só para moderadores e administradores) e a validade (30, 90 ou 365 dias). O *token* aparece uma vez; a D1 guarda só o hash. Age como a conta, com o papel e os limites dela, lidos em cada pedido. O envio pela API é só `mode=clean`: o cliente manda as três fotos já desfocadas e sem EXIF, com as coordenadas e a data no JSON, e o Worker recusa ficheiros com metadados. Não passa pelo Turnstile.

## Servidor MCP

Servidor MCP remoto no mesmo Worker, em `/mcp`, com o nome `OlhaOPosto` e o transporte *Streamable HTTP*. Usa o `createMcpHandler` do Agents SDK da Cloudflare (`agents/mcp/server`, com o SDK v2 do MCP): sem estado, um servidor novo a cada pedido, sem Durable Object, porque nenhuma ferramenta guarda nada entre chamadas (o `McpAgent`, com Durable Object, está descontinuado pela Cloudflare). O SDK usa o `AsyncLocalStorage`, por isso o Worker tem a *flag* `nodejs_compat`.

As ferramentas (`src/mcp.ts`, descrições em inglês) chamam as mesmas funções que a API REST, para a validação, a licença, a moderação e os limites serem iguais para pessoas e para agentes. As respostas de fotos levam o crédito, a licença e a `attribution` pronta a colar; os erros das escritas são os códigos da API (`daily_limit`, `bad_photo`, `station_nearby`…), com uma explicação.

| Ferramenta | Faz | Precisa de |
| --- | --- | --- |
| `search_stations` | Por texto, por coordenadas e raio, ou só por filtros: operador (`opc`), concelho, `has_photo` (`searchStations`, `nearStations` e `filterStations`, como a API REST) | — |
| `get_station` | Posto (pelo id ou pelo código EVSE de uma tomada), tomadas, as fotos principais e o local | — |
| `get_location` | Um local (hub ou estação), as zonas e os postos ([Locais](#locais)) | — |
| `get_photo_link` | Link estático de um posto ou tomada num tamanho, com a atribuição; ou a página de envio, se ainda não há foto | — |
| `list_missing_photos` | Postos ativos, ou tomadas com código EVSE, sem foto, por concelho ou operador, para campanhas | — |
| `list_main_photos` | Todas as fotos principais (como `/api/v1/main-photos`), às páginas | — |
| `get_ranking` | O ranking do mês ou de sempre | — |
| `submit_photo` | Envio dos três tamanhos já limpos (base64 ou URL https), como o `POST /api/v1/photos` | `photos:write` |
| `set_primary_photo` | Escolher a foto principal de um posto, tomada ou local (uma vista geral publicada de um local ativo), como o `PUT /api/v1/selections/{target}` | `selections:write` e conta de moderador ou administrador |
| `get_photo` | Uma foto, como o `GET /api/v1/photos/{id}` (`getPhoto`) | — |
| `delete_photo` | Retirar uma foto, como o `DELETE /api/v1/photos/{id}` (`deletePhoto`): a própria, ou a de outra pessoa por um moderador, com motivo | `photos:write` |
| `move_photo` | Mudar a categoria ou o alvo de uma foto, como o `PATCH /api/v1/photos/{id}` (`movePhoto`, *Categorias das fotos*); só moderadores e administradores | `photos:write` |

**Quem chama** (`src/oauth.ts`, `src/mcpauth.ts`):

- **Ninguém**: as ferramentas de leitura funcionam, para qualquer assistente mostrar fotos de um posto. Uma chamada a uma ferramenta de escrita recebe o `401` com o `WWW-Authenticate` do OAuth, e o cliente inicia sessão e repete-a.
- **OAuth** (`@cloudflare/workers-oauth-provider`): metadados em `/.well-known/oauth-protected-resource/mcp` e `/.well-known/oauth-authorization-server`, registo dinâmico de clientes em `/oauth/register`, *tokens* em `/oauth/token`. A página de consentimento (`/oauth/authorize`) é nossa: pede o login OSM do site (volta lá depois), mostra o nome que a aplicação dá de si, para onde volta (com um aviso se for um programa local) e o que o agente vai poder fazer, com os âmbitos que o papel permite. A autorização guarda só a conta e os âmbitos escolhidos; o papel lê-se da D1 em cada pedido, como nos *tokens* de API, e um âmbito que o papel perdeu deixa logo de valer. *Tokens* de acesso de uma hora, renovados enquanto o agente for usado; 30 dias sem uso e caduca. As autorizações, os clientes e os *tokens* ficam no KV `OAUTH_KV` (com hash ou cifrados pelo próprio *provider*), não na D1. Na conta, «Agentes ligados» lista-as e desliga-as (`revokeGrant`), e o *cron* de 6 em 6 horas limpa o que expirou.
- **Um *token* de API** (`Authorization: Bearer oop_…`): o Worker confere-o como na API REST, com os mesmos âmbitos.

O deploy cria o KV se ainda não existir. Sem o KV ligado, o OAuth responde `503` e só funcionam a leitura e os *tokens* de API. O `/mcp` partilha o limite de pedidos da pesquisa (60 por minuto por IP) e os *endpoints* do OAuth o do login (10 por minuto).
