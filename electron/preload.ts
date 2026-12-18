import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { CanvasEvent, LinkEdge, CardInfo, DaemonConnState, MemReport, NoteCard, Preset, ProviderKeyStatus, ProviderModel, ProviderStatus, PtySendResult, SpawnRequest, TranscriptResult, UsageReport, UsageSettings, Workspace } from './types'

const on = <A extends unknown[]>(channel: string, cb: (...args: A) => void) => {
  const fn = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A))
  ipcRenderer.on(channel, fn)
  return () => {
    ipcRenderer.removeListener(channel, fn)
  }
}

const api = {
  pty: {
    ensure: (req: SpawnRequest): Promise<{ replay: string; info: CardInfo; warning?: string }> => ipcRenderer.invoke('pty:ensure', req),
    restart: (id: string, opts?: { model?: string; effort?: string }): Promise<{ warning?: string } | null | void> =>
      ipcRenderer.invoke('pty:restart', id, opts),
    write: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: string) => ipcRenderer.send('pty:kill', id),
    detachAll: () => ipcRenderer.send('pty:detachAll'),
    killAll: () => ipcRenderer.send('pty:killAll'),
    setMeta: (id: string, patch: { title?: string }) => ipcRenderer.send('pty:setMeta', id, patch),
    send: (ids: string[], text: string): Promise<string[]> => ipcRenderer.invoke('pty:send', ids, text),
    sendDetailed: (ids: string[], text: string): Promise<PtySendResult> => ipcRenderer.invoke('pty:sendDetailed', ids, text),
    list: (): Promise<CardInfo[]> => ipcRenderer.invoke('pty:list'),
    onData: (cb: (id: string, data: string) => void) => on('pty:data', cb),
    onExit: (cb: (id: string, code: number, error?: string) => void) => on('pty:exit', cb),
    onHibernated: (cb: (id: string) => void) => on('pty:hibernated', cb),
    onWoke: (cb: (id: string) => void) => on('pty:woke', cb),
    /** Card hibernado por ociosidade ou manualmente (libera RAM; a conversa é retomada ao acordar). */
    hibernate: (id: string): Promise<{ id: string; hibernated: boolean }> => ipcRenderer.invoke('pty:hibernate', id),
    /** Acorda um card hibernado: replay completo (ring + separador). */
    wake: (id: string): Promise<{ replay: string; info: CardInfo } | null> => ipcRenderer.invoke('pty:wake', id),
    /** Estado do card depois de um replay de reconexão. */
    onInfo: (cb: (id: string, info: CardInfo) => void) => on('pty:info', cb),
    /** Card focado + visíveis (não hibernam). */
    focus: (id: string, visible: string[]) => ipcRenderer.send('card:focus', id, visible)
  },
  app: {
    info: (): Promise<{ socketPath: string; presetsPath: string; home: string }> => ipcRenderer.invoke('app:info'),
    newId: (): Promise<string> => ipcRenderer.invoke('app:newId'),
    pickDir: (current?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickDir', current),
    onRootChanged: (cb: (root: string) => void) => on('ws:rootChanged', cb),
    hibernate: {
      get: (): Promise<{ min: number }> => ipcRenderer.invoke('hibernate:get'),
      set: (min: number): Promise<{ min: number }> => ipcRenderer.invoke('hibernate:set', min)
    },
    keepDaemon: {
      get: (): Promise<{ keep: boolean }> => ipcRenderer.invoke('keepDaemon:get'),
      set: (keep: boolean): Promise<{ keep: boolean }> => ipcRenderer.invoke('keepDaemon:set', keep)
    },
    /** Estado atual da conexão com o daemon. */
    connection: (): Promise<DaemonConnState> => ipcRenderer.invoke('daemon:status:get'),
    /** Avisa quando a conexão cai, volta ou falha de vez. */
    onConnection: (cb: (s: DaemonConnState) => void) => on('daemon:status', cb),
    /** Tenta reconectar ao daemon depois de uma falha. */
    retryConnection: (): Promise<void> => ipcRenderer.invoke('daemon:retry'),
    /** Traz a janela para a frente (clique numa notificação). */
    focusWindow: () => ipcRenderer.send('app:focusWindow'),
    /** Salva uma imagem colada (PNG) em arquivo temporário e devolve o caminho. */
    savePastedImage: (data: ArrayBuffer): Promise<string> => ipcRenderer.invoke('app:savePastedImage', data),
    /** Caminho no disco de um arquivo arrastado para a janela ('' se não houver). */
    pathForFile: (f: File): string => {
      try {
        return webUtils.getPathForFile(f)
      } catch {
        return ''
      }
    },
    onCanvasEvent: (cb: (ev: CanvasEvent) => void) => on('canvas:event', cb),
    /** O main pede um flush do workspace antes de fechar. Responder com flushed(). */
    onFlush: (cb: () => void) => on('app:flush', cb),
    flushed: () => ipcRenderer.send('app:flushed')
  },
  transcript: {
    /** Conversa do card Claude (Modo Chat); since = offset devolvido na chamada anterior. */
    get: (id: string, since?: number, session?: string, statusOnly?: boolean, before?: number): Promise<TranscriptResult> =>
      ipcRenderer.invoke('transcript:get', id, since, session, statusOnly, before)
  },
  opencode: {
    /** ids provider/modelo de `opencode models` */
    models: (): Promise<string[]> => ipcRenderer.invoke('opencode:models')
  },
  presets: {
    get: (): Promise<Preset[]> => ipcRenderer.invoke('presets:get'),
    /** Recebe só os agentes do usuário; devolve a lista completa (builtins primeiro). */
    save: (list: Preset[]): Promise<Preset[]> => ipcRenderer.invoke('presets:save', list)
  },
  ws: {
    list: (): Promise<string[]> => ipcRenderer.invoke('ws:list'),
    load: (name?: string): Promise<Workspace> => ipcRenderer.invoke('ws:load', name),
    save: (ws: Workspace) => ipcRenderer.send('ws:save', ws),
    remove: (name: string): Promise<void> => ipcRenderer.invoke('ws:delete', name),
    rename: (from: string, to: string): Promise<string> => ipcRenderer.invoke('ws:rename', from, to),
    policy: (name: string, set?: string): Promise<string> => ipcRenderer.invoke('ws:policy', name, set),
    /** Organiza cards e notas em grade (tidy do daemon). */
    tidy: (): Promise<{ cards: number; notes: number }> => ipcRenderer.invoke('ws:tidy'),
    /** Agentes vivos por espaço de trabalho (id do ws → quantidade). */
    live: (): Promise<Record<string, number>> => ipcRenderer.invoke('ws:live')
  },
  links: {
    set: (edges: LinkEdge[]) => ipcRenderer.send('links:set', edges)
  },
  notes: {
    list: (ws: string): Promise<NoteCard[]> => ipcRenderer.invoke('notes:list', ws),
    create: (ws: string, title: string): Promise<NoteCard> => ipcRenderer.invoke('notes:create', ws, title),
    update: (ws: string, id: string, patch: Partial<Omit<NoteCard, 'id' | 'workspace'>>): Promise<NoteCard> =>
      ipcRenderer.invoke('notes:update', ws, id, patch),
    remove: (ws: string, id: string, deleteFile?: boolean): Promise<void> =>
      ipcRenderer.invoke('notes:remove', ws, id, deleteFile),
    read: (ws: string, ref: string): Promise<{ body: string; mtime: number }> => ipcRenderer.invoke('notes:read', ws, ref),
    write: (ws: string, ref: string, text: string, baseMtime: number): Promise<{ mtime: number }> =>
      ipcRenderer.invoke('notes:write', ws, ref, text, baseMtime),
    root: (): Promise<string> => ipcRenderer.invoke('notes:root'),
    /** Notas cujo .md existe na pasta de notas mas foram fechadas no canvas. */
    closed: (ws: string): Promise<{ title: string; file: string }[]> => ipcRenderer.invoke('notes:closed', ws),
    /** Reabre no canvas uma nota fechada (volta ao índice do workspace). */
    reopen: (ws: string, file: string): Promise<NoteCard> => ipcRenderer.invoke('notes:reopen', ws, file),
    /** Pasta das notas deste espaço de trabalho. */
    dir: (ws: string): Promise<string> => ipcRenderer.invoke('notes:dir', ws),
    /** Pasta das notas + vault do Obsidian que a contém ('' se não for do Obsidian). */
    vault: (ws: string): Promise<{ dir: string; vault: string }> => ipcRenderer.invoke('notes:vault', ws),
    /** Abre a pasta das notas no gerenciador de arquivos. */
    openFolder: (ws: string): Promise<void> => ipcRenderer.invoke('notes:openFolder', ws),
    /** Abre o .md no Obsidian (só quando a pasta de notas está num vault do Obsidian). */
    openObsidian: (ws: string, file: string): Promise<void> => ipcRenderer.invoke('notes:openObsidian', ws, file)
  },
  usage: {
    get: (): Promise<UsageReport> => ipcRenderer.invoke('usage:get'),
    setSettings: (s: UsageSettings): Promise<UsageReport> => ipcRenderer.invoke('usage:setSettings', s),
    onChange: (cb: (r: UsageReport) => void) => on('usage:changed', cb)
  },
  mem: {
    /** RAM por card + do sistema (push do daemon a cada ~15 s). */
    onChange: (cb: (r: MemReport) => void) => on('mem:changed', cb)
  },
  providers: {
    list: (): Promise<{ providers: ProviderStatus[]; checkedAt: number }> => ipcRenderer.invoke('providers:list'),
    refresh: (): Promise<{ providers: ProviderStatus[]; checkedAt: number }> => ipcRenderer.invoke('providers:refresh'),
    test: (id: string): Promise<ProviderStatus> => ipcRenderer.invoke('providers:test', id),
    models: (id: string): Promise<{ id: string; models: ProviderModel[] }> => ipcRenderer.invoke('providers:models', id),
    setPresets: (id: string, models: string[]): Promise<{ presets: string[]; removed: string[]; skipped: string[] }> =>
      ipcRenderer.invoke('providers:setPresets', id, models),
    addPreset: (id: string, model: string): Promise<{ preset: string; created: boolean }> =>
      ipcRenderer.invoke('providers:addPreset', id, model),
    key: {
      status: (id: string): Promise<ProviderKeyStatus> => ipcRenderer.invoke('providers:key:status', id),
      set: (id: string, key: string): Promise<{ saved: boolean; masked: string }> =>
        ipcRenderer.invoke('providers:key:set', id, key),
      rm: (id: string): Promise<{ saved: boolean }> => ipcRenderer.invoke('providers:key:rm', id),
      inject: (id: string, on: boolean): Promise<{ id: string; inject: boolean }> =>
        ipcRenderer.invoke('providers:key:inject', id, on)
    },
    onChange: (cb: (providers: ProviderStatus[]) => void) => on('providers:changed', cb)
  }
}

contextBridge.exposeInMainWorld('canvas', api)

// a toolbar reserva espaço para os botões nativos da janela (posição muda por sistema)
window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.dataset.platform = process.platform
})
export type CanvasApi = typeof api
