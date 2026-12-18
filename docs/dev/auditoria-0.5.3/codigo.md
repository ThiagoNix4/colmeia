# Auditoria de código — front-end (`src/`) e Electron (`electron/`) — branch `melhorias-0.5.3`

Data: 2026-12-18 · Escopo: `src/` e `electron/` (revisão de código + simplificação; tipos/IPC) · Modo: somente leitura no código (nenhum arquivo editado, nada executado além de leituras; nenhum commit; único arquivo criado é este relatório).

Legenda de gravidade: **ALTA** = pode perder dados/corromper estado; **MÉDIA** = bug visível, corrida/vazamento relevante, contorno necessário; **BAIXA** = robustez, UX, manutenção.

## Verificações executadas

| Verificação | Resultado |
|---|---|
| `npm run -s typecheck` | OK (exit 0, sem saída) |
| Canais IPC preload × main | 55 no preload e 55 no main, **todos batem** (script de leitura sobre `electron/preload.ts` e `electron/main.ts`) |
| Busca por `any`, `as unknown as`, `as never`, `@ts-*`, `eslint-disable` | Nenhum `any` explícito em `src/`/`electron/`; 2 casts de contrato problemáticos + 1 de API privada do xterm + 1 cast numérico (`raf`) |
| Leitura do daemon (só para conferir contrato) | `pty.send` acorda hibernado em background (`daemon/internal/api/ui.go:221`); `s.emit({type:'presets'})` chega ao renderer como `canvas:event` (`server.go:338`); `spawnIn.Model` existe e cai em `cardModel`/`store.CardModel` quando omitido (`spawn.go:82,147-152`); `CardFlag`/`CardModel` leem o workspace salvo em disco |
| Contagem de linhas | `App.tsx` 1049, `ChatView.tsx` 1057, `TerminalNode.tsx` 886, `main.ts` 637, `store.ts` 555, `AgentsMenu.tsx` 457, `Toolbar.tsx` 400 |

---

## 1) Bugs reais e corridas

### [ALTA] `src/nodes/NoteNode.tsx:105-137` — autosave grava com `mtime` vencido quando há gravação em voo (conflito falso / perda de texto)

**Problema.** O debounce de autosave chama `api.write(wsRef.current, id, sent, mtimeRef.current)` (linha 115) sem esperar `inflight.current`. Se o usuário volta a digitar antes de a gravação anterior terminar (disco/antivírus lento, workspace em rede), o timer de 600 ms dispara de novo, `mtimeRef.current` ainda é o anterior e o daemon responde conflito. O código marca `conflictRef.current = true` e para de salvar (`NoteNode.tsx:127-130`) — conflito falso, com risco de o texto só ser recuperado no unmount como `"<título> (conflito)"`.

**Evidência.** O próprio `flushNote` (linhas 47-58) já reconhece o problema: ele espera `inflight.current` e usa `r.mtime` como base; o caminho do timer não faz o mesmo. `seq.current` só é incrementado no início de cada write (linha 112), não a cada tecla.

**Correção.** Serializar as gravações: no timer, se `inflight.current` existir, aguardar a promise (ou reagendar o timer) e só então chamar `api.write` com o `mtime` retornado; melhor ainda, encadear um único `savePromise` que sempre usa o `mtime` da última gravação concluída.

---

### [ALTA] `src/nodes/NoteNode.tsx:141-171,274-292,241-261,86-102` — fechar/desmontar nota pode descartar o que foi digitado durante o flush; `overwrite`/`reload`/leitura inicial podem sobrescrever digitação concorrente

**Problema.**
1. `flushNote` retorna `{ok:true}` depois de `api.write` mesmo quando `textRef.current !== text` (linhas 72-75); apenas deixa `dirty.current = true`. Em `close()` (linhas 277-291), se `r.ok` é `true` o código segue para `api.remove(workspace, id)` e `removeNote(id)` **sem verificar `dirty.current` de novo**. Se o usuário digitou enquanto o flush estava em voo, essas teclas são perdidas. O cleanup de unmount (linhas 166-167) tem o mesmo furo: `if (!r.ok && dirty.current) await fork()` — com `r.ok === true` e `dirty === true` não cria a cópia de segurança.
2. `overwrite()` (linhas 252-260) grava `textRef.current` e depois seta `dirty.current = false` incondicionalmente; se o usuário digitar durante o `await`, o autosave para e o texto novo não é gravado.
3. `reload()` (linhas 227-237) e a leitura inicial (linhas 86-102) fazem `setText(r.body)`/`textRef.current = r.body` sem checar `dirty.current`; digitação feita durante o `await` é substituída pelo conteúdo do disco (o relatório visual também aponta o caso inicial na UI).

**Correção.** `flushNote` deve retornar também se ainda há sujeira (`{ok, conflict, stillDirty}`) e `close()`/cleanup devem repetir o flush enquanto `dirty.current && !conflict` (ou criar a nota de conflito). Em `overwrite`/`reload`/leitura inicial, só aplicar/setar `dirty=false` quando `textRef.current` não mudou desde o snapshot; senão preservar o texto local e marcar conflito.

---

### [MÉDIA] `src/useTranscript.ts:99-103,134-136,207` + `src/components/ChatView.tsx:866-871` — chat de agente encerrado/hibernado fica eternamente em “Carregando conversa…”

