# Auditoria de código — daemon e CLI (Go) — branch `melhorias-0.5.3`

Data: 2026-12-18 · Escopo: `daemon/` (módulo `colmeia/daemon`) e `cli/` (binários Go) · Modo: somente leitura (nenhum código alterado, nada executado além de leitura/vet/test).

## Método e verificações executadas

| Verificação | Resultado |
|---|---|
| `cd daemon && go vet ./...` | OK (exit 0) |
| `cd daemon && go test -count=1 ./...` | OK — `api`, `keyring`, `links`, `notes`, `store`, `sysmem`, `term` passaram; `cmd/colmeia`, `cmd/colmeiad`, `auth`, `usage` sem arquivos de teste |
| `go test -race -count=1 ./...` | **Não foi possível**: máquina sem `gcc` (CGO desabilitado; `-race requires cgo`). A revisão de concorrência abaixo é por leitura manual. |
| Ferramentas | `go1.27.4 windows/amd64`; `gcc` ausente |

Legenda de gravidade: **ALTA** = pode derrubar/perder dados/corromper estado; **MÉDIA** = bug visível, vazamento/race relevante, contorno necessário; **BAIXA** = robustez, UX, manutenção.

---

## 1) Concorrência

### [ALTA] `daemon/internal/api/hibernate.go:331-351` — mapa `s.base` escrito sem lock no sweeper (concurrent map write → crash fatal)
`base := s.baseMap()` (`hibernate.go:481-488`) devolve o **ponteiro do mapa** e solta `s.mu`. Logo depois o loop grava `base[i.ID] = n` (`hibernate.go:336`) e lê `base[i.ID]` (`hibernate.go:351`) **sem lock**. Em paralelo, `seedBaseLater` (timer de 15 s, `hibernate.go:506-514`), `wakeN` (`hibernate.go:248`) e `waker.Kill` chamam `setBase`/`dropBase` sob `s.mu`, e `relieveMem` (`memguard.go:75-79`) copia `s.base` sob `s.mu`. Resultado: data race e, em Go, escrita concorrente em mapa **não é panic recuperável** — mata o daemon e todos os PTYs. (O teste `TestSweepSkips` não pega porque roda sem concorrência.)
**Correção:** criar `takeBaseSnapshot`/`mutateBase` que copiam/alteram sob `s.mu` e trabalhar só na cópia local no passe (ou manter `s.mu` em volta de todo o uso do mapa).

### [MÉDIA] `daemon/internal/api/providers.go:295-306, 327-355` — slice `providersCache` compartilhado é mutado por `providers.test`
`providersLoaded` devolve `providersCache` (o próprio slice) após soltar `providersMu`; `providersAnswer` itera esse slice fora do lock. `providersTest` pega `list := providersCache`, e `replaceProvider` (`providers.go:327-335`) faz `list[i] = p` **na mesma backing array** enquanto outra goroutine (ex.: `providers.list`, `emitProvidersChanged`) lê os campos. Data race.
**Correção:** sempre clonar o slice antes de substituir (`out := append([]Provider(nil), list...)`) e devolver cópias de `providersLoaded`.

### [MÉDIA] `daemon/internal/api/server.go:204-212, 217-226` + `opencode.go:48-69` + `opencode_models.go:21-42` + `session_resume.go:118-137` + `ocshared.go:214-263` — comandos lentos da UI rodam no loop de leitura da conexão
`serve` lê e chama `dispatch`, que só manda para goroutine os comandos de `isSlow` (`wait`, `pty.kill*`, `providers.*`, `screenshot`, `usage.*`). Ficam **síncronos** no loop da conexão: `pty.ensure` (chama `buildSpawn` → `opencodeHelp` até 5 s, `opencodeSharedURL`/`ocStartServer` até 10 s, `opencodeSessionList` até 8 s, `WaitIdle` em `wake`) e `opencode.models` (executa `opencode models` até 15 s com `ocModelsMu` preso). Enquanto isso o `serve` não lê o próximo pedido da conexão → a UI inteira (digitação, resize, attach) congela até ~15-20 s na criação de um card opencode ou abertura do hub. Além disso `opencodeHelp` e `opencodeModels` seguram mutex durante o `exec` (o primeiro spawn bloqueia os demais).
**Correção:** incluir `pty.ensure`, `pty.restart`, `pty.send`, `spawn`, `opencode.models` em `isSlow` (ou executar `run()` sempre em goroutine, serializando só os comandos de ordem com um mutex por conexão); não segurar mutex durante o `exec`.

