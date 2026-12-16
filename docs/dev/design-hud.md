# Design da interface (HUD) – Colmeia 0.4

Objetivo: uma interface calma, simples e coerente, com ícones de linha consistentes, nomes de modelo
corretos e animações discretas. Sem copiar outro app: aproveita o que o Colmeia já tem (canvas, cards,
favo dourado) e só arruma a casa.

## O que foi observado (teste com 2 agentes Claude + 2 opencode)

| Ponto | Antes (0.3.0) | Depois |
|---|---|---|
| Barra superior | quebrava em 2 linhas; título "Colmeia" duplicado (janela + barra) | 1 linha que também é a barra de título |
| Ícones | emoji misturados (💤 📁 ✎ 🗑 ↻ ×) | ícones de linha `lucide-react`, 16 px |
| Nomes de modelo | id cru (`opencode-go/deepseek-v4-pro`), "pago" em tudo do Claude | nome real ("DeepSeek V4 Pro") do catálogo models.dev |
| Nome do agente | "opencode opencode-go/deepseek…" | "DeepSeek V4 Pro" |
| Seletor de modelo | lista alfabética, grátis no fim, filtro só com +8 modelos | busca sempre visível, seções "OpenCode Zen" / "OpenCode Go", grátis primeiro, teclado |
| Menu Agentes | subtítulo = comando cru; "+ Novo agente" descia a cada preset | subtítulo amigável; "Novo agente" fixo no topo; lista com rolagem |
| Novo workspace | voltava para `~/ai-projects` | mantém a pasta atual |
| Fechar card rodando | fechava direto | pede segundo clique ("Fechar?") |

## Princípios

1. **Uma ação principal por área**: "+ Agente" é o botão dourado; o resto é secundário.
2. **Nome certo, id escondido**: o usuário vê o nome do modelo; o id fica em segundo plano (tooltip/linha fina).
3. **Ícone = provedor**: cada provedor tem um bloco colorido com o mesmo estilo de ícone.
4. **Movimento discreto**: popovers entram com fade+escala (160 ms), cards com 200 ms; respeita
   `prefers-reduced-motion`.
5. **Nada quebra linha**: em janelas estreitas os rótulos somem e ficam só os ícones com dica.

## Catálogo de modelos

- Fonte pública: `https://models.dev/api.json`, baixada pelo daemon, guardada resumida em
  `<config>/models-catalog.json` e atualizada uma vez por dia (em segundo plano quando já há cache).
- `COLMEIA_OFFLINE=1` desliga o download. Sem catálogo, o nome vem do id formatado.
- "Grátis" só para modelos do OpenCode Zen com custo zero (ou com `free` no id).