**Problema.** `tick()` começa com `if (dead || busy || paused()) return`, e `paused()` devolve `true` para status `exited` ou `hibernated` (e `document.hidden`). O `useLayoutEffect` chama `void tick()` (linha 207), mas ele retorna antes de qualquer fetch, sem `setLoaded(true)`. Em `ChatView`, `loaded` fica `false` e a área mostra `Carregando conversa…` para sempre (linhas 866). Para um card já encerrado não existe transição de `paused` (o subscribe das linhas 218-225 nunca vê mudança), então a última conversa nunca aparece no Modo Chat.

**Correção.** Fazer uma primeira leitura mesmo pausado (ex.: `statusOnly` ou fetch normal) e só usar `paused()` para decidir se agenda o próximo poll; alternativamente, dentro do `if (paused())` chamar `setLoaded(true)` e mostrar mensagem própria em vez de “Carregando…”.

---

### [MÉDIA] `src/nodes/TerminalNode.tsx:488` — `pty.ensure` não envia `model` do card; agente duplicado pode subir com o modelo do preset

**Problema.** `CardData.model` e `SpawnRequest.model` existem (`src/store.ts:12`, `electron/types.ts:52-58`; daemon `spawnIn.Model` em `spawn.go:82`), e `CardMenu.duplicate` copia `model` para o novo card (`src/components/CardMenu.tsx:106-117`). Porém o `ensure` montado em `TerminalNode` envia apenas `{ id, preset, title, cwd, cols, rows }`, sem `model` (e sem `noHibernate`, que neste caso o daemon lê do workspace salvo). O daemon só acha o modelo via `s.cardModel[id]` (preenchido pelo spawn da CLI) ou `store.CardModel(id)` (workspace em disco). Para um card recém-duplicado com modelo diferente do preset, o autosave do workspace tem debounce de 1 s (`src/App.tsx:471-477`), então o `ensure` (disparado na montagem) normalmente chega antes de o registro com `model` existir no disco → o processo sobe com o modelo padrão do preset, enquanto a UI do chat mostra `node.data.model`. O mesmo vale para `restart` do daemon, que também omite `Model` (`daemon/internal/api/ui.go:153-160`).

**Correção.** Enviar `...(cur.model ? { model: cur.model } : {})` no objeto de `pty.ensure` em `TerminalNode.tsx:488` (e, se possível, fazer `CardMenu.duplicate`/`App.newCard` passarem o modelo também na criação).

---

### [MÉDIA] `src/store.ts:360-374` — `reverseEdge` pode criar duas arestas com o mesmo `id` (`e-<target>-<source>`)

**Problema.** `reverseEdge(id)` troca `source`/`target` e gera `id: \`e-${e.target}-${e.source}\`` sem verificar se já existe uma aresta nessa direção (o `connect` das linhas 385-404 faz merge; `reverseEdge` não). Clicar em “Inverter direção” quando já há link no sentido oposto (ou inverter duas vezes com outro link no meio) produz duas arestas com o mesmo `id`. Consequências: chaves duplicadas no React Flow; `getSlots` indexa `Map<edgeId, Slot>` (`src/edges/slots.ts:45,65`) e uma das arestas assume o slot da outra; `removeEdge(id)`/`setEdgeMode(id)` passam a afetar as duas; `unlink` só remove depois.

**Correção.** Reutilizar a lógica de `connect`/`unlink`: se já existir aresta na direção inversa, fazer merge/atualizar modo (e remover a original) ou simplesmente trocar `source/target` mantendo o `id` atual (mais simples e estável para `pulses`).

---

### [MÉDIA] `src/nodes/TerminalNode.tsx:226-227,523` + `src/nodes/NoteNode.tsx:174-196` + `src/App.tsx:646` — um listener IPC por card/nota no mesmo canal

**Problema.** Cada `TerminalNode` registra `onHibernated`, `onWoke` (linhas 226-227) e `onInfo` (linha 523) via `ipcRenderer.on`; cada `NoteNode` registra `onCanvasEvent` (linha 176); o `App` registra outro `onCanvasEvent` (linha 646). Com muitos cards/notas, todos os callbacks rodam em cada evento (O(N) por evento) e o `EventEmitter` do Electron emite `MaxListenersExceededWarning` acima de 10 listeners no mesmo canal. O `terminalBus` (`src/terminalBus.ts`) já resolve isso para `pty:data`/`pty:exit`; o mesmo padrão não foi usado nos demais eventos. Os listeners de `colmeia:close-nodes` em `window` (TerminalNode:653-659, NoteNode:297-303) também são um por card.

**Correção.** Estender o bus (ou criar `cardEvents.ts`/`canvasEventBus.ts`) com um único `onHibernated`/`onWoke`/`onInfo`/`onCanvasEvent` no módulo e despacho por `id` (Map de handlers) e assinatura que devolve cleanup; para `close-nodes`, um Map `id -> close` consultado uma vez no App.

---

### [MÉDIA] `src/App.tsx:515-518,957-962` + `src/nodes/TerminalNode.tsx:812-815` — `retryConnection` sem `catch` deixa a UI presa em “Reconectando…” sem botão

**Problema.** O botão “Tentar de novo” faz `setConn({state:'reconnecting'})` e `void window.canvas.app.retryConnection().catch(() => {})`. Se o `invoke` rejeitar (IPC indisponível/erro), o estado fica `reconnecting` para sempre e o banner de reconexão não oferece botão (o botão só existe no ramo `state !== 'online' && state !== 'reconnecting'`, linhas 948-965). O mesmo acontece no card. Além disso, a checagem inicial `window.canvas.app.connection().then(...).catch(() => {})` (linhas 515-518) engole a falha e o estado inicial do store é `{state:'online'}` (`src/store.ts:238`), mostrando “online” mesmo quando a consulta falhou.

