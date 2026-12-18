import { duplicateCard, restartCard, type RestartOpts } from '../cardActions'
import { useStore } from '../store'
import type { Preset } from '../../electron/types'

/** Envia um comando slash ao agente e confere se o daemon aceitou. */
async function sendSlash(cardId: string, text: string): Promise<void> {
  const sent = await window.canvas.pty.send([cardId], text)
  if (!Array.isArray(sent) || !sent.includes(cardId)) throw new Error('o agente não está disponível')
}

/** Modelo do Claude em cartão vivo: /model <id> (otimista; volta ao anterior se falhar). */
export async function applyClaudeModel(cardId: string, model: string): Promise<void> {
  const node = useStore.getState().nodes.find((x) => x.id === cardId)
  if (!node || node.type !== 'terminal') throw new Error('agente não encontrado')
  const before = node.data.model
  useStore.getState().patchCard(cardId, { model })
  try {
    await sendSlash(cardId, `/model ${model}`)
  } catch (err) {
    useStore.getState().patchCard(cardId, { model: before })
    throw err
  }
}

/** Esforço do Claude: /effort <nível> (otimista; guarda no cartão para o próximo spawn). */
export async function applyClaudeEffort(cardId: string, effort: string): Promise<void> {
  const node = useStore.getState().nodes.find((x) => x.id === cardId)
  if (!node || node.type !== 'terminal') throw new Error('agente não encontrado')
  const before = node.data.effort
  useStore.getState().patchCard(cardId, { effort })
  try {
    await sendSlash(cardId, `/effort ${effort}`)
  } catch (err) {
    useStore.getState().patchCard(cardId, { effort: before })
    throw err
  }
}

/** Modo rápido do Claude: /fast on|off (otimista; guarda no cartão). */
export async function applyClaudeFast(cardId: string, on: boolean): Promise<void> {
  const node = useStore.getState().nodes.find((x) => x.id === cardId)
  if (!node || node.type !== 'terminal') throw new Error('agente não encontrado')
  const before = node.data.fast
  useStore.getState().patchCard(cardId, { fast: on })
  try {
    await sendSlash(cardId, `/fast ${on ? 'on' : 'off'}`)
  } catch (err) {
    useStore.getState().patchCard(cardId, { fast: before })
    throw err
  }
}

/** Reinicia o cartão com novo modelo/esforço (opencode/codex/gemini): persiste e remonta o comando. */
export async function applyRestartWithModel(cardId: string, opts: RestartOpts): Promise<void> {
  const node = useStore.getState().nodes.find((x) => x.id === cardId)
  if (!node || node.type !== 'terminal') throw new Error('agente não encontrado')
  const before = { model: node.data.model, effort: node.data.effort }
  useStore.getState().patchCard(cardId, {
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.effort !== undefined ? { effort: opts.effort } : {})
  })
  try {
    await restartCard(cardId, opts)
  } catch (err) {
    useStore.getState().patchCard(cardId, before)
    throw err
  }
}

/** Troca de provedor: cria um preset do Hub e duplica o cartão com o novo provedor/modelo. */
export async function duplicateWithModel(
  sourceId: string,
  provider: string,
  model: string,
  extra?: { effort?: string; fast?: boolean }
): Promise<string> {
  model = model.trim()
  if (!/^[A-Za-z0-9._:/@#\[\]-]+$/.test(model)) throw new Error('modelo inválido')
  if (provider === 'gemini') {
    // O Hub não gerencia presets do Gemini: reaproveita um preset existente ou cria um agente comum.
    const st = useStore.getState()
    const existing = st.presets.find((p) => p.tool === 'gemini')
    if (existing) return duplicateCard(sourceId, { preset: existing.id, model, effort: extra?.effort, fast: extra?.fast })
    const cfg = st.presets.filter((p) => p.builtin && p.configurable)
    const mine = st.presets.filter((p) => !p.builtin)
    const slug = model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'modelo'
    let id = `gemini-${slug}`
    const ids = new Set(st.presets.map((p) => p.id))
    for (let n = 2; ids.has(id); n++) id = `gemini-${slug}-${n}`
    let label = `Gemini ${model}`
    const labels = new Set(st.presets.map((p) => p.label.toLowerCase()))
    for (let n = 2; labels.has(label.toLowerCase()); n++) label = `Gemini ${model} ${n}`
    const item: Preset = {
      id,
      label,
      command: `gemini -m ${model}`,
      color: '#e8b04a',
      keepShell: true,
      tool: 'gemini',
      model
    }
    const saved = await window.canvas.presets.save([...cfg, ...mine, item])
    useStore.getState().set({ presets: saved })
    return duplicateCard(sourceId, { preset: id, model, effort: extra?.effort, fast: extra?.fast })
  }
  const r = await window.canvas.providers.addPreset(provider, model)
  return duplicateCard(sourceId, { preset: r.preset, model, effort: extra?.effort, fast: extra?.fast })
}
