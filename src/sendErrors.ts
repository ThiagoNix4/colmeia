import { errorText } from './errors'

const CODE_TEXT: Record<string, string> = {
  trust: 'Este agente está pedindo para confiar na pasta. Responda no cartão antes de enviar.',
  permission: 'Este agente está esperando uma permissão. Responda no cartão antes de enviar.',
  menu: 'Este agente está com um menu aberto esperando você. Responda no cartão antes de enviar.'
}

const KNOWN_CODES = new Set(Object.keys(CODE_TEXT))

function codeFromObject(o: unknown, depth = 0): string {
  if (!o || typeof o !== 'object' || depth > 2) return ''
  const r = o as Record<string, unknown>
  if (typeof r.code === 'string' && KNOWN_CODES.has(r.code.toLowerCase().trim())) return r.code.toLowerCase().trim()
  return codeFromObject(r.error, depth + 1) || codeFromObject(r.data, depth + 1)
}

/** Extrai o código (trust|menu|permission) do erro e remove o prefixo técnico do texto, se houver. */
function splitCode(err: unknown, raw: string): { code: string; text: string } {
  let code = codeFromObject(err)
  let text = raw.trim()
  // Objeto simples (sem Error): aproveita a mensagem legível.
  if (text === '[object Object]' && err && typeof err === 'object') {
    const e = err as { message?: unknown; error?: unknown }
    const m = typeof e.message === 'string' ? e.message : typeof e.error === 'string' ? e.error : ''
    if (m) text = m.trim()
  }
  const prefix = text.match(/^\[(trust|menu|permission)\]\s*/i)
  if (prefix) {
    if (!code) code = prefix[1].toLowerCase()
    text = text.slice(prefix[0].length)
  }
  if (!code || /^\{/.test(text)) {
    try {
      const j = JSON.parse(text) as { code?: unknown; message?: unknown }
      if (j && typeof j === 'object') {
        if (!code && typeof j.code === 'string' && KNOWN_CODES.has(j.code.toLowerCase().trim())) {
          code = j.code.toLowerCase().trim()
        }
        if (typeof j.message === 'string') text = j.message.trim()
      }
    } catch {
      /* não é JSON: segue com o texto */
    }
  }
  if (!code) {
    const inline = text.match(/\bcode\s*[:=]\s*["']?(trust|menu|permission)\b/i)
    if (inline) code = inline[1].toLowerCase()
  }
  return { code, text: text || raw }
}

/**
 * Mensagem amigável para falhas de envio ao agente (pty.send).
 * O serviço recusa o envio quando há diálogo de confiança, menu ou permissão pendente.
 */
export function sendErrorText(err: unknown): string {
  const raw = errorText(err)
  const { code, text } = splitCode(err, raw)
  if (code && CODE_TEXT[code]) return CODE_TEXT[code]
  const low = text.toLowerCase()
  if (/trust|confian[cç]a/.test(low)) {
    return 'Este agente está pedindo para confiar na pasta. Responda no cartão antes de enviar.'
  }
  if (/pedindo uma permiss[aã]o|permission|permiss[aã]o/.test(low)) {
    return 'Este agente está esperando uma permissão. Responda no cartão antes de enviar.'
  }
  if (/open menu|menu aberto|has an open menu|menu \(/.test(low)) {
    return 'Este agente está com um menu aberto esperando você. Responda no cartão antes de enviar.'
  }
  if (/n[aã]o est[aá] dispon[ií]vel|card encerrado/.test(low)) {
    return 'O agente não está disponível agora.'
  }
  return text
}