**Correção.** No `catch` de `retryConnection`, chamar `setConn({ state: 'failed', error: errorText(err) })` e mostrar o aviso; na checagem inicial, em falha setar `failed` (ou `reconnecting`) em vez de manter `online`.

---

### [MÉDIA] `src/components/ProvidersPanel.tsx:53-68` + `src/components/AgentPicker.tsx:71-102` — `list()` e `refresh()` concorrentes: resposta velha pode sobrescrever a lista nova

**Problema.** Ambos disparam `providers.list()` e `providers.refresh()` em paralelo e cada um chama `setProviders(...)` ao resolver. `refresh()` faz sondagem dos binários (mais lento); `list()` costuma voltar antes, mas nada impede que `list()` (cache antigo) resolva depois de `refresh()`/`providers.changed` e sobrescreva a lista atualizada. Em `AgentPicker` o mesmo vale para `apply` (linha 74-83), e `providers.changed` pode ser aplicado entre as duas respostas. Em `ProvidersPanel` o comentário diz “cache imediato no open, refresh em background”, mas as duas chamadas partem juntas.

**Correção.** Encadear: `list()` primeiro (aplicar imediatamente se vivo) e só depois `refresh()`; ou usar uma sequência/flag (`refreshStarted`) para ignorar a resposta de `list()` que chegar depois do refresh/evento. Extrair um hook compartilhado `useProviderList()` para os dois componentes.

---

### [BAIXA] `src/components/ProvidersPanel.tsx:30,74-82,145-160,225-227` — texto da chave de API fica em memória após fechar o painel; status de chave sem guarda de montagem

**Problema.** `keyInput` guarda o que foi digitado no campo `type="password"`; fechar o painel só faz `setOpen(false)` e o valor continua no state do componente (que fica montado na toolbar), reaparecendo ao reabrir e permanecendo na memória do renderer indefinidamente. O efeito das linhas 74-82 dispara `providers.key.status` sem `live`/cleanup; respostas tardias atualizam state após fechar (inofensivo hoje, mas é o mesmo padrão dos outros efeitos que têm guarda). `saveKey`/`removeKey` também fazem `key.status(...).catch(() => null)` engolindo a falha da releitura de status.

**Correção.** Limpar `keyInput` (e `keyError`) ao fechar o painel e ao salvar; adicionar `let live = true`/cleanup no efeito de status; mostrar toast quando a releitura de status falhar.

---

### [BAIXA] `src/App.tsx:488-510` + `electron/preload.ts:34-35` — só os cards selecionados são enviados como “visíveis”; cards à vista mas não selecionados podem hibernar

**Problema.** `pty.focus(id, visible)` é documentado no preload como “Card focado + visíveis (não hibernam)” e no daemon `cardFocus` une `id` + `visible` em `s.focused` (`daemon/internal/api/hibernate.go:280-290`). O App calcula apenas `sel = nodes filtrados por selected` e envia `pty.focus(sel[0] ?? '', sel)`; na prática `focused == selected`. Um agente visível no canvas, porém não selecionado, não entra na proteção e pode hibernar pelo sweeper após o tempo de ociosidade, mesmo com o usuário olhando para ele (o contrato do daemon distingue foco de visibilidade).

**Correção.** Calcular os cards dentro do `viewRect()` (ou `rfRef.current.getIntersectingNodes(...)`/`getNodesBounds` + viewport) e enviá-los como `visible`, mantendo `sel[0]` como foco; se a regra desejada for realmente “só selecionado”, alinhar comentário/contrato do preload e daemon.

---

### [BAIXA] `src/components/ChatView.tsx:350-359,888-921,192-193` — estado de UI não é resetado ao trocar de agente (menu/renomear/busca/altura do texto)

**Problema.** O efeito de troca de `id` limpa `termText`, `termNotice` e `notice`, mas não limpa `menu`, `renaming`, `findOpen`/`findQuery`/`findIdx` nem `restartingId`. Na prática: (a) se o card do menu for removido por fora (CLI/outro agente) enquanto o menu está aberto, `menu` fica apontando para um id inexistente (o `CardMenu` retorna `null`, mas o estado fica; o botão “Mais ações” só fecha o `aria-expanded` porque compara `menu?.id === id`); (b) `renaming` pode ficar com `{id: antigo, where:'header'}` e, se o usuário voltar ao agente antigo, o campo de renomear reabre sozinho; (c) a busca da conversa (`findQuery`) e o contador passam a valer para a conversa do novo agente sem o usuário pedir. `dropping` também não é limpo se o arraste sair da janela sem `drop`/`dragleave` no alvo.

**Correção.** No efeito de troca de `id`, resetar `setMenu(null)`, `setRenaming(null)`, `setFindOpen(false)`, `setFindQuery('')`, `setFindIdx(0)`, `setRestartingId(null)`, `setDropping(false)` (ou derivar `menu`/`renaming` com checagem de id atual).

---

### [BAIXA] Timers/listeners sem cleanup completo

