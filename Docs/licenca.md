# Licenças

O olh'o'posto tem duas licenças: uma para o código e outra para as fotos. O nome e a mascote ficam fora das duas.

## Código: MIT

O código deste repositório está sob a [licença MIT](../LICENSE), exceto a marca (ver abaixo). Qualquer pessoa pode usá-lo, alterá-lo e montar uma cópia do serviço, desde que mantenha o aviso de copyright e a licença.

Porquê a MIT: é a mesma licença do Panoramax (GeoVisio), o servidor onde ficam as fotos, por isso não há conflito entre as duas peças, e é a licença com menos atrito para quem quiser reutilizar o código (outras comunidades, operadores, o NAP dashboard).

## Fotos: CC BY-SA 4.0, com autorização para dados

As fotos enviadas pelo olh'o'posto ficam sob a [Creative Commons Atribuição-CompartilhaIgual 4.0 Internacional (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/deed.pt), no mesmo modelo do Panoramax da OSM França ([wiki](https://wiki.openstreetmap.org/wiki/FR:Panoramax)):

- **Fotos e derivados fotográficos** (recortes, tamanhos, versões desfocadas): CC BY-SA 4.0. É obrigatório dar crédito ao autor e partilhar os derivados sob a mesma licença.
- **Dados não fotográficos** tirados das fotos (por exemplo, o tipo de tomada, o operador ou a posição de um posto, para pôr no OpenStreetMap): o autor autoriza também a sua publicação sob **CC BY 4.0** ou **ODbL**. Sem esta autorização, a CC BY-SA sozinha não é compatível com a ODbL e as fotos não poderiam ser usadas para melhorar o OSM.

Quem envia uma foto aceita estas condições uma vez, ao entrar, e declara que é o autor da foto.

**Atribuição.** O autor e a licença vão nos metadados (XMP) das cópias públicas, que apontam para a página de crédito da foto (`/p/{photo_id}`); as cópias publicadas antes dessa página continuam a apontar para a página do posto.

Quem envia aceita também as [condições de utilização](https://olhaoposto.ocarroeletrico.com/condicoes) (`worker/src/terms.ts`), que repetem estas regras.

## Serviço alojado vs. licenças abertas

As licenças MIT (código) e CC BY-SA 4.0 (fotografias individuais) não cobrem o uso comercial gratuito da infraestrutura alojada (`olhaoposto.ocarroeletrico.com`, `pictures.ocarroeletrico.com`, `panoramax.ocarroeletrico.com`, `/api/v1`, `/mcp`, exports agregados e extração automatizada). O uso pessoal, académico sem fins comerciais e por associações sem fins lucrativos é gratuito; o consumo comercial da infraestrutura alojada requer licença comercial prévia ([ocarroeletrico.com/licenciamento/](https://ocarroeletrico.com/licenciamento/), `info@ocarroeletrico.com`), conforme as [condições de utilização](https://olhaoposto.ocarroeletrico.com/condicoes) e as [condições gerais do grupo](https://ocarroeletrico.com/condicoes/).

## Pistas do mapa «Caça aos Postos de Carregamento»

As pistas dos postos por confirmar (ids `CNF-…`: a posição, o nome e as notas) são trabalho de Alexandre Moleiro, do mapa [Caça aos Postos de Carregamento](https://umap.openstreetmap.fr/pt-pt/map/caca-aos-postos-de-carregamento_1386222). O mapa não indica uma licença: usamo-las com autorização dele, para os sites do grupo, incluindo a API pública e o MCP, com o nome e o link ao lado (`sourceCredit` na API). Não estão cobertas pelas licenças deste repositório nem pela das fotos: para outros usos, é preciso falar com ele. As fotos e os comentários que as pessoas deixam nessas páginas seguem as regras de sempre.

## Fontes: SIL Open Font License 1.1

O site usa a Inter, a Space Grotesk e a JetBrains Mono, alojadas no próprio Worker (`worker/public/fonts/`). Estão sob a [SIL Open Font License 1.1](https://openfontlicense.org/), e o texto da licença de cada uma vai ao lado dos ficheiros (`OFL-*.txt`), como a licença pede.

## Bibliotecas e modelo das páginas

A página de envio e o mapa da página inicial carregam bibliotecas de terceiros, que não estão no repositório: são `devDependencies` do `worker/` copiadas de `node_modules` para `worker/public/vendor/` no deploy (`worker/scripts/vendor.ts`), cada uma com a sua licença ao lado.

- **libheif** (`libheif-js`), para abrir fotos HEIC: [LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html). É servida como ficheiros separados e sem alterações, por isso pode ser trocada por outra versão, como a LGPL pede.
- **MediaPipe Tasks Vision** (`@mediapipe/tasks-vision`), para procurar caras: Apache-2.0.
- **Leaflet**, para o mapa: BSD-2-Clause. Os mosaicos do mapa são do OpenStreetMap (© contribuidores do OpenStreetMap, ODbL; mosaicos CC BY-SA 2.0), com a atribuição no próprio mapa.
- **MapLibre GL JS** (`maplibre-gl`), o mapa da página inicial: BSD-3-Clause.
- **PMTiles** (`pmtiles`), que lê o ficheiro do mapa base: BSD-3-Clause.
- **Protomaps basemaps** (`@protomaps/basemaps`), o estilo do mapa base: BSD-3-Clause. Os pacotes `pmtiles` e `@protomaps/basemaps` não trazem ficheiro de licença: o texto está em `worker/scripts/licences/` e é copiado para o lado de cada um. O mapa base em si é um extrato de Portugal do OpenStreetMap (© contribuidores do OpenStreetMap, ODbL), feito com o Protomaps, no nosso `maptiles.ocarroeletrico.com`, com a atribuição no próprio mapa.

O modelo de deteção de caras (BlazeFace, da Google) está em `worker/public/models/`, sob Apache-2.0, com a origem no `README.txt` ao lado.

## O nome e a imagem ficam de fora

As licenças cobrem o código e as fotos, não a marca. Não estão licenciados:

- o nome **olh'o'posto**, e os domínios em `ocarroeletrico.com`;
- a mascote **Pic** (a ficha Type 2 que fotografa), o ícone, o favicon e as imagens feitas com eles, em `Design/marca/` e nos desenhos dos mockups em `Design/`;
- as cópias desses ficheiros que o site serve (`worker/public/`: `pic-icon.svg`, favicons, ícones de app e `site.webmanifest`);
- as mascotes dos outros sites do grupo do O Carro Elétrico, em `brand/grupo/` e nas cópias de `worker/public/grupo/` (página `/grupo`), que são de cada um desses sites, e o logótipo do Panoramax (`pano.svg`), que é do projeto Panoramax.

Podes, e deves, usar o nome para dizer de onde vêm as fotos ou o código. Um fork ou uma obra derivada precisa de nome e de imagem próprios.

---

Isto é um resumo para facilitar a leitura; o que vale é o texto das licenças.
