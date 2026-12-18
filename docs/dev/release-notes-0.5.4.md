# Colmeia 0.5.4

Chat completo para os agentes do opencode, seletor de modelo novo e muito acabamento. Inclui tudo das versões 0.5.1, 0.5.2 e 0.5.3, que não tinham sido lançadas.

## Novidades
- **Chat completo para agentes do opencode:** a conversa em balões agora funciona também com o opencode, não só com o Claude.
- **Seletor de modelo novo:** escolha o provedor (Claude ou opencode), veja cada modelo num cartão com Inteligência e Velocidade, busque pelo nome e ajuste o Esforço e a Velocidade. Modelos com o mesmo nome mostram de onde vêm ("opencode · grátis" ou "opencode go · grátis").
- **Ícones oficiais** dos provedores.
- **Busca no terminal** (Ctrl+Shift+F) com contador e destaques, e **busca na conversa** (Ctrl+F).
- **Atalhos:** Ctrl+1/2 troca entre Quadro e Chat, Ctrl+K busca agente, `?` mostra todos os atalhos.
- **Menu do agente** com mais opções: Editar, Duplicar, Hibernar/Acordar, Modelo e esforço, Limpar conversa.

## Mudanças
- **Barra de cima mais limpa:** saíram o medidor de uso e o medidor de memória livre. O tamanho de memória de cada cartão continua no cartão.
- **Sem "Claude Padrão"** no seletor: só os modelos de verdade (Opus, Sonnet, Haiku, Fable).
- O Colmeia não usa o login da sua assinatura do Claude.

## Correções
- **"Manter rodando e fechar"** agora funciona no Windows: os agentes continuam vivos depois de fechar a janela, e o app fecha de verdade (antes ou os agentes morriam junto, ou o app ficava preso sem janela).
- O seletor de modelo não sai mais da janela e não fecha ao trocar de provedor.
- Agentes do opencode religam sozinhos mantendo a conversa quando o servidor do opencode cai.
- A pasta das notas não muda sozinha quando o Obsidian é instalado.
- Cartão novo fica dentro da pasta do espaço de trabalho.
- Lista do Chat sem as faixas coloridas; textos em português; avisos quando uma mensagem não é enviada.
- Mais de 26 ajustes visuais e de menus.

## Notas técnicas
- Daemon: o serviço de fundo sobe sempre destacado do app; escrita de arquivos atômica; fila de envio com código de erro; leitura da conversa do opencode (`transcript_opencode.go`).
- Nada muda nos seus dados: notas, espaços de trabalho e chaves continuam onde estavam.