### [MÉDIA] `daemon/internal/api/cmds.go:730-741` — `wait --any` vaza goroutines por até 10 minutos
Para cada id nasce um `go func(id){ out <- waitOne(...) }`. Com `mode=any`, o loop faz `break` no primeiro resultado e retorna; as demais goroutines continuam rodando `WaitIdle` (poll a cada 50 ms) até o timeout padrão de 600 s. Em uso repetido (`Manager` chamando `wait --any`), acumula goroutines e wakeups.
**Correção:** passar um `context`/`done` ao `waitOne`/`WaitIdle` e cancelar ao sair (ou usar seleção com `ctx.Done()`).

### [BAIXA] `daemon/internal/links/links.go:225-235, 238-271` — timers do `Piper` não são cancelados/limpos ao matar/hibernar
`OnData` agenda `time.AfterFunc` por id; o callback de um timer antigo pode deletar a referência de um timer novo (`delete(p.timers, id)`) e rodar `onIdle` concorrente (hash evita reenvio duplicado na maioria dos casos, mas gera leitura/execução inútil após o card morrer). `p.timers`/`forwarded` também nunca são limpos por card removido.
**Correção:** guardar o timer numa struct com geração/id e remover `forwarded` no `Kill`/`Done`.

### Observação positiva
`term.manager` está bem protegido no geral (`s.mu`, `idLock` por card, `histMu` antes de `s.mu`, `sendMu`/`pmu` no pump); `links.mu`, `notes.mu`, `store.mu`, `cfgMu` são usados de forma consistente e não encontrei inversão de ordem de locks. `ocshared` usa `ocMu` + `ocStartMu` na ordem documentada. Os problemas acima são os pontos que fogem do padrão.

---

## 2) Processos (ConPTY/PTY, filhos, handles, Wait)

### [MÉDIA] `daemon/internal/term/pty_windows.go:95-113, 193-197` — handle do processo é fechado por `Wait()` enquanto a goroutine de fechamento do ConPTY ainda espera nele
Em `startProc` nasce `go func(h windows.Handle) { WaitForSingleObject(h, INFINITE); sleep; cp.Close() }` passando `p.h` por valor. `winProc.Wait()` faz `WaitForSingleObject(p.h)`, depois `CloseHandle(p.h)` e `p.h = 0`. A goroutine usa o mesmo handle numérico **fora de lock e possivelmente já fechado/reciclado** (use-after-close): pode esperar no objeto errado (goroutine presa e ConPTY nunca fechado) ou retornar `WAIT_FAILED`. Também há dois `WaitForSingleObject` concorrentes no mesmo handle e `CloseHandle(outRead)` em `modernPTY.Close` concorrente com `ReadFile` bloqueado.
**Correção:** não fechar `p.h` no `Wait` antes de a goroutine terminar; sinalizar a goroutine por canal (`processExited`) e fazer só ela fechar o ConPTY (ou usar `WaitForMultipleObjects`/um único dono do handle).

### [MÉDIA] `daemon/internal/term/pty_unix.go:55-63` + `daemon/cmd/colmeiad/main_unix.go:60-71` + `daemon/internal/api/sysproc_other.go:10-16` — árvore de processos não é morta no Unix
`Terminate`/`killChildren` mandam sinal só para `-pid` e `pid` (grupo do shell). Filhos/netos que fizeram `setsid` (comum em agentes/daemons filhos) ou mudaram de grupo **não recebem sinal** e ficam órfãos vivos (o daemon é `PR_SET_CHILD_SUBREAPER` em `main_unix.go:44`, o `reaper.go` só colhe **zumbis**, não mata vivos). `bindTree` no Unix (`sysproc_other.go`) também só mata o processo pai do `opencode serve`, não o grupo. Ao fechar um card ou encerrar o app, sobra processo consumindo RAM/porta.
**Correção:** no Unix colocar cada card (e o `opencode serve`) em process group próprio (`Setpgid`) ou usar cgroup/PID namespace; enviar `SIGTERM/SIGKILL` ao grupo e, no fallback, matar descendentes via `/proc` (ou `pkill -P` recursivo) antes do hard kill.

