# Contract: Provider Hub (fase 1) — detecção e status

Fase 1 detecta quais CLIs de IA estão instaladas e o status de cada uma.
Sem API keys, sem geração de presets (fases futuras).

## Providers (ordem fixa)

| id       | label       |
|----------|-------------|
| `claude`  | Claude Code |
| `opencode`| opencode    |
| `codex`   | Codex       |

## Objeto Provider

```json
{ "id": "claude", "label": "Claude Code", "status": "ok",
  "path": "C:\\...\\claude.cmd", "version": "2.1.3",
  "auth": "login", "detail": "", "checkedAt": 1765900000000 }
```

- `status`: `ok | missing | auth | error`
- `auth`: `login | apikey | none | unknown`
- `checkedAt`: ms (epoch). `detail`/`version`/`path` vazios quando não se aplicam.

## Detecção

- **path**: procura o binário nos diretórios do PATH (recalculado com `freshPath` no
  Windows) + `%APPDATA%\npm` (Windows) + `~/.opencode/bin`; extensões
  `.exe .cmd .bat ""` no Windows. Não achou → `missing`, detail "não encontrado no PATH".
- **version**: roda `<bin> --version` (4 s de timeout, janela oculta; `.cmd`/`.bat` via
  `cmd.exe /d /s /c`). Extrai o primeiro `\d+\.\d+(\.\d+)?`. Falha/timeout →
  `error`, detail "não respondeu a --version".
- **auth** (só checagem de arquivo/env; nunca lê ou expõe segredos):
  - claude: `login` se `~/.claude/.credentials.json` (ou `$CLAUDE_CONFIG_DIR/.credentials.json`),
    senão `apikey` se `ANTHROPIC_API_KEY`, senão `none`.
  - opencode: `login` se `~/.local/share/opencode/auth.json` existe e não vazio
    (Windows também `%USERPROFILE%\.local\share\opencode\auth.json`); senão `unknown`.
  - codex: `login` se `~/.codex/auth.json` (ou `$CODEX_HOME/auth.json`), senão `apikey`
    se `OPENAI_API_KEY`, senão `none`.
- **status** final: instalado + versão ok + auth `none` → `auth` ("instalado, sem login");
  instalado + versão ok senão → `ok`.

As 3 checagens rodam em paralelo; o refresh inteiro termina em ≤ 5 s.

## Cache

- Em memória e em `<config>/providers.json` (config = `auth.ConfigDir()`), escrito
  atomicamente (arquivo `.tmp` + rename). Sem checagem no start do daemon.
- `providers.list` devolve o cache (memória, senão arquivo); sem cache, faz refresh.

## Comandos do daemon (via `handleCLI`)

- `providers.list` → `{ "providers": [...], "checkedAt": <ms> }` (cache; refresh se vazio).
- `providers.refresh` → checagem nova, salva o cache, transmite
  `{ "ev": "providers.changed", "providers": [...] }`, devolve o mesmo shape de list.
- `providers.test` com arg `id` → recheca só esse provider, atualiza cache + broadcast,
  devolve aquele objeto. `id` desconhecido → erro "provider desconhecido: <id>".
- `providers.models` com arg `id` (só leitura) → `{ "id": "...", "models": [
  { "id": "...", "free": bool, "selected": bool } ] }`; `selected` = existe preset do Hub
  para provider+modelo. claude → `opus/sonnet/haiku` (pago); codex → `gpt-5-codex` (pago);
  opencode → `opencode models` (`free` quando o id contém `free` ou começa com
  `opencode/big-pickle`). Nunca bloqueia mais que ~15 s (cache de 60 s).
- `providers.presets.set` (SÓ UI: rejeita `from != ""` como `hibernate.set`) com args
  `id` (provider) e `models` ([]string) → cria/atualiza presets do Hub
  (`id = <provider>-<slug(modelo)>`, `hub:true`) e remove os presets do Hub deste provider
  cujo modelo saiu da lista. Preset não-Hub com o mesmo id → modelo vai para `skipped`.
  Devolve `{ "presets": [ids], "removed": [ids], "skipped": [modelos] }`.

Refresh serializado por mutex (sem dois ao mesmo tempo).

## Presets do Hub

