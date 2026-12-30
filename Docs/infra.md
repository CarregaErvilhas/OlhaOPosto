# Infra — Panoramax do olh'o'posto no Zerops

**Em produção** em `https://panoramax.ocarroeletrico.com`, atrás da Cloudflare, federado na rede Panoramax (`api.panoramax.xyz`, instância `olhoposto`). Este é o sítio onde fica documentada a infraestrutura do servidor Panoramax. O resto do olh'o'posto (Worker, D1 e R2 `pictures`) é Cloudflare e está em [`cloudflare.md`](cloudflare.md). Porque é assim está em [`arquitetura.md`](arquitetura.md), secção *Porque o Panoramax*.

```
olh'o'posto (Worker) ──HTTPS + token──► Cloudflare (proxy) ──► balanceador L7 do Zerops ──► `pano`
                                                                                         ├─ api (gunicorn :5000)
                                                                                         └─ worker (picture-worker)
                                                                                              │        │
                                                                          `db` (PostgreSQL + PostGIS)  R2 `panoramax`
GitHub (push para main) ──webhook──► Zerops faz build + deploy do `pano`
```

Ficheiros:

| Ficheiro | O que faz |
| --- | --- |
| `zerops-import.yaml` | Cria os serviços `db` e `pano` no projeto |
| `zerops.yml` | Build e runtime do `pano` (setup `pano`) |
| `panoramax/requirements.in` | Versão do Panoramax (`geovisio==2.17.0`, do PyPI) |
| `panoramax/requirements.txt` | Lock gerado do `.in`: todas as dependências, com hashes |
| `panoramax/bootstrap_db.py` | Extensões, fuso e `session_replication_role` (só para a role dona), com o superuser |
| `panoramax/role.postgres.sql` | Cria (ou atualiza) a role DML-only `pano_app` usada pelo runtime |
| `panoramax/grant_app_role.py` | Aplica os privilégios DML-only da `pano_app` a cada deploy, com a role dona |
| `panoramax/run_with_db.py` | Injeta `DB_URL` (`app` ou `migrate`) e remove os URLs privilegiados do ambiente |
| `panoramax/service_account.py` | Cria a conta de serviço `OlhaOPosto` (não admin) e roda o token |
| `panoramax/wsgi.py` | Ponto de entrada do gunicorn: a API com a confiança nos proxies que serve aqui (secção 7) |
| `panoramax/noindex.py` | `X-Robots-Tag: noindex` em tudo menos nas fotos: o visualizador e a API não são para os motores de busca, mas o *sitemap* do olh'o'posto aponta para as fotos. Não há `Disallow` no `robots.txt`, que os impedia de ver o cabeçalho |
| `panoramax/trial_upload.sh`, `trial_batch.sh` | Envios de teste pela API, usados no ensaio (secção 9) |

---

## 1. Estado

| O quê | Onde |
| --- | --- |
| Projeto Zerops | `Panoramax`, core *Lightweight*, região `prg1` |
| Serviços | `pano` (Panoramax 2.17.0) e `db` (PostgreSQL 18, PostGIS 3.6.4) |
| Imagens | Bucket R2 `panoramax`, privado |
| Domínio | `panoramax.ocarroeletrico.com`: `AAAA` com proxy da Cloudflare, certificado do Zerops, *Access Policy* só para a Cloudflare |
| Federação | Ativa em `api.panoramax.xyz` (instância `olhoposto`); o *harvester* recolhe apenas metadados, as imagens ficam servidas por `panoramax.ocarroeletrico.com` |
| Deploy | Webhook do GitHub: cada push para `main` faz build e deploy |
| Contas | Conta de serviço `OlhaOPosto`, sem OAuth. O Worker envia com o token dela (`PANORAMAX_TOKEN`): cria as galerias (um *upload set* público por posto e por local), junta-lhes as fotos aprovadas, apaga fotos e trata as denúncias |

Próximos passos:

- [ ] Ponto 6 do ensaio: ler o consumo na GUI do Zerops e fazer a conta mensal (secção 9).

---

## 2. Serviços

| Serviço | Tipo | Função |
| --- | --- | --- |
| `pano` | `python@3.14`, Ubuntu | API do Panoramax (gunicorn, porta 5000) e o *worker* que processa as fotos, no mesmo container |
| `db` | `postgresql:single@18`, gerido pelo Zerops | Metadados, utilizadores, fila de processamento. PostGIS, `pg_trgm`, `uuid-ossp` |

### Versões

- **Panoramax 2.17.0**: a versão fixada em `panoramax/requirements.in`. O Panoramax não tem versões LTS; publica versões *minor* com migrações da BD. Os nomes das variáveis e comandos deste ficheiro foram confirmados no código da 2.17.0 (`geovisio/config_app.py`, `admin_cli/`), não só na documentação, que acompanha o `develop`.
- **Python 3.14**: a mais recente no Zerops, que só a oferece em Ubuntu. O changelog do Panoramax anuncia suporte ao 3.14, e as dependências binárias da 2.17.0 (pyexiv2, rtree, opendal, Pillow, psycopg, pydantic, timezonefinder) têm wheels `cp314` para glibc no PyPI.
- **Ubuntu, não Alpine**: o `pyexiv2` (o leitor de metadados EXIF/XMP de que o Panoramax depende) não tem wheels para musl, a libc do Alpine; no Alpine teria de ser compilado com o exiv2 de sistema. E o Python 3.14 do Zerops só existe em Ubuntu.
- **PostgreSQL 18, gerido pelo Zerops** (`postgresql:single@18`): backups e autoscaling são do Zerops. Atualizações *minor* não há: um serviço `single` fica na versão *minor* com que foi criado. É a versão mais recente que o Zerops oferece (passar para a 19 mais tarde obriga a recriar o serviço `db` e restaurar um dump). O PostGIS vem com o serviço.

As imagens não estão no Zerops: vão para o bucket R2 `panoramax` (originais em `permanent/`, tamanhos em `derivatives/`, envios a meio em `tmp/`).

### Recursos

| Serviço | mínimo | máximo | containers |
| --- | --- | --- | --- |
| `pano` | 1 CPU / 0,5 GB / 1 GB disco | 2 CPU / 2 GB / 5 GB | 1 a 2 |
| `db` | 1 CPU / 0,5 GB / 1 GB disco | 2 CPU / 0,5 GB / 5 GB | 1 (`single`) |

Tudo em CPU `SHARED`. O segundo container do `pano` só existe durante um deploy (rolling).

**A RAM do `db` é fixa (mínimo = máximo).** O Zerops deriva o `shared_buffers` da RAM, e mudar o `shared_buffers` obriga a reiniciar o PostgreSQL. Com RAM entre 0,25 e 1 GB, o autoscaling oscilava entre 0,25 e 0,5 GB a cada poucos minutos, e cada passo reiniciava a BD. O pool de ligações do Panoramax fica com as ligações mortas, o `/api/configuration` dá 500 até as descartar todas (1 a 2 minutos), e um health check nessa rota fazia o `pano` falhar e o site dar 502 (por isso o `healthCheck` usa o `/healthz`, secção 3). Para mudar a RAM, mudar o mínimo e o máximo juntos, na GUI (o `zcli` não mexe no scaling), e contar com um reinício.

