import { memo, useEffect, useRef, useState } from 'react'
import { NodeResizer, useReactFlow, type NodeProps } from '@xyflow/react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebglAddon } from '@xterm/addon-webgl'
import { freshIds, keyNoticeText, useAgentStatus, useStore, type CardNode } from '../store'
import '../components/AgentStatus.css'
import { subscribe, subscribeClose, subscribeHibernation, subscribeInfo } from '../terminalBus'
import Ports from '../components/Ports'
import { installXtermZoomFix } from '../xtermZoomFix'
import { patchWebglRenderer } from '../xtermWebglFix'
import { useMem, fmtMB } from '../memBus'
import { registerCard, type RestartOpts } from '../cardActions'
import RenameInput from '../components/RenameInput'
import { AlertTriangle, ChevronDown, ChevronUp, Crosshair, Loader2, Moon, RotateCw, Search, X } from '../components/icons'
import { ProviderIcon } from '../components/ProviderIcon'
import { getTermSettings, useTermSettings } from '../terminalSettings'
import { toast } from '../toast'
import { errorText } from '../errors'

// RAM do card (árvore de processos); componente próprio para só ele re-renderizar a cada medição.
const CardMem = ({ id }: { id: string }) => {
  const mb = useMem()?.cards[id]
  if (!mb) return null
  return (
    <span className={`card-mem ${mb >= 1500 ? 'heavy' : ''}`} title="Memória usada por este cartão">
      {fmtMB(mb)}
    </span>
  )
}

installXtermZoomFix() // clique/seleção do terminal na célula certa com o canvas em zoom

// Linhas de scrollback do xterm (manter igual ao daemon).
const SCROLLBACK_LINES = 1500

// Destaque da busca no terminal (cores de acento âmbar do app; o addon exige #RRGGBB).
const SEARCH_DECORATIONS = {
  matchBackground: '#3d321b',
  matchBorder: '#e8b04a',
  matchOverviewRuler: '#e8b04a',
  activeMatchBackground: '#e8b04a',
  activeMatchBorder: '#ffd68a',
  activeMatchColorOverviewRuler: '#ffd68a'
}

// Pool LRU de contextos WebGL entre cards (padrão 3: o selecionado + os 2 últimos ativos).
// Trocar de seleção não recria o contexto a cada clique: o card mais antigo do pool só é
// rebaixado ao renderer DOM quando um novo ativo precisa de vaga.
type WebglSlot = {
  addon: WebglAddon | null
  seq: number
  refit: () => void
}
const WEBGL_POOL_MAX = 3
const webglPool: WebglSlot[] = []
let webglPoolSeq = 0
// Cards montados em DOM aguardando uma vaga no pool (quando um contexto é liberado).
const webglWaiters = new Set<() => void>()
let webglNotifying = false

function webglPoolRemove(slot: WebglSlot): boolean {
  const i = webglPool.indexOf(slot)
  if (i < 0) return false
  webglPool.splice(i, 1)
  return true
}

function webglPoolTouch(slot: WebglSlot) {
  slot.seq = ++webglPoolSeq
}

function webglNotifyWaiters() {
  if (webglNotifying) return
  webglNotifying = true
  try {
    for (const claim of [...webglWaiters]) {
      if (webglPool.length >= WEBGL_POOL_MAX) break
      claim()
    }
  } finally {
    webglNotifying = false
  }
}

function webglSlotDispose(slot: WebglSlot, notify = true) {
  const removed = webglPoolRemove(slot)
  const addon = slot.addon
  slot.addon = null
  if (addon) {
    try {
      addon.dispose()
    } catch {
      /* ignora */
    }
  }
  if (notify && removed) webglNotifyWaiters()
}

function webglPoolMakeRoom(slot: WebglSlot) {
  while (webglPool.length >= WEBGL_POOL_MAX) {
    let victim: WebglSlot | undefined
    for (const e of webglPool) {
      if (e !== slot && (!victim || e.seq < victim.seq)) victim = e
    }
    if (!victim) break
    // Eviction para um card selecionado não deve acordar um waiter e roubar a vaga.
    webglSlotDispose(victim, false)
    victim.refit()
  }
}

