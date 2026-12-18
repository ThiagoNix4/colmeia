# Caça a bugs — Colmeia 0.5.2

Lista levantada lendo `src/` e `electron/` (branch `correcoes-0.5.2`). Cada item traz arquivo:linha, o que o usuário sente e a gravidade. Itens marcados com `[x]` foram corrigidos nesta rodada.

## ALTA

- [x] **A1 — Reconexão com o daemon sem aviso e matando o app** (`electron/main.ts:350-380`, `electron/preload.ts:33-62`)
  Quando o daemon cai/é reiniciado, a UI não recebe nenhum estado: os cards continuam parecendo normais (ou travados) sem mostrar "reconectando…". Se as 20 tentativas falham, `fatal(e)` abre um erro nativo e chama `app.exit(1)` em vez de oferecer "Tentar de novo". Também não há como pedir nova tentativa de dentro do app.

- [x] **A2 — Card fica morto para sempre se o primeiro `ensure` falhar na queda do daemon** (`src/nodes/TerminalNode.tsx:443-473`)
  O `catch` do `pty.ensure` escreve "falha ao iniciar", marca o card como `exited` e deixa `ready = false`. Os chunks seguintes ficam presos em `pendingChunks` e nunca aparecem; depois de reconectar, o card continua encerrado/mudo mesmo com a sessão viva no daemon.

- [x] **A3 — Nota duplicada "(conflito)" ao fechar durante o autosave, e conflito que não segura edição** (`src/nodes/NoteNode.tsx:55-104`, `206-223`, `71-77`)
  Se o autosave está gravando quando a nota fecha/troca de workspace, o cleanup de unmount grava de novo com o `mtime` antigo, dá conflito e cria uma nota extra `"<título> (conflito)"` com o mesmo texto. Além disso, quando o autosave detecta conflito (`catch`), a UI mostra "conflito", mas `conflictRef.current` continua `false`: a próxima tecla volta para "editando…" e tenta gravar por cima com mtime velho.

- [x] **A4 — Corrida ao trocar de workspace e tela presa em "Carregando…"** (`src/App.tsx:374-435`, `700-720`, `786-809`)
  Duas trocas rápidas de workspace deixam a resposta mais antiga sobrescrever a mais nova (inclusive viewport pelo `requestAnimationFrame` sem checagem). Se a troca falha e o fallback para o workspace anterior também falha, `ready` fica `false` e `bootError` não é preenchido: a tela fica para sempre em "Carregando…" sem botão de tentar de novo.

- [x] **A5 — Menu do agente sem Hibernar e com Acordar baseado em estado velho; sem Editar** (`src/components/CardMenu.tsx:76`, `240-244`; `src/App.tsx:929-949`; `src/components/ChatView.tsx:608-617`)
  O menu de botão direito (card e lista lateral do Modo Chat) só mostra "Acordar" quando `node.data.status === 'hibernated'` (estado do canvas escondido pode estar velho) e não oferece "Hibernar agora". Também falta a ação "Editar agente". O usuário não consegue hibernar/acordar/editar pelo menu como pedido.

- [x] **A6 — "acordando…" preso para sempre se o despertar falhar** (`src/useChatMonitor.ts:137`, `src/components/ChatView.tsx:446-475`, `552`)
  Ao enviar mensagem para card hibernado, `setWaking(id, true)` é ligado. Se o `pty.send` retorna o id mas o wake em segundo plano falha, o card continua `hibernated` e `chatWaking` nunca é desligado; o chat fica mostrando "acordando…" indefinidamente.

- [x] **A7 — Chave de API removida/desligada continua sendo usada nos cards abertos sem aviso** (`src/components/ProvidersPanel.tsx:143-183`; `electron/main.ts:519-522`)
  A chave é injetada no ambiente só na criação/reinício do card. Ao remover a chave (ou desligar a injeção), os cards já abertos seguem usando a chave antiga e nada avisa que precisa reiniciar.

## MÉDIA

- [x] **M1 — Duplicar agente pode criar card fora da tela** (`src/components/CardMenu.tsx:83-117`)
  A cópia nasce em `posição original + largura + 24` descendo até achar espaço, sem conferir a área visível nem chamar `reveal`; se o original está perto da borda/fora da tela, a cópia nasce fora da tela.

- [x] **M2 — Reiniciar sem tratamento de erro, resetando o terminal antes de dar certo e sem recuperar card com `ready=false`** (`src/nodes/TerminalNode.tsx:587-591`; `src/components/ChatView.tsx:876`; `src/cardActions.ts:33-38`)
  `restart()` chama `term.reset()` antes do `await` e não tem `catch`: se o daemon recusar, o terminal fica limpo e o card não volta; o botão "Reiniciar" do banner de encerrado no chat também chama `restartCard` sem `catch` (rejeição sem aviso). Se o `ensure` inicial tinha falhado, reiniciar não refaz o `ensure`.

- [x] **M3 — Acordar sem tratamento de erro e perdendo o que foi digitado** (`src/nodes/TerminalNode.tsx:186-197`, `403-408`, `667-671`)
  `wake()` não tem `catch`: rejeição sem aviso, `waking.current` volta a false mas o texto digitado em `typedRef` fica sem ser enviado e o usuário não vê erro. O card também não mostra "acordando…" enquanto o wake está em andamento.

- [x] **M4 — Troca de modelo no chat mostra o modelo errado quando falha** (`src/components/ChatView.tsx:549-558`)
  `changeModel` atualiza `picked` antes de confirmar o envio; se `deliver` falha, o select continua exibindo o modelo novo que não foi aplicado.