### [MÉDIA] `daemon/internal/term/manager.go:468-490, 546-565` — `RestartWith`/`Wake` apagam a sessão/stub antes de `spawn`; falha no spawn perde o card/histórico
`restart` faz `delete(m.ss, id)` e `discard(s)` (mata o processo e apaga o histórico) e só depois `m.spawn`; se o `spawn` falhar (comando inexistente, cwd/permissão, erro de ConPTY), devolve erro e **não existe mais sessão** para o id — o card some de `list`/`resolveCard`, e no caso de `wakeLocked` o stub hibernado (ring + título) foi descartado com `s.removed = true` sem nunca ter sido copiado. O usuário perde a conversa hibernada ao tentar acordar num ambiente com falha de spawn.
**Correção:** manter a sessão/stub anterior no mapa até `spawn` ter sucesso (spawnar com ID temporário ou só remover do mapa após `spawn` OK; restaurar o stub com erro claro).

### [MÉDIA] `daemon/cmd/colmeiad/main_unix.go:58` — `colmeiad --stop` no Unix mata qualquer PID do pidfile sem validar identidade
`stopPid` no Unix é só `syscall.Kill(pid, SIGTERM)` (lido de `colmeiad.pid`), diferente do Windows (`main_windows.go:81-103`) que confere lock e `isColmeiad(pid)`. Se o pidfile ficou velho e o PID foi reaproveitado, `--stop` derruba um processo qualquer do usuário (ex.: editor/navegador).
**Correção:** validar antes (lock/flock livre = já não roda; checar `/proc/<pid>/exe`/`cmdline` contém `colmeiad`, ou usar o mesmo esquema de lock e esperar o lock soltar).

### [BAIXA] `daemon/internal/term/manager.go:438-461` — `Hibernate`/`terminate` pode deixar `readLoop` preso se `Wait()` não retornar
Se o processo não morre/`Wait` (Windows `INFINITE`, `pty_windows.go:95-97`) ficar preso após `Terminate(true)`, `readLoop` não chega a `close(s.done)`: `s.alive` fica true, `s.done` nunca fecha, o `histTimer`/flush param, `Hibernate` retorna erro e o card fica "vivo" fantasma; `Kill`/`discard` retorna mas a goroutine e os handles (`job`, `p.h`) vazam.
**Correção:** adicionar timeout/cancelamento no `Wait` (ex.: `WaitForSingleObject` com timeout + `TerminateJobObject` e fechar handles), e em `readLoop` sempre `close(s.done)` via `defer` mesmo em erro.

### Observação positiva
No Windows o job `KILL_ON_JOB_CLOSE` (`pty_windows.go:139-152`, `spawn.go`/`sysproc_windows.go:19-57`), o fechamento de `pi.Thread` (`conpty_modern_windows.go:221`), o `closeOnce` do ConPTY e o fechamento do pipe em `discard` estão corretos no caminho feliz; o histórico é limpo em `Kill` e preservado em `Hibernate`.

---

## 3) Erros (ignorados, mensagens, panics)

### [MÉDIA] `daemon/internal/api/hibernate.go:453-477` — `queueWrite` ignora erro do wake e de cada `Write`
Para card hibernado, a UI enfileira bytes em `s.wq[id]`; a goroutine faz `_ = s.wakeN(id, true)` e depois `_ = s.cfg.Term.Write(id, d)`. Se o wake falhar (ex.: opencode não sobe) ou o card morrer no meio, **todo o texto digitado some sem nenhum aviso**; o `wq` só é limpo quando a fila esvazia. Também não há limite de tamanho da fila.
**Correção:** em erro de wake/write, descartar a fila e avisar a UI (evento de erro/exit) com mensagem acionável; opcionalmente limitar o buffer por card.