const THEME = {
  background: '#1a1510',
  foreground: '#d9d2c4',
  cursor: '#f0b443',
  cursorAccent: '#1a1510',
  selectionBackground: '#5c4520aa',
  black: '#3a3126',
  red: '#e07a6a',
  green: '#9cc47f',
  yellow: '#f0b443',
  blue: '#8fb8e6',
  magenta: '#cf8fb8',
  cyan: '#7fc8c0',
  white: '#d9d2c4',
  brightBlack: '#7a6f60',
  brightRed: '#f29a8c',
  brightGreen: '#b6d99c',
  brightYellow: '#ffe0a3',
  brightBlue: '#a7c9ef',
  brightMagenta: '#e0a9cc',
  brightCyan: '#9bdcd4',
  brightWhite: '#fff7ea'
}

// WebGL ligado por padrão no card ativo: desenha blocos/box drawing com customGlyphs (sem frestas).
// O addon-webgl 0.19 diverge do DOM com a fonte fracionária (FiraCode 14px = 8,4px/célula): o atlas
// ignora a fonte (ctx.font com espaço inicial é rejeitado no Chromium) e o renderer faz floor da
// largura da célula. patchWebglRenderer corrige os dois em runtime; se a API interna mudar, o card
// cai no renderer DOM. Opt-out: localStorage colmeia.webgl = '0' (configurável nas Configurações).
const FONT = 'CanvasTerm, "FiraCode Nerd Font Mono", monospace'
// Carrega a fonte uma vez; o xterm precisa dela pronta para medir as células
const fontReady = Promise.all([
  document.fonts.load('400 14px CanvasTerm'),
  document.fonts.load('700 14px CanvasTerm')
]).catch(() => undefined)

const isWinPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\')
const basename = (p: string) => (isWinPath(p) ? p.split(/[\\/]/) : p.split('/')).filter(Boolean).pop() ?? (isWinPath(p) ? p : '/')

