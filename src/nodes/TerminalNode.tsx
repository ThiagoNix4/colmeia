import { memo, useEffect, useRef, useState } from 'react'
import { NodeResizer, useReactFlow, type NodeProps } from '@xyflow/react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { freshIds, useStore, type CardNode } from '../store'
import { subscribe } from '../terminalBus'
import Ports from '../components/Ports'
import { installXtermZoomFix } from '../xtermZoomFix'
import { useMem, fmtMB } from '../memBus'
import { registerCard } from '../cardActions'
import { Crosshair, Moon, ProviderIcon, RotateCw, X } from '../components/icons'

// RAM do card (árvore de processos); componente próprio para só ele re-renderizar a cada medição.
const CardMem = ({ id }: { id: string }) => {
  const mb = useMem()?.cards[id]
  if (!mb) return null
  return (
    <span className={`card-mem ${mb >= 1500 ? 'heavy' : ''}`} title="RAM deste card (processo e filhos)">
      {fmtMB(mb)}
    </span>
  )
}

installXtermZoomFix() // clique/seleção do terminal na célula certa com o canvas em zoom

// Linhas de scrollback do xterm (manter igual ao daemon).
const SCROLLBACK_LINES = 1500

const THEME = {
  background: '#12151c',
  foreground: '#d8dee9',
  cursor: '#f0c674',
  cursorAccent: '#12151c',
  selectionBackground: '#3b4252aa',
  black: '#2a2f3a',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#d8dee9',
  brightBlack: '#5c6370',
  brightRed: '#ff7b86',
  brightGreen: '#b5e890',
  brightYellow: '#ffd68a',
  brightBlue: '#82c4ff',
  brightMagenta: '#dd9cf0',
  brightCyan: '#7fd8e3',
  brightWhite: '#ffffff'
}

