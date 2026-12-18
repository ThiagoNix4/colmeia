import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { DaemonClient } from './daemonClient'
import { INSTANCE, PRODUCT_NAME, dataDir, configDir, daemonSocketPath } from './instance'
import type { DaemonConnState, LinkEdge, NoteCard, Preset, ProviderModel, ProviderStatus, SpawnRequest, UsageSettings, Workspace } from './types'

// win32: named pipe por usuário e instância; unix: socket em XDG_RUNTIME_DIR (ver instance.ts)
const socketPath = daemonSocketPath()
const EXE = process.platform === 'win32' ? '.exe' : ''
const APP_START = Date.now()
// win32: Node.js costuma não estar instalado; cli/colmeia.cmd usa o próprio Colmeia.exe como Node
// (ELECTRON_RUN_AS_NODE) via esta variável, herdada daemon → cards. Sempre o executável DESTE app:
// um valor herdado de outra instalação apontaria para o .exe errado.
if (process.platform === 'win32') process.env.COLMEIA_NODE = process.execPath

// Perfil do Electron (localStorage, cache) e lock de instância única por instância: sem isso uma
// variante abriria a janela da outra ou dividiria o localStorage.
app.setName(INSTANCE)
app.setPath('userData', path.join(app.getPath('appData'), INSTANCE))
// Faz o GNOME associar a janela ao atalho <instância>.desktop (ícone na dock)
app.setDesktopName(`${INSTANCE}.desktop`)

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let win: BrowserWindow | null = null
// pede flush síncrono do histórico ao daemon antes de sair (atribuído em daemonMain)
let daemonFlush: () => Promise<unknown> = async () => {}
// pede ao daemon para encerrar antes de sair (keepDaemon=false; atribuído em daemonMain)
let daemonQuit: () => Promise<unknown> = async () => {}

// keepDaemon: manter o daemon vivo ao fechar o app (true = fica em segundo plano).
const keepDaemon = () => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(configDir(), 'config.json'), 'utf8')) as { keepDaemon?: boolean }).keepDaemon === true
  } catch {
    return false
  }
}

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    backgroundColor: '#0f1115',
    title: PRODUCT_NAME,
    icon: path.join(app.getAppPath(), 'assets/icon.png'),
    autoHideMenuBar: true,
    // barra de título integrada à toolbar (os botões nativos ficam por cima, à direita)
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const }
      : {
          titleBarStyle: 'hidden' as const,
          // mesma cor da toolbar; altura 43 deixa a linha inferior de 1 px contínua sob os botões nativos
          titleBarOverlay: { color: '#161a22', symbolColor: '#8b93a7', height: 43 }
        }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      sandbox: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.on('closed', () => (win = null))
}


// caminho dentro do asar → unpacked (binário/CLI precisam existir no disco)
// docs/ e cli/ ficam na raiz do app (dev: raiz do projeto; empacotado: app.asar)
const resDir = (name: string) => {
  const c = [path.join(app.getAppPath(), name), path.join(process.cwd(), name)]
  return c.find((p) => fs.existsSync(p)) ?? c[0]
}
const unpacked = (p: string) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep)

