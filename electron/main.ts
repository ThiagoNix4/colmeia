import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { DaemonClient } from './daemonClient'
import { INSTANCE, PRODUCT_NAME, dataDir, configDir, daemonSocketPath } from './instance'
import type {
  CardInfo,
  DaemonConnState,
  LinkEdge,
  NoteCard,
  Preset,
  ProviderKeyStatus,
  ProviderModel,
  ProviderStatus,
  PtySendResult,
  SpawnRequest,
  TranscriptResult,
  UsageReport,
  UsageSettings,
  Workspace
} from './types'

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
// pede ao daemon para encerrar antes de sair (quando não é para manter; atribuído em daemonMain)
let daemonQuit: () => Promise<unknown> = async () => {}
// marca o daemon como "manter rodando" só nesta sessão (usado em "Manter rodando e fechar")
let daemonKeep: () => Promise<unknown> = async () => {}
// "Manter rodando e fechar" escolhido no diálogo vale só para este fechamento (não vira configuração)
let keepSession = false
// conta agentes vivos no daemon (atribuído em daemonMain)
let countLiveAgents: () => Promise<number> = async () => 0

// keepDaemon: manter o daemon vivo ao fechar o app (true = fica em segundo plano).
const keepDaemon = () => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(configDir(), 'config.json'), 'utf8')) as { keepDaemon?: boolean }).keepDaemon === true
  } catch {
    return false
  }
}
// manter o serviço vivo: configuração das Configurações ou escolha só deste fechamento
const keepOnClose = () => keepDaemon() || keepSession

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

const RENDERER_FILE = path.join(__dirname, '../renderer/index.html')

/** URL do app: origem do dev server (electron-vite dev) ou o index.html do build. */
const isAppUrl = (raw: string): boolean => {
  try {
    const u = new URL(raw)
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev) return u.origin === new URL(dev).origin
    if (u.protocol !== 'file:') return false
    const clean = new URL(u.href)
    clean.hash = ''
    clean.search = ''
    return path.resolve(fileURLToPath(clean)) === path.resolve(RENDERER_FILE)
  } catch {
    return false
  }
}

/** Só aceita IPC vindo do frame principal da janela, na URL do app. */
const isTrustedSender = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false
  const frame = event.senderFrame
  if (!frame || frame.parent !== null) return false // só frame principal (sem iframes)
  return isAppUrl(frame.url)
}

const handle = <A extends unknown[], R>(channel: string, fn: (event: Electron.IpcMainInvokeEvent, ...args: A) => R): void => {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('origem não autorizada')
    return fn(event, ...(args as A))
  })
}