const USE_WEBGL = localStorage.getItem('colmeia.webgl') === '1'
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
  const typedRef = useRef<string[]>([])
  const waking = useRef(false)
  const fresh = useRef(freshIds.has(id)) // animação de entrada só para card recém-criado
  const [leaving, setLeaving] = useState(false)
  // "trabalhando": o card emitiu saída agora há pouco (sem polling) ou o chat sabe que está ocupado
  const [busy, setBusy] = useState(false)
  const lastInput = useRef(0)
  const chatBusy = useStore((s) => !!s.chatWorking[id])

  // Acorda o card hibernado: mantém o xterm (scrollback); o main refaz o replay; o digitado vai depois
  const wake = async () => {
    if (waking.current || statusRef.current !== 'hibernated') return
    waking.current = true
    try {
      const res = await window.canvas.pty.wake(id)
      if (res) patchCard(id, { status: res.info.alive ? 'running' : 'exited', exitCode: res.info.exitCode })
      const buf = typedRef.current.splice(0).join('')
      if (buf) window.canvas.pty.write(id, buf)
    } finally {
      waking.current = false
    }
  }
  const wakeRef = useRef(wake)
  wakeRef.current = wake

  // eventos de hibernação/retomada
  useEffect(() => {
    const o1 = window.canvas.pty.onHibernated((cid) => cid === id && patchCard(id, { status: 'hibernated' }))
    const o2 = window.canvas.pty.onWoke((cid) => cid === id && patchCard(id, { status: 'running' }))
    return () => {
      o1()
      o2()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // WebGL só no card selecionado/ativo
  useEffect(() => {
    wantWebglRef.current = !!selected
    syncWebglRef.current()
  }, [selected, data.status])

  // Monta o xterm uma vez por card
  useEffect(() => {
    const host = hostRef.current!
    const term = new Terminal({
      fontFamily: FONT,
      fontSize: 14,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: SCROLLBACK_LINES,
      allowProposedApi: true,
      theme: THEME
    })
    termRef.current = term
    let webgl: WebglAddon | null = null
    // master switch: localStorage colmeia.webgl; os demais cards usam o renderer DOM
    const syncWebgl = () => {
      const want = USE_WEBGL && openedRef.current && wantWebglRef.current && statusRef.current !== 'hibernated'
      if (want && !webgl) {
        try {
          const w = new WebglAddon()
          w.onContextLoss(() => {
            w.dispose()
            if (webgl === w) webgl = null
          })
          term.loadAddon(w)
          webgl = w
        } catch {
          /* sem WebGL: usa o renderer DOM */
        }
      } else if (!want && webgl) {
        webgl.dispose()
        webgl = null
      }
    }
    syncWebglRef.current = syncWebgl
    const typed = typedRef.current
    const fit = new FitAddon()
    term.loadAddon(fit)
    let disposed = false
    const opened = fontReady.then(() => {
      if (disposed) return
      term.open(host)
      openedRef.current = true
      syncWebgl()
    })

    // Ctrl+Shift+C / Ctrl+Shift+V
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey) return true
      if (e.code === 'KeyC') {
        const sel = term.getSelection()
        if (sel) navigator.clipboard.writeText(sel)
        return false
      }
      if (e.code === 'KeyV') {
        navigator.clipboard.readText().then((t) => t && term.paste(t))
        return false
      }
      return true
    })

    let ready = false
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
      if (disposed || !host.clientWidth || !host.clientHeight) return
      try {
        fit.fit()
      } catch {
        return
      }
      window.canvas.pty.resize(id, term.cols, term.rows)
    }
    let raf = 0 as unknown as number
    const ro = new ResizeObserver(() => {
      // debounce 100ms trailing: evita tempestade de SIGWINCH ao redimensionar
      clearTimeout(raf)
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

    opened
      .then(() => {
        if (disposed) return
        try {
          fit.fit()
        } catch {
          /* ainda sem tamanho */
        }
        return window.canvas.pty.ensure({ id, preset: data.preset, title: data.title, cwd: data.cwd, cols: term.cols, rows: term.rows })
      })
      .then((res) => {
        if (disposed || !res) return
        const { replay, info } = res
        if (replay) term.write(replay)
        ready = true
        for (const c of pendingChunks.splice(0)) term.write(c)
        patchCard(id, {
          status: info.hibernated ? 'hibernated' : info.alive ? 'running' : 'exited',
          exitCode: info.exitCode,
          cwd: info.cwd
        })
        doFit()
      })
      .catch((e) => {
        // sem isto o card fica mudo em "starting" quando o spawn falha
        if (disposed) return
        term.write(`\r\n\x1b[31m[colmeia] falha ao iniciar: ${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n`)
        patchCard(id, { status: 'exited', exitCode: null })
      })

    return () => {
      disposed = true
      clearTimeout(raf)
      clearTimeout(busyTimer)
      ro.disconnect()
      host.removeEventListener('mousedown', blockRight, true)
      host.removeEventListener('mouseup', blockRight, true)
      onInput.dispose()
      unsub()
      webgl?.dispose()
      syncWebglRef.current = () => {}
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const focusCard = () => {
    setCenter(positionAbsoluteX + (width ?? 0) / 2, positionAbsoluteY + (height ?? 0) / 2, { zoom: 1, duration: 300 })
    setTimeout(() => termRef.current?.focus(), 320)
  }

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
    setTimeout(() => removeCard(id), 180)
  }

  // fechar um card rodando pede um 2º clique em até 3 s (evita perder a conversa sem querer)
  const [arming, setArming] = useState(false)
  const armTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(armTimer.current), [])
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
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent<string[]>).detail.includes(id)) closeRef.current()
    }
    window.addEventListener('colmeia:close-nodes', h)
    return () => window.removeEventListener('colmeia:close-nodes', h)
  }, [id])

  const restart = async () => {
    termRef.current?.reset()
    await window.canvas.pty.restart(id)
    patchCard(id, { status: 'running', exitCode: null })
  }
  const restartRef = useRef(restart)
  restartRef.current = restart
  // ações do menu (canvas e Modo Chat) chegam por aqui
  useEffect(
    () => registerCard(id, { rename: () => setEditing(true), restart: () => void restartRef.current(), remove: () => closeRef.current() }),
    [id]
  )

  const color = preset?.color ?? '#8b93a7'
  const working = data.status === 'running' && (busy || chatBusy)
  const stateClass = working ? 'working' : data.status

  return (
    <>
    <div className={`card ${selected ? 'selected' : ''} ${data.status === 'hibernated' ? 'hibernated' : ''}${fresh.current ? ' fresh' : ''}${leaving ? ' leaving' : ''}`} style={{ ['--accent' as string]: color }}>
      <NodeResizer isVisible={selected} minWidth={360} minHeight={200} lineClassName="resize-line" handleClassName="resize-handle" />
      <div className="card-header" onDoubleClick={(e) => e.target === e.currentTarget && focusCard()}>
        <span className="card-tool" title={preset?.label ?? data.preset}>
          <ProviderIcon id={preset?.tool || data.preset} size={18} />
        </span>
        {editing ? (
          <input
            className="title-input nodrag"
            autoFocus
            defaultValue={data.title}
            onBlur={(e) => commitTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTitle(e.currentTarget.value)
              if (e.key === 'Escape') setEditing(false)
            }}
          />
        ) : (
          <span className="title" title="Duplo clique para renomear" onDoubleClick={() => setEditing(true)}>
            {data.title}
          </span>
        )}
        <span className="cwd" title={data.cwd}>
          {basename(data.cwd)}
        </span>
        <span className={`status ${stateClass}`}>
          <i className="status-dot" />
          {data.status === 'exited' ? `saiu ${data.exitCode ?? ''}` : data.status === 'starting' ? 'iniciando' : data.status === 'hibernated' ? 'hibernado' : working ? 'trabalhando' : 'parado'}
        </span>
        {data.status === 'running' && <CardMem id={id} />}
        <span className="spacer" />
        <code className="card-id" title="ID para a CLI colmeia">
          {id}
        </code>
        <button className="icon nodrag" title="Focar (zoom 100%)" onClick={focusCard}>
          <Crosshair size={14} />
        </button>
        <button
          className={`icon nodrag ${data.noHibernate ? 'on' : ''}`}
          title={data.noHibernate ? 'Nunca hibernar (ligado)' : 'Permitir hibernar por ociosidade'}
          onClick={() => patchCard(id, { noHibernate: !data.noHibernate })}
        >
          <Moon size={14} />
        </button>
        <button className="icon nodrag" title="Reiniciar" onClick={restart}>
          <RotateCw size={14} />
        </button>
        {arming ? (
          <button className="close-confirm nodrag" title="Clique de novo para encerrar este agente" onClick={askClose}>
            Fechar?
          </button>
        ) : (
          <button className="icon nodrag danger" title="Fechar" onClick={askClose}>
            <X size={14} />
          </button>
        )}
      </div>
      <div className="term-host nodrag nowheel nopan" ref={hostRef} onMouseDown={() => {
        termRef.current?.focus()
        void wakeRef.current()
      }} />
    </div>
    <Ports />
    </>
  )
}

export default memo(TerminalNode)
