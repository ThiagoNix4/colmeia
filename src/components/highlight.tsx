import { memo, type ReactNode } from 'react'

export type HighlightSearch = { query: string; base: number; active: number }

export function countMatches(text: string, query: string): number {
  if (!query) return 0
  const hay = text.toLowerCase()
  const q = query.toLowerCase()
  let n = 0
  let i = 0
  while ((i = hay.indexOf(q, i)) !== -1) {
    n++
    i += q.length
  }
  return n
}

export function createHighlighter(search: HighlightSearch): (text: string) => ReactNode[] {
  let n = search.base
  const q = search.query.toLowerCase()
  return (text: string) => {
    if (!q || !text) return [text]
    const out: ReactNode[] = []
    const hay = text.toLowerCase()
    let last = 0
    let i: number
    while ((i = hay.indexOf(q, last)) !== -1) {
      if (i > last) out.push(text.slice(last, i))
      const k = n++
      out.push(
        <mark key={`h${k}`} className={k === search.active ? 'chat-hit chat-hit-cur' : 'chat-hit'}>
          {text.slice(i, i + q.length)}
        </mark>
      )
      last = i + q.length
    }
    if (last < text.length) out.push(text.slice(last))
    return out
  }
}

export const HighlightText = memo(function HighlightText({ text, search }: { text: string; search?: HighlightSearch }) {
  if (!search || !search.query) return <>{text}</>
  return <>{createHighlighter(search)(text)}</>
})
