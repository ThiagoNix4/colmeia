package main

// Texto de ajuda (idêntico ao da CLI node original).
const noteHelp = `  colmeia note ls [--all]                       lista as notas ligadas a você (--all: todas, com marca [ligada])
  colmeia note new <título> [--near ID]         cria uma nota (imprime o caminho do .md)
  colmeia note read <ref>                       imprime o conteúdo (cru, para pipe)
  colmeia note path <ref>                       imprime só o caminho absoluto
  colmeia note write <ref> <texto...|->         sobrescreve o conteúdo
  colmeia note append <ref> <texto...|->        acrescenta no fim
  colmeia note rm <ref> [--file]                remove do canvas (--file apaga o .md também)`

const refNote = `<ref> aceita o id, um prefixo dele ou o título da nota.`

const helpText = `colmeia — controla o Colmeia

  colmeia list                                  lista os cards
  colmeia presets                               lista os presets disponíveis
  colmeia preset new <título> --tool claude|opencode|codex|gemini --model <m> [--worker] | preset rm <id> | preset reset <id>
                                               (--worker: regras do WORKER.md no claude; no opencode o WORKER.md já entra sempre)
  colmeia tidy                                  arruma cards + notas numa grade (Gerente, operárias, notas)
  colmeia spawn <preset> [--title T] [--cwd D] [--near ID] [--model M]
                                               cria um card (imprime o id)
  colmeia send <id> <texto...> [--no-enter]     escreve no card e aperta Enter (acorda se hibernado; espera o TUI pronto)
  colmeia key <id> <ctrl-c|esc|enter|tab|up|down>  envia uma tecla (acorda se hibernado)
  colmeia broadcast <texto...> [--ids a,b]      envia para vários (padrão: todos menos você; acorda hibernados; falhas por card)
  colmeia read <id> [--lines N] [--raw]         últimas N linhas (padrão 40), compactas
  colmeia result <id> [--lines N]               bloco completo do último RESUMO: (compacto, até 40 linhas)
  colmeia wait <id...> [--all|--any] [--idle 5] [--timeout 600]
                                               espera cards ficarem ociosos (padrão: --all; hibernado conta ok)
  colmeia ask <id> <texto...> [--idle 8] [--lines N] [--raw] [--result] [--clear]
                                               send + wait + read numa tacada só (--result: como result; --clear: limpa a conversa do card depois)
  colmeia clear <id>                            zera a conversa do card (claude: /clear, opencode: /new; shell: erro)
  colmeia link <a> <b> [--pipe]                 aresta a→b: a comanda b (card↔nota: ler/escrever). --pipe: encaminha o RESUMO de a para b
  colmeia unlink <a> <b>                        remove a conexão entre dois cards
  colmeia focus <id>                            centraliza o card na tela
  colmeia kill <id>                             fecha o card (mata a sessão)
  colmeia workspace root [<pasta>]              mostra/define a pasta do projeto do workspace (define: Manager; "" limpa)
  colmeia hibernate <id>                        encerra o processo do agente mantendo a conversa (Manager/UI)
  colmeia wake <id>                             retoma um card hibernado na mesma conversa (Manager/UI)
  colmeia transcript <id> [--since N] [--json]  conversa do card Claude (lida do .jsonl): texto legível; --since = offset em bytes; --json = bruto
  colmeia mem [--json]                          RAM de cada card (árvore de processos) e RAM livre do sistema
  colmeia providers [--short] [--json] [--refresh]
                                               status dos providers de IA (claude, opencode, codex)
  colmeia providers models <id> [--json]       modelos de um provider (grátis/pago, ✓ selecionado)
  colmeia sessions                              lista os cards e se têm sessão persistente (daemon)
  colmeia detach <id>                           tira o card da tela mantendo a sessão viva (não é kill)
  colmeia screenshot [arquivo.png]              captura a janela do canvas
  colmeia agents [--free] [--tool T] [--short] inventário de agentes/modelos no PC + policy (--free: só grátis/locais, sujeitos a cota; --tool: filtra ferramenta; --short: 1 modelo recomendado por papel, ≤10 linhas)
  colmeia agents set <modelo> free|paid|auto     fixa o custo de um modelo (auto remove o override)
  colmeia --version | -v | version              versão do app
  colmeia policy [free|ask|all]                 mostra/define a política de modelos do workspace
  colmeia whoami                                id do card atual
  colmeia note ls [--all]                       lista as notas ligadas a você (--all: todas, com marca [ligada])
  colmeia note new <título> [--near ID]         cria uma nota (imprime o caminho do .md)
  colmeia note read <ref>                       imprime o conteúdo (cru, para pipe)
  colmeia note path <ref>                       imprime só o caminho absoluto
  colmeia note write <ref> <texto...|->         sobrescreve o conteúdo
  colmeia note append <ref> <texto...|->        acrescenta no fim
  colmeia note rm <ref> [--file]                remove do canvas (--file apaga o .md também)

<id> aceita o id, um prefixo dele ou o título do card.
Dentro de um card, só age em cards a que você aponta (aresta você→card) e notas ligadas a você; sem link: erro.
<ref> aceita o id, um prefixo dele ou o título da nota.
Use "-" como texto para ler do stdin.
read/ask/result removem ruído de TUI (linhas vazias repetidas, molduras, rodapés); --raw devolve a tela crua.`
