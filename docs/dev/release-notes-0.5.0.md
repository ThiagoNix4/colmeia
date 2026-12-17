# Colmeia 0.5.0

**Modo Chat**: converse com o Gerente e com as operárias como num aplicativo de mensagens, sem precisar olhar o terminal. Inclui tudo da 0.4.1.

## Novidades
- **Botão "Canvas | Chat"** na barra de cima. A escolha fica salva.
- **Conversa em balões** com texto formatado, código com botão "Copiar" e as ações do agente em fichas recolhidas, em português ("Rodando comando", "Lendo arquivo"...).
- **Lista de agentes** separada em Gerente e Operárias, com estado ao vivo (trabalhando, parado, esperando você, dormindo), pasta de trabalho, busca (Ctrl+K) e contador de mensagens não lidas.
- **"Este agente está esperando você"**: quando o agente faz uma pergunta ou pede permissão, aparecem botões com as opções, "Cancelar (Esc)" e "Ver no canvas". A caixa de texto fica travada para você não aprovar nada sem querer.
- **Botão Parar** enquanto o agente trabalha.
- **Seletor de modelo** no canto de cima mostrando o modelo atual.
- **Colar imagem** (print) ou arrastar arquivos para a conversa.
- **Avisos do Windows** quando um agente termina ou espera você (vários juntos viram um aviso só).
- **Rascunho por agente**: o que você estava escrevendo não se perde ao trocar de agente. Mensagens que falharam ficam com "Tentar de novo".
- **"Mostrar mensagens anteriores"** para conversas longas.
- **Menu do agente** (botão direito, "⋯", F2, Delete): Renomear, Trocar modelo, Acordar, Reiniciar, Ver no canvas, Criar link, Excluir com confirmação.

## Visual
- Cards com animação ao aparecer e sumir, brilho no selecionado, bolinha que pulsa quando trabalha e um pulso na ligação quando um card manda ordem.
- Tela de boas-vindas quando o espaço está vazio.

## Correções
- Notas: `colmeia note append` agora começa em linha nova (antes o texto grudava na linha anterior).
- Títulos dos cards sem o pedaço do id no fim.
- Botões de opção e caixas de marcar escuros (antes ficavam brancos).
- Card novo nasce dentro da tela.
- Letra do terminal um pouco maior (14).

## Notas técnicas
- Daemon/CLI: comando `transcript` lê a conversa (`.jsonl`) do Claude Code por offset, com paginação (`before`) e detecção de espera (`waiting`, `question`, `options`, `waitingMulti`) pela tela do PTY e por ferramentas pendentes.
- Nada muda nos seus dados: notas, espaços de trabalho e chaves continuam onde estavam.
