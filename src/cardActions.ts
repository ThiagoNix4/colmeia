import { useStore } from './store'
import { askConfirm } from './confirm'

// Ações de card compartilhadas entre o canvas (menu do botão direito, cabeçalho) e o Modo Chat.
// O card montado (TerminalNode/NoteNode) registra os próprios handlers (renomear inline, reiniciar com
// reset do xterm, fechar com animação); sem ele (fora da tela) cai no caminho direto pelo store/IPC.

type Handlers = { rename?: () => void; restart?: () => void | Promise<void>; remove?: () => void }
const handlers = new Map<string, Handlers>()

export function registerCard(id: string, h: Handlers) {
  handlers.set(id, h)
  return () => {
    if (handlers.get(id) === h) handlers.delete(id)
  }
}

/** Renomeia no store e no daemon (mesmo caminho do cabeçalho do card). */
export function renameCard(id: string, raw: string) {
  const title = raw.trim()
  const n = useStore.getState().nodes.find((x) => x.id === id)
  if (!title || !n || n.data.title === title) return
  if (n.type === 'note') useStore.getState().patchNote(id, { title })
  else {
    useStore.getState().patchCard(id, { title })
    window.canvas.pty.setMeta(id, { title })
  }
}

/** Abre a edição do título no próprio card do canvas (se estiver montado). */
export const startCanvasRename = (id: string) => handlers.get(id)?.rename?.()

export async function restartCard(id: string) {
  const h = handlers.get(id)
  if (h?.restart) return h.restart()
  await window.canvas.pty.restart(id)
  const st = useStore.getState()
  st.patchCard(id, { status: 'running', exitCode: null })
  st.clearKeyStale(id)
  st.setChatWorking(id, false)
  st.setChatWaiting(id, null)
  st.setWaking(id, false)
}

export async function wakeCard(id: string) {
  const st = useStore.getState()
  st.setWaking(id, true)
  try {
    const res = await window.canvas.pty.wake(id)
    if (res) {
      st.patchCard(id, { status: res.info.alive ? 'running' : 'exited', exitCode: res.info.exitCode })
      st.clearKeyStale(id)
    }
    return res
  } finally {
    st.setWaking(id, false)
  }
}

export async function hibernateCard(id: string) {
  const res = await window.canvas.pty.hibernate(id)
  const st = useStore.getState()
  if (res?.hibernated) st.patchCard(id, { status: 'hibernated' })
  st.clearKeyStale(id)
  st.setChatWorking(id, false)
  st.setChatWaiting(id, null)
  st.setWaking(id, false)
  return res
}

/** Fecha o card (mata o terminal). A confirmação é de quem chama. */
export function deleteCard(id: string) {
  const h = handlers.get(id)
  if (h?.remove) return h.remove()
  const st = useStore.getState()
  const n = st.nodes.find((x) => x.id === id)
  if (n?.type === 'terminal') window.canvas.pty.kill(id)
  st.removeCard(id)
}

/** Pede confirmação (diálogo do app) e exclui o agente se o usuário aceitar. */
export async function requestDelete(id: string) {
  const st = useStore.getState()
  const n = st.nodes.find((x) => x.id === id)
  if (!n) return
  const running =
    n.type === 'terminal' &&
    (n.data.status === 'running' || n.data.status === 'starting' || !!st.chatLive[id]?.alive)
  const ok = await askConfirm({
    title: `Excluir "${n.data.title}"?`,
    body: running
      ? 'O agente está rodando e o terminal dele será encerrado. Isso não pode ser desfeito.'
      : 'O agente e o terminal dele serão fechados. Isso não pode ser desfeito.',
    confirmLabel: 'Excluir',
    danger: true
  })
  if (ok) confirmedDelete(id)
}

export function confirmedDelete(id: string) {
  const st = useStore.getState()
  st.set({ deleteAsk: null })
  if (st.chatCard === id) st.set({ chatCard: null })
  deleteCard(id)
}