- `src/components/Markdown.tsx:135-143` — `CodeBlock.copy` faz `setTimeout(() => setCopied(false), 1400)` sem guardar/limpar no unmount; clicar “Copiar” e fechar o chat antes de 1,4 s agenda setState em componente desmontado.
- `src/components/RenameInput.tsx:53-59` — no `onBlur` recente, `setTimeout(() => !done.current && el.focus(), 0)` não é cancelado no unmount; foca elemento desconectado (inofensivo, mas é timer solto).
- `src/useChatMonitor.ts:27-43` — `batches`/`batchTimers` são de módulo e não são limpos no cleanup do efeito (`lines 250-257` só limpam `doneTimers`/`timer`). Se `enabled` cair durante os 800 ms de agrupamento, o timer dispara `flush()` depois do unmount lógico; além disso `batchTimers[kind]` não é zerado se `flush` lançar.
- `src/nodes/TerminalNode.tsx:200-220` — `wake()` assíncrono pode resolver depois de o card ser fechado/desmontado e chamar `toast.erro` para um card que o usuário já fechou (e `typedRef` é descartado porque o componente sumiu).
- `src/useTranscript.ts:237-255` — `loadOlder` não verifica se o componente ainda está montado após o `await`; `setLoadingOlder(false)`/`setHasOlder` rodam mesmo após unmount (React 19 ignora, mas o `catch` também engole a falha sem aviso).

**Correção.** Guardar ids de timer em refs e limpar no cleanup; usar `alive`/Abort nos efeitos assíncronos; no `loadOlder`, capturar erro e mostrar toast ou estado de erro na lista.

---

### [BAIXA] Erros engolidos sem aviso ao usuário (inventário)

- `src/App.tsx:515-518` (`connection()`), `:961` e `TerminalNode.tsx:814` (`retryConnection`) — já detalhado acima.
- `src/components/ChatView.tsx:260-264` — falha ao carregar modelos de provedor não-Claude vira lista vazia silenciosa (só o select fica sem opções).
- `src/components/ChatView.tsx:566-568,593` / `TerminalNode.tsx:388-395` / `Markdown.tsx:140` — falhas de clipboard silenciosas (o “Copiar” simplesmente não responde).
- `src/components/ProvidersPanel.tsx:154,178` — `key.status(...).catch(() => null)` sem aviso.
- `src/useTranscript.ts:251-253` — falha ao carregar mensagens antigas sem feedback (o botão volta ao normal e o usuário acha que não há mais nada).
- `src/useTranscript.ts:175` e `:293-309` — `markFailed(pid, reason)` recebe motivo, mas `useTranscript` não expõe toast; o chat depende do `failed` na bolha (ok), porém comandos com falha em `ChatView.sendText` só mostram texto no toast e o `chatDrafts` é restaurado só se vazio.
- `electron/main.ts` `fire()` (linhas 198-200) e `daemonClient.fire()` (`electron/daemonClient.ts:147-149`) ignoram erros de `ws.save`, `pty.write`, `card.focus` etc. por design; para `ws.save` vale considerar um ack para não perder silenciosamente o autosave em falha do daemon.

**Correção.** Padronizar `errorText()` + `toast.erro` (ou estado inline) para falhas visíveis; em `fire`, pelo menos logar (com `console.error` filtrado) falhas de comandos de persistência (`ws.save`).

---

## 2) Desempenho

### [MÉDIA] `src/components/ChatView.tsx:192,646,407,879` — re-render da conversa inteira a cada tecla e memoização da sidebar quebrada

**Problema.** `text` (rascunho) é assinado no topo do `ChatView` (`useStore(s => s.chatDrafts[id] ?? '')`, linha 192). Cada tecla:
1. re-renderiza o `ChatView` inteiro (header, busca, banners, lista de até 600 entradas com `items.map` nas linhas 879-921, rodapé e composer);
2. recria `newAgent` (`const newAgent = () => {...}`, linha 646) e `finishRename` (linha 407, sem `useCallback`), que são props de `<ChatSidebar>` memoizado (`ChatSidebar.tsx:179`). Como a prop `onNew`/`onRenameDone` muda de identidade, o `memo` nunca segura e **todos os `Row`** (que também não são `memo`, `ChatSidebar.tsx:18`) re-renderizam, cada um relendo `useAgentStatus`, `presets` e `chatUnread`;
3. o seletor `useShallow` de `flatCards` (linhas 156-165) roda de novo em todo update do store (O(n) cards) e cria um array novo descartado.

**Correção.** (a) mover o `textarea`/composer para um componente próprio (`ChatComposer`) que assina o draft e chama ações via store, deixando o `ChatView` sem assinar cada tecla; ou guardar o texto em estado local do composer e espelhar no store com debounce; (b) envolver `newAgent`, `finishRename`, `startRename` etc. em `useCallback` e `Row` em `memo`; (c) memoizar `items`/lista em `ChatTranscript` memoizado recebendo `items`, `find` e `onRetry`.

### Outros pontos de desempenho