### [MÉDIA] `daemon/internal/api/ui.go:338-344, 186-197` — erros engolidos em comandos da UI
`links.set` faz `_ = decode(raw, &list)` e segue com lista vazia → um payload malformado **apaga todas as arestas** silenciosamente. `pty.write` faz `_ = t.Write(id, data)` (corrida com kill/hibernação perde tecla sem aviso). `pty.setMeta` ignora `decode`; `pty.kill` ignora `t.Kill`. `store.DeleteWorkspace`/`notes.DeleteWorkspace` em `ws.delete` (`ui.go:310-314`) ignoram erro e não ajustam `s.curWs`, `cardWs` nem encerram sessões do workspace apagado (se era o ativo, o daemon continua nele).
**Correção:** devolver erro de decode em `links.set`/`pty.setMeta`; propagar erro de `t.Write`/`Kill`; em `ws.delete` validar/limpar `cardWs`, sessões e trocar `curWs` se necessário.

### [MÉDIA] `daemon/internal/auth/auth.go:79-96` + `daemon/internal/api/cmds.go:29-33` + `daemon/internal/api/ocshared.go:219-221` — erros de `crypto/rand` e da escrita do segredo ignorados
- `auth.load()` ignora `rand.Read` (`_:` zeros se o RNG falhar) e ignora o erro de `f.WriteString`; se o arquivo `secret` existir mas estiver inválido (ex.: escrita parcial/erro de disco), o fallback `O_EXCL` falha, o novo segredo é usado só em memória e **não é gravado**: a cada reinício do daemon os tokens (`TokenFor`) e a statusline mudam e o CLI perde autenticação.
- `newCardID` ignora `rand.Read` (ID "00000000" em falha).
- `startOcServer` ignora `rand.Read` ao gerar a senha do servidor compartilhado (senha previsível em falha do RNG).
**Correção:** tratar erro de `rand.Read`/escrita retornando erro (ou `panic` seguro no arranque do segredo), gravar o segredo de forma durável e revalidar o arquivo antes de usar o fallback.

### [MÉDIA] `daemon/internal/api/opencode.go:48-69` — `--help` vazio por timeout/erro fica cacheado para sempre naquela versão
`out, _ := c.CombinedOutput()` e `helpCache[key] = string(out)` mesmo quando `err != nil`/timeout de 5 s. Como a chave é `bin|mtime`, se o primeiro `--help` estourar (PC ocupado), aquele opencode fica com `help == ""` até o binário mudar → `opencodeSetup` não reescreve `opencode -m` para `opencode mini -m` nem adiciona `--standalone`, quebrando os cards opencode até atualização.
**Correção:** só cachear quando `err == nil` (e `out` contiver `--help` plausível); em erro devolver "" sem gravar no cache.

### [BAIXA] Outros erros ignorados relevantes
- `daemon/internal/api/providers_presets.go:280` e `293-374`: `store.SavePresets` dentro de `relabelHubPresets`/`providersPresetsSet` etc.; em `relabelHubPresets` o erro é engolido e a migração de rótulo some sem log.
- `daemon/internal/api/layout.go:171` e `notes_seed.go:36`: `_, _ = notes.Update(...)` — falha de gravação do índice deixa notas fora do layout sem aviso.
- `daemon/internal/term/history.go:56-67`: `writeHistory` descarta todos os erros de disco; histórico some sem log (ajuda a diagnosticar "perdi a tela do card").
- `daemon/internal/notes/notes.go:249-253`: `saveIndex` ignora `writeAtomic` (ver seção 4) em `Create`/`Update`/`Remove`.
- `daemon/cmd/colmeiad/main.go:122-132`: `signal.Notify` só é chamado **depois** de `srv.Start()`/`writePid`; um SIGTERM nessa janela encerra sem cleanup (socket/pidfile preso). Chamar `signal.Notify` antes de `Start`.