- [x] **M5 — Conversa do agente anterior pisca ao trocar de agente; aviso de modelo vaza para o próximo** (`src/useTranscript.ts:75-233`; `src/components/ChatView.tsx:333-341`)
  O reset do transcript acontece num `useEffect` (depois do paint), então na primeira renderização do agente novo aparecem entradas do agente antigo. `notice` (ex.: "Modelo trocado para…") não é limpo ao trocar de agente.

- [x] **M6 — Barra de broadcast sem tratamento de erro** (`src/components/BroadcastBar.tsx:27-33`)
  `send()` não tem `try/catch`: se o daemon desconectou, o clique não dá retorno, a rejeição fica sem tratamento e o texto não é limpo nem avisado. O timeout do flash também não é limpo.

- [x] **M7 — Botão da pasta sem tratamento de erro** (`src/components/Toolbar.tsx:345-348`)
  `pickDir()` chama `window.canvas.app.pickDir` sem `catch`; se o IPC falhar, a rejeição fica sem aviso e o botão parece não fazer nada.

- [x] **M8 — Painel de provedores apaga a chave digitada em erro de validação e deixa UI velha se o status falhar** (`src/components/ProvidersPanel.tsx:143-174`)
  `saveKey` limpa `keyInput` no `finally` mesmo quando a validação falha (o usuário precisa colar tudo de novo). Em `removeKey`, se `key.status` falhar depois de remover, a UI continua mostrando a chave salva.

- [x] **M9 — Atalhos globais conflitando com o terminal/chat** (`src/App.tsx:840-867`; `src/keyGuards.ts:26-29`)
  `Ctrl+1`/`Ctrl+2` são ignorados quando o foco está no terminal (`shouldIgnoreShortcut` inclui `.xterm`), embora a lista de atalhos diga que são globais. `Ctrl+K` no Modo Chat é bloqueado quando o foco está no campo de mensagem (`isEditableTarget`), então não funciona enquanto se digita. Ao mesmo tempo `Ctrl+K` no canvas precisa continuar sendo do shell.

- [x] **M10 — Card novo criado pela UI nasce com `cwd: ''`** (`src/App.tsx:629-641`; `src/nodes/TerminalNode.tsx:619-621`)
  `newCard` passa `cwd: ''`; até o `ensure` responder o cabeçalho mostra `/` (basename de vazio) e, se o autosave rodar antes, o workspace salva cwd vazio.

- [x] **M11 — Modelos do provedor antigo ficam no formulário ao trocar a ferramenta; Enter duplo no picker** (`src/components/AgentsMenu.tsx:306-316`; `src/components/AgentPicker.tsx:162-192`)
  `toolModels` não é limpo ao trocar de ferramenta: enquanto carrega (ou se falhar) o select mostra modelos do provedor anterior. No picker, pressionar Enter enquanto `opening` já está definido pode disparar outro `addPreset`/criação duplicada.

- [x] **M12 — "Trocar modelo" do Claude no menu não confere se o envio chegou** (`src/components/CardMenu.tsx:196-211`)
  `pty.send` resolve com a lista de ids que receberam; o menu ignora a lista e só trata rejeição. Se o card não estiver disponível (`[]`), o menu fecha sem trocar e sem avisar.

- [x] **M13 — Socket antigo fechando pode derrubar a conexão nova; `call` pode deixar promise pendente** (`electron/daemonClient.ts:68-95`, `124-136`)
  O handler de `close` não identifica qual socket fechou; no caminho de `destroy()` + reconexão, o `close` atrasado do socket antigo pode zerar `this.sock`/`attached` e rejeitar pendências do socket novo. Em `call`, se `s.write` lançar (socket destruído no meio), a entrada em `pending` fica até o timeout.

- [x] **M14 — Título antigo com sufixo de id ("Gerente 77fd") continua visível** (`src/App.tsx:386-409`, `src/store.ts:352-365`)
  Cards antigos salvos com `label + " " + id.slice(0,4)` continuam exibindo o sufixo no canvas, no chat e nos menus; o código novo só evita o sufixo em cards novos.

## BAIXA

- [x] **B1 — Timers sem limpeza em vários componentes** (`src/nodes/NoteNode.tsx:200`, `227`; `src/nodes/TerminalNode.tsx:499`, `559`; `src/components/ChatView.tsx:315`, `498`, `393`; `src/App.tsx:624`, `251`; `src/store.ts:160-181`)
  Timeouts de copiar/copiar caminho/fechar/renomear/rolar podem disparar depois do unmount ou de troca de workspace (o de `scheduleNoteGeometry` pode gravar na nota errada se o id coincidir). Na prática raramente aparece, mas é vazamento.

- [x] **B2 — `Ctrl+Shift+C/V` do terminal sem `catch` no clipboard** (`src/nodes/TerminalNode.tsx:363-371`)
  Se o Electron negar leitura/escrita do clipboard, a promise rejeita sem aviso.

- [x] **B3 — `EdgeMenu` não assina o store** (`src/App.tsx:171-175`)
  Se o link for removido por outro caminho com o menu aberto, ele fica na tela com dados velhos até clicar fora.

- [x] **B4 — Medidor de uso sem saída quando a primeira leitura falha** (`src/components/UsageMeter.tsx:77-86`)
  O placeholder é `pointer-events: none` e não abre; se `usage.get` falha na carga, só aparecem toasts e o chip fica "…" sem como tentar de novo.

- [x] **B5 — Visual: textos/ícones cortados em janela estreita e no cabeçalho do card** (`src/styles.css:80-110`, `199-212`, `611`; `src/nodes/TerminalNode.tsx:706-716`)
  Em larguras menores a toolbar pode estourar; `.chat-side-ws` usa ellipsis num container flex com texto solto (não corta com "…"); o ID do card ocupa espaço mesmo invisível no cabeçalho apertado; o botão "anterior" da busca usa `ChevronDown` rotacionado em vez do `ChevronUp`.