- `src/components/BroadcastBar.tsx:14-26`: o seletor zustand monta `Set` de todos os terminais e varre `edges` em **todo** update do store, inclusive a cada frame de arraste de um card. O valor retornado é string (não re-renderiza se igual), mas o custo O(n+e) por frame existe. Cachear/derivar em um helper com memo por `nodes`/`edges`/`target`, ou assinar `nodes`/`edges` só quando o modo muda.
- `src/App.tsx:488-510`: `report(s)` filtra `nodes` O(n) em todo update de `nodes` durante arraste, mesmo quando a seleção não mudou (o `clearTimeout` só evita reenviar). Checar seleção com um seletor barato (`some selected`) ou comparar antes de montar o array.
- `src/nodes/TerminalNode.tsx:226-227,523`: N listeners IPC por card (ver B06) — além de memória, custo O(N) por evento `pty:data`/`pty:info`/`hibernated`/`woke` não afeta `pty:data` (já é bus), mas `onInfo`/`hibernated`/`woke` disparam todos os cards a cada evento.
- `src/edges/SmartEdge.tsx:48` + `src/edges/slots.ts:85-93`: `getSlots` é chamado como seletor zustand por aresta em todo update do store; quando `edges` não muda, ainda recalcula `signature(cache.ids, lookup)` percorrendo os endpoints de todas as arestas. Em grafos grandes, considerar calcular em `useMemo` no `FlowCanvas` e passar por contexto, ou cachear por (edges, nodes ref) fora do seletor de cada aresta.
- `src/useChatMonitor.ts:147-187`: `Promise.all` de um `transcript.get` por card Claude a cada 2,5 s (até 10 s quando nada muda). Já é limitado por delay; ok para poucos cards, mas com 30+ agentes Claude é N RPCs a cada 2,5 s. O `monitor` já recebe `pty.list`; ideal seria o daemon empurrar `transcript.changed`/resumo por evento em vez de polling.
- `src/App.tsx:67-70` e `minimapColor`: ok (memo por `presets`).
- `src/memBus.ts:26` / `CardMem`: ok; `useMem` retorna o objeto inteiro, então todos os `CardMem` re-renderizam a cada push de 15 s, mas é barato; `MemMeter` idem.
- `src/components/highlight.tsx`/`Markdown`: `Memo` nos componentes ajuda; no entanto `Markdown` recebe `search` objeto novo quando `find` está ativo (`ChatView.tsx:891`), então toda mensagem re-renderiza a cada mudança de busca (esperado para destacar). Fora da busca, `search` é `undefined` e o `memo` segura.

---

## 3) Simplificação e código morto

### 3.1 Duplicações concretas

| Duplicação | Onde | Proposta |
|---|---|---|
| Normalização de erro do IPC | `src/errors.ts:2-6` (`errorText`), `src/App.tsx:41-44` (`ipcError`), `src/components/AgentsMenu.tsx:173-175`, `src/components/AgentPicker.tsx:14-15` (`cleanErr`), `src/useTranscript.ts:48-53` (`readError`) | Manter só `errorText` em `errors.ts`; `App.ipcError` vira `errorText`; `readError` usa `errorText` + detecção de “card encerrado/nao encontrado”; remover `cleanErr`/regex locais. |
| Fechar menu ao clicar fora + Esc + posicionar dentro da janela | `src/App.tsx:155-170` (EdgeMenu), `205-238` (NoteMenu), `CardMenu.tsx:39-76`, `AgentsMenu.tsx:134-151`, `ProvidersPanel.tsx:37-51`, `Toolbar.tsx:63-77` e `238-252`, `UsageMeter.tsx:62-73` | Criar `src/hooks/usePopover.ts` (ou `useDismiss(ref, onClose, enabled)` + `useClampedPos(ref, x, y)`); cada menu usa 2 chamadas em vez de ~40 linhas repetidas. |
| Menus de canvas dentro do App | `EdgeMenu` (`App.tsx:155-203`), `NoteMenu` (`205-267`) | Mover para `src/components/EdgeMenu.tsx` e `src/components/NoteMenu.tsx` (como `CardMenu`). |
| Ações de card (wake/restart/hibernate/delete) | `cardActions.ts:33-79` × `TerminalNode.tsx:200-220,661-681` × `ChatView.tsx:469-483,516-527` | Uma única implementação em `cardActions.ts`; `TerminalNode` registra só o que é específico do DOM (renomear inline, `term.reset()`); `startWaking` com timeout vira helper `wakeWithTimeout(id)` compartilhado. |
| Hibernar/acordar com toasts e patch | `TerminalNode.wake`, `cardActions.wakeCard/hibernateCard`, `CardMenu` handlers | Centralizar em `cardActions` (uma função `wakeCard` que trata `waking` no store, patch de status, `keyStale`, e dispara toast só quando chamada pela UI). |
| Cálculo de posição livre/duplicar card | `App.freeSpot/suggested` (`App.tsx:287-378`) × `CardMenu.duplicate` (`CardMenu.tsx:97-105`) | Extrair `src/placement.ts` com `freeSpot`, `suggested`, `findFreeNear`; `CardMenu` usa o mesmo helper. |
| Helpers de caminho Windows/Unix | `TerminalNode.tsx:149-150`, `Toolbar.tsx:26-27`, `chatUtil.ts:54`, `NoteNode.tsx:340` | `src/path.ts` (`isWinPath`, `basename`, `baseName`). |
| Lista/cache de modelos por provedor | `modelSwitch.ts:29-48`, `ChatView.tsx:246-268`, `CardMenu.tsx:41-61`, `AgentsMenu.tsx:327-346`, `AgentPicker.tsx:104-127`, `ProvidersPanel.tsx:109-128` | Hook `useProviderModels(provider)` + cache compartilhado em `modelSwitch.ts` (incluindo loading/erro), eliminando 5 estados/efeitos paralelos. |
| Status/labels de provedores | `ProvidersPanel.tsx:208-221` (`badge`), `AgentPicker.tsx:17-45` (`statusText`/`statusTone`), `providerInfo.ts` | Mover `statusText`/`statusTone`/`ProviderBadge` para `providerInfo.ts`/`ProviderStatusBadge.tsx`; reutilizar nos dois. |
| Lista de provedores (list+refresh+onChange) | `ProvidersPanel.tsx:53-82`, `AgentPicker.tsx:69-102` | Hook `useProviderCatalog()` único. |
| Ação “copiar” com feedback | `CardMenu.tsx:124-131`, `NoteNode.tsx:263-272`, `Markdown.tsx:135-143`, `TerminalNode.tsx:386-390` | Helper `copyText(text, okMsg)` com toast padronizado e fallback. |