### Possíveis panics / type assertions
Não encontrei `panic` acidental por índice/nil em caminho normal: mapas lidos de disco são indexados com checagens (e índice em nil map é zero-value), type assertions críticas usam `, ok` (a única `.(string)` direta em `layout.go:165` usa id sempre string). `handle`/`pumpOne`/`sweepSafe` têm `recover` (bom). O risco real de crash é o mapa concorrente da seção 1.

---

## 4) Disco (atomicidade, durabilidade, temporários)

### [ALTA] `daemon/internal/store/store.go:60-74` + `daemon/internal/notes/notes.go:107-114, 249-253` — escrita não durável e erros de gravação descartados em dados do usuário
- `store.writeJSON` (usado por `SavePresets`/`LoadPresets` para `presets.json`, `setLast` para `state.json`, `RenameWorkspace`) faz `os.WriteFile(tmp)+os.Rename` **sem `fsync` e ignorando erros** (`_, _ =`). Se o disco falhar/estiver cheio/antivírus travar o rename, `SavePresets`/`AddUserPreset`/`RemoveUserPreset` retornam **sucesso** e o usuário descobre na próxima abertura que os agentes sumiram. Sem `Sync`, queda de energia pode deixar o JSON vazio/corrompido (o rename após truncar o buffer de página não garante conteúdo).
- `store.writeDurable` (canvas/workspace) faz `Sync` mas ignora `_ = f.Sync()` e não remove o `.tmp` em caso de erro de write/rename (arquivo temporário órfão fica no perfil); também não faz `Sync` do diretório (menos crítico no Windows, relevante no Linux).
- `notes.writeAtomic` (arquivos `.md` e `notes-index`) também sem `fsync`, não remove `.tmp` se `Rename` falhar, e `saveIndex` **descarta o erro** (`_ = writeAtomic(...)`): `notes.Create/Update/Remove` retornam sucesso mesmo se o índice não foi gravado (nota criada some da lista; layout/posição perdidos).
- `SaveWorkspace` (`store.go:686-688`) grava o `.bak` com `os.WriteFile` direto (não atômico): queda no meio corrompe a única cópia de backup do canvas.
**Correção:** unificar num helper `writeFileAtomic(file, data, durable bool)` com `tmp único (CreateTemp no mesmo dir) + Write + Sync + Close + Rename` retornando erro (e limpando tmp em falha); propagar o erro em `SavePresets`, `setLast`, `notes.Create/Update/Remove`, `saveIndex`, `relabelHubPresets`, `setLast`; gravar `.bak` também via helper atômico.

### [MÉDIA] `daemon/internal/api/spawn.go:37-51` + `session_resume.go:35-42` — `.tmp` com nome fixo em escritas concorrentes
`writeClaudeSettings` grava `<config>/claude-settings.json.tmp` e renomeia; `writeSessionRecord` grava `sessions/<kind>-<card>.txt.tmp`. `buildSpawn` é chamado **fora do `idLock`** por `pty.ensure`/`pty.restart`/`ocWatch` e pode rodar concorrente para cards diferentes (mesmo arquivo `claude-settings.json` e mesmo `.tmp`) ou para o mesmo card (mesmo `.tmp` de sessão). Os dois `WriteFile`/`Rename` disputam o mesmo `.tmp`: um rename falha e `writeClaudeSettings` devolve `""` silenciosamente (card sobe sem statusline/settings do Claude); registros de sessão podem trocar entre cards/ficar corrompidos. Além disso `writeClaudeSettings` reescreve/renomeia o arquivo em **todo** spawn mesmo sem mudança.
**Correção:** usar `os.CreateTemp(dir, padrão+".*.tmp")` (ou mutex de pacote para settings) e só escrever se o conteúdo mudou; propagar/logar falha em vez de devolver "" calado.

