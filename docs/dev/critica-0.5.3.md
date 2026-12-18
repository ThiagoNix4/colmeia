# Crítica — commit 176394f (Colmeia 0.5.3)

Revisor: frente D-critico. Escopo: só leitura do commit; este arquivo é o único produzido.

Achados ordenados por importância (máximo 15). Gravidade: alta / média / baixa.

---

## 1. Modo rápido (fast) do Claude é salvo no cartão, mas o daemon nunca reaplica — média

- **Onde:** `src/components/modelApply.ts:40-48`, `daemon/internal/api/spawn.go:203`, `src/store.ts` (toWorkspace), `electron/types.ts` (CardMeta.fast).
- **Problema:** o seletor tem uma opção de "modo rápido" que liga/desliga `/fast` no Claude e guarda `fast` no cartão (`node.data.fast`). Mas o daemon só reaplica `model` e `effort` ao remontar o comando (`spawnIn` tem `Model` e `Effort`; **não existe campo `Fast`**). O `fast` nunca é usado em `buildSpawn`.
- **Como acontece:** o usuário liga o modo rápido, fecha e reabre o app (ou reinicia o cartão). O `/fast` do Claude é por sessão, então o cartão volta **sem** modo rápido — mas a UI continua mostrando "rápido ligado" (o `fast` continua no `node.data`/JSON do workspace).
- **Correção sugerida:** ou o daemon passa a aplicar o modo rápido no comando de spawn (se o Claude Code tiver flag correspondente), ou o frontend para de persistir/ exibir `fast` como estado que sobrevive ao restart (deixar claro que é só da sessão atual).

---

## 2. `pty.send` saiu da ordem estrita, e o comentário ficou desatualizado — média

- **Onde:** `daemon/internal/api/server.go:218-229` e `:278`.
- **Problema:** o comentário em `isSlow` diz "Mantém ordem estrita só em pty.write/resize/send", mas o `pty.send` foi movido para a lista de comandos lentos (`case "pty.ensure", "pty.restart", "pty.send", "spawn"`). Comandos lentos rodam em `go run()`, fora da fila da conexão. Ou seja, a garantia de ordem para `pty.send` deixou de valer.
- **Como acontece:** se a UI dispara um `pty.send` (texto + Enter) e logo em seguida um `pty.write` (teclas do usuário), o `pty.write` — que roda na fila — pode ser processado **antes** do texto do `pty.send` chegar ao terminal. O texto digitado apareceria antes da mensagem enviada, invertendo a ordem.
- **Correção sugerida:** manter `pty.send` na fila ordenada (o custo de `trustBlocked`/wake é raro e pode ser tolerado), ou serializar explicitamente `pty.write`/`pty.send` por card (ex.: o mutex `sendMu` já existente). No mínimo, corrigir o comentário.

---

## 3. `screenshot` ignora o caminho pedido pelo agente — média

- **Onde:** `electron/main.ts:465-475`, `daemon/internal/api/cmds.go` (handler `screenshot`).
- **Problema:** o daemon valida o caminho pedido pelo agente (só `.png` dentro de temp ou do cwd do card), mas a janela, ao capturar, **não grava onde foi pedido**: grava sempre em `os.tmpdir()/colmeia-shot/shot-<ts>-<aleatório>.png` e devolve esse novo caminho.
- **Como acontece:** o agente chama `screenshot(file: "shot.png")` esperando o arquivo no cwd e em seguida referencia `shot.png` (ex.: para ler/`@`mencionar). O arquivo não está lá; o agente recebe um caminho em `%TEMP%\colmeia-shot\` diferente do pedido e pode falhar com "arquivo não encontrado".
- **Correção sugerida:** ou gravar no caminho já validado pelo daemon (que é confiável: validado contra as raízes permitidas), ou documentar/devover o caminho final de forma que o agente seja obrigado a usá-lo. A proteção atual resolve segurança, mas troca o destino sem aviso.

---

## 4. `stopPid` (unix) reporta sucesso mesmo sem confirmar a parada — baixa

- **Onde:** `daemon/cmd/colmeiad/main_unix.go:63-82`.
- **Problema:** após mandar `SIGTERM`, o loop espera até 50×100ms (5 s) pelo daemon soltar o lock, mas **sempre retorna `nil`** ao final do loop — mesmo que o daemon não tenha saído.
- **Como acontece:** se o shutdown gracioso travar (ex.: um filho segura o lock), o comando `colmeiad --stop` responde sucesso mas o daemon continua vivo; a CLI/UI acredita que parou.
- **Correção sugerida:** retornar erro se o lock não for liberado dentro do prazo (ou depois de alguns segundos a mais), em vez de `return nil` incondicional.

---

## 5. Rótulo do modelo "Claude Fable" com hint invertido — baixa

- **Onde:** `daemon/internal/api/providers_presets.go:98-99`.
- **Problema:** `case "fable": return "Claude Fable", "para os problemas mais difíceis"`. O "fable" do Claude é o modelo pequeno/rápido, não o "para os problemas mais difíceis". O hint confunde o usuário (leva a escolher o modelo errado para tarefa pesada).
- **Correção sugerida:** trocar o hint para algo como "o mais rápido/leve" e confirmar o posicionamento real do modelo no catálogo do Claude antes.

---

## 6. `ptyListCache` global nunca limpa o `*Server` — baixa

- **Onde:** `daemon/internal/api/ui.go:32-33`.
- **Problema:** `ptyListCache = map[*Server]map[string]ptyListScreen{}` cresce a cada `Server` criado e nunca remove a entrada quando o servidor morre.
- **Como acontece:** vazamento pequeno (um mapa por servidor, e servidores são poucos/longos), mas se o daemon recriar servidores (reconexão/testes), o mapa acumula.
- **Correção sugerida:** limpar a entrada no shutdown do `Server` (ou usar chave fraca/`sync.Map` com limpeza).

---

## 7. `Closed` lista notas `.md` via symlink que depois não reabrem — baixa

- **Onde:** `daemon/internal/notes/notes.go` (`Closed` e `confine`).
- **Problema:** `Closed` varre a pasta de notas com `filepath.WalkDir` sem resolver symlinks: um symlink `foo.md` que aponta para fora da pasta é listado como "nota fechada" (e o título é lido através do link). Mas `Reopen` chama `confine`, que resolve symlinks e **recusa** o caminho.
- **Como acontece:** o menu de notas mostra a entrada, o usuário clica em reabrir e recebe erro — item fantasma. Plausível em vaults do Obsidian com links simbólicos.
- **Correção sugerida:** em `Closed`, ignorar entradas que sejam symlinks (ou resolver o destino e filtrar os que caem fora da pasta).
