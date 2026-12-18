import { CARD_H, CARD_W, cleanCardTitle, uniqueTitle, useStore } from './store'
import { askConfirm } from './confirm'
import { cardKind } from './components/chatUtil'
import { toast } from './toast'

// Ações de card compartilhadas entre o canvas (menu do botão direito, cabeçalho) e o Modo Chat.
// O card montado (TerminalNode/NoteNode) registra os próprios handlers (renomear inline, reiniciar com
// reset do xterm, fechar com animação); sem ele (fora da tela) cai no caminho direto pelo store/IPC.

export type RestartOpts = { model?: string; effort?: string }
type Handlers = { rename?: () => void; restart?: (opts?: RestartOpts) => void | Promise<void>; remove?: () => void }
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

export async function restartCard(id: string, opts?: RestartOpts) {
  const node = useStore.getState().nodes.find((x) => x.id === id)
  const data = node?.type === 'terminal' ? node.data : undefined
  // Reiniciar abre um processo novo: o modo rápido do Claude é só da sessão e não sobrevive.
  if (data?.fast) useStore.getState().patchCard(id, { fast: false })
  const merged: RestartOpts = {
    ...(data?.model ? { model: data.model } : {}),
    ...(data?.effort ? { effort: data.effort } : {}),
    ...(opts ?? {})
  }
  const payload = Object.keys(merged).length ? merged : undefined
  const h = handlers.get(id)
  if (h?.restart) return h.restart(payload)
  const res = await window.canvas.pty.restart(id, payload)
  if (res && typeof res === 'object' && 'warning' in res && res.warning) toast.info(res.warning)
  const st = useStore.getState()
  st.patchCard(id, { status: 'running', exitCode: null })
  st.clearKeyStale(id)
  st.setChatWorking(id, false)
  st.setChatWaiting(id, null)
  st.setWaking(id, false)
}

export async function wakeCard(id: string) {
  const st = useStore.getState()
  st.patchCard(id, { fast: false }) // acordar remonta o comando: modo rápido não sobrevive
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

/** Duplica um cartão de agente no próximo espaço livre, com preset/modelo/esforço opcionais. */
export async function duplicateCard(
  sourceId: string,
  override?: { preset?: string; model?: string; effort?: string }
): Promise<string> {
  const st = useStore.getState()
  const n = st.nodes.find((x) => x.id === sourceId)
  if (!n || n.type !== 'terminal') throw new Error('cartão não encontrado')
  const newId = await window.canvas.app.newId()
  const titles = useStore.getState().nodes.map((x) => x.data.title)
  const base = cleanCardTitle(n.data.title, sourceId)
  const title = uniqueTitle(`${base} (cópia)`, titles)
  const w = n.width ?? n.measured?.width ?? CARD_W
  const h = n.height ?? n.measured?.height ?? CARD_H
  const nodes = useStore.getState().nodes
  const overlaps = (p: { x: number; y: number }) =>
    nodes.some((m) => {
      const mw = m.width ?? m.measured?.width ?? CARD_W
      const mh = m.height ?? m.measured?.height ?? CARD_H
      return p.x < m.position.x + mw + 24 && p.x + w + 24 > m.position.x && p.y < m.position.y + mh + 24 && p.y + h + 24 > m.position.y
    })
  let pos = { x: n.position.x + w + 24, y: n.position.y }
  for (let i = 0; overlaps(pos) && i < 20; i++) pos = { x: n.position.x + w + 24, y: pos.y + h + 24 }
  const model = override?.model !== undefined ? override.model : n.data.model
  const effort = override?.effort !== undefined ? override.effort : n.data.effort
  useStore.getState().addCard(
    {
      id: newId,
      preset: override?.preset ?? n.data.preset,
      title,
      cwd: n.data.cwd,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(n.data.noHibernate ? { noHibernate: true } : {})
    },
    pos,
    { width: w, height: h }
  )
  window.dispatchEvent(new CustomEvent('colmeia:reveal-node', { detail: { id: newId } }))
  return newId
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
  if (st.chatCard === id) st.set({ chatCard: null })
  deleteCard(id)
}

/** Sequência de interrupção conforme o provedor (Claude/opencode: Esc; Codex/Gemini/shell: Ctrl+C). */
export function stopSequence(kind: ReturnType<typeof cardKind>): string {
  if (kind === 'codex' || kind === 'gemini' || kind === 'shell' || kind === 'other') return '\x03'
  return '\x1b'
}

/** Manda o pedido de parada aos cards vivos (ignora encerrados/dormindo). */
export function stopCards(ids: string[]): number {
  const st = useStore.getState()
  let sent = 0
  for (const id of ids) {
    const n = st.nodes.find((x) => x.id === id)
    if (!n || n.type !== 'terminal') continue
    const lv = st.chatLive[id]
    const alive = lv ? lv.alive && !lv.hibernated : n.data.status === 'running' || n.data.status === 'starting'
    if (!alive) continue
    const preset = st.presets.find((p) => p.id === n.data.preset)
    window.canvas.pty.write(id, stopSequence(cardKind(preset, n.data.preset)))
    sent++
  }
  return sent
}

export function stopCard(id: string): number {
  return stopCards([id])
}