/** Copia colmeiad+cli+docs p/ ~/.local/share/<instância>/<versão>/ (atômico: tmp + rename); reaproveita se já existe. */
function stageAppImage(bin: string, cli: string, docs: string) {
  const base = dataDir()
  // win32: o instalador sobrescreve o app com a mesma versão; sem o hash do binário a pasta antiga
  // (com o colmeiad velho) seria reaproveitada para sempre. Pasta nova → daemon novo é detectado.
  // win32: ConPTY moderno (conpty.dll + OpenConsole.exe) fica ao lado do colmeiad.exe; entra no hash.
  const conpty =
    process.platform === 'win32'
      ? ['conpty.dll', 'OpenConsole.exe'].map((n) => path.join(path.dirname(bin), n)).filter((f) => fs.existsSync(f))
      : []
  const tag =
    process.platform === 'win32'
      ? `${app.getVersion()}-${conpty.reduce((h, f) => h.update(fs.readFileSync(f)), createHash('sha256').update(fs.readFileSync(bin))).digest('hex').slice(0, 8)}`
      : app.getVersion()
  const dest = path.join(base, tag)
  const out = { bin: path.join(dest, 'colmeiad' + EXE), cli: path.join(dest, 'cli'), docs: path.join(dest, 'docs') }
  if (fs.existsSync(out.bin) && fs.existsSync(out.cli) && fs.existsSync(out.docs)) return out
  fs.mkdirSync(base, { recursive: true })
  const tmp = `${dest}.tmp-${process.pid}`
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.mkdirSync(tmp, { recursive: true })
  fs.copyFileSync(bin, path.join(tmp, 'colmeiad' + EXE))
  if (!EXE) fs.chmodSync(path.join(tmp, 'colmeiad'), 0o755)
  for (const f of conpty) fs.copyFileSync(f, path.join(tmp, path.basename(f)))
  fs.cpSync(cli, path.join(tmp, 'cli'), { recursive: true })
  fs.cpSync(docs, path.join(tmp, 'docs'), { recursive: true })
  fs.rmSync(dest, { recursive: true, force: true }) // cópia parcial antiga
  fs.renameSync(tmp, dest)
  if (process.platform === 'win32') {
    // melhor esforço: remove cópias de versões antigas; os *.tmp-<pid> (outra instância copiando) ficam
    try {
      for (const name of fs.readdirSync(base)) {
        if (name === tag || name.includes('.tmp-')) continue
        const old = path.join(base, name)
        try {
          // daemon antigo ainda rodando ("Manter daemon atual"): o .exe em uso não abre para escrita.
          // Pula a pasta inteira, senão cli/ e docs/ dos cards vivos seriam apagados antes da falha.
          const exe = path.join(old, 'colmeiad' + EXE)
          if (fs.existsSync(exe)) fs.closeSync(fs.openSync(exe, 'r+'))
          fs.rmSync(old, { recursive: true, force: true })
        } catch {
          /* em uso */
        }
      }
    } catch {
      /* ignora */
    }
  }
  return out
}

