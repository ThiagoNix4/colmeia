import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy } from './icons'
import { createHighlighter, type HighlightSearch } from './highlight'

type Highlighter = (text: string) => ReactNode[]

// Markdown mínimo e seguro para o Modo Chat: tudo vira elemento React (nunca HTML cru),
// então o texto do agente é sempre escapado. Suporta negrito, itálico, `código`, blocos de
// código, listas, títulos, citações, linhas e links http(s)/mailto.

const INLINE = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g

const safeUrl = (u: string) => (/^(https?:\/\/|mailto:)/i.test(u) ? u : null)

function inline(text: string, key = '', h?: Highlighter): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  const push = (s: string) => {
    out.push(...(h ? h(s) : [s]))
  }
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    if (at > last) push(text.slice(last, at))
    const k = `${key}${n++}`
    if (m[2] !== undefined) out.push(<code key={k}>{h ? h(m[2]) : m[2]}</code>)
    else if (m[3] !== undefined) out.push(<strong key={k}>{inline(m[3], k + '.', h)}</strong>)
    else if (m[4] !== undefined) out.push(<em key={k}>{inline(m[4], k + '.', h)}</em>)
    else if (m[5] !== undefined) {
      const href = safeUrl(m[6])
      if (href)
        out.push(
          <a key={k} href={href} target="_blank" rel="noreferrer noopener">
            {inline(m[5], k + '.', h)}
          </a>
        )
      else push(m[0])
    } else if (m[7] !== undefined) {
      out.push(
        <a key={k} href={m[7]} target="_blank" rel="noreferrer noopener">
          {h ? h(m[7]) : m[7]}
        </a>
      )
    }
    last = at + m[0].length
  }
  if (last < text.length) push(text.slice(last))
  return out
}

const reFence = /^\s*```\s*([\w+-]*)\s*$/
const reHead = /^(#{1,6})\s+(.*)$/
const reHr = /^\s*([-*_])(\s*\1){2,}\s*$/
const reQuote = /^\s*>\s?(.*)$/
const reItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/

function blocks(src: string, h?: Highlighter): ReactNode[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: ReactNode[] = []
  let i = 0
  const startsBlock = (l: string) => reFence.test(l) || reHead.test(l) || reHr.test(l) || reQuote.test(l) || reItem.test(l)
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const key = `b${out.length}`
    const fence = line.match(reFence)
    if (fence) {
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++])
      i++ // fecha a cerca (ou fim do texto, com a cerca ainda aberta)
      out.push(<CodeBlock key={key} lang={fence[1]} code={code.join('\n')} h={h} />)
      continue
    }
    const head = line.match(reHead)
    if (head) {
      const Tag = `h${Math.min(head[1].length + 2, 6)}` as 'h3'
      out.push(<Tag key={key}>{inline(head[2], '', h)}</Tag>)
      i++
      continue
    }
    if (reHr.test(line)) {
      out.push(<hr key={key} />)
      i++
      continue
    }
    if (reQuote.test(line)) {
      const q: string[] = []
      while (i < lines.length && reQuote.test(lines[i])) q.push(lines[i++].replace(reQuote, '$1'))
      out.push(<blockquote key={key}>{blocks(q.join('\n'), h)}</blockquote>)
      continue
    }
    if (reItem.test(line)) {
      const ordered = /\d/.test(line.match(reItem)![2])
      const items: { depth: number; text: string }[] = []
      while (i < lines.length && reItem.test(lines[i])) {
        const m = lines[i].match(reItem)!
        items.push({ depth: Math.min(Math.floor(m[1].replace(/\t/g, '  ').length / 2), 4), text: m[3] })
        i++
      }
      const List = ordered ? 'ol' : 'ul'
      out.push(
        <List key={key}>
          {items.map((it, j) => (
            <li key={j} style={it.depth ? { marginLeft: it.depth * 16 } : undefined}>
              {inline(it.text, `l${j}.`, h)}
            </li>
          ))}
        </List>
      )
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i]))) para.push(lines[i++])
    out.push(
      <p key={key}>
        {para.map((l, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(l, `p${j}.`, h)}
          </Fragment>
        ))}
      </p>
    )
  }
  return out
}

/** Bloco de código com o botão "Copiar". */
function CodeBlock({ lang, code, h }: { lang?: string; code: string; h?: Highlighter }) {
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1400)
    } catch {
      /* sem clipboard */
    }
  }
  return (
    <div className="md-code">
      <div className="md-code-bar">
        <span>{lang || 'código'}</span>
        <button className="md-copy" onClick={copy} title="Copiar o código">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <pre className="md-pre">
        <code>{h ? h(code) : code}</code>
      </pre>
    </div>
  )
}

function Markdown({ text, search }: { text: string; search?: HighlightSearch }) {
  const h = search && search.query ? createHighlighter(search) : undefined
  return <div className="md">{blocks(text, h)}</div>
}

export default memo(Markdown)