### [BAIXA] `daemon/internal/store/store.go:524-536` + `hibernate.go:347` — `CardFlag` relê todos os workspaces do disco por card a cada passe (15 s)
`store.CardFlag(id, "noHibernate")` faz `listWs()` + lê/parseia **todos** os `workspaces/*.json` para cada card vivo a cada 15 s, com `store.mu` preso (bloqueia CLI `mutate`/save do canvas); erros de leitura viram `false` (card sem proteção `noHibernate` pode hibernar).
**Correção:** manter em memória o mapa `cardID → flags` (carregado no load do workspace/attach, atualizado no save) ou ler o JSON do workspace dono via `cardWs`; devolver erro/assumir default seguro quando a leitura falhar.

### Temp files — inventário
Além dos acima, os padrões `.tmp` fixos também existem em `catalog.go:126-137`, `providers.go:270-281`, `providers_presets`/`usage.go:85-97` (`usage-settings.json.tmp`), `main_windows.go:39-44` (pidfile) e `cmd/colmeia/agents.go:53-62`. Nenhum faz limpeza consistente do tmp em erro nem `fsync`; centralizar num util reduz o risco.

---

## 5) Testes — o que falta (os 5 que mais valem ganhar teste)

Hoje: `go test ./...` passa, mas `cmd/colmeia`, `cmd/colmeiad`, `internal/auth` e `internal/usage` **não têm nenhum teste**; `term` cobre só fluxo feliz básico; `api` cobre regras puras/hibernação com fakes, não o transporte/servidor real. Sem `-race` local, os testes de concorrência precisam rodar em CI com gcc.

1. **`internal/term` — ciclo de vida concorrente e limpeza de processos/handles** (`manager.go`, `pty_windows.go`, `pty_unix.go`): `Ensure` concorrente no mesmo id, `Kill`/`Hibernate`/`Wake`/`RestartWith` simultâneos, falha de `spawn` em wake/restart (deve preservar stub), `SubscribeAll`/`emit` com lote grande e cancelamento, verificação de que não sobram processos filhos nem handles abertos (Windows: `GetProcessHandleCount`; Unix: `/proc`). É a parte mais crítica e a que tem vazamentos/races acima.
2. **`internal/api` — servidor real: `dispatch`, `pumpOne`, `flushLocked`, `askUI`/`dropConn`, `isSlow`** (`server.go`, `ui.go`): framing JSON inválido, `recover` de panic, UI lenta/desconectada durante `ui.req`, ordenação `pty.write`/`resize`, offsets/UTF-8 partido no `pump`, e um teste concorrente de `hibernateSweep` + `seedBaseLater`/`wakeN` rodando sob `-race` (pegaria o mapa `s.base` sem lock e o `providersCache`).
3. **`internal/notes` + `internal/store` — persistência e recuperação**: CRUD de notas (Create título duplicado, Update com `baseMtime`/conflict, Append, Remove/deleteFile, RenameWorkspace/DeleteWorkspace, índice corrompido), `SaveWorkspace`/`LoadWorkspace` com `.bak`/`.corrupt-<ts>`, `RenameWorkspace`, `AddCard` sem sobrepor, `AddEdge/RemoveEdges`, e testes de **erro de escrita** (diretório somente-leitura/rename falhando) garantindo que a API devolve erro em vez de sucesso.
4. **`internal/api/providers` + `providers_presets` + `providers_keys` sob concorrência** (`providers.go` cache, `providers.go:327-335`) e **`ocshared` de verdade** (start/stop com processo falso no lugar de `opencode`, morte do servidor no meio do `ocWatchOnce`, `ocShutdown` durante `ocSharedURL`, pidfile/`ocReapOrphans`): hoje há bons testes com deps injetadas, mas falta o caso concorrente e o caminho de processo real/falha de spawn.
5. **`cmd/colmeia` (parse/CLI/cliente) e `cmd/colmeiad --stop`** — zero cobertura: `parse` de flags (`--no-*`, flags que consomem argumento, `--refresh`), `waitArgs`/`waitResults` (formato novo/legado), `readText` de stdin, `agents` cache concorrente, e no daemon `--stop` no Unix contra PID reaproveitado/pidfile velho (deve recusar sem matar), além de `internal/auth` (secret/token/Classify — segurança sem teste algum).

---

## 6) Simplificação (duplicação e funções enormes)