### 3.2 Divisões propostas para componentes gigantes

- **`src/components/ChatView.tsx` (1057 linhas)** → manter `ChatView.tsx` como composição (~150 linhas) e extrair:
  - `chat/ChatHeader.tsx` (avatar, título editável, status, seletor de modelo, botões “Ver no canvas”/“⋯”);
  - `chat/ChatTranscript.tsx` (lista de mensagens, divider, ToolChip/ToolGroup, Dots, Empty, botão “anteriores”, âncora de scroll);
  - `chat/ChatComposer.tsx` (textarea + anexos + envio + dicas; assina `chatDrafts[id]` aqui, não no topo);
  - `chat/ChatTerminalComposer.tsx` (formulário de mensagem para terminais não-Claude);
  - `chat/ChatBanners.tsx` (keyStale, exited, waiting + botões de resposta);
  - `chat/ChatFindBar.tsx` (busca Ctrl+F) e hooks `useChatFind`, `useChatModel`, `useChatSend` (deliver/sendText/changeModel/restartAgent/startWaking). `toItems`, `isSlash`, `PASTE_RE`, `hhmm` vão para `chat/chatItems.ts`.
- **`src/nodes/TerminalNode.tsx` (886 linhas)** → manter o componente de render (~250 linhas) e extrair:
  - `xterm/session.ts` (ou hook `useXtermSession`) com criação/config do Terminal, Fit/Search addons, `subscribe` do `terminalBus`, `ensureOnce`, `onInfo`, resize/fit, `onData`, cleanup — hoje linhas 266-558;
  - `xterm/webglPool.ts` com `WebglSlot`/pool LRU/patch (linhas 47-111) e `THEME`/`FONT`/`SEARCH_DECORATIONS`/`SCROLLBACK_LINES`;
  - `nodes/TerminalCardHeader.tsx` (título inline, cwd, status, CardMem, botões) e `nodes/TerminalSearchBar.tsx` (busca Ctrl+Shift+F);
  - `useCardRegistration` (registro no `cardActions`, listeners `colmeia:close-nodes`, wake/restart/toasts).
- **`src/App.tsx` (1049 linhas)** → `App.tsx` fica com providers/retorno (~200 linhas):
  - `FlowCanvas.tsx` (já é ilha; mover `FlowCanvasProps`, `nodeTypes/edgeTypes`, `ipcError`);
  - `EdgeMenu.tsx` e `NoteMenu.tsx`;
  - `hooks/useWorkspaceOps.ts` (load/switch/create/rename/delete/flush, `wsOp`, `loadSeq`, `saveBlocked`);
  - `hooks/useCanvasEvents.ts` (`handleEvent`, `pendingEvents`, eventos `colmeia:reveal-node`/`close-nodes`, autosave, links.set, foco 60 s);
  - `canvasPlacement.ts` (`suggested`, `viewRect`, `freeSpot`, `reveal`).
- **`src/components/Toolbar.tsx` (400 linhas)** → `toolbar/WorkspaceMenu.tsx`, `toolbar/SettingsMenu.tsx`, `toolbar/ViewSwitch.tsx`; `Toolbar.tsx` só monta a barra.
- **`src/components/ProvidersPanel.tsx` (351) e `AgentPicker.tsx` (320)** → compartilhar `hooks/useProviderCatalog.ts`, `hooks/useProviderModels.ts`, `ProviderBadge.tsx`; `ProvidersPanel` quebra em `ProviderRow`, `ProviderModelsList`, `ProviderKeyBox`.
- **`src/components/AgentsMenu.tsx` (430)** → extrair `agents/usePresetForm.ts` (Draft/patch/save/reset/validate) e `agents/AgentRow.tsx`; o componente fica com lista/form.
- **`src/store.ts` (555)** → extrair tipos e funções puras (`CardData`, `agentStatusOf`, `toWorkspace`, `keyNoticeText`, `uniqueTitle`, `cleanCardTitle`) para `storeTypes.ts`/`agentStatus.ts`/`workspace.ts`; deixar `create()` com ações e estado. (Opcional: fatiar ações de chat e de canvas em módulos que recebem `set/get`.)

### 3.3 Código morto / ruído