// ---- main = ponte fina; IPC do preload → socket do colmeiad ----
function daemonMain() {
  let bin = unpacked(process.env.COLMEIA_DAEMON_BIN || path.join(app.getAppPath(), 'out/colmeiad' + EXE))
  let cliDir = unpacked(resDir('cli'))
  let docsDir = unpacked(resDir('docs'))
  // AppImage / portable .exe (extrai p/ temp): o mount some ao fechar o app, mas o daemon sobrevive → copia p/ ~/.local/share/colmeia/<versão>/
  if (process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.platform === 'win32') {
    try {
      const r = stageAppImage(bin, cliDir, docsDir)
      bin = r.bin
      cliDir = r.cli
      docsDir = r.docs
    } catch (e) {
      dialog.showErrorBox(PRODUCT_NAME, `Falha ao copiar o daemon do AppImage: ${e instanceof Error ? e.message : e}`)
      app.exit(1)
    }
  }
  // Versão diferente do binário: pergunta ao usuário (reiniciar mata os cards vivos)
  const askRestart = async (running: string, expected: string) => {
    const r = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Manter daemon atual', 'Reiniciar daemon (cards morrem)'],
      defaultId: 0,
      cancelId: 0,
      title: PRODUCT_NAME,
      message: `O daemon em execução (${running}) é diferente do instalado (${expected}).`
    })
    return r.response === 1
  }
  const dc = new DaemonClient(
    socketPath,
    bin,
    ['--docs', docsDir, '--cli', cliDir, ...(process.platform === 'win32' ? ['--sock', socketPath] : [])],
    { cli: cliDir, docs: docsDir },
    askRestart
  )
  dc.appVersion = app.getVersion()
  let info = { socketPath, presetsPath: '', home: os.homedir() }
  const connectAttach = async () => {
    await dc.connect()
    info = await dc.attach()
  }
  let conn: DaemonConnState = { state: 'online' }
  const setConn = (s: DaemonConnState) => {
    conn = s
    send('daemon:status', s)
  }
  let ready: Promise<void> = connectAttach()
  const fatal = (err: unknown) => {
    dialog.showErrorBox(PRODUCT_NAME, `Falha ao conectar ao daemon: ${err instanceof Error ? err.message : err}`)
    app.exit(1)
  }
  ready.catch(fatal)
  const call = async <T>(cmd: string, args: Record<string, unknown> = {}) => {
    await ready
    return dc.call<T>(cmd, args)
  }
  const fire = (cmd: string, args: Record<string, unknown> = {}) => {
    void ready.then(() => dc.fire(cmd, args)).catch(() => {})
  }

  // Offsets: fim (em bytes) do que o renderer já recebeu por card. Chunks com fim ≤ offset são
  // duplicata do replay → descartados; sobreposição parcial é aparada.
  const known = new Map<string, number>()
  const reqs = new Map<string, SpawnRequest>() // último req de cada card (re-ensure após reset/reconexão)
  const ensuring = new Map<string, { offset: number; data: string; len?: number }[]>() // chunks retidos durante ensure em voo
  const pending = new Map<string, string>() // agrupa pty.data por frame (throttle por frame)
  let flushTimer: NodeJS.Timeout | null = null
  const queue = (id: string, data: string) => {
    pending.set(id, (pending.get(id) ?? '') + data)
    flushTimer ??= setTimeout(() => {
      flushTimer = null
      for (const [cid, d] of pending) send('pty:data', cid, d)
      pending.clear()
    }, 8)
  }
  const exitedReqs = new Map<string, SpawnRequest>() // último req de cards que saíram (restart os reativa)
  const tokens = new Map<string, number>() // token por ensure em voo (L6)
  const accept = (id: string, offset: number, data: string, len?: number) => {
    const have = known.get(id)
    const raw = typeof len === 'number' ? len : Buffer.byteLength(data)
    if (have === undefined || typeof offset !== 'number') {
      queue(id, data)
      if (typeof offset === 'number') known.set(id, offset + raw)
      return
    }
    if (offset > have) {
      // lacuna: bytes perdidos → replay do zero
      const req = reqs.get(id)
      if (req) {
        void ensure(req, true).catch(() => {})
        return
      }
      // sem req: não dá p/ refazer o replay; segue de onde chegou
      known.delete(id)
      queue(id, data)
      known.set(id, offset + raw)
      return
    }
    if (offset + raw <= have) return
    // aparar só quando o texto é UTF-8 válido (byteLength == len); senão entrega inteiro
    if (offset < have && Buffer.byteLength(data) === raw) data = Buffer.from(data).subarray(have - offset).toString()
    known.set(id, offset + raw)
    queue(id, data)
  }
  /** pty.ensure com retenção de chunks até o offset do replay ser conhecido. */
  const ensure = async (req: SpawnRequest, reset = false) => {
    reqs.set(req.id, req)
    const tok = (tokens.get(req.id) ?? 0) + 1
    tokens.set(req.id, tok)
    ensuring.set(req.id, [])
    try {
      const r = await call<{ replay: string; offset: number; info: unknown }>('pty.ensure', { req })
      // o que estava pendente (ainda não enviado) já está no replay
      pending.delete(req.id)
      known.set(req.id, r.offset)
      if (reset) send('pty:data', req.id, '\x1bc' + r.replay)
      return r
    } finally {
      if (tokens.get(req.id) === tok) {
        const held = ensuring.get(req.id) ?? []
        ensuring.delete(req.id)
        for (const h of held) accept(req.id, h.offset, h.data, h.len)
      }
    }
  }

  dc.onEvent((m) => {
    switch (m.ev) {
      case 'pty.data': {
        const id = m.id as string
        const held = ensuring.get(id)
        if (held) held.push({ offset: m.offset as number, data: m.data as string, len: m.len as number | undefined })
        else accept(id, m.offset as number, m.data as string, m.len as number | undefined)
        break
      }
      case 'pty.reset': {
        // daemon perdeu chunks deste card: refaz o replay do zero
        const req = reqs.get(m.id as string)
        if (req) void ensure(req, true).catch(() => {})
        break
      }
      case 'pty.hibernated':
        send('pty:hibernated', m.id)
        break
      case 'pty.woke': {
        // acordado por CLI: refaz o replay e avisa a UI
        const req = reqs.get(m.id as string)
        if (req) void ensure(req, true).catch(() => {})
        send('pty:woke', m.id)
        break
      }
      case 'ws.changed':
        send('ws:rootChanged', m.root)
        break
      case 'pty.exit': {
        const xid = m.id as string
        const tail = pending.get(xid)
        if (tail !== undefined) {
          send('pty:data', xid, tail)
          pending.delete(xid)
        }
        known.delete(xid)
        const lr = reqs.get(xid)
        if (lr) exitedReqs.set(xid, lr) // guarda p/ pty:restart
        reqs.delete(xid)
        tokens.delete(xid)
        send('pty:exit', m.id, m.code)
        break
      }
      case 'canvas': {
        const ev = m.event as { type?: string; id?: string } | undefined
        if (ev?.type === 'removeCard' && ev.id) {
          known.delete(ev.id)
          reqs.delete(ev.id)
          exitedReqs.delete(ev.id)
          pending.delete(ev.id)
          tokens.delete(ev.id)
        }
        send('canvas:event', m.event)
        break
      }
      case 'note-changed':
        send('canvas:event', { type: 'note-changed', id: m.id, mtime: m.mtime })
        break
      case 'usage.changed':
        send('usage:changed', m.report)
        break
      case 'mem.changed':
        send('mem:changed', { cards: m.cards ?? {}, availMB: m.availMB, totalMB: m.totalMB, lowMB: m.lowMB, relieved: m.relieved })
        break
      case 'providers.changed':
        // key.set/rm emitem o evento sem a lista de providers; não apaga a lista da UI.
        if (m.providers) send('providers:changed', m.providers)
        break
      case 'ui.req':
        if (m.op === 'screenshot') {
          const rid = m.rid
          const reply = (a: Record<string, unknown>) => dc.fire('ui.reply', { rid, ...a })
          if (!win || win.isDestroyed()) return reply({ ok: false, error: 'janela fechada' })
          win.webContents
            .capturePage()
            .then((img) => {
              fs.writeFileSync(m.file as string, img.toPNG())
              reply({ ok: true, result: m.file })
            })
            .catch((e) => reply({ ok: false, error: String(e?.message ?? e) }))
        }
        break
    }
  })
  daemonFlush = () => dc.call('app.flush', {}, 3000).catch(() => {})
  daemonQuit = () => (keepDaemon() ? Promise.resolve() : dc.quitAndWait())

  // Conexão caiu (fora do quit): avisa a UI, reconecta, re-anexa e refaz o replay de todos os cards
  let reconnecting = false
  let reconnectP: Promise<void> | null = null
  const startReconnect = (): Promise<void> => {
    if (reconnectP) return reconnectP
    reconnecting = true
    setConn({ state: 'reconnecting' })
    ensuring.clear()
    const p = (async () => {
      let last: unknown
      for (let i = 0; i < 20 && !quitting; i++) {
        try {
          await connectAttach()
          return
        } catch (e) {
          last = e
          if (i < 19) await new Promise((r) => setTimeout(r, 1000))
        }
      }
      throw last ?? new Error('reconexão cancelada')
    })()
    reconnectP = p
    ready = p
    p.then(
      async () => {
        if (!dc.attached && !quitting) {
          // a conexão caiu de novo logo depois de anexar: recomeça
          reconnecting = false
          reconnectP = null
          void startReconnect()
          return
        }
        reconnecting = false
        reconnectP = null
        setConn({ state: 'online' })
        known.clear()
        for (const req of reqs.values()) {
          await ensure(req, true)
            .then((r) => send('pty:info', req.id, r.info))
            .catch(() => {})
        }
      },
      (e) => {
        reconnecting = false
        reconnectP = null
        if (!quitting) setConn({ state: 'failed', error: e instanceof Error ? e.message : String(e) })
      }
    )
    return p
  }
  dc.onClose(() => {
    if (quitting || reconnecting) return
    void startReconnect()
  })
  ipcMain.handle('daemon:status:get', () => conn)
  ipcMain.handle('daemon:retry', () => {
    if (quitting || reconnecting || conn.state === 'online') return
    void startReconnect()
  })

  // App reaberto: o primeiro ensure de cada card recria do zero a sessão que sobreviveu no daemon
  // (conversa nova, sem histórico). Cards criados depois de abrir (ex.: workers do Gerente) não são
  // afetados, porque nasceram depois de APP_START. A continuidade fica nas notas dos cards.
  const fresh = new Set<string>()
  ipcMain.handle('pty:ensure', (_e, req: SpawnRequest) => {
    if (fresh.has(req.id)) return ensure(req)
    fresh.add(req.id)
    return ensure({ ...req, freshBefore: APP_START }).catch((e) => {
      fresh.delete(req.id)
      throw e
    })
  })
  ipcMain.handle('pty:hibernate', async (_e, id: string) => {
    const r = await call<{ id: string; hibernated: boolean }>('card.hibernate', { id })
    return r
  })
  ipcMain.handle('pty:wake', async (_e, id: string) => {
    const req = reqs.get(id)
    if (!req) return null
    await call('card.wake', { id }) // pty.ensure em stub não acorda mais; wake explícito
    return ensure(req, true) // replay: ring + separador
  })
  ipcMain.on('card:focus', (_e, id: string, visible: string[]) => fire('card.focus', { id, visible }))
  ipcMain.handle('hibernate:get', () => call('hibernate.get'))
  ipcMain.handle('hibernate:set', (_e, min: number) => call('hibernate.set', { min }))
  ipcMain.handle('keepDaemon:get', () => call('daemon.keep.get'))
  ipcMain.handle('keepDaemon:set', (_e, keep: boolean) => call('daemon.keep.set', { keep }))
  ipcMain.handle('pty:restart', async (_e, id: string) => {
    known.delete(id) // sessão nova recomeça o contador de bytes
    const er = exitedReqs.get(id)
    if (er) {
      reqs.set(id, er)
      exitedReqs.delete(id)
    }
    try {
      return await call('pty.restart', { id })
    } finally {
      known.delete(id)
    }
  })
  ipcMain.on('pty:write', (_e, id: string, data: string) => fire('pty.write', { id, data }))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => fire('pty.resize', { id, cols, rows }))
  ipcMain.on('pty:kill', (_e, id: string) => {
    known.delete(id)
    reqs.delete(id)
    exitedReqs.delete(id)
    fire('pty.kill', { id })
  })
  ipcMain.on('pty:detachAll', () => fire('pty.detachAll'))
  ipcMain.on('pty:killAll', () => {
    known.clear()
    reqs.clear()
    exitedReqs.clear()
    fire('pty.killAll')
  })
  ipcMain.on('pty:setMeta', (_e, id: string, patch: { title?: string }) => fire('pty.setMeta', { id, patch }))
  ipcMain.handle('pty:send', (_e, ids: string[], text: string) => call('pty.send', { ids, text }))
  ipcMain.handle('pty:list', () => call('pty.list'))
  ipcMain.on('app:focusWindow', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // Linux: o gerenciador de janelas pode negar o foco a quem não é a janela ativa (no Wayland/GNOME
    // pode virar só o aviso "janela pronta"); pedir o foco ao app aumenta a chance onde é permitido
    if (process.platform === 'linux') app.focus({ steal: true })
  })
  // imagem colada no chat: vira arquivo temporário que o Claude Code lê com @caminho
  ipcMain.handle('app:savePastedImage', (_e, data: ArrayBuffer) => {
    const buf = Buffer.from(data)
    if (!buf.length || buf.length > 25 << 20) throw new Error('imagem inválida')
    const dir = path.join(os.tmpdir(), 'colmeia-paste')
    // /tmp é compartilhado no Linux: pasta só do usuário (0700) e nunca de outro dono
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32' && typeof process.getuid === 'function') {
      const st = fs.lstatSync(dir)
      if (!st.isDirectory() || st.uid !== process.getuid()) throw new Error('pasta temporária insegura')
    }
    // apaga colagens com mais de um dia
    try {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f)
        if (Date.now() - fs.statSync(p).mtimeMs > 24 * 3600_000) fs.rmSync(p, { force: true })
      }
    } catch {
      /* limpeza é opcional */
    }
    const file = path.join(dir, `${Date.now()}.png`)
    fs.writeFileSync(file, buf, { mode: 0o600 })
    return file
  })
  ipcMain.handle('transcript:get', (_e, id: string, since?: number, session?: string, statusOnly?: boolean, before?: number) =>
    call('transcript', { id, since: since ?? 0, session, statusOnly: !!statusOnly, before: before ?? 0 })
  )

  ipcMain.handle('app:info', async () => {
    await ready
    return info
  })
  ipcMain.handle('app:newId', () => call('app.newId'))
  ipcMain.handle('opencode:models', () => call('opencode.models'))
  ipcMain.handle('presets:get', () => call('presets.get'))
  ipcMain.handle('presets:save', (_e, list: Preset[]) => call('presets.save', { list }))
  ipcMain.handle('dialog:pickDir', async (_e, current?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Pasta do projeto',
      defaultPath: current || os.homedir(),
      properties: ['openDirectory', 'createDirectory']
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('ws:list', () => call('ws.list'))
  ipcMain.handle('ws:load', (_e, name?: string) => call('ws.load', { name }))
  ipcMain.on('ws:save', (_e, ws: Workspace) => fire('ws.save', { ws }))
  ipcMain.handle('ws:delete', (_e, name: string) => call('ws.delete', { name }))
  ipcMain.handle('ws:rename', (_e, from: string, to: string) => call('ws.rename', { from, to }))
  ipcMain.handle('ws:policy', (_e, name: string, set?: string) => call('ws.policy', { name, set }))
  ipcMain.on('links:set', (_e, edges: LinkEdge[]) => fire('links.set', { edges }))
  ipcMain.handle('notes:list', (_e, ws: string) => call('notes.list', { ws }))
  ipcMain.handle('notes:create', (_e, ws: string, title: string) => call('notes.create', { ws, title }))
  ipcMain.handle('notes:update', (_e, ws: string, id: string, patch: Partial<Omit<NoteCard, 'id' | 'workspace'>>) =>
    call('notes.update', { ws, id, patch })
  )
  ipcMain.handle('notes:remove', (_e, ws: string, id: string, deleteFile?: boolean) =>
    call('notes.remove', { ws, id, deleteFile })
  )
  ipcMain.handle('notes:read', (_e, ws: string, ref: string) => call('notes.read', { ws, ref }))
  ipcMain.handle('notes:write', (_e, ws: string, ref: string, text: string, baseMtime: number) =>
    call('notes.write', { ws, ref, text, baseMtime })
  )
  ipcMain.handle('notes:root', () => call('notes.root'))
  ipcMain.handle('usage:get', () => call('usage.get'))
  ipcMain.handle('usage:setSettings', (_e, s: UsageSettings) => call('usage.setSettings', { s }))
  ipcMain.handle('providers:list', () => call('providers.list'))
  ipcMain.handle('providers:refresh', () => call('providers.refresh'))
  ipcMain.handle('providers:test', (_e, id: string) => call('providers.test', { id }))
  ipcMain.handle('providers:models', (_e, id: string) => call('providers.models', { id }))
  ipcMain.handle('providers:setPresets', (_e, id: string, models: string[]) =>
    call<{ presets: string[]; removed: string[]; skipped: string[] }>('providers.presets.set', { id, models })
  )
  ipcMain.handle('providers:addPreset', (_e, id: string, model: string) =>
    call<{ preset: string; created: boolean }>('providers.preset.add', { id, model })
  )
  ipcMain.handle('providers:key:status', (_e, id: string) => call('providers.key.status', { id }))
  ipcMain.handle('providers:key:set', (_e, id: string, key: string) => call('providers.key.set', { id, key }))
  ipcMain.handle('providers:key:rm', (_e, id: string) => call('providers.key.rm', { id }))
  ipcMain.handle('providers:key:inject', (_e, id: string, on: boolean) => call('providers.key.inject', { id, on }))

  app.whenReady().then(async () => {
    try {
      await ready
    } catch {
      return
    }
    createWindow()
  })
}

let quitting = false
daemonMain()

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('window-all-closed', () => {
  // Fechar a janela encerra daemon e terminais — a menos que "manter ao fechar" esteja ligado
  // (keepDaemon=true), caso em que o daemon segue vivo em segundo plano.
  app.quit()
})

// Flush do workspace no quit: pede ao renderer para salvar agora (sem debounce) e espera a resposta.
// A trava de 600ms é obrigatória: se o renderer não responder, o app TEM de fechar mesmo assim.
let flushed = false
let quitTimer: NodeJS.Timeout | null = null

let flushing = false

// Encerra o daemon (quando keepDaemon=false) e só então fecha o app.
const finishQuit = () => void daemonQuit().then(() => app.quit())

app.on('before-quit', (e) => {
  quitting = true
  if (!flushed && win && !win.isDestroyed()) {
    e.preventDefault()
    send('app:flush')
    quitTimer ??= setTimeout(() => {
      flushed = true
      app.quit()
    }, 600)
    return
  }
  if (!flushed) {
    // janela já fechada (X): sem app:flush; flush do histórico (mesmo socket → depois do ws.save)
    e.preventDefault()
    if (!flushing) {
      flushing = true
      void daemonFlush().then(() => {
        flushed = true
        finishQuit()
      })
    }
    return
  }
  if (quitTimer) {
    clearTimeout(quitTimer)
    quitTimer = null
  }
})

ipcMain.on('app:flushed', () => {
  flushed = true
  if (quitTimer) {
    clearTimeout(quitTimer)
    quitTimer = null
  }
  // daemon: o renderer já salvou o workspace (ws.save enfileirado antes); flush do histórico e sai
  void daemonFlush().then(() => finishQuit())
})