O *Lightweight* inclui 100 GB/mês de tráfego de saída. Como as imagens do Panoramax passam pela API (secção 5), cada visualização não servida pela cache da Cloudflare conta — incluindo visualizações no catálogo federado (`api.panoramax.xyz`), que carrega as imagens diretamente de `panoramax.ocarroeletrico.com`. Os links estáticos `pictures.*` não passam por aqui, por isso não deve chegar ao limite.

---

## 3. Como corre o `pano`

**Build.** Não há nada a compilar. O build só entrega a pasta `panoramax/` (fica em `/var/www/panoramax`) e passa o `requirements.txt` para o *prepare* do runtime.

**Prepare (fica em cache).** Cria um venv em `/opt/venv`, instala o `geovisio` do PyPI e cria o utilizador `pano`, sem sudo, sem shell e sem pasta pessoal. Só volta a correr quando o `requirements.txt` ou os `prepareCommands` mudam.

- **venv:** o pip do sistema no Ubuntu 24.04 recusa instalar fora de um venv (PEP 668). Fica em `/opt/venv` e não na pasta pessoal do `zerops`: o Ubuntu cria as pastas pessoais com `0750`, e o `pano` não conseguiria chegar ao venv.
- **Lock:** o `requirements.txt` é gerado do `requirements.in` com o `uv` (`uv pip compile`, comando no topo do ficheiro), para Linux x86_64 e Python 3.14, com hashes de todas as dependências. O pip instala com `--require-hashes`: um pacote trocado no PyPI faz falhar o prepare. Gerar no Mac sem `--python-platform` dá markers e pacotes errados.

**Init (cada vez que um container arranca, antes dos processos):**

1. `bootstrap_db.py`, com o superuser do `db`:
   - cria `postgis`, `pg_trgm` e `uuid-ossp` (o PostGIS não é uma extensão *trusted*, por isso o dono da BD não o pode criar);
   - falha se o PostGIS for anterior a 3.4;
   - dá à role dona (`PANO_DB_MIGRATE_USER`, `${db_user}`) `SET ON PARAMETER session_replication_role` (algumas migrações usam-no para acelerar; sem isto funcionam, mas mais devagar) e revoga-o da `pano_app` se a role já existir;
   - põe a BD em UTC (o Panoramax recusa arrancar noutro fuso).
2. `run_with_db.py migrate /opt/venv/bin/panoramax_backend db upgrade`, com a role dona (`PANO_DB_MIGRATE_URL`, já sem o superuser nem `DB_APP_URL`): aplica as migrações que faltarem.
3. `grant_app_role.py`, com a role dona (`PANO_DB_MIGRATE_URL`, já sem o superuser nem `DB_APP_URL`): aplica de forma idempotente os privilégios DML-only da `pano_app` sobre as tabelas, vistas e sequências do schema `public` (incluindo as criadas por novas migrações do Panoramax).

Se qualquer passo dos `initCommands` falhar antes de fazer commit, o *readiness check* chumba e a versão anterior continua a servir. **Mas uma migração que já fez commit não se desfaz:** se a API nova falhar depois (variável errada, wheel em falta, timeout de 240 s), o Zerops mantém a versão anterior a servir sobre um schema que ela não conhece. E mesmo num deploy que corre bem, as migrações correm enquanto o container antigo ainda serve, por isso uma migração que mude ou apague colunas parte a versão antiga durante esse minuto. Em subidas do Panoramax com migrações, ver a secção 8.

**Processos (`startCommands`, como `pano`, sem superuser nem role dona):**

Os comandos correm através de `panoramax/run_with_db.py app`, depois de `env -u PANO_DB_SUPERUSER_URL -u PANO_DB_MIGRATE_URL`: o wrapper injeta `DB_URL` a partir da variável secreta `DB_APP_URL` (role `pano_app`) e remove `DB_APP_URL`, `PANO_DB_MIGRATE_URL` e `PANO_DB_SUPERUSER_URL` do ambiente do processo.

- `api`: `gunicorn wsgi:app` (`panoramax/wsgi.py`, que embrulha o `geovisio:create_api()`) com 2 workers × 4 threads.
- `worker`: `panoramax_backend picture-worker`. Gera os tamanhos, lê os metadados e corre o cron diário de estatísticas. Por isso a API tem `PICTURE_PROCESS_THREADS_LIMIT=0`: não processa fotos dentro do pedido.

**Cron (`crontab`, de hora a hora, num só container, como `pano`):** `panoramax_backend db refresh` atualiza a grelha agregada (`pictures_aggregate_grid`, tabela regular na 2.17.0 — já não é uma *materialized view*), que é o que o mapa mostra nos zooms 0 a 6. O Panoramax não a atualiza sozinho. O `crontab` não aceita `user:`, por isso o comando passa para o `pano` com `sudo --preserve-env`, já sem o superuser nem a role dona, com `HOME=/tmp` e `run_with_db.py app` (DML puro). Do zoom 7 para cima as fotos aparecem como pontos, por uma alteração nossa (secção seguinte).

### Privilégios da base de dados

Os processos em runtime (`api`, `worker` e `crontab`) ligam à BD com a **`pano_app`**, uma role **só com DML** (mais `TEMP` para tabelas temporárias `ON COMMIT DROP`), e não com o utilizador principal do serviço `db`. O DDL (extensões, migrações, grants) corre apenas nos `initCommands`, antes de os processos arrancarem.

| Etapa | Role | Variável | Para quê |
| --- | --- | --- | --- |
| `bootstrap_db.py` (`initCommands`) | superuser do `db` | `PANO_DB_SUPERUSER_URL` | extensões, fuso UTC, `session_replication_role` só para a role dona (e `REVOKE` na `pano_app`) |
| `db upgrade` (`initCommands`) | dona (`${db_user}`) | `PANO_DB_MIGRATE_URL` | migrações (`yoyo`) |
| `grant_app_role.py` (`initCommands`) | dona (`${db_user}`) | `PANO_DB_MIGRATE_URL` | aplica privilégios idempotentes à `pano_app` |
| `api`, `worker`, `crontab` (`pano`) | `pano_app` | `DB_APP_URL` (injetada como `DB_URL`) | pedidos, processamento, `db refresh` incremental |

O que a `pano_app` pode (`panoramax/role.postgres.sql` + `panoramax/grant_app_role.py`, que corre a cada deploy):

