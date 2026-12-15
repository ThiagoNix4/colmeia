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

Refresh serializado por mutex (sem dois ao mesmo tempo).

## CLI: `colmeia providers [--short] [--json] [--refresh]`

- `--refresh` chama `providers.refresh`, senão `providers.list`.
- default, uma linha por provider: símbolo (✓ ok, ✗ missing, ! auth, ? error) +
  label + versão + auth + caminho; depois o detail quando não-ok.
- `--short`: uma linha `claude ✓ · opencode ✓ · codex ✗`.
- `--json`: JSON indentado da resposta.
