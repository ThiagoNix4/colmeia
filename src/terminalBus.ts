import type { CardInfo } from '../electron/types'
import { useStore } from './store'
import { toast } from './toast'
import { sendErrorText } from './sendErrors'

/** Distribui dados/eventos dos cards e notas para o handler certo (um listener IPC só por canal). */
type Handler = (data: string) => void
type ExitHandler = (code: number) => void
type VoidHandler = () => void
type InfoHandler = (info: CardInfo) => void
type NoteChangeHandler = (mtime: number) => void

const dataHandlers = new Map<string, Handler>()
const exitHandlers = new Map<string, ExitHandler>()
const hibernatedHandlers = new Map<string, VoidHandler>()
const wokeHandlers = new Map<string, VoidHandler>()
const infoHandlers = new Map<string, InfoHandler>()
const noteHandlers = new Map<string, NoteChangeHandler>()
const closeHandlers = new Map<string, VoidHandler>()

window.canvas.pty.onData((id, data) => dataHandlers.get(id)?.(data))
window.canvas.pty.onExit((id, code, error) => {
  if (error) {
    const node = useStore.getState().nodes.find((x) => x.id === id)
    const title = node?.type === 'terminal' ? node.data.title : ''
    toast.erro(title ? `${title}: ${sendErrorText(error)}` : sendErrorText(error))
  }
  exitHandlers.get(id)?.(code)
})
window.canvas.pty.onHibernated((id) => hibernatedHandlers.get(id)?.())
window.canvas.pty.onWoke((id) => wokeHandlers.get(id)?.())
window.canvas.pty.onInfo((id, info) => infoHandlers.get(id)?.(info))
window.canvas.app.onCanvasEvent((ev) => {
  if (ev.type === 'note-changed') noteHandlers.get(ev.id)?.(ev.mtime)
})

// Delete/Backspace com cards/notas selecionados: o App dispara o evento uma vez; o bus chama cada dono.
window.addEventListener('colmeia:close-nodes', (e) => {
  const ids = (e as CustomEvent<string[]>).detail
  if (!Array.isArray(ids)) return
  for (const id of ids) closeHandlers.get(id)?.()
})

export function subscribe(id: string, onData: Handler, onExit: ExitHandler) {
  dataHandlers.set(id, onData)
  exitHandlers.set(id, onExit)
  return () => {
    if (dataHandlers.get(id) === onData) dataHandlers.delete(id)
    if (exitHandlers.get(id) === onExit) exitHandlers.delete(id)
  }
}

export function subscribeHibernation(id: string, onHibernated: VoidHandler, onWoke: VoidHandler) {
  hibernatedHandlers.set(id, onHibernated)
  wokeHandlers.set(id, onWoke)
  return () => {
    if (hibernatedHandlers.get(id) === onHibernated) hibernatedHandlers.delete(id)
    if (wokeHandlers.get(id) === onWoke) wokeHandlers.delete(id)
  }
}

export function subscribeInfo(id: string, onInfo: InfoHandler) {
  infoHandlers.set(id, onInfo)
  return () => {
    if (infoHandlers.get(id) === onInfo) infoHandlers.delete(id)
  }
}

export function subscribeNoteChange(id: string, onChange: NoteChangeHandler) {
  noteHandlers.set(id, onChange)
  return () => {
    if (noteHandlers.get(id) === onChange) noteHandlers.delete(id)
  }
}

export function subscribeClose(id: string, onClose: VoidHandler) {
  closeHandlers.set(id, onClose)
  return () => {
    if (closeHandlers.get(id) === onClose) closeHandlers.delete(id)
  }
}