const on = <A extends unknown[]>(channel: string, fn: (event: Electron.IpcMainEvent, ...args: A) => void): void => {
  ipcMain.on(channel, (event, ...args) => {
    if (!isTrustedSender(event)) return
    fn(event, ...(args as A))
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    backgroundColor: '#100e0b',
    title: PRODUCT_NAME,
    icon: path.join(app.getAppPath(), 'assets/icon.png'),
    autoHideMenuBar: true,
    // barra de título integrada à toolbar (os botões nativos ficam por cima, à direita)
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const }
      : {
          titleBarStyle: 'hidden' as const,
          // mesma cor da toolbar; altura 43 deixa a linha inferior de 1 px contínua sob os botões nativos
          titleBarOverlay: { color: '#19150f', symbolColor: '#a39a8a', height: 43 }
        }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      // monitor de agentes e avisos continuam rodando com a janela minimizada
      backgroundThrottling: false
    }
  })
  const w = win
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url)
      if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') void shell.openExternal(u.href)
    } catch {
      /* URL inválida: só nega */
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => {
    if (!isAppUrl(e.url)) e.preventDefault()
  })
  win.webContents.on('will-frame-navigate', (e) => {
    if (!isAppUrl(e.url)) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) w.loadURL(process.env.ELECTRON_RENDERER_URL)
  else w.loadFile(RENDERER_FILE)

  // Fechar com agentes vivos e "manter rodando" desligado: confirma antes de encerrar todos.
  let allowClose = false
  let asking = false
  w.on('close', (e) => {
    if (allowClose || quitting || keepOnClose()) return
    e.preventDefault()
    if (asking) return
    asking = true
    void (async () => {
      try {
        const n = await countLiveAgents()
        if (!n || keepOnClose()) {
          allowClose = true
          if (!w.isDestroyed()) w.close()
          return
        }
        const r = await dialog.showMessageBox(w, {
          type: 'warning',
          buttons: ['Fechar e encerrar', 'Manter rodando e fechar', 'Cancelar'],
          defaultId: 2,
          cancelId: 2,
          noLink: true,
          title: PRODUCT_NAME,
          message:
            n === 1
              ? 'Há 1 agente rodando. Fechar encerra ele.'
              : `Há ${n} agentes rodando. Fechar encerra todos.`
        })
        if (r.response === 0) {
          allowClose = true
          if (!w.isDestroyed()) w.close()
        } else if (r.response === 1) {
          keepSession = true
          await daemonKeep()
          allowClose = true
          if (!w.isDestroyed()) w.close()
        }
      } catch {
        /* erro ao perguntar: mantém a janela aberta */
      } finally {
        asking = false
      }
    })()
  })
  w.on('closed', () => (win = null))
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
      dialog.showErrorBox(PRODUCT_NAME, `Não consegui preparar o serviço do Colmeia (AppImage): ${e instanceof Error ? e.message : e}`)
      app.exit(1)
    }
  }
  // Versão diferente do binário: pergunta ao usuário (reiniciar encerra os agentes vivos)
  const askRestart = async (running: string, expected: string) => {
    const r = await dialog.showMessageBox({
      type: 'question',
      buttons: ['Manter o serviço atual', 'Reiniciar o serviço (encerra os agentes)'],
      defaultId: 0,
      cancelId: 0,
      title: PRODUCT_NAME,
      message: `O serviço do Colmeia em execução (${running}) é diferente do instalado (${expected}).`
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
    dialog.showErrorBox(PRODUCT_NAME, `Não consegui conectar ao serviço do Colmeia: ${err instanceof Error ? err.message : err}`)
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
      const r = await call<{ replay: string; offset: number; info: CardInfo }>('pty.ensure', { req })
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
        send('pty:exit', m.id, m.code, typeof m.error === 'string' && m.error ? m.error : undefined)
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
              // ignora qualquer caminho vindo de fora: grava sempre na pasta temp própria, com nome gerado
              const dir = path.join(os.tmpdir(), 'colmeia-shot')
              fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
              if (process.platform !== 'win32' && typeof process.getuid === 'function') {
                const st = fs.lstatSync(dir)
                if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid()) throw new Error('pasta temporária insegura')
              }
              const file = path.join(dir, `shot-${Date.now()}-${randomBytes(6).toString('hex')}.png`)
              fs.writeFileSync(file, img.toPNG(), { flag: 'wx', mode: 0o600 })
              reply({ ok: true, result: file })
            })
            .catch((e) => reply({ ok: false, error: String(e?.message ?? e) }))
        }
        break
    }
  })
  daemonFlush = () => dc.call('app.flush', {}, 3000).catch(() => {})
  daemonQuit = () => (keepOnClose() ? Promise.resolve() : dc.quitAndWait())
  // "Manter rodando e fechar" só nesta sessão: não grava keepDaemon no config.json;
  // ao reabrir o app o serviço zera o manter da sessão anterior e volta a perguntar.
  daemonKeep = async () => {
    try {
      await dc.call('daemon.keep.session')
    } catch {
      /* sem serviço: a janela fecha mesmo assim */
    }
  }
  countLiveAgents = async () => {
    try {
      const list = await Promise.race([
        call<CardInfo[]>('pty.list'),
        new Promise<null>((r) => setTimeout(() => r(null), 1000))
      ])
      if (Array.isArray(list)) return list.filter((c) => c.alive && !c.hibernated).length
    } catch {
      /* usa a contagem local abaixo */
    }
    return reqs.size
  }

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
  handle('daemon:status:get', (): DaemonConnState => conn)
  handle('daemon:retry', (): void => {
    if (quitting || reconnecting || conn.state === 'online') return
    void startReconnect()
  })

  // App reaberto: o primeiro ensure de cada card recria do zero a sessão que sobreviveu no daemon
  // (conversa nova, sem histórico). Cards criados depois de abrir (ex.: workers do Gerente) não são
  // afetados, porque nasceram depois de APP_START. A continuidade fica nas notas dos cards.
  const fresh = new Set<string>()
  handle('pty:ensure', (_e, req: SpawnRequest) => {
    if (fresh.has(req.id)) return ensure(req)
    fresh.add(req.id)
    return ensure({ ...req, freshBefore: APP_START }).catch((e) => {
      fresh.delete(req.id)
      throw e
    })
  })
  handle('pty:hibernate', async (_e, id: string): Promise<{ id: string; hibernated: boolean }> => {
    const r = await call<{ id: string; hibernated: boolean }>('card.hibernate', { id })
    return r
  })
  handle(
    'pty:wake',
    async (_e, id: string): Promise<{ replay: string; offset: number; info: CardInfo } | null> => {
      const req = reqs.get(id)
      if (!req) return null
      await call('card.wake', { id }) // pty.ensure em stub não acorda mais; wake explícito
      return ensure(req, true) // replay: ring + separador
    }
  )
  on('card:focus', (_e, id: string, visible: string[]) => fire('card.focus', { id, visible }))
  handle('hibernate:get', (): Promise<{ min: number }> => call<{ min: number }>('hibernate.get'))
  handle('hibernate:set', (_e, min: number): Promise<{ min: number }> => call<{ min: number }>('hibernate.set', { min }))
  handle('keepDaemon:get', (): Promise<{ keep: boolean }> => call<{ keep: boolean }>('daemon.keep.get'))
  handle(
    'keepDaemon:set',
    (_e, keep: boolean): Promise<{ keep: boolean }> => call<{ keep: boolean }>('daemon.keep.set', { keep })
  )
  handle('pty:restart', async (_e, id: string, opts?: { model?: string; effort?: string }): Promise<void> => {
    known.delete(id) // sessão nova recomeça o contador de bytes
    const er = exitedReqs.get(id)
    if (er) {
      reqs.set(id, er)
      exitedReqs.delete(id)
    }
    try {
      return await call('pty.restart', { id, ...(opts ?? {}) })
    } finally {
      known.delete(id)
    }
  })
  on('pty:write', (_e, id: string, data: string) => fire('pty.write', { id, data }))
  on('pty:resize', (_e, id: string, cols: number, rows: number) => fire('pty.resize', { id, cols, rows }))
  on('pty:kill', (_e, id: string) => {
    known.delete(id)
    reqs.delete(id)
    exitedReqs.delete(id)
    fire('pty.kill', { id })
  })
  on('pty:detachAll', () => fire('pty.detachAll'))
  on('pty:killAll', () => {
    known.clear()
    reqs.clear()
    exitedReqs.clear()
    fire('pty.killAll')
  })
  on('pty:setMeta', (_e, id: string, patch: { title?: string }) => fire('pty.setMeta', { id, patch }))
  handle('pty:send', async (_e, ids: string[], text: string): Promise<string[]> => {
    try {
      const r = await call<PtySendResult>('pty.send', { ids, text })
      return Array.isArray(r?.sent) ? r.sent : []
    } catch (err) {
      // A rejeição do IPC perde propriedades do erro: leva o código no texto para o sendErrors mapear.
      const e = err as { code?: unknown; message?: unknown }
      const msg = typeof e?.message === 'string' ? e.message : String(err)
      const code = typeof e?.code === 'string' && e.code ? `[${e.code}] ` : ''
      throw new Error(`${code}${msg}`)
    }
  })
  handle('pty:sendDetailed', (_e, ids: string[], text: string): Promise<PtySendResult> => call<PtySendResult>('pty.send', { ids, text }))
  handle('pty:list', (): Promise<CardInfo[]> => call<CardInfo[]>('pty.list'))
  on('app:focusWindow', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // Linux: o gerenciador de janelas pode negar o foco a quem não é a janela ativa (no Wayland/GNOME
    // pode virar só o aviso "janela pronta"); pedir o foco ao app aumenta a chance onde é permitido
    if (process.platform === 'linux') app.focus({ steal: true })
  })
  // imagem colada no chat: vira arquivo temporário que o Claude Code lê com @caminho
  handle('app:savePastedImage', (_e, data: ArrayBuffer) => {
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
  handle(
    'transcript:get',
    (_e, id: string, since?: number, session?: string, statusOnly?: boolean, before?: number): Promise<TranscriptResult> =>
      call<TranscriptResult>('transcript', { id, since: since ?? 0, session, statusOnly: !!statusOnly, before: before ?? 0 })
  )

  handle('app:info', async (): Promise<{ socketPath: string; presetsPath: string; home: string }> => {
    await ready
    return info
  })
  handle('app:newId', (): Promise<string> => call<string>('app.newId'))
  handle('opencode:models', (): Promise<string[]> => call<string[]>('opencode.models'))
  handle('presets:get', (): Promise<Preset[]> => call<Preset[]>('presets.get'))
  handle('presets:save', (_e, list: Preset[]): Promise<Preset[]> => call<Preset[]>('presets.save', { list }))
  handle('dialog:pickDir', async (_e, current?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Pasta do projeto',
      defaultPath: current || os.homedir(),
      properties: ['openDirectory', 'createDirectory']
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0]
  })
  handle('ws:list', (): Promise<string[]> => call<string[]>('ws.list'))
  handle('ws:load', (_e, name?: string): Promise<Workspace> => call<Workspace>('ws.load', { name }))
  on('ws:save', (_e, ws: Workspace) => fire('ws.save', { ws }))
  handle('ws:delete', (_e, name: string): Promise<void> => call<void>('ws.delete', { name }))
  handle('ws:rename', (_e, from: string, to: string): Promise<string> => call<string>('ws.rename', { from, to }))
  handle('ws:policy', (_e, name: string, set?: string): Promise<string> => call<string>('ws.policy', { name, set }))
  on('links:set', (_e, edges: LinkEdge[]) => fire('links.set', { edges }))
  handle('notes:list', (_e, ws: string): Promise<NoteCard[]> => call<NoteCard[]>('notes.list', { ws }))
  handle('notes:create', (_e, ws: string, title: string): Promise<NoteCard> => call<NoteCard>('notes.create', { ws, title }))
  handle(
    'notes:update',
    (_e, ws: string, id: string, patch: Partial<Omit<NoteCard, 'id' | 'workspace'>>): Promise<NoteCard> =>
      call<NoteCard>('notes.update', { ws, id, patch })
  )
  handle(
    'notes:remove',
    (_e, ws: string, id: string, deleteFile?: boolean): Promise<void> => call<void>('notes.remove', { ws, id, deleteFile })
  )
  handle(
    'notes:read',
    (_e, ws: string, ref: string): Promise<{ body: string; mtime: number }> => call<{ body: string; mtime: number }>('notes.read', { ws, ref })
  )
  handle(
    'notes:write',
    (_e, ws: string, ref: string, text: string, baseMtime: number): Promise<{ mtime: number }> =>
      call<{ mtime: number }>('notes.write', { ws, ref, text, baseMtime })
  )
  handle('notes:root', (): Promise<string> => call<string>('notes.root'))
  handle('notes:closed', (_e, ws: string): Promise<{ title: string; file: string }[]> => call<{ title: string; file: string }[]>('notes.closed', { ws }))
  handle('notes:reopen', (_e, ws: string, file: string): Promise<NoteCard> => call<NoteCard>('notes.reopen', { ws, file }))
  handle('notes:dir', (_e, ws: string): Promise<string> => call<string>('notes.dir', { ws }))
  handle('notes:vault', (_e, ws: string): Promise<{ dir: string; vault: string }> => call<{ dir: string; vault: string }>('notes.vault', { ws }))
  handle('notes:openFolder', async (_e, ws: string): Promise<void> => {
    const dir = await call<string>('notes.dir', { ws })
    const err = await shell.openPath(dir)
    if (err) throw new Error(err)
  })
  handle('notes:openObsidian', async (_e, ws: string, file: string): Promise<void> => {
    const info = await call<{ dir: string; vault: string }>('notes.vault', { ws })
    if (!info.vault) throw new Error('O Obsidian não foi encontrado para esta pasta de notas.')
    const target = path.resolve(file)
    const base = path.resolve(info.dir)
    const rel = path.relative(base, target)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.extname(target).toLowerCase() !== '.md') {
      throw new Error('Arquivo de nota inválido.')
    }
    await shell.openExternal(`obsidian://open?path=${encodeURIComponent(target)}`)
  })
  handle('ws:tidy', (): Promise<{ cards: number; notes: number }> => call<{ cards: number; notes: number }>('tidy'))
  handle('ws:live', (): Promise<Record<string, number>> => call<Record<string, number>>('ws.live'))
  handle('usage:get', (): Promise<UsageReport> => call<UsageReport>('usage.get'))
  handle('usage:setSettings', (_e, s: UsageSettings): Promise<UsageReport> => call<UsageReport>('usage.setSettings', { s }))
  handle(
    'providers:list',
    (): Promise<{ providers: ProviderStatus[]; checkedAt: number }> =>
      call<{ providers: ProviderStatus[]; checkedAt: number }>('providers.list')
  )
  handle(
    'providers:refresh',
    (): Promise<{ providers: ProviderStatus[]; checkedAt: number }> =>
      call<{ providers: ProviderStatus[]; checkedAt: number }>('providers.refresh')
  )
  handle('providers:test', (_e, id: string): Promise<ProviderStatus> => call<ProviderStatus>('providers.test', { id }))
  handle(
    'providers:models',
    (_e, id: string): Promise<{ id: string; models: ProviderModel[] }> => call<{ id: string; models: ProviderModel[] }>('providers.models', { id })
  )
  handle(
    'providers:setPresets',
    (_e, id: string, models: string[]): Promise<{ presets: string[]; removed: string[]; skipped: string[] }> =>
      call<{ presets: string[]; removed: string[]; skipped: string[] }>('providers.presets.set', { id, models })
  )
  handle(
    'providers:addPreset',
    (_e, id: string, model: string): Promise<{ preset: string; created: boolean }> =>
      call<{ preset: string; created: boolean }>('providers.preset.add', { id, model })
  )
  handle(
    'providers:key:status',
    (_e, id: string): Promise<ProviderKeyStatus> => call<ProviderKeyStatus>('providers.key.status', { id })
  )
  handle(
    'providers:key:set',
    (_e, id: string, key: string): Promise<{ saved: boolean; masked: string }> =>
      call<{ saved: boolean; masked: string }>('providers.key.set', { id, key })
  )
  handle(
    'providers:key:rm',
    (_e, id: string): Promise<{ saved: boolean }> => call<{ saved: boolean }>('providers.key.rm', { id })
  )
  handle(
    'providers:key:inject',
    (_e, id: string, on: boolean): Promise<{ id: string; inject: boolean }> =>
      call<{ id: string; inject: boolean }>('providers.key.inject', { id, on })
  )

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

// Windows: quando este Electron é pai do serviço destacado que continua vivo, o processo trava ao sair
// e nunca termina; o flush do workspace e do histórico já aconteceu antes do quit, então encerra na marra.
app.on('quit', () => {
  if (process.platform === 'win32' && keepOnClose()) process.kill(process.pid, 'SIGKILL')
})

// Flush do workspace no quit: pede ao renderer para salvar agora (sem debounce) e espera a resposta.
// A trava de 600ms é obrigatória: se o renderer não responder, o app TEM de fechar mesmo assim.
let flushed = false
let quitTimer: NodeJS.Timeout | null = null

let flushing = false

// Encerra o daemon (quando não é para manter) e só então fecha o app.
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

on('app:flushed', () => {
  flushed = true
  if (quitTimer) {
    clearTimeout(quitTimer)
    quitTimer = null
  }
  // daemon: o renderer já salvou o workspace (ws.save enfileirado antes); flush do histórico e sai
  void daemonFlush().then(() => finishQuit())
})