- **`deleteAsk` é legado morto**: `src/store.ts:152,277`, `src/keyGuards.ts:22`, `src/ConfirmHost.tsx:8,10,16,54-63`, `src/cardActions.ts:102`. Nada no código atribui `deleteAsk` (busca `rg -n deleteAsk` só acha leituras/limpeza). `requestDelete` sempre usa `askConfirm`/`confirmAsk`. Remover o campo, o ramo do `ConfirmHost`, a checagem em `keyGuards` e a linha `st.set({deleteAsk:null})` de `confirmedDelete`.
- `src/App.tsx:33,1049`: importa/reexporta `Workspace` sem uso externo aparente (só `toWorkspace`/`Workspace` em tipos); remover o `export type { Workspace }` se ninguém importar de `App`.
- `src/components/ChatSidebar.tsx:145-165`: `{(<input ... />)}` — chaves/parênteses decorativos; simplificar para `(<input .../>)` ou JSX direto.
- `src/components/CardMenu.tsx:233-250`: para provedores não-Claude mostra um submenu “Trocar modelo” com todos os botões `disabled` e um texto de indisponibilidade. Não é ação; trocar por um único item desabilitado/nota ou ocultar o item quando `!canSwitchModel(kind)` (o `modelSwitchUnavailableReason` continua no tooltip). Reduz estado `providerModels`/`modelsLoading`/`modelsError` e o efeito das linhas 41-61 no caminho não-Claude.
- `src/nodes/TerminalNode.tsx:455,458-460`: `let raf = 0 as unknown as number` para guardar id de `setTimeout`; renomear para `fitTimer: ReturnType<typeof setTimeout> | undefined` e remover o cast.
- `src/components/ProviderIcon.tsx`/`AgentAvatar.tsx`: sem dead code; ok.
- `src/xtermWebglFix.ts`: não é dead code; é correção de API privada documentada (ver seção 4).

### 3.4 Estados/flags que podem enxugar

- `TerminalNode` mantém `restarting` (state) + `restartingRef` (ref) + `restarting` local; `ChatView` mantém `restartingId`. Se `restartCard` virar uma ação única com estado no store (`chatRestarting` ou reutilizar `chatWaking`) os spinners de card/chat/menu compartilham fonte.
- `wakeTimers` em `ChatView` + `waking.current`/`wakeRef` em `TerminalNode` + `chatWaking` no store fazem a mesma coordenação de “acordando”; um helper único evita os três caminhos divergirem (o `wakeCard` do menu não Preenche `typedRef`, por exemplo).
- `chatPending`/`PendingMsg` já são persistidos no store; `useTranscript` duplica `pending` local + `pendRef` (necessário para render, mas o formato `Pend`/`PendingMsg` poderia ser um só tipo).

---

## 4) Tipos e contrato IPC

### [MÉDIA] `electron/types.ts:115-125` + `src/App.tsx:595` — `CanvasEvent` não inclui o evento `presets`, forçando `as unknown as`

**Problema.** O daemon emite `{type:'presets', list}` pelo `canvas:event` (usado por `providers.presets.set`, `providers.preset.add`, comandos da CLI) e o `App` trata isso com `const pe = ev as unknown as { type: string; list?: Preset[] }`. O cast desliga a checagem de todos os campos do union nesse ponto.

**Correção.** Adicionar `| { type: 'presets'; list: Preset[] }` a `CanvasEvent` em `electron/types.ts` e trocar o cast por `if (ev.type === 'presets')` (o `switch` passa a checar `ev.list`).

### [MÉDIA] `electron/main.ts:194-563` — handlers IPC sem tipo de retorno; contrato declarado só no preload

**Problema.** `preload.ts` declara promessas concretas (ex.: `providers.key.set` → `{saved:boolean; masked:string}`; `ws.load` → `Workspace`; `notes.list` → `NoteCard[]`), mas o main faz `ipcMain.handle(..., () => call(...))` com `call<T>` genérico quase sempre sem `<T>`, devolvendo `Promise<unknown>` que o `ipcRenderer.invoke` tipado do preload “aceita” por ser `Promise<any>` na lib do Electron. Uma mudança no formato de resposta do daemon (ou um handler que devolva `undefined` por cedo) compila sem erro e só falha em runtime no renderer. Hoje os 55 canais existem nos dois lados (verificado), mas os formatos não são checados no main.

**Correção.** Declarar em `electron/types.ts` um mapa `IpcResults` (canal → resultado) e tipar cada handler `ipcMain.handle('x', (): Promise<IpcResults['x']> => call<IpcResults['x']>(...))`; no preload, tipar `invoke<K>` por esse mapa e derivar `CanvasApi` dele. Alternativa mais leve: pelo menos anotar os handlers que hoje não têm genérico (`ws:load`, `notes:*`, `providers:*`, `pty:ensure/wake`, `usage:*`, `presets:save`, `transcript:get`, `opencode:models`).

### [BAIXA] Outros casts / alinhamentos

| Local | Problema | Correção |
|---|---|---|
| `src/store.ts:22-36` (`NotesApi` + `window.canvas.notes as NotesApi \| undefined`) | Interface `NotesApi` reescrita à mão duplicando `electron/preload.ts:98-109`, e o cast finge `undefined` para app antigo sem checar `window.canvas` | Derivar `type NotesApi = CanvasApi['notes']` (import type de preload), ou mover a interface para `electron/types.ts`; manter o guard `window.canvas?.notes` se o caso “app antigo” for real (o preload sempre expõe `canvas`). |
| `src/edges/SmartEdge.tsx:42` `edgeMode({ data: props.data } as never)` | Cast `as never` só para passar um objeto parcial a `edgeMode(e: Edge)` | Tipar `edgeMode(e: Pick<Edge, 'data'>)` (ou `{ data?: unknown }`) em `store.ts:43` e remover o cast. |
| `src/nodes/TerminalNode.tsx:455` `0 as unknown as number` | Cast desnecessário (o id do `setTimeout` do DOM já é number) | `let fitTimer: ReturnType<typeof setTimeout> \| undefined`; usar `clearTimeout`/`setTimeout` sem cast. |
| `src/xtermWebglFix.ts:364` `term as unknown as {_core?...}` | Acessa API privada do xterm/addon (documentado; há guards e retorno `false` → fallback DOM) | Aceitável como está; isolar os tipos privados num `.d.ts`/módulo próprio e manter o try/fallback para quando o addon mudar. |
| `electron/preload.ts:4-10` `cb(...(args as A))` | Helper `on` confia na assinatura do canal; ok para IPC confiável, mas não valida nada | Aceitável; se adotar o mapa `IpcResults`, tipar `on` por canal também. |
| `electron/types.ts` `CardMeta.noHibernate` / `SpawnRequest` | `noHibernate` está no tipo do request/preload, mas o daemon não tem esse campo em `spawnIn` (lê do workspace em disco) | Ou remover de `SpawnRequest` (é usado só pelo `SpawnRequest`? `CardMeta` precisa para `WorkspaceCard`/`CardInfo`), ou documentar que só o `WorkspaceCard` persiste; passar `noHibernate` no ensure não teria efeito hoje. |
| `src/components/AgentsMenu.tsx:379` `e.target.value as AgentTool` | Cast de `<select>`; valores são os `TOOLS` filtrados (seguro na prática) | Opcional: helper `isAgentTool(v): v is AgentTool`. |

