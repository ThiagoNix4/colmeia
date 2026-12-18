/** Mensagem legível de um erro vindo do IPC (sem o embrulho do Electron). */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const msg = raw.replace(/^.*?Error invoking remote method '[^']*':\s*(Error:\s*)?/, '').trim()
  return msg || 'Erro desconhecido'
}