- `CONNECT` e `TEMP` na base de dados (`TEMP` é obrigatório porque o `geovisio` cria `tmp_duplicates` `ON COMMIT DROP` em `pg_temp_*` ao tratar duplicados);
- `USAGE` no schema `public` (sem `CREATE`);
- `SELECT`, `INSERT`, `UPDATE`, `DELETE` nas tabelas de domínio em `public` pertencentes à role dona;
- `SELECT` em vistas e vistas materializadas;
- `USAGE` e `SELECT` em sequências;
- **nada** em tabelas/sequências internas do `yoyo` (`_yoyo_*`, `yoyo_lock`), sem `TRUNCATE`, `TRIGGER` ou `REFERENCES`, sem `SUPERUSER`/`CREATEDB`/`CREATEROLE`/`REPLICATION`/`BYPASSRLS` e sem `SET ON PARAMETER session_replication_role`.

Porquê `DB_CHECK_SCHEMA: "false"`: os `initCommands` já correm `panoramax_backend db upgrade` (que chama `update_db_schema(..., force=True)` independentemente desta variável) antes de qualquer processo arrancar. Desligá-la em runtime evita os probes DDL do `yoyo` (`yoyo_tmp_*`, `yoyo_lock`) no arranque da API e do worker.

**Operações que continuam a precisar da role dona:** `panoramax_backend db upgrade`, `panoramax_backend db refresh --full` (faz `TRUNCATE` e recria o índice da grelha) e a substituição em massa de `excluded_areas` pela API de admin (faz `DROP`/`CREATE INDEX`, não usada pelo olh'o'posto).

**O que isto não fecha.** Quem conseguir executar código na API ou no `worker` continua a poder ler e reescrever os dados da aplicação com a `pano_app`. O ganho é impedir DDL/drop de schema, acesso às tabelas do `yoyo` e escalada através de `session_replication_role`, mantendo `PANO_DB_SUPERUSER_URL` e `PANO_DB_MIGRATE_URL` fora do ambiente e de `/proc/<pid>/environ` dos processos `pano`.

#### Criar a role `pano_app` (ou rodar a palavra-passe)

**Em mudanças que ativem a `pano_app` no `zerops.yml`, cria a role e a variável secreta `DB_APP_URL` no Zerops antes de fazer merge** (o merge dispara o webhook de deploy; se faltar a variável, o `readinessCheck` chumba de forma segura e mantém o container anterior a servir). Adicionar `DB_APP_URL` antes do merge não afeta o serviço em execução.

Com a VPN ligada (`zcli vpn up -P <project-id>`) e `psql` 15 ou mais recente, por causa do `\getenv` (nunca imprimir nem colar palavras-passe em chats ou ficheiros):

1. Lê os detalhes de ligação da role dona na consola do serviço `db` (`host` resolvido pela VPN e porta `5432`):

   ```bash
   APP_PW=$(openssl rand -base64 36 | tr -d '/+=\n' | cut -c1-40) && export APP_PW
   psql -h <host> -p 5432 -U <dono> -d <nome-da-bd> -v ON_ERROR_STOP=1 -f panoramax/role.postgres.sql
   ```

   O `psql` pede a palavra-passe da role dona, e o *script* lê a da `pano_app` da variável `APP_PW`. Nenhuma vai nos argumentos do comando, que outros utilizadores da máquina podem ver na lista de processos.

   Se o `CREATE ROLE` der `permission denied` (falta `CREATEROLE`), repete com o utilizador `superUser` do serviço `db`. Nota: com `log_statement = ddl` ou `all`, o Postgres regista a palavra-passe em claro no log do `db`; nesse caso, roda-a a seguir com `\password pano_app` no `psql` e atualiza `APP_PW` (`read -rs APP_PW`) antes do passo 2, que faz a codificação para o URL e garante que `DB_APP_URL` usa a palavra-passe final.

2. Codifica a palavra-passe (caso tenha caracteres reservados em URLs, como `/` ou `@`), monta o `DB_APP_URL` (host interno `db`, porta `5432`, nunca o pgBouncer `6432`) e guarda-o no serviço `pano` como variável secreta `DB_APP_URL` (consola → `pano` → *Environment variables* → *Secret*):

   ```bash
   APP_PW_ENC=$(APP_PW="$APP_PW" python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["APP_PW"], safe=""))')
   DB_APP_URL="postgresql://pano_app:${APP_PW_ENC}@db:5432/<nome-da-bd>"
   ```

   Depois de copiar para o Zerops, limpa as variáveis da shell: `unset APP_PW APP_PW_ENC DB_APP_URL`.

3. Faz deploy (merge para `main` ou deploy na consola) para correr os três `initCommands` e arrancar `api` e `worker` como `pano_app`.

   **Para rodar a palavra-passe com o serviço a correr:** a mudança vale logo que o *script* corre, e o container em execução deixa de conseguir abrir ligações novas até ao deploy. Escolhe uma hora calma, gera a `APP_PW`, guarda primeiro o novo `DB_APP_URL` no Zerops (passo 2; não afeta o container em execução), e só depois corre o *script* do passo 1 e faz logo o deploy. Se o deploy falhar, repete-o: o container antigo não recupera sozinho. Em alternativa, volta a pôr a palavra-passe anterior na role com `\password pano_app` e no `DB_APP_URL`.

4. Verifica no container (`ssh pano.zerops`) e no `psql`:

   ```bash
   # nenhum processo gunicorn/panoramax_backend pode ter os URLs privilegiados
   for p in $(pgrep -f 'gunicorn|picture-worker'); do
     if vars=$(sudo sh -c 'tr "\0" "\n" < "$1"' _ "/proc/$p/environ"); then
       printf '%s: %s\n' "$p" "$(printf '%s\n' "$vars" | cut -d= -f1 | grep -cE '^(PANO_DB_SUPERUSER_URL|PANO_DB_MIGRATE_URL|DB_APP_URL)$' || true)"
     else
       echo "$p: não foi possível ler /proc/$p/environ" >&2
     fi
   done   # 0 em cada PID
   ```

   ```sql
   SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1;
   ```

   As ligações do runtime devem aparecer como `pano_app`.

5. **Reverter** (regressar à role dona): o mais simples é fazer `git revert` do commit que ativou a `pano_app` e fazer deploy. À mão, no `zerops.yml`, repõe `DB_URL: ${db_connectionString}`, **mantém `PANO_DB_MIGRATE_USER: ${db_user}`** (exigido pelo `bootstrap_db.py`), retira `PANO_DB_MIGRATE_URL`, `PANO_DB_APP_USER`, `DB_CHECK_SCHEMA`, o `grant_app_role.py`, o `run_with_db.py`, o `-u PANO_DB_MIGRATE_URL` e o `-u DB_APP_URL`. Remove a variável secreta `DB_APP_URL` no Zerops. Para apagar a role: `REASSIGN OWNED BY pano_app TO <dono>; DROP OWNED BY pano_app; DROP ROLE pano_app`.

### Mapa: fotos num só ponto

**O problema.** O Panoramax foi feito para sequências de rua: do zoom 7 ao 14 desenha cada sequência como uma linha, e as fotos como pontos só a partir do 15 (o visualizador deixa-as com raio 0 até ~16,5). Cada sequência do olh'o'posto é a galeria de um posto ou de um local, com as fotos todas no mesmo ponto (`arquitetura.md`, *Galerias no Panoramax*), por isso não tem linha. Sem alteração, o mapa não mostrava nada entre o zoom 7 e o ~16,5.