### Pontos positivos no contrato

- `src/global.d.ts:1-7` deriva `window.canvas` de `CanvasApi = typeof api` do preload — bom para manter renderer/preload alinhados.
- Todos os 55 canais usados no preload existem no main (comparação automática de strings `ipcRenderer.*` × `ipcMain.*`).
- `electron/types.ts` está coerente com os payloads principais de `Workspace`, `NoteCard`, `CardInfo`, `TranscriptResult`; nenhum `any` explícito no front/electron.

---

## 5) Observações de arquitetura/robustez (fora dos itens acima)

- `electron/main.ts:584-637` (quit/flush) merece atenção em outra rodada: o `before-quit` tem três caminhos (janela aberta → `app:flush`; janela fechada → `daemonFlush`; timeout 600 ms) e `app:flushed` pode chamar `finishQuit()` de novo depois do timeout, encerrando o daemon duas vezes (hoje `daemonQuit` é idempotente na prática para `keepDaemon=false`? `dc.quitAndWait()` faz outro `daemon.quit`, que já não responde). Vale um teste de integração de quit (janela aberta/fechada, keepDaemon on/off, renderer travado).
- `electron/daemonClient.ts:85-97`: `onClose_` checa `if (this.sock && this.sock !== sock) return`; se um socket antigo fechar enquanto um novo ainda está em `open()` (com `this.sock === null` até o connect resolver), o close do antigo limpa `this.pending` e dispara `closeHandlers` da tentativa nova. Investigar em concorrência de reconexão.
- `electron/main.ts:358-404`: em `startReconnect`, `reconnecting` é colocado em `false` e `ready` resolve antes de terminar o replay de `ensure()` de todos os cards; se a conexão cair durante o replay, `dc.onClose` chama `startReconnect` de novo concorrendo com o loop anterior. Mover `reconnecting=false`/`conn online` para depois do replay (com guarda de geração).
- `src/nodes/TerminalNode.tsx:459` (`ResizeObserver` debounce): `clearTimeout(raf)` antes do `return` no modo chat está correto; só renomear/typear (item 4).
- `src/App.tsx:591-661`: `pendingEvents` é enfileirado antes de `ready`; ok, mas fila não é limpa se o boot falhar e o usuário nunca recarregar; evento vindo da CLI pode pertencer ao workspace antigo após troca. Baixo impacto.
- `src/components/Toolbar.tsx` `SettingsMenu`: `hib` inicia em `0` e mostra “desligado” enquanto `hibernate.get` não resolve (ou se falhar); usar estado `number | null` com placeholder.
- `src/components/UsageMeter.tsx:45,104-111`: o input `limit` começa vazio mesmo quando já existe `opencodeDailyLimit` salvo e `onBlur` sempre grava (`undefined` se vazio), podendo limpar o limite existente sem o usuário pedir. Inicializar com o valor do report/config e só salvar se mudou.
- `src/components/ChatView.tsx:601-617` + `CardMenu.tsx:214-226`: `/model default` é enviado ao Claude quando a opção “Padrão” é escolhida; confirmar se o Claude Code aceita `default` como argumento (se não, escolher entre enviar `/model` sem argumento ou mapear para o alias real). Também não há `pending`/confirmação para a troca no `CardMenu` (só toast em falha do `pty.send`, não se o CLI rejeitar o comando).
- `src/components/AgentPicker.tsx:113-121,162-173`: `loading` pode ficar `'A'` após troca rápida para provedor com cache (efeito sai cedo), e `opening` não é resetado em sucesso (hoje não aparece porque o menu fecha em seguida; frágil se o fluxo mudar).
- `electron/main.ts` `stageAppImage` e `daemonMain` já foram cobertos pela auditoria do daemon/segurança; sem achado novo de front aqui.

---

## 6) Verificação e rastreabilidade

- Li todos os arquivos de `src/` e `electron/` (incluindo `xtermWebglFix.ts`, `xtermZoomFix.ts`, `styles.css` apenas na medida de classes citadas).
- `npm run -s typecheck` passou sem erros (exit 0).
- Nenhum teste de runtime foi executado (modo somente leitura; app/daemon não foram iniciados).
- Canais IPC: 55 no preload × 55 no main, interseção completa (script de leitura).
- Pendências para quem for corrigir: validar em execução os itens [ALTA] (fluxo de nota com escrita lenta/close) e [MÉDIA] (chat de card encerrado → carregando; duplicar agente com modelo diferente do preset).