- **Duplicação de escrita atômica**: mesmo padrão tmp+rename copiado em ~12 lugares (`store.writeJSON/writeDurable`, `notes.writeAtomic`, `auth.go` segredo, `catalog.go`, `providers.go`, `spawn.go`, `session_resume.go`, `usage.go`, `history.go`, `main_windows.go`, `agents.go`, pidfile do opencode). Um util em `internal/fsutil` com variantes `WriteAtomic`/`WriteDurable` + temp único + limpeza elimina metade da seção 4.
- **Duplicação de comandos no `handleUI`/`handleCLI`**: `ui.go:113-118, 390-440` repete `ws.root.*`, `card.hibernate/wake`, `hibernate.*`, `daemon.keep.*`, `providers.*`; podiam delegar direto a `handleCLI("", ...)`/`providersCmd` para não divergirem (ex.: `ws.root.set` já delega, os outros não).
- **Funções gigantes de switch**: `handleCLI` (`cmds.go:326-943`, ~620 linhas, ~30 comandos), `handleUI` (`ui.go:108-448`), `run_` da CLI (`cmd/colmeia/main.go:187-732`, ~545 linhas) e `agentsCmd` (`agents.go:215-390`). Extrair handlers por família (`cards.go`, `notes.go`, `links.go`, `presets.go`, `providers.go`) facilitaria testes e reduziria o arquivo de 25 KB.
- **`buildSpawn` (`spawn.go:125-289`)** concentra resolução de preset/modelo, path/env, providers, opencode (setup/sessão/shared) e Windows PowerShell: quebrar em etapas puras (testáveis sem env/OS real) e isolar o `writeClaudeSettings`.
- **Duplicações entre pacotes/CLI daemon**:
  - `safeName` em `term/history.go:13-22` é cópia parcial de `store.SafeName` (sem `ReserveDevice` no Windows → histórico de card com nome de dispositivo pode sair diferente do workspace).
  - `defaultSock` Windows repetido em `cmd/colmeia/dial_windows.go:17-26` e `cmd/colmeiad/main_windows.go:54-63`; e `killChildren`/`Terminate` Unix em `main_unix.go:60-71` vs `pty_unix.go:55-63`.
  - Construção de comando de preset duplicada em `store.managerBase/WorkerCommand/reviewerCommand`, `api.hubPreset` e `AddUserPreset`; regex de modelo em `cmd/colmeia/agents.go:198` e `api/opencode_models.go:45`.
- **`hibernateSweep` (`hibernate.go:317-360`)**: acumula baseline + decisão + hibernação num loop com acesso manual ao mapa; separar em funções puras (`updateBaselines`, `pickHibernationCandidates`) resolve o race e fica testável.
- **`ocshared.go`** (`ocSharedURL:267-344`, `ocWatchOnce:433-670`): dois caminhos grandes repetindo a mesma lógica de checar saúde/subir/restartar/rebaixar `--standalone`; extrair `ensureHealthyServer`/`restartCards` reduziria ~200 linhas e o risco de divergência entre spawn e vigia.
- **`api/opencode.go`**: `opencodeHelp` podia ser `sync.Once` por binário ou usar cache sem lock durante exec; `api/catalog.go` e `providers.go` repetem cache disco+memória + broadcast.

---

## Resumo executivo (maiores riscos)

1. **Crash fatal do daemon** por escrita concorrente no mapa `s.base` do sweeper (`hibernate.go`) — corrigir primeiro.
2. **Perda silenciosa de dados/config** por `writeJSON`/notas sem `fsync` e sem propagar erro, e por `.tmp` fixo concorrente em `buildSpawn`.
3. **Processos órfãos no Unix** (kill só no pid/grupo do shell; `--stop` sem validar PID) e **handle de processo fechado cedo demais no Windows**.
4. **UI/loop de comandos travando** por `pty.ensure`/`opencode.models` síncronos com `exec` de até 15 s e por `wait --any` vazando goroutines.
5. **Robustez**: fila de digitação descartando erros em silêncio, cache vazio permanente do `opencode --help`, cache de providers com race, waits de CLI sem timeout.