function TerminalNode({ id, data, selected, positionAbsoluteX, positionAbsoluteY, width, height }: NodeProps<CardNode>) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const preset = useStore((s) => s.presets.find((p) => p.id === data.preset))
  const patchCard = useStore((s) => s.patchCard)
  const removeCard = useStore((s) => s.removeCard)
  const { setCenter } = useReactFlow()
  const [editing, setEditing] = useState(false)
  const statusRef = useRef(data.status)
  statusRef.current = data.status
  const openedRef = useRef(false)
  const wantWebglRef = useRef(false)
  const syncWebglRef = useRef<() => void>(() => {})
  const applyFontRef = useRef<(n: number) => void>(() => {})
  const fitRef = useRef<() => void>(() => {})
  const chatHidden = useStore((s) => s.viewMode === 'chat')
  const conn = useStore((s) => s.conn)
  const chatWaking = useStore((s) => !!s.chatWaking[id])
  const keyNotice = useStore((s) => s.keyStale[id])
  const liveStatus = useAgentStatus(id)
  const termSettings = useTermSettings()
  const webglOnRef = useRef(termSettings.webgl)
  webglOnRef.current = termSettings.webgl
  const lastFontRef = useRef(getTermSettings().fontSize)
  const typedRef = useRef<string[]>([])
  const waking = useRef(false)
  const ensureRef = useRef<(() => void) | null>(null)
  const readyRef = useRef(false)
  const restartingRef = useRef(false)
  const [restarting, setRestarting] = useState(false)
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const searchRaf = useRef(0)
  const dataRef = useRef(data)
  dataRef.current = data
  const fresh = useRef(freshIds.has(id)) // animação de entrada só para card recém-criado
  const [leaving, setLeaving] = useState(false)
  // Busca no terminal (Ctrl+Shift+F; Ctrl+F continua sendo do shell)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResult, setSearchResult] = useState({ index: -1, count: 0 })
  // "trabalhando": o card emitiu saída agora há pouco (sem polling) ou o chat sabe que está ocupado
  const [busy, setBusy] = useState(false)
  const lastInput = useRef(0)
  const chatBusy = useStore((s) => !!s.chatWorking[id])

  // Acorda o card hibernado: mantém o xterm (scrollback); o main refaz o replay; o digitado vai depois
  const wake = async () => {
    if (waking.current || statusRef.current !== 'hibernated') return
    waking.current = true
    useStore.getState().setWaking(id, true)
    try {
      const res = await window.canvas.pty.wake(id)
      if (res) {
        patchCard(id, { status: res.info.alive ? 'running' : 'exited', exitCode: res.info.exitCode })
        useStore.getState().clearKeyStale(id)
        const buf = typedRef.current.splice(0).join('')
        if (buf) window.canvas.pty.write(id, buf)
      } else {
        toast.erro('Não consegui acordar o agente agora.')
      }
    } catch (err) {
      toast.erro(`Não consegui acordar o agente: ${errorText(err)}`)
    } finally {
      waking.current = false
      useStore.getState().setWaking(id, false)
    }
  }
  const wakeRef = useRef(wake)
  wakeRef.current = wake

  // eventos de hibernação/retomada (um listener IPC só para todos os cards)
  useEffect(
    () => subscribeHibernation(id, () => patchCard(id, { status: 'hibernated' }), () => patchCard(id, { status: 'running' })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id]
  )

  // WebGL no card selecionado (prioridade) e também nos demais enquanto houver vaga no pool;
  // fora do Modo Chat e com colmeia.webgl ligado. O syncWebgl decide se pega/espera vaga.
  useEffect(() => {
    wantWebglRef.current = !!selected && !chatHidden
    syncWebglRef.current()
  }, [selected, chatHidden, data.status, termSettings.webgl])

  // Card escondido/hibernado não pisca cursor
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const hib = data.status === 'hibernated'
    const blink = !hib && !chatHidden
    if (term.options.cursorBlink !== blink) term.options.cursorBlink = blink
  }, [chatHidden, data.status])

  // Ao voltar do Modo Chat, o host volta a ficar visível: refaz o fit uma vez
  useEffect(() => {
    if (chatHidden) return
    const raf = requestAnimationFrame(() => fitRef.current())
    return () => cancelAnimationFrame(raf)
  }, [chatHidden])

  // Tamanho da fonte do terminal aplicado ao vivo em todos os cards (e refaz o fit)
  useEffect(() => {
    if (lastFontRef.current === termSettings.fontSize) return
    lastFontRef.current = termSettings.fontSize
    applyFontRef.current(termSettings.fontSize)
  }, [termSettings.fontSize])

  // Monta o xterm uma vez por card
  useEffect(() => {
    const host = hostRef.current!
    const initialHidden = useStore.getState().viewMode === 'chat'
    const term = new Terminal({
      fontFamily: FONT,
      fontSize: getTermSettings().fontSize,
      lineHeight: 1.0,
      customGlyphs: true,
      cursorBlink: !initialHidden && data.status !== 'hibernated',
      scrollback: SCROLLBACK_LINES,
      allowProposedApi: true,
      theme: THEME
    })
    termRef.current = term
    let disposed = false
    const fit = new FitAddon()
    term.loadAddon(fit)
    const search = new SearchAddon()
    term.loadAddon(search)
    searchAddonRef.current = search
    const searchResultsSub = search.onDidChangeResults((ev) => setSearchResult({ index: ev.resultIndex, count: ev.resultCount }))
    // Depois de trocar o renderer (WebGL <-> DOM), refaz o fit e avisa o pty se cols/rows mudarem.
    const refitAfterRendererChange = () => {
      if (disposed) return
      const prevCols = term.cols
      const prevRows = term.rows
      try {
        fit.fit()
      } catch {
        return
      }
      if (term.cols !== prevCols || term.rows !== prevRows) {
        window.canvas.pty.resize(id, term.cols, term.rows)
      }
    }
    applyFontRef.current = (size) => {
      if (disposed) return
      if (term.options.fontSize !== size) term.options.fontSize = size
      refitAfterRendererChange()
    }
    // Pool LRU de contextos WebGL: qualquer card montado pega um contexto se houver vaga;
    // se o pool estiver cheio, só o selecionado tem prioridade para expulsar o menos usado.
    // Ao trocar de seleção o anterior fica no pool (até 3) em vez de ser descartado na hora.
    const slot: WebglSlot = { addon: null, seq: 0, refit: () => refitAfterRendererChange() }
    const syncWebgl = () => {
      if (disposed) return
      // Desligado nas configurações, no Modo Chat ou com o card hibernado: sempre DOM.
      const eligible =
        webglOnRef.current &&
        openedRef.current &&
        statusRef.current !== 'hibernated' &&
        useStore.getState().viewMode !== 'chat'
      if (!eligible) {
        webglWaiters.delete(syncWebgl)
        if (slot.addon) {
          webglSlotDispose(slot)
          refitAfterRendererChange()
        }
        return
      }
      // Já tem contexto: mantém no pool até ser o mais antigo (LRU).
      if (slot.addon) {
        webglWaiters.delete(syncWebgl)
        if (wantWebglRef.current) webglPoolTouch(slot)
        return
      }
      // Pool cheio e card não selecionado: fica em DOM e espera uma vaga liberar.
      if (!wantWebglRef.current && webglPool.length >= WEBGL_POOL_MAX) {
        webglWaiters.add(syncWebgl)
        return
      }
      let w: WebglAddon | null = null
      try {
        webglWaiters.delete(syncWebgl)
        webglPoolMakeRoom(slot)
        w = new WebglAddon()
        const created = w
        created.onContextLoss(() => {
          // Contexto perdido: descarta e volta ao renderer DOM (não tenta recriar em loop).
          if (slot.addon !== created) return
          webglSlotDispose(slot)
          refitAfterRendererChange()
        })
        term.loadAddon(created)
        if (!patchWebglRenderer(term)) throw new Error('WebGL fix indisponível')
        slot.addon = created
        webglPoolTouch(slot)
        webglPool.push(slot)
        refitAfterRendererChange()
        webglNotifyWaiters()
      } catch {
        /* sem WebGL (ou API do addon mudou): usa o renderer DOM */
        try {
          w?.dispose()
        } catch {
          /* ignora */
        }
        if (slot.addon === w) slot.addon = null
        webglPoolRemove(slot)
        refitAfterRendererChange()
        webglNotifyWaiters()
      }
    }
    syncWebglRef.current = syncWebgl
    const typed = typedRef.current
    const opened = fontReady.then(() => {
      if (disposed) return
      term.open(host)
      openedRef.current = true
      syncWebgl()
    })

    // Ctrl+Shift+F (busca) / Ctrl+Shift+C / Ctrl+Shift+V — Ctrl+F fica com o shell
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true
      if (e.code === 'KeyF') {
        e.preventDefault()
        setSearchOpen(true)
        return false
      }
      if (e.code === 'KeyC') {
        const sel = term.getSelection()
        if (sel) void navigator.clipboard.writeText(sel).catch(() => {})
        return false
      }
      if (e.code === 'KeyV') {
        void navigator.clipboard
          .readText()
          .then((t) => t && term.paste(t))
          .catch(() => toast.erro('Não consegui colar da área de transferência.'))
        return false
      }
      return true
    })

    let ready = false
    const setReady = (v: boolean) => {
      ready = v
      readyRef.current = v
    }
    let ensuring = false
    let busyOn = false
    let busyTimer: ReturnType<typeof setTimeout> | undefined
    const markBusy = () => {
      if (Date.now() - lastInput.current < 500) return // eco do que o usuário digitou
      if (!busyOn) {
        busyOn = true
        setBusy(true)
      }
      clearTimeout(busyTimer)
      busyTimer = setTimeout(() => {
        busyOn = false
        setBusy(false)
      }, 2000)
    }
    // chunks que chegam antes do replay ficam em buffer (B4)
    const pendingChunks: string[] = []
    const unsub = subscribe(
      id,
      (chunk) => {
        if (ready) {
          term.write(chunk)
          markBusy()
        }
        else pendingChunks.push(chunk)
      },
      (code) => patchCard(id, { status: 'exited', exitCode: code })
    )
    const onInput = term.onData((d) => {
      lastInput.current = Date.now()
      if (statusRef.current === 'hibernated') {
        typed.push(d) // digitado enquanto acorda: enviado depois do replay
        wakeRef.current()
        return
      }
      window.canvas.pty.write(id, d)
    })

    const doFit = () => {
      // escondido no Modo Chat: ignora fits do ResizeObserver; ao voltar, um fit é feito de novo
      if (disposed || useStore.getState().viewMode === 'chat' || !host.clientWidth || !host.clientHeight) return
      try {
        fit.fit()
      } catch {
        return
      }
      window.canvas.pty.resize(id, term.cols, term.rows)
    }
    fitRef.current = doFit
    let raf = 0 as unknown as number
    const ro = new ResizeObserver(() => {
      // debounce 100ms trailing: evita tempestade de SIGWINCH ao redimensionar
      clearTimeout(raf)
      if (useStore.getState().viewMode === 'chat') return
      raf = window.setTimeout(doFit, 100)
    })
    ro.observe(host)

    // Botão direito é do Colmeia (menu "Criar link"), não do programa do card. Com o mouse ligado
    // (Claude Code, opencode) o xterm repassaria o clique e o programa colaria a área de transferência.
    // Barrado na captura do host: o xterm (filho) e o seu mouseup no document não recebem o evento;
    // o contextmenu segue normal para o React Flow abrir o menu.
    const blockRight = (e: MouseEvent) => {
      if (e.button === 2) e.stopPropagation()
    }
    host.addEventListener('mousedown', blockRight, true)
    host.addEventListener('mouseup', blockRight, true)

    const ensureOnce = () => {
      if (disposed || ensuring) return
      ensuring = true
      opened
        .then(() => {
          if (disposed) return
          if (useStore.getState().viewMode !== 'chat') {
            try {
              fit.fit()
            } catch {
              /* ainda sem tamanho */
            }
          }
          const cur = dataRef.current
          return window.canvas.pty.ensure({
            id,
            preset: cur.preset,
            title: cur.title,
            cwd: cur.cwd,
            ...(cur.model ? { model: cur.model } : {}),
            ...(cur.effort ? { effort: cur.effort } : {}),
            cols: term.cols,
            rows: term.rows
          })
        })
        .then((res) => {
          ensuring = false
          if (disposed || !res) return
          const { replay, info, warning } = res
          if (warning) toast.info(warning)
          if (replay) term.write(replay)
          setReady(true)
          for (const c of pendingChunks.splice(0)) term.write(c)
          patchCard(id, {
            status: info.hibernated ? 'hibernated' : info.alive ? 'running' : 'exited',
            exitCode: info.exitCode,
            cwd: info.cwd
          })
          doFit()
        })
        .catch((e) => {
          ensuring = false
          if (disposed) return
          const msg = e instanceof Error ? e.message : String(e)
          // queda do daemon no meio do ensure: o main refaz o replay sozinho ao reconectar.
          // Com a conexão online, timeout/pipe/socket são falhas reais do spawn: mostra o erro.
          const transient = useStore.getState().conn.state !== 'online' || /desconect|reconex/i.test(msg)
          if (transient) {
            setReady(true)
            for (const c of pendingChunks.splice(0)) term.write(c)
            return
          }
          // sem isto o card fica mudo em "starting" quando o spawn falha
          term.write(`\r\n\x1b[31m[colmeia] falha ao iniciar: ${msg}\x1b[0m\r\n`)
          patchCard(id, { status: 'exited', exitCode: null })
        })
    }
    ensureRef.current = ensureOnce
    ensureOnce()
    const offInfo = subscribeInfo(id, (info) => {
      if (disposed) return
      setReady(true)
      for (const c of pendingChunks.splice(0)) term.write(c)
      patchCard(id, {
        status: info.hibernated ? 'hibernated' : info.alive ? 'running' : 'exited',
        exitCode: info.exitCode,
        cwd: info.cwd
      })
      doFit()
    })

    return () => {
      disposed = true
      ensureRef.current = null
      readyRef.current = false
      offInfo()
      clearTimeout(raf)
      clearTimeout(busyTimer)
      ro.disconnect()
      host.removeEventListener('mousedown', blockRight, true)
      host.removeEventListener('mouseup', blockRight, true)
      onInput.dispose()
      unsub()
      searchResultsSub.dispose()
      searchAddonRef.current = null
      webglWaiters.delete(syncWebgl)
      webglSlotDispose(slot)
      syncWebglRef.current = () => {}
      applyFontRef.current = () => {}
      fitRef.current = () => {}
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const focusCard = () => {
    setCenter(positionAbsoluteX + (width ?? 0) / 2, positionAbsoluteY + (height ?? 0) / 2, { zoom: 1, duration: 300 })
    clearTimeout(focusTimer.current)
    focusTimer.current = setTimeout(() => termRef.current?.focus(), 320)
  }

  // Foco no campo de busca ao abrir (Ctrl+Shift+F)
  useEffect(() => {
    if (!searchOpen) return
    const timer = setTimeout(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }, 0)
    return () => clearTimeout(timer)
  }, [searchOpen])

  const runSearch = (value: string, backward = false, incremental = false) => {
    const addon = searchAddonRef.current
    if (!addon) return
    if (!value) {
      addon.clearDecorations()
      setSearchResult({ index: -1, count: 0 })
      return
    }
    try {
      if (backward) addon.findPrevious(value, { decorations: SEARCH_DECORATIONS })
      else addon.findNext(value, { decorations: SEARCH_DECORATIONS, incremental })
    } catch {
      /* addon indisponível: ignora */
    }
  }

  const onSearchChange = (value: string) => {
    setSearchQuery(value)
    runSearch(value, false, true)
  }

  const closeSearch = () => {
    searchAddonRef.current?.clearDecorations()
    setSearchOpen(false)
    setSearchQuery('')
    setSearchResult({ index: -1, count: 0 })
    cancelAnimationFrame(searchRaf.current)
    searchRaf.current = requestAnimationFrame(() => termRef.current?.focus())
  }

  const searchLabel = !searchQuery
    ? ''
    : searchResult.count > 0
      ? `${searchResult.index >= 0 ? searchResult.index + 1 : '?'} de ${searchResult.count}`
      : '0 de 0'

  const commitTitle = (value: string) => {
    setEditing(false)
    const title = value.trim()
    if (!title || title === data.title) return
    patchCard(id, { title })
    window.canvas.pty.setMeta(id, { title })
  }

  const close = () => {
    window.canvas.pty.kill(id)
    // sai com um fade curto antes de sumir do canvas
    setLeaving(true)
    clearTimeout(leaveTimer.current)
    leaveTimer.current = setTimeout(() => removeCard(id), 180)
  }

  // fechar um card rodando pede um 2º clique em até 3 s (evita perder a conversa sem querer)
  const [arming, setArming] = useState(false)
  const armTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(
    () => () => {
      clearTimeout(armTimer.current)
      clearTimeout(leaveTimer.current)
      clearTimeout(focusTimer.current)
      cancelAnimationFrame(searchRaf.current)
    },
    []
  )
  const askClose = () => {
    if (data.status !== 'running' && data.status !== 'starting') return close()
    if (arming) {
      clearTimeout(armTimer.current)
      return close()
    }
    setArming(true)
    armTimer.current = setTimeout(() => setArming(false), 3000)
  }

  // Delete/Backspace com o card selecionado (App.tsx dispara o evento)
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => subscribeClose(id, () => closeRef.current()), [id])

  const restart = async (opts?: RestartOpts) => {
    if (restartingRef.current) return
    restartingRef.current = true
    setRestarting(true)
    // Reiniciar abre um processo novo: o modo rápido do Claude é só da sessão atual.
    if (dataRef.current.fast) patchCard(id, { fast: false })
    try {
      const cur = dataRef.current
      const merged: RestartOpts = {
        ...(cur.model ? { model: cur.model } : {}),
        ...(cur.effort ? { effort: cur.effort } : {}),
        ...(opts ?? {})
      }
      const res = await window.canvas.pty.restart(id, Object.keys(merged).length ? merged : undefined)
      if (res && typeof res === 'object' && 'warning' in res && res.warning) toast.info(res.warning)
      termRef.current?.reset()
      setBusy(false)
      const st = useStore.getState()
      st.patchCard(id, { status: 'running', exitCode: null })
      st.clearKeyStale(id)
      st.setChatWorking(id, false)
      st.setChatWaiting(id, null)
      st.setWaking(id, false)
      // se o ensure inicial tinha falhado (spawn/erro), refaz o anexo/replay agora
      if (!readyRef.current) ensureRef.current?.()
    } finally {
      restartingRef.current = false
      setRestarting(false)
    }
  }
  const restartRef = useRef(restart)
  restartRef.current = restart
  const restartWithToast = () =>
    void restartRef.current().catch((err) => toast.erro(`Não consegui reiniciar o agente: ${errorText(err)}`))
  // ações do menu (canvas e Modo Chat) chegam por aqui
  useEffect(
    () => registerCard(id, { rename: () => setEditing(true), restart: (opts) => restartRef.current(opts), remove: () => closeRef.current() }),
    [id]
  )

  const color = preset?.color ?? '#8f8576'
  const waiting = liveStatus === 'waiting'
  const working = liveStatus === 'working'
  const wakingNow = data.status === 'hibernated' && chatWaking
  const stateClass =
    conn.state === 'reconnecting'
      ? 'reconnecting'
      : conn.state === 'failed'
        ? 'failed'
        : waiting
          ? 'waiting'
          : wakingNow
            ? 'waking'
            : working
              ? 'working'
              : data.status === 'starting' && liveStatus === 'alive'
                ? 'starting'
                : liveStatus === 'hibernated'
                  ? 'hibernated'
                  : liveStatus === 'exited'
                    ? 'exited'
                    : 'running'
  const statusLabel =
    conn.state === 'reconnecting'
      ? 'reconectando…'
      : conn.state === 'failed'
        ? 'sem conexão'
        : liveStatus === 'exited'
          ? `saiu ${data.exitCode ?? ''}`
          : waiting
            ? 'esperando você'
            : data.status === 'starting' && liveStatus === 'alive'
              ? 'iniciando'
              : liveStatus === 'hibernated' || wakingNow
                ? wakingNow
                  ? 'acordando…'
                  : 'hibernado'
                : working
                  ? 'trabalhando'
                  : 'parado'

  return (
    <>
    <div className={`card ${selected ? 'selected' : ''} ${data.status === 'hibernated' ? 'hibernated' : ''}${fresh.current ? ' fresh' : ''}${leaving ? ' leaving' : ''}`} style={{ ['--accent' as string]: color }}>
      <NodeResizer isVisible={selected} minWidth={360} minHeight={200} lineClassName="resize-line" handleClassName="resize-handle" />
      <div className="card-header" onDoubleClick={(e) => e.target === e.currentTarget && focusCard()}>
        <span className="card-tool" title={preset?.label ?? data.preset}>
          <ProviderIcon id={preset?.tool || data.preset} model={data.model ?? preset?.model} size={16} />
        </span>
        {editing ? (
          <RenameInput className="title-input nodrag" value={data.title} onDone={(v) => (v === null ? setEditing(false) : commitTitle(v))} />
        ) : (
          <span className="title" title="Duplo clique para renomear" onDoubleClick={() => setEditing(true)}>
            {data.title}
          </span>
        )}
        <span className="cwd" title={data.cwd}>
          {basename(data.cwd)}
        </span>
        <span className={`status ${stateClass}`} title={waiting ? 'O agente está esperando uma resposta sua no terminal' : undefined}>
          <i className="status-dot" />
          {statusLabel}
        </span>
        {data.status === 'running' && <CardMem id={id} />}
        <span className="spacer" />
        <code className="card-id" title="Código deste cartão (para comandos avançados)">
          {id}
        </code>
        <button className="icon nodrag" title="Focar (zoom 100%)" aria-label="Focar (zoom 100%)" onClick={focusCard}>
          <Crosshair size={14} />
        </button>
        <button
          className={`icon nodrag ${data.noHibernate ? 'on' : ''}`}
          title={data.noHibernate ? 'Nunca hibernar (ligado)' : 'Permitir hibernar quando parado'}
          aria-label={data.noHibernate ? 'Nunca hibernar (ligado)' : 'Permitir hibernar quando parado'}
          aria-pressed={!!data.noHibernate}
          onClick={() => patchCard(id, { noHibernate: !data.noHibernate })}
        >
          <Moon size={14} />
        </button>
        <button
          className="icon nodrag"
          title={restarting ? 'Reiniciando…' : 'Reiniciar'}
          aria-label="Reiniciar"
          disabled={restarting}
          onClick={restartWithToast}
        >
          <RotateCw size={14} className={restarting ? 'spin' : undefined} />
        </button>
        {arming ? (
          <button
            type="button"
            className="close-confirm nodrag"
            title="Clique de novo para fechar"
            aria-label="Clique de novo para fechar"
            onClick={askClose}
          >
            <X size={13} />
            <span>Fechar?</span>
            <i className="close-arm-timer" aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="icon nodrag danger" title="Fechar" aria-label="Fechar" onClick={askClose}>
            <X size={14} />
          </button>
        )}
      </div>
      {keyNotice && (
        <div className="card-notice key-stale nodrag" role="status">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{keyNoticeText(keyNotice)}</span>
          <button type="button" className="notice-btn nodrag" disabled={restarting} onClick={restartWithToast}>
            {restarting ? 'Reiniciando…' : 'Reiniciar'}
          </button>
        </div>
      )}
      {/* Wrapper posicionado: a barra de busca fica sobre o xterm, como irmã (o xterm é dono do seu host) */}
      <div className="term-wrap">
        <div
          className="term-host nodrag nowheel nopan"
          ref={hostRef}
          onMouseDown={() => {
            termRef.current?.focus()
            void wakeRef.current()
          }}
        />
        {conn.state !== 'online' && (
          <div className={`card-conn ${conn.state} nodrag nowheel nopan`} role={conn.state === 'failed' ? 'alert' : 'status'}>
            {conn.state === 'reconnecting' ? (
              <>
                <Loader2 size={16} className="spin" aria-hidden="true" />
                <span>Reconectando ao serviço do Colmeia…</span>
              </>
            ) : (
              <>
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Sem conexão com o serviço do Colmeia{conn.error ? `: ${conn.error}` : ''}</span>
                <button
                  type="button"
                  className="primary nodrag"
                  onClick={() => {
                    useStore.getState().setConn({ state: 'reconnecting' })
                    void window.canvas.app.retryConnection().catch((err) => {
                      useStore.getState().setConn({ state: 'failed', error: errorText(err) || 'Não consegui reconectar ao serviço do Colmeia.' })
                    })
                  }}
                >
                  Tentar de novo
                </button>
              </>
            )}
          </div>
        )}
        {searchOpen && (
          <div className="term-search nodrag nowheel nopan">
            <Search size={13} className="term-search-icon" />
            <input
              ref={searchInputRef}
              className="term-search-input"
              value={searchQuery}
              placeholder="Buscar no terminal…"
              aria-label="Buscar no terminal"
              spellCheck={false}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') {
                  e.preventDefault()
                  runSearch(searchQuery, e.shiftKey)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  closeSearch()
                }
              }}
            />
            <span className="term-search-count" aria-live="polite">
              {searchLabel}
            </span>
            <button
              type="button"
              className="icon term-search-btn"
              title="Resultado anterior (Shift+Enter)"
              aria-label="Resultado anterior"
              disabled={!searchQuery}
              onClick={() => runSearch(searchQuery, true)}
            >
              <ChevronUp size={13} />
            </button>
            <button
              type="button"
              className="icon term-search-btn"
              title="Próximo resultado (Enter)"
              aria-label="Próximo resultado"
              disabled={!searchQuery}
              onClick={() => runSearch(searchQuery)}
            >
              <ChevronDown size={13} />
            </button>
            <button
              type="button"
              className="icon"
              title="Fechar busca (Esc)"
              aria-label="Fechar busca"
              onClick={closeSearch}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
    <Ports />
    </>
  )
}

export default memo(TerminalNode)