**O que mudámos** (`panoramax/map_override.py`, chamado pelo `wsgi.py`):

- **Tiles:** o `ZOOM_PICTURES` do geovisio passa de 15 para 7, e os tiles levam a camada `pictures` a partir do zoom 7. Os filtros de visibilidade são os do geovisio: as fotos à espera de moderação continuam de fora.
- **`style.json`:** o mesmo `ZOOM_PICTURES` dá o `maxzoom` da fonte dos tiles, que volta a ser 15. Com 7, o MapLibre esticava os tiles do zoom 7 até à rua e os pontos ficavam até ~76 m ao lado.
- **`/viewer`:** é o nosso `panoramax/templates/viewer.html`, uma cópia do do geovisio (`viewer.upstream.html`) com as nossas mudanças. O visualizador fica fixo na versão do `panoramax/viewer/package.json`, em vez do `@~4` que mudava sozinho no CDN, e é carregado do bundle da v5 (`build/cjs/index.js`; o `build/index.js` da v4 é agora a página de demonstração e o `build/index.css` já não existe). O metacatalogo vem desligado, para o mapa mostrar só a nossa API. Um *script* põe a opacidade e o raio da camada das fotos visíveis a partir do zoom 7. Outro faz o botão «Report» abrir o formulário de remoção do olh'o'posto, porque a regra WAF bloqueia o `POST /api/reports` do visualizador (`Docs/cloudflare.md`, *Pedidos de remoção*). Um terceiro junta, ao lado do iD e do JOSM, botões para o posto da foto no olh'o'posto e no postos.ocarroeletrico.com: lê a etiqueta `OlhaOPosto|site` e pergunta à API do olh'o'posto o código NAP, e o do postos só aparece em postos ativos no NAP (a mesma regra da página do posto). Fotos sem a etiqueta ficam sem os botões. Um quarto esconde os separadores «Camera» e «Quality» e os blocos com o mesmo nome no resumo: o Worker tira o EXIF antes do envio, por isso a câmara aparece toda com «?» e a nota de qualidade dava E a todas as fotos (sem precisão do GPS nem distância focal, o visualizador conta o que falta como a pior nota). Os separadores ficam escondidos, não removidos, porque o visualizador abre as Tags pelo índice (4). O `/viewer` vai com `max-age=0`, para um deploy chegar logo aos browsers.

O `apply()` confirma primeiro tudo aquilo de que depende e só depois muda o que for preciso, tudo de uma vez. Se alguma coisa não bater em produção, o `pano` arranca na mesma, com o Panoramax sem alterações, e o registo da `api` diz `map_override not applied` e o porquê.

**O teste de drift.** O job `panoramax` do `checks.yml` corre em todos os PRs (`panoramax/tests/`), com o geovisio do `requirements.txt` e o visualizador do `package.json`. É assim que um PR do Dependabot que parta isto falha antes do merge. Sem base de dados, verifica:

- que o geovisio ainda tem o que o `map_override.py` usa (o `ZOOM_PICTURES`, o `get_style_json`, o `_get_query`, a rota `/viewer`);
- que os tiles dos zooms 7 a 15 levam as fotos e que os anónimos só veem as públicas;
- o `maxzoom` 15 do `style.json`, e que o `/viewer` é o nosso, com a versão fixada;
- que o `viewer.html` do geovisio não mudou desde a nossa cópia;
- num Chromium, com o visualizador do CDN: uma foto de teste (`tests/fixtures/picture.mvt`) aparece como ponto visível ao zoom 10 (laranja na v4, roxo na v5).

**Quando falha:** a mensagem diz o que deixou de bater e o que fazer.

- Se for o **`viewer.html` do geovisio**: passar a mudança para a nossa cópia e copiar o novo para o `viewer.upstream.html`.
- Se for o **visualizador**: confirmar primeiro se o bundle ainda carrega do CDN (o caminho muda entre versões); depois, os nomes de que o *script* depende são `viewer.map` e as camadas `geovisio…_pictures`. Ajustar o `templates/viewer.html`.
- Se for o **geovisio**: ver no `web/map.py` novo como se escolhem as camadas por zoom e ajustar o `map_override.py`.
- Se o Panoramax passar a desenhar as fotos soltas sozinho: retirar a parte que já não for precisa.

Correr os testes à mão: `pip install -r requirements.txt -r requirements-test.txt`, `python -m playwright install chromium` e `python -m pytest tests` dentro de `panoramax/`. No macOS, o `pyexiv2` do PyPI não carrega; os testes não o usam, por isso basta um módulo `pyexiv2` vazio no `PYTHONPATH`. O `tests/make_fixture.py` refaz o tile de teste.

### Autor das fotos no Panoramax

**O problema.** O geovisio dá como produtor de cada foto a conta que a enviou (`providers` e `geovisio:producer` no STAC), e o visualizador mostra-o como «Author». Todas as fotos do olh'o'posto entram pela conta de serviço, por isso todas apareciam como sendo da `OlhaOPosto`, e não de quem as tirou. A CC BY-SA pede o crédito ao autor.

**O que mudámos** (`panoramax/author_override.py`, chamado pelo `wsgi.py`): o item STAC de uma foto com a etiqueta `OlhaOPosto|author` passa a ter esse nome como único produtor, em `providers` e em `geovisio:producer`. Lê-se a cada pedido, por isso vale para as fotos já enviadas e segue as mudanças de crédito, que o Worker escreve nessa etiqueta (`arquitetura.md`, *Crédito*). Não se usa o EXIF `Artist`, que o geovisio também lista como produtor: fica gravado no envio e um pseudónimo posterior deixaria lá o nome antigo. Fotos sem a etiqueta ficam como no Panoramax. As sequências (`/api/collections`) continuam com a conta: cada uma é a galeria de um sítio, com fotos de vários autores.

Como no mapa: o `apply()` confirma primeiro as suposições (o `dbPictureToStacItem` e as três rotas que o chamam: os itens de uma coleção, uma foto e a pesquisa); se não baterem, o `pano` arranca com o Panoramax sem alterações e o registo diz `author_override not applied`. O teste de drift (`tests/test_author_override.py`) corre no mesmo job e falha também se o geovisio deixar de pôr a conta como produtor, caso em que o módulo pode já não fazer falta.

Os `startCommands` correm em bash (visto no primeiro deploy): o `geovisio:create_api()` sem aspas dava `syntax error near unexpected token '('`. Caracteres especiais do shell vão entre aspas simples.

**Verificações**, as duas sem autenticação:

- `readinessCheck` (só no deploy) em `/api/configuration`, que lê a BD: o container novo só recebe tráfego quando a API lhe chega.
- `healthCheck` (*liveness*, sempre) em `/healthz`, que o `panoramax/liveness.py` responde antes do Flask, sem tocar na BD. Só diz que o gunicorn responde: com a BD em baixo a API continua a dar erros, e se os pedidos presos à espera dela ocuparem os *threads* todos, o `/healthz` também espera.