O campo `hub:true` marca um preset criado pelo Provider Hub. Presets do Hub são
trabalhadores para claude (`store.WorkerCommand(model)`) e comandos simples para
opencode (`opencode mini -m <model>`) e codex (`codex -m <model>`); sempre
`keepShell:true` e cor por provider (claude `#98c379`, opencode `#61afef`, codex `#56b6c2`).

### Escolha de agente (tela "Novo agente")

`providers.preset.add {id, model}` (só `handleUI`) → `{preset, created}`. Cria o preset do Hub
para um modelo, ou devolve o já existente (mesmo id do Hub, ou preset comum com a mesma
ferramenta e modelo) sem duplicar. Modelo vazio, provider desconhecido ou modelo opencode
inválido → erro. A UI abre o card com o preset devolvido. A lista de providers da tela também
é preenchida pelo evento `providers.changed`, para não depender só da resposta da chamada.

## CLI: `colmeia providers [--short] [--json] [--refresh]`

- `--refresh` chama `providers.refresh`, senão `providers.list`.
- default, uma linha por provider: símbolo (✓ ok, ✗ missing, ! auth, ? error) +
  label + versão + auth + caminho; depois o detail quando não-ok.
- `--short`: uma linha `claude ✓ · opencode ✓ · codex ✗`.
- `--json`: JSON indentado da resposta.

## CLI: `colmeia providers models <id> [--json]`

- um modelo por linha: `✓`/espaço + id + `grátis`/`pago`.
- `--json`: JSON indentado da resposta.

## Chaves de API no cofre do sistema (fase 3)

Providers com chave gerenciada pelo Colmeia: `claude` → `ANTHROPIC_API_KEY`; `codex` →
`OPENAI_API_KEY`. `opencode` não tem chave gerenciada (usa o próprio `opencode auth login`).

### Regras de segurança (obrigatórias)

- A chave fica SÓ no cofre do sistema (Credential Manager do Windows, libsecret/secret-tool no
  Linux, Keychain do macOS). Nunca em `config.json`, `providers.json`, presets, notas,
  workspace, histórico, logs, saída do CLI, eventos ou mensagens de erro.
- Respostas e eventos só carregam a forma **mascarada**: primeiros 7 + `…` + últimos 4
  (`sk-ant-…a1b2`); chave com menos de 16 chars → só `…` + últimos 2.
- Erros de validação nunca ecoam a chave (qualquer ocorrência é trocada pela forma mascarada).
- Todos os comandos `providers.key.*` são SÓ da UI (rejeitam `from != ""`); não há comando que
  devolva a chave crua.
- Nenhum log de request ecoa o argumento `key`.

### Comandos do daemon (só `handleUI`, nunca `handleCLI`)

- `providers.key.status {id}` → `{ id, supported, available, saved, masked, inject }`.
  `supported` só para claude/codex; `available` = cofre disponível neste SO; `masked` só quando
  `saved`.
- `providers.key.set {id, key}`: trim; rejeita vazia ou com espaços/quebras. Valida com uma
  chamada barata (10 s) ANTES de gravar — claude: `GET https://api.anthropic.com/v1/models`
  com `x-api-key` + `anthropic-version: 2023-06-01`; codex: `GET https://api.openai.com/v1/models`
  com `Authorization: Bearer`. 200 → ok; 401/403 → "chave recusada pelo provedor"; outro →
  "falha ao validar (HTTP <código>)"; erro de rede → "sem conexão para validar a chave" (não
  grava). Sucesso → `{ saved:true, masked }` + `providers.changed`.
- `providers.key.rm {id}` → apaga do cofre, desliga a injeção, `{ saved:false }` +
  `providers.changed`.
- `providers.key.inject {id, on}` → persiste a flag **não secreta** `providerKeyInject` em
  `config.json`; recusa `on:true` sem chave salva.

### Injeção nos cards novos

No `spawn.go`, ao montar o env de um card novo, a ferramenta do preset (`claude`/`codex`;
Gerente/Revisor têm `Tool` definido) decide. Se a flag de injeção está ligada e o cofre devolve
a chave, `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` entram no env (sobrescrevendo herança). Leitura no
momento do spawn (nunca cacheada no Server). Falha de leitura → só loga "chave do `<provider>`
indisponível" (sem chave). Flag desligada = nenhuma mudança (assinatura segue valendo).
