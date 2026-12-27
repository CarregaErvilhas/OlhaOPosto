# Contribuir para o olh'o'posto

Obrigado por contribuíres. Não há CLA: manténs os direitos de autor do teu trabalho e assinas cada commit sob o Developer Certificate of Origin.

## Âmbito e convenções

Lê [AGENTS.md](AGENTS.md) antes de editar. Mudanças aos princípios do projeto discutem-se primeiro numa issue.

- Documentação e interface em português de Portugal (`pt-PT`); código e mensagens de commit em inglês.
- Sem IPs, IDs de recursos (Zerops, Cloudflare) nem datas das alterações na documentação, commits ou PRs.
- O submódulo `brand/` é gerido no repositório Brand; não o edites aqui.

## Assinar os commits (DCO)

Cada commit tem de incluir uma linha `Signed-off-by` (`git commit -s`), certificando o [Developer Certificate of Origin](DCO):

```sh
git commit -s -m "fix(worker): handle missing station photo"
```

O nome e o email têm de coincidir com os do autor do commit. A CI (`dco.yml`) recusa PRs com commits sem assinatura.

## Verificações

Antes de abrir um PR, corre as verificações da área alterada:

```sh
# Worker (a partir de worker/)
npm run check
npm test

# Panoramax (a partir de panoramax/)
python -m pytest -v tests
```

O workflow `checks.yml` corre ambos os jobs (`worker` e `panoramax`) em cada PR.

## Licenças

- Código: [MIT](LICENSE).
- Fotografias: CC BY-SA 4.0 com autorização para uso em dados ODbL (ver [Docs/licenca.md](Docs/licenca.md)).

## Revisão

Todas as alterações entram por PR revisto pelos CODEOWNERS. Os merges para `main` são apenas por squash ou rebase.
