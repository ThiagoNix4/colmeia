import { memo, useEffect, useRef, useState } from 'react'
import { NodeResizer, type NodeProps } from '@xyflow/react'
import { freshIds, notesApi, useStore, type NoteNode as NoteNodeModel, type NotesApi } from '../store'
import { registerCard } from '../cardActions'
import { subscribeClose, subscribeNoteChange } from '../terminalBus'
import RenameInput from '../components/RenameInput'
import Ports from '../components/Ports'
import { Check, Copy, RotateCw, StickyNote, X } from '../components/icons'
import { toast } from '../toast'
import { errorText } from '../errors'
import { askConfirm } from '../confirm'

const AUTOSAVE_MS = 600

function NoteNode({ id, data, selected }: NodeProps<NoteNodeModel>) {
  const workspace = useStore((s) => s.workspace)
  const patchNote = useStore((s) => s.patchNote)
  const removeNote = useStore((s) => s.removeNote)
  const [text, setText] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [save, setSave] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'conflict'>('idle')
  const [copied, setCopied] = useState(false)
  const fresh = useRef(freshIds.has(id))
  const [leaving, setLeaving] = useState(false)
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  // dirty evita gravar o texto vazio do primeiro render por cima do .md
  const dirty = useRef(false)
  const textRef = useRef('')
  const mtimeRef = useRef(0)
  const conflictRef = useRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // fila única: toda gravação/leitura passa por aqui (sem duas gravações concorrentes com o mesmo mtime)
  const lock = useRef<Promise<unknown>>(Promise.resolve())
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const titleRef = useRef(data.title)
  titleRef.current = data.title
  const wsRef = useRef(workspace)
  wsRef.current = workspace

  const isConflictError = (err: unknown) => /conflict/i.test(String((err as { message?: string } | null)?.message ?? err))

  const withLock = <T,>(fn: () => Promise<T>): Promise<T> => {
    const task = lock.current.then(fn, fn)
    lock.current = task.catch(() => {})
    return task
  }

  /** Grava sempre o texto mais recente, encadeando pelo mtime retornado até nada mudar durante o await. */
  const writeLatest = async (api: NotesApi, base: number): Promise<{ ok: boolean; conflict: boolean; error?: string }> => {
    let mtime = base
    for (let n = 0; n < 20; n++) {
      if (conflictRef.current) return { ok: false, conflict: true }
      const text = textRef.current
      setSave('saving')
      try {
        const r = await api.write(wsRef.current, id, text, mtime)
        mtimeRef.current = r.mtime
        mtime = r.mtime
        if (textRef.current === text) {
          dirty.current = false
          setSave('saved')
          return { ok: true, conflict: false }
        }
        setSave('dirty')
      } catch (err) {
        if (isConflictError(err)) {
          conflictRef.current = true
          setSave('conflict')
          return { ok: false, conflict: true }
        }
        setSave('dirty')
        return { ok: false, conflict: false, error: errorText(err) }
      }
    }
    return { ok: false, conflict: conflictRef.current, error: 'Não consegui salvar a nota inteira. Tente de novo.' }
  }

  /** Grava o que estiver pendente, serializando com qualquer outra gravação em andamento. */
  const flushNote = (): Promise<{ ok: boolean; conflict: boolean; error?: string }> =>
    withLock(async () => {
      const api = notesApi()
      if (!api) return { ok: false, conflict: false, error: 'Notas indisponíveis.' }
      if (conflictRef.current) return { ok: false, conflict: true }
      if (!dirty.current) return { ok: true, conflict: false }
      return writeLatest(api, mtimeRef.current)
    })

  // O .md no disco é a fonte de verdade (o Obsidian edita o mesmo arquivo)
  useEffect(() => {
    let alive = true
    setLoaded(false)
    const snap = textRef.current
    const req = notesApi()?.read(workspace, id)
    if (!req) {
      setLoaded(true)
      return
    }
    req
      .then((r) => {
        if (!alive) return
        if (textRef.current !== snap || dirty.current) {
          // digitou antes da leitura terminar: preserva o texto local e sinaliza conflito
          conflictRef.current = true
          setSave('conflict')
          setLoaded(true)
          return
        }
        setText(r.body)
        textRef.current = r.body
        mtimeRef.current = r.mtime
        setLoaded(true)
      })
      .catch((err) => {
        if (!alive) return
        setLoaded(true)
        toast.erro(`Não consegui ler a nota: ${errorText(err)}`)
      })
    return () => {
      alive = false
    }
  }, [id, workspace])

  // Autosave com debounce: nada de escrever a cada tecla
  useEffect(() => {
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      if (!dirty.current || conflictRef.current) return
      if (!notesApi()) return
      void flushNote().then((r) => {
        if (!r.ok && !r.conflict && r.error) toast.erro(`Não consegui salvar a nota: ${r.error}`)
      })
    }, AUTOSAVE_MS)
    return () => clearTimeout(saveTimer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, id])

  // Fechar o card (ou trocar de workspace) antes do debounce não pode perder o texto:
  // espera o autosave em voo; se a gravação falhar (conflito/erro), o texto vai para uma nota nova "<título> (conflito)"
  useEffect(
    () => () => {
      clearTimeout(saveTimer.current)
      clearTimeout(copiedTimer.current)
      clearTimeout(leaveTimer.current)
      if (!dirty.current && !conflictRef.current) return
      const api = notesApi()
      if (!api) return
      const ws = wsRef.current
      const title = titleRef.current
      const fork = async () => {
        try {
          const n = await api.create(ws, `${title} (conflito)`)
          if (!n) return
          const cur = await api.read(ws, n.id)
          await api.write(ws, n.id, textRef.current, cur?.mtime ?? 0)
        } catch (err) {
          toast.erro(`Não consegui salvar a nota "${title}" ao fechar: ${errorText(err)}`)
        }
      }
      void (async () => {
        if (!conflictRef.current) await flushNote()
        if (dirty.current) await fork()
      })()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id]
  )

  // Agente/Obsidian editou o .md: recarrega se limpo; se sujo, sinaliza conflito
  useEffect(
    () =>
      subscribeNoteChange(id, (mtime) => {
        if (mtime <= mtimeRef.current) return
        if (dirty.current) {
          conflictRef.current = true
          setSave('conflict')
          return
        }
        const snap = textRef.current
        notesApi()
          ?.read(wsRef.current, id)
          .then((r) => {
            if (dirty.current || textRef.current !== snap) return
            setText(r.body)
            textRef.current = r.body
            mtimeRef.current = r.mtime
            setSave('idle')
          })
          .catch((err) => toast.erro(`Não consegui recarregar a nota alterada no arquivo: ${errorText(err)}`))
      }),
    [id]
  )

  const change = (value: string) => {
    setText(value)
    textRef.current = value
    dirty.current = true
    setSave(conflictRef.current ? 'conflict' : 'dirty')
  }

  const commitTitle = (value: string) => {
    setEditing(false)
    const title = value.trim()
    if (!title || title === data.title) return
    patchNote(id, { title })
  }

  const reload = async () => {
    if (dirty.current) {
      const ok = await askConfirm({
        title: 'Descartar alterações não salvas?',
        body: 'As mudanças não salvas desta nota serão perdidas ao recarregar do arquivo.',
        confirmLabel: 'Descartar',
        danger: true
      })
      if (!ok) return
    }
    const api = notesApi()
    if (!api) {
      toast.erro('Notas indisponíveis: reinicie o Colmeia para carregar a versão nova.')
      return
    }
    clearTimeout(saveTimer.current)
    const snap = textRef.current
    const r = await withLock(() => api.read(workspace, id)).catch((err) => {
      toast.erro(`Não consegui recarregar a nota: ${errorText(err)}`)
      return undefined
    })
    if (!r) return
    if (textRef.current !== snap) {
      // digitou durante a leitura: não sobrescreve o texto local
      conflictRef.current = true
      setSave('conflict')
      return
    }
    setText(r.body)
    textRef.current = r.body
    mtimeRef.current = r.mtime
    dirty.current = false
    conflictRef.current = false
    setSave('idle')
  }

  /** Conflito: grava o texto local por cima do disco usando o mtime atual como base. */
  const overwrite = async () => {
    const api = notesApi()
    if (!api) {
      toast.erro('Notas indisponíveis: reinicie o Colmeia para carregar a versão nova.')
      return
    }
    clearTimeout(saveTimer.current)
    await withLock(async () => {
      const cur = await api.read(workspace, id).catch((err) => {
        toast.erro(`Não consegui ler a nota antes de sobrescrever: ${errorText(err)}`)
        return undefined
      })
      if (!cur) return
      conflictRef.current = false
      dirty.current = true
      const r = await writeLatest(api, cur.mtime)
      if (!r.ok && !r.conflict && r.error) toast.erro(`Não consegui sobrescrever a nota: ${r.error}`)
    })
  }

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(data.file)
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1200)
    } catch (err) {
      toast.erro(`Não consegui copiar o caminho: ${errorText(err)}`)
    }
  }

  const close = async () => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    const api = notesApi()
    clearTimeout(saveTimer.current)
    if (dirty.current) {
      // não perde texto: em conflito/erro mantém o card aberto com a UI de conflito
      const r = await flushNote()
      if (!r.ok) {
        closingRef.current = false
        setClosing(false)
        if (r.conflict) {
          conflictRef.current = true
          setSave('conflict')
        } else {
          setSave('dirty')
          if (r.error) toast.erro(`Não consegui salvar a nota antes de fechar: ${r.error}`)
        }
        return
      }
    }
    // sai do canvas; o .md continua no vault (deleteFile = false)
    await api?.remove(workspace, id).catch((err) => toast.erro(`Não consegui atualizar o índice de notas: ${errorText(err)}`))
    setLeaving(true)
    clearTimeout(leaveTimer.current)
    leaveTimer.current = setTimeout(() => removeNote(id), 180)
  }

  // Delete/Backspace com a nota selecionada (App.tsx dispara o evento; o bus chama só este card)
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => subscribeClose(id, () => void closeRef.current()), [id])

  useEffect(() => registerCard(id, { rename: () => setEditing(true), remove: () => void closeRef.current() }), [id])

  return (
    <>
    <div className={`card note-card ${selected ? 'selected' : ''}${fresh.current ? ' fresh' : ''}${leaving ? ' leaving' : ''}`} style={{ ['--accent' as string]: 'var(--gold)' }}>
      <NodeResizer isVisible={selected} minWidth={240} minHeight={160} lineClassName="resize-line" handleClassName="resize-handle" />
      <div className="card-header">
        <span className="card-tool note-tool">
          <StickyNote size={13} />
        </span>
        {editing ? (
          <RenameInput className="title-input nodrag" value={data.title} onDone={(v) => (v === null ? setEditing(false) : commitTitle(v))} />
        ) : (
          <span className="title" title="Duplo clique para renomear" onDoubleClick={() => setEditing(true)}>
            {data.title}
          </span>
        )}
        {save === 'conflict' ? (
          <span className="note-status conflict nodrag">
            alterado fora do Colmeia —{' '}
            <button type="button" className="link-inline" onClick={() => void reload()}>
              recarregar
            </button>{' '}
            /{' '}
            <button type="button" className="link-inline" onClick={() => void overwrite()}>
              manter a minha
            </button>
          </span>
        ) : (
          save !== 'idle' && (
            <span className={`note-status ${save}`}>{save === 'saved' ? 'salvo' : save === 'saving' ? 'salvando…' : 'editando…'}</span>
          )
        )}
        <span className="spacer" />
        <code className="card-id" title={data.file}>
          {(/^[A-Za-z]:[\\/]/.test(data.file) || data.file.startsWith('\\') ? data.file.split(/[\\/]/) : data.file.split('/')).pop()}
        </code>
        <button className="icon nodrag" title={copied ? 'Caminho copiado' : 'Copiar caminho do arquivo'} aria-label={copied ? 'Caminho copiado' : 'Copiar caminho do arquivo'} onClick={copyPath}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <button className="icon nodrag" title="Recarregar do arquivo" aria-label="Recarregar do arquivo" onClick={reload}>
          <RotateCw size={14} />
        </button>
        <button className="icon nodrag danger" title="Fechar (mantém o arquivo)" aria-label="Fechar (mantém o arquivo)" onClick={close}>
          <X size={14} />
        </button>
      </div>
      <textarea
        className="note-body nodrag nowheel nopan"
        value={text}
        disabled={!loaded || closing || leaving}
        onChange={(e) => change(e.target.value)}
        placeholder={loaded ? '# Nota\n\nEscreva em markdown. O agente lê este arquivo direto da sua pasta de notas.' : 'Carregando…'}
        spellCheck={false}
      />
    </div>
    <Ports />
    </>
  )
}

export default memo(NoteNode)