---

## 4. Configuração

Variáveis no `zerops.yml` (não secretas) e no Zerops (secretas). As do Panoramax estão em [settings](https://docs.panoramax.fr/backend/install/settings/); confirmei os nomes no código da 2.17.0 (`geovisio/config_app.py`).

| Variável | Valor | Porquê |
| --- | --- | --- |
| `PANO_DB_MIGRATE_URL` | `${db_connectionString}` (porta 5432) | Role dona, só nos `initCommands`; removida dos processos com `env -u`. Não usar o pgBouncer (6432): o Panoramax manda `-c statement_timeout` na ligação, que o pgBouncer recusa |
| `DB_APP_URL` | **secreta**, ver secção 6 | Role `pano_app` (DML-only, porta 5432), injetada como `DB_URL` pelo `run_with_db.py app` |
| `PANO_DB_SUPERUSER_URL` | superuser do `db` | Só para o `bootstrap_db.py`; tirada dos processos com `env -u` |
| `PANO_DB_MIGRATE_USER` | `${db_user}` | Role dona que recebe `SET ON PARAMETER session_replication_role` |
| `PANO_DB_APP_USER` | `pano_app` | Role do runtime (recebe grants DML-only no `grant_app_role.py` e perde `session_replication_role`) |
| `DB_CHECK_SCHEMA` | `false` | As migrações correm sempre antes nos `initCommands`; evita probes DDL do `yoyo` no arranque da API e do worker |
| `DB_MAX_CNX` | `5` | Por processo gunicorn; a BD tem 0,5 GB |
| `FS_URL` | **secreta**, ver secção 6 | Bucket R2 `panoramax` |
| `FLASK_SECRET_KEY` | **secreta**, gerada no import | Sessões e tokens JWT. Trocá-la invalida o token da conta de serviço |
| `API_SUMMARY` | nome, descrição, cobertura, cor, email | O que aparece no `/api/configuration` e na federação |
| `API_WEBSITE_URL` | `false` | Não há site Panoramax à parte; a API serve o seu visualizador em `/` |
| `API_PICTURES_LICENSE_SPDX_ID` / `_URL` | `CC-BY-SA-4.0` | Licença do servidor ([`licenca.md`](licenca.md)) |
| `API_REGISTRATION_IS_OPEN` | `false` | Ninguém cria conta |
| `API_FORCE_AUTH_ON_UPLOAD` | `true` | Só com token se envia |
| `API_DEFAULT_PICTURE_VISIBILITY` | `owner-only` | Só fica público o que o olh'o'posto torna público: as galerias são criadas públicas, e uma foto só chega lá depois de aprovada |
| `PICTURE_PROCESS_THREADS_LIMIT` | `0` | O processamento é do `worker` |
| `PICTURE_PROCESS_DERIVATES_STRATEGY` | `PREPROCESS` | Gera os tamanhos logo ao receber (são poucas fotos e evita latência na primeira visualização) |
| `PICTURE_PROCESS_DEFAULT_DERIVATIVES_JPEG_QUALITY` | `90` | Qualidade do `sd.jpg` (2048 px de largura), que o visualizador mostra em ligações lentas. A omissão do Panoramax é 75. O `thumb.jpg` fica sempre em 75, fixo no código. Só vale para as fotos processadas a seguir (abaixo) |
| `INFRA_NB_PROXIES` | Não definida | A confiança nos proxies é do `panoramax/wsgi.py` (secção 7, «Proxies») |

**Refazer os tamanhos das fotos que já lá estão.** Mudar a qualidade não mexe nos ficheiros já gerados. `POST /api/collections/<id da sequência>/prepare`, com o token da conta de serviço, põe na fila do `worker` todas as fotos dessa galeria: volta a gerar o `sd.jpg` e o `thumb.jpg` a partir do original, com os mesmos ids e URLs, e as fotos continuam visíveis entretanto. A cache da Cloudflare serve o ficheiro antigo até expirar.

### Configuração gravada na BD

No primeiro arranque, o Panoramax grava `API_DEFAULT_PICTURE_VISIBILITY` (e a edição colaborativa de metadados) na tabela `configurations`. Depois disso, **mudar a variável não tem efeito**: só um aviso no log. Para mudar, é um `UPDATE configurations SET default_visibility = …` na BD.

### Contas: sem OAuth, e a conta de serviço não é admin

**Sem OAuth nenhum.** O `/api/configuration` mostra `auth.enabled: false`, e as rotas `/api/auth/*` respondem 501: ninguém entra pela web, nem por engano. Não há app OAuth no OSM para manter. Por isso também não há interface de admin web do Panoramax: a moderação é a do olh'o'posto, e a manutenção faz-se pela API e pela CLI (ver *Acesso de admin*, abaixo).

Há duas contas:

| Conta | Papel | Para quê |
| --- | --- | --- |
| Conta por omissão (criada pela migração inicial) | `admin` | Manutenção à mão. O token não sai do container |
| `OlhaOPosto` | `user` | Envios do olh'o'posto. O token vai para o Worker |

A `OlhaOPosto` não é admin de propósito. Pode enviar fotos e mudar a visibilidade das suas, que é tudo o que o olh'o'posto faz. Se o token vazar, quem o tiver não consegue mudar papéis nem tratar denúncias como admin. **Mas isso não protege as fotos:** são todas da `OlhaOPosto`, por isso quem tiver o token pode apagá-las, escondê-las ou torná-las públicas sem moderação. Uma fuga do token apanha as fotos todas.

O Panoramax não tem comando para criar uma conta sem login, por isso o `panoramax/service_account.py` faz o mesmo que a rota de tokens: cria a conta com papel `user` (se não existir), apaga **todos** os tokens da conta, acrescenta uma linha nova a `tokens` e assina o JWT com a função do próprio Panoramax. Recusa correr sobre a conta por omissão ou sobre um admin.

Porquê apagar todos: qualquer token de uma conta lista os outros (`GET /api/users/me/tokens`) e tira-lhes o JWT (`GET /api/users/me/tokens/<id>`). Quem tiver um token tem todos. Além disso, o trigger `generate_default_token_trg` do Panoramax cria um `default token` em cada conta nova, que nunca é mostrado. Cada execução do script é por isso uma rotação: o token antigo do Worker deixa de funcionar assim que a transação termina.

```bash
# no container (secção 9, «Acesso ao container»)
cd /var/www && /opt/venv/bin/python panoramax/service_account.py
```

O JWT sai na última linha. Vai direto para o `npm run remote -- secret put PANORAMAX_TOKEN` do Worker (o container não tem `wrangler`; ver [`cloudflare.md`](cloudflare.md), secção 4), ou, enquanto o Worker não enviar fotos, para o gestor de passwords. Nunca para um chat, um ficheiro ou um log: quem o tiver controla todas as fotos.

O JWT não expira. Para o **revogar** sem criar outro, apagam-se todos os tokens da conta, nunca só uma linha:

```sql
DELETE FROM tokens WHERE account_id = (SELECT id FROM accounts WHERE name = 'OlhaOPosto');
```

Para revogar e emitir um novo, basta voltar a correr o script. Trocar o `FLASK_SECRET_KEY` invalida todos os tokens do servidor de uma vez.

**Crédito por foto (ponto 5 do ensaio):** o Panoramax dá como produtor a conta que envia (`OlhaOPosto`). O autor vai na etiqueta `OlhaOPosto|author=`, e o `author_override.py` põe-no como produtor no STAC (secção 3, «Autor das fotos no Panoramax»). Fora do Panoramax, o crédito está no olh'o'posto e no XMP das cópias em `pictures.*` (`arquitetura.md`, *Links estáticos*).

### Acesso de admin

A conta por omissão é `admin`. O token dela tira-se no container e usa-se **só pela VPN**, para não andar pela internet:

```bash
/opt/venv/bin/python /var/www/panoramax/run_with_db.py app /opt/venv/bin/panoramax_backend default-account-token get
```

Com ele, o Swagger em `http://pano.zerops:5000/api/docs/swagger` (*Authorize*, Bearer) dá a API toda: denúncias (`/api/reports`), áreas excluídas, visibilidade, apagar fotos e coleções. Na CLI há ainda `user`, `cleanup`, `db refresh` e `sequences reorder`. O token de admin não expira; se vazar, o único corte é trocar o `FLASK_SECRET_KEY`, que invalida todos os tokens do servidor, incluindo o da `OlhaOPosto`.

---

## 5. Armazenamento no R2

O Panoramax 2.17 acede ao armazenamento pelo OpenDAL. Um `FS_URL` `s3://` dá-lhe um bucket com três pastas (`tmp/`, `permanent/`, `derivatives/`):

```
s3://<access-key-id>:<secret-access-key>@panoramax/data?endpoint_url=https://<account-id>.r2.cloudflarestorage.com&region=auto
```

- Sem `acl=` no URL, o OpenDAL não manda ACL. Isso resolve o ponto do ensaio "o R2 não suporta ACL": com este URL, nem são pedidas.
- As chaves do R2 são hexadecimais, por isso podem ir no URL sem codificação.
- O prefixo `/data` evita a raiz do bucket (com `/` o Panoramax gera caminhos `//tmp/`).

**O que se cria na Cloudflare:**

1. Bucket R2 `panoramax`, **privado** (sem domínio público nem `r2.dev`).
2. Token R2 com **Object Read & Write só nesse bucket**. Dá o *Access Key ID* e o *Secret Access Key*.

**Porque as imagens passam pela API, e não por um domínio público do bucket.** O Panoramax aceita `API_PERMANENT_PICTURES_PUBLIC_URL` e `API_DERIVATES_PICTURES_PUBLIC_URL` para servir as imagens diretamente de um bucket público. Mas as fotos `owner-only` (as ocultadas por um pedido de remoção, e as por aprovar enviadas antes das galerias) ficariam acessíveis a quem adivinhasse o caminho. Enquanto as remoções dependerem da visibilidade do Panoramax, as imagens passam pela API. Os links estáticos de uso geral são os do `pictures.*`, que não passam por aqui.

**Sem disco local:** o `tmp/` também fica no R2. Durante um rolling deploy há dois containers, e um envio recebido num pode ser processado pelo *worker* do outro. Num disco local, o ficheiro não estaria lá.

**O que se viu no ensaio:**

- O original fica em `data/permanent/<xx>/<xx>/<xx>/<xx>/<resto do uuid>.jpg` **tal como foi enviado, com o EXIF todo**. Os tamanhos ficam em `data/derivatives/…/<uuid>/` e são só `sd.jpg` e `thumb.jpg`: o `hd.jpg` da API é o próprio original. Por isso o browser tira o EXIF e reduz para 4096 px, no máximo, **antes** de enviar, e o Worker confirma-o ([`arquitetura.md`](arquitetura.md), *Fluxo de envio*).
- Uma foto de 4,4 MB deu `sd` de 400 kB e `thumb` de 29 kB.
- Apagar um upload set pela API apaga também os ficheiros no R2, em segundo plano, pelo *worker* (o bucket ficou vazio em menos de um minuto).

---

## 6. Segredos

**Nenhum segredo no repositório nem no GitHub.** No serviço `pano` (Zerops → serviço → *Environment variables*, como *secret*):

| Variável | Origem |
| --- | --- |
| `FLASK_SECRET_KEY` | Gerada no import (`<@generateRandomString(<64>)>`) |
| `FS_URL` | À mão, com o token R2 da secção 5 |
| `DB_APP_URL` | À mão, com a palavra-passe da role `pano_app` (secção 3, «Privilégios da base de dados») |

As credenciais do `db` não são copiadas: o `zerops.yml` refere-as (`${db_connectionString}`, `${db_superUser}`, …), e o Zerops resolve-as quando o container arranca. Uma variável alterada só entra em vigor depois de reiniciar o serviço.

---

## 7. Domínio e Cloudflare

O procedimento é o do grupo, em [How a Zerops service is exposed](https://github.com/CarregaErvilhas/Architecture/blob/main/Docs/zerops-exposure.md) (em inglês): um só registo `AAAA` com proxy (e nunca o `A` partilhado nem o CNAME que o Zerops propõe), certificado do Zerops, *Access Policy* só para a Cloudflare e subdomínio `zerops.app` desligado. As regras da zona estão em [Cloudflare: zone-wide rules](https://github.com/CarregaErvilhas/Architecture/blob/main/Docs/cloudflare-zone.md).

Como está:

| Onde | O quê |
| --- | --- |
| Zerops, *Public access* do `pano` | `panoramax.ocarroeletrico.com` → `pano:5000`, SSL (Let's Encrypt emitido pelo Zerops) |
| Cloudflare, zona `ocarroeletrico.com` | `panoramax  AAAA  <IPv6 dedicado do projeto>`, proxy ON (o IPv6 está no Zerops, *Public access* do `pano`) |
| Zerops, roda dentada do domínio → *Access Policy* | *Default Policy* `deny`; *CIDR Blocks* = as gamas da Cloudflare, uma por linha |
| Zerops, subdomínio `zerops.app` | Desligado: ficava fora da Cloudflare |
| Cloudflare, Cache Rule «panoramax pictures: origin TTLs, 4xx never stored» | Só as imagens (`/api/pictures/….jpg` em `panoramax.ocarroeletrico.com`): ficam em cache com os TTLs do Panoramax, mas um 4xx nunca. O Panoramax manda `Cache-Control: public` até nos `404` das imagens, e uma foto escondida responde `404`: sem esta regra, esse `404` ficava na cache depois de a foto ser aprovada |
| Cloudflare, Cache Rule «panoramax: API, map tiles and pages never cached» | Tudo o resto do `panoramax.*` passa sem cache. O Panoramax manda `Cache-Control: public` sem prazo também na API, nas tiles do mapa e nas páginas, e a Cloudflare guardava-as: uma foto aprovada não aparecia no mapa e a página do visualizador podia ficar presa a uma versão antiga |

**Access Policy.** Como a configurar e atualizar: [Access Policy](https://github.com/CarregaErvilhas/Architecture/blob/main/Docs/zerops-exposure.md#access-policy). Para confirmar:

```bash
# direto à origem, sem Cloudflare: tem de dar 403
curl -s -o /dev/null -w '%{http_code}\n' --resolve "panoramax.ocarroeletrico.com:443:[$PANO_IPV6]" https://panoramax.ocarroeletrico.com/api/configuration
# pela Cloudflare: tem de dar 200
curl -s -o /dev/null -w '%{http_code}\n' https://panoramax.ocarroeletrico.com/api/configuration
```

**Limite de envio.** As fotos chegam com 4096 px e 6 MB, no máximo, por isso os [limites do Zerops e do proxy](https://github.com/CarregaErvilhas/Architecture/blob/main/Docs/zerops-exposure.md#behind-the-two-proxies) não contam.

**Proxies.** O Panoramax monta os URLs absolutos das respostas STAC a partir dos `X-Forwarded-*`. O `INFRA_NB_PROXIES` dele aplica a mesma contagem aos cinco cabeçalhos, e isso não serve aqui (visto no subdomínio, com `INFRA_NB_PROXIES=1`):

- O balanceador do Zerops define `Host`, `Proto` e `Port`, mas deixa passar o `X-Forwarded-Prefix` do cliente. Um pedido com `X-Forwarded-Prefix: /zz` devolvia links `…/zz/api/`: qualquer cliente reescrevia os links.
- O balanceador manda `X-Forwarded-Port: 80` mesmo em HTTPS. Os links saíam `https://…zerops.app:80/api/`.
- A Cloudflare não acrescenta `X-Forwarded-Host`. Com `2`, o Panoramax lia o penúltimo valor, que só existe se o cliente o mandar.

Por isso o `INFRA_NB_PROXIES` fica por definir e o gunicorn arranca o `panoramax/wsgi.py`, que confia só no último proxy (o balanceador) para `For`, `Proto` e `Host`, e ignora `Port` e `Prefix`. Serve igual no subdomínio e atrás da Cloudflare. Atrás da Cloudflare o `For` é o IP da Cloudflare e não o do cliente; o Panoramax não precisa dele.

Verificado no subdomínio e depois no domínio: com e sem `X-Forwarded-Host`, `-Proto`, `-Port` e `-Prefix` forjados, os links saem sempre `https://panoramax.ocarroeletrico.com/api/`.

---

## 8. Deploy

**Webhook do Zerops, como no CEME.** O GitHub Actions não faz deploy e não guarda credenciais do Zerops.

> Serviço `pano` → **Build, Deploy, Run Pipeline Settings** → **Connect with a GitHub repository** → `CarregaErvilhas/OlhaOPosto`, trigger **Push to branch: `main`**, setup `pano`.

À mão, em último recurso, na raiz do repo (faz commit antes):

```bash
# IDs fora do repo: zcli project list / zcli service list -P <project-id>
zcli push -P <project-id> --service-id <id-do-pano> --setup pano
```

- **Num `git worktree` falha** com `exit status 128` (o `.git` é um ficheiro): acrescentar `--no-git`, que envia a pasta tal como está.
- **Um deploy à mão fica por cima de `main`.** O próximo push para `main` repõe o que lá estiver, por isso a mudança tem de entrar em `main` logo a seguir.
- **Não lançar dois deploys seguidos:** no ensaio, um segundo push enviado com o primeiro ainda a correr falhou no mesmo segundo que o primeiro.

### Atualizar o Panoramax

1. Ler o [changelog](https://gitlab.com/panoramax/server/api/-/blob/develop/CHANGELOG.md) entre as versões, à procura de migrações e variáveis novas ou retiradas (o `config_app.py` recusa arrancar com algumas antigas).
2. Mudar `geovisio==` no `requirements.in`. O Dependabot abre o PR (ecossistema `pip`, pasta `/panoramax`). O job `panoramax` do PR testa as nossas alterações ao mapa e ao autor (secção 3, «Mapa: fotos num só ponto» e «Autor das fotos no Panoramax») e o que as galerias esperam do Panoramax (`tests/test_galleries.py`; `arquitetura.md`, *Galerias no Panoramax*). Depois de mudar o `requirements.in`, regenerar o lock (`requirements.txt`, secção 3) e fazer commit dos dois.
3. Se a versão nova trouxer migrações: fazer um backup da `db` antes, e fazer o deploy com `deploy.temporaryShutdown: true` (alguns segundos sem serviço em vez de um container antigo a falar com um schema novo). O rolling deploy não reverte uma migração com commit (secção 3); voltar atrás é restaurar o backup.

### Galerias: mudar as fotos antigas

Antes das galerias (`arquitetura.md`, *Galerias no Panoramax*), cada foto tinha um *upload set* só dela. O Worker já põe nas galerias as fotos que aprova; as publicadas antes disso mudam com o `worker/scripts/galleries.ts`, corrido à mão uma vez, depois do deploy do Worker com a migração `0031`. Mantém o id de cada foto no Panoramax, porque as etiquetas `panoramax=` já postas no OSM apontam para ele.

1. Fazer um backup da `db` (secção 10): o script apaga e volta a enviar cada foto.
2. O token da `OlhaOPosto`, que não se lê do Worker: no container `pano`, `cd /var/www && /opt/venv/bin/python panoramax/service_account.py --current` volta a gerar o mesmo JWT que o Worker já tem (é o id do token assinado com o `FLASK_SECRET_KEY`), sem o rodar. Se disser que a conta não tem exatamente um token, correr sem `--current` (roda o token, secção 4) e pôr o novo também no Worker (`npm run remote -- secret put PANORAMAX_TOKEN`).
3. No computador, numa variável que não fique no histórico: `read -rs PANORAMAX_TOKEN && export PANORAMAX_TOKEN` (colar o JWT e Enter). Em `worker/`, com o wrangler com sessão iniciada na conta (`npx wrangler login`):
   ```bash
   npm run galleries -- --remote --dry-run     # quantas fotos e galerias, e as que ficam de fora
   npm run galleries -- --remote --limit 5     # cinco, para ver no /viewer se ficaram como devem
   npm run galleries -- --remote               # o resto, 20 de cada vez
   ```
   No fim, correr outra vez: tem de dizer `0 photos to move`. Depois, `unset PANORAMAX_TOKEN`.

Para cada lote, o script cria as galerias que faltam (e escreve-as logo na D1), guarda o ficheiro de 2048 px de cada foto em `worker/.galleries-backup/` (ignorado pelo git), apaga as fotos antigas, espera que o *worker* do Panoramax apague os ficheiros delas (`/api/jobs/stats` sem tarefas `delete`; uma foto reenviada com o mesmo id antes disso perdia os ficheiros para esse job), volta a enviá-las com o mesmo id para a galeria, escreve as linhas na D1 e apaga os *upload sets* antigos, já vazios. Entre o apagar e o reenviar, as fotos desse lote faltam no Panoramax durante alguns segundos (as cópias do `pictures.*` não mudam).

Se parar a meio, voltar a correr: uma foto que ficou apagada sem ser reenviada continua na D1 com o *upload set* antigo e é reenviada a partir da cópia em `worker/.galleries-backup/`, que só sai depois de a D1 saber que a foto está na galeria (e é escrita com outro nome e só depois renomeada, por isso nunca fica a meio). Se a espera pelos jobs passar dos 2 minutos, o script para e diz para tentar mais tarde. As fotos ocultas (pedidos de remoção por decidir) ficam no seu *upload set*: correr o script outra vez depois de os moderadores decidirem. Uma foto ocultada ou removida durante a corrida volta a ser ocultada ou apagada na galeria logo a seguir ao reenvio. Se outra aprovação criar a mesma galeria entretanto, fica a dela e o *upload set* do script é apagado.

**Depois das galerias, não voltar a um Worker de antes delas.** Esse Worker apaga o *upload set* inteiro de uma foto ao removê-la, e numa galeria isso leva as fotos todas do sítio. Para desfazer, um PR novo, nunca um *rollback* do deploy.

---

## 9. Ensaio

Os seis pontos do ensaio da fase 1, mais os que saíram ao preparar a configuração. Feito no subdomínio `zerops.app` e pela VPN, e depois no domínio.

| # | Verificar | Resultado |
| --- | --- | --- |
| 1 | PostGIS 3.4+ no PostgreSQL gerido | **Passa.** `bootstrap_db`: PostgreSQL 18, PostGIS 3.6.4 |
| 2 | R2 como `FS_URL` | **Passa.** Original em `data/permanent/`, tamanhos em `data/derivatives/`; apagar limpa o bucket (secção 5) |
| 3 | Foto isolada com etiquetas, pela API | **Passa.** Um upload set com `no_split` dá uma coleção com uma foto; as três etiquetas ficam na foto |
| 4 | `owner-only` e passar a `anyone` ao aprovar | **Passa.** Sem token, 404 na coleção, no item e nas imagens, e o `/api/search` vem vazio. Um `PATCH /api/upload_sets/<id>` com `{"visibility": "anyone"}` passa tudo a 200. A foto em si fica `anyone`: quem esconde é a coleção (vale a mais restritiva) |
| 5 | Crédito por foto (autor ≠ conta de serviço) | **Não passa sem alteração.** O STAC mostra a conta de serviço (`OlhaOPosto`) como produtor; o autor só na etiqueta. Resolvido com o `author_override.py` (secção 3, «Autor das fotos no Panoramax») |
| 6 | Consumo de recursos dentro do orçamento | **Por medir.** Ler o consumo na GUI e fazer a conta mensal |
| 7 | O pip instala o `geovisio` no `ubuntu/python@3.14` | **Passa.** Todas as dependências com hashes, sem compilar nada |
| 8 | `run.base: ubuntu/python@3.14` é aceite | **Passa.** Python 3.14.6, Ubuntu 24.04 |
| 9 | `X-Forwarded-*` (era `INFRA_NB_PROXIES`) | **Passa, com o `wsgi.py`** (secção 7, «Proxies»). Com o `INFRA_NB_PROXIES=1` os links saíam com `:80` e aceitavam um prefixo forjado |
| 10 | RAM do processamento | **Passa.** 20 fotos de telemóvel (~4 MB) num só upload set: média de 0,40 GB usados, pico abaixo de 1 GB. Em repouso, 0,41 de 0,5 GB e 0,06 de 1 CPU |

Também se viu:

- **Duplicados:** um ficheiro cujo MD5 já está na tabela `pictures` é recusado com 409 («The same picture has already been sent in a past upload»), mesmo noutro upload set. Uma foto re-codificada pelo Worker tem outro MD5, por isso só conta para reenvios do mesmo ficheiro.
- **Erros `yoyo_*` no log do PostgreSQL** (`yoyo_tmp_… does not exist`, `yoyo_lock already exists`): são testes da biblioteca de migrações e são normais; com `DB_CHECK_SCHEMA: "false"` em runtime só aparecem durante o `db upgrade` dos `initCommands`.

Os scripts do ensaio usam o token da `OlhaOPosto` em `PANORAMAX_TOKEN` e falam com o `pano` pela VPN. O `DELETE /api/upload_sets/<id>` apaga um envio de teste.

```bash
panoramax/trial_upload.sh foto.jpg [lat lon]   # pontos 2 a 4
panoramax/trial_batch.sh fotos/*.jpg           # ponto 10 (ficheiros diferentes)
```

### Acesso ao container

```bash
zcli vpn up -P <project-id>   # com -P: sem ele, o zcli pode escolher outro projeto
ssh pano.zerops               # o nome curto `pano` não resolve no `dig`
```

A API responde pela VPN em `http://pano.zerops:5000`. No container:

```bash
cd /var/www
/opt/venv/bin/python panoramax/service_account.py   # conta `OlhaOPosto` + rotação do token (secção 4)
# migrações à mão e reaplicação dos privilégios da `pano_app`
env -u PANO_DB_SUPERUSER_URL -u DB_APP_URL /opt/venv/bin/python panoramax/run_with_db.py migrate /opt/venv/bin/panoramax_backend db upgrade && \
  env -u PANO_DB_SUPERUSER_URL -u DB_APP_URL /opt/venv/bin/python panoramax/grant_app_role.py
```

---

## 10. Backups

- **`db`:** backups automáticos do Zerops (5 GB incluídos no *Lightweight*). Sem a BD, as imagens no R2 ficam sem metadados e sem ligação aos postos.
- **R2 `panoramax`:** a Cloudflare não faz backups do R2. O ficheiro até 4096 px de cada foto só existe aqui; se este bucket se perder, resta a cópia de 2048 px no `pictures-staging`. A federação não serve de cópia das imagens: o *harvester* só recolhe os metadados STAC e aponta os URLs das imagens para `panoramax.ocarroeletrico.com`. Fica por resolver: ver *Questões em aberto*.
- A D1 do olh'o'posto guarda o `panoramax_id` de cada foto. Com isso e o bucket, dá para reconstruir a ligação foto → posto.

---

## 11. Questões em aberto

- [ ] `API_PICTURES_LICENSE_URL`: hoje aponta para a CC BY-SA 4.0. Quando houver uma página do olh'o'posto com a autorização ODbL, passa para lá (como faz o Panoramax da OSM França).
- [ ] Cópia de segurança das fotos do R2 (outro bucket, outra conta, ou o Commons para as principais).
- [ ] Ponto 6 do ensaio: custo mensal (secção 9).
- [ ] Um MD5 de uma foto apagada continua a bloquear reenvios? O 409 do ensaio foi com um ficheiro que talvez fosse o da primeira foto de teste, já apagada; não ficou confirmado.
