/** Ferramenta usada pelo formulário de agente (gera o comando a partir do modelo). */
export type AgentTool = 'claude' | 'opencode' | 'codex' | 'gemini' | 'custom'

export interface Preset {
  id: string
  label: string
  /** Comando executado no shell de login. Vazio = shell interativo puro. */
  command: string
  color: string
  /** Mantém um shell aberto quando o comando termina. */
  keepShell?: boolean
  /** shell e claude-manager: não editáveis nem excluíveis. */
  builtin?: boolean
  /** Só o Gerente: builtin, mas com ferramenta/modelo escolhíveis. */
  configurable?: boolean
  /** Só para o formulário reabrir preenchido. */
  tool?: AgentTool
  /** Só para o formulário reabrir preenchido. */
  model?: string
  /** Argumentos extras anexados ao comando. */
  args?: string
  /** Built-in com edições do usuário. */
  edited?: boolean
  /** Só em presets.save: restaura o padrão do built-in. */
  reset?: boolean
  /** Criado pelo Provider Hub (não removível como agente comum). */
  hub?: boolean
}

export interface CardMeta {
  id: string
  preset: string
  title: string
  cwd: string
  /** --model do spawn (persistido no card; ausente = modelo do preset). */
  model?: string
  /** --effort do spawn no Claude Code / model_reasoning_effort no Codex (persistido no card). */
  effort?: string
  /** Modo rápido do Claude Code (/fast), persistido no card. */
  fast?: boolean
  /** Nunca hibernar este card por ociosidade. */
  noHibernate?: boolean
}

export interface CardInfo extends CardMeta {
  /** Processo encerrado por ociosidade (conversa retomada ao acordar). */
  hibernated?: boolean
  alive: boolean
  exitCode: number | null
  pid: number | null
  /** Tem sessão persistente no daemon (sobrevive a fechar o app). */
  persistent: boolean
  /** Só em `list` com `from`: ligado ao chamador */
  linked?: boolean
  /** Última atividade (saída ou entrada) em ms epoch. */
  lastActive?: number
  /** A tela do card mostra diálogo de confiança/menu/permissão esperando resposta. */
  waiting?: boolean
  waitingKind?: 'trust' | 'menu' | 'permission' | string
}

/** Card cuja tela bloqueou o envio (trust/menu/permissão). */
export interface PtySendBlocked {
  id: string
  error: string
  /** Código estável do bloqueio (trust|menu|permission). */
  code?: 'trust' | 'menu' | 'permission' | string
}
/** Retorno de pty.send: enviados + bloqueados por id (lote parcial não aborta). */
export interface PtySendResult {
  sent: string[]
  blocked: PtySendBlocked[]
}

export interface SpawnRequest extends CardMeta {
  cols?: number
  rows?: number
  /** ms epoch: sessão viva criada antes disso recomeça do zero (preenchido pelo main ao reabrir o app). */
  freshBefore?: number
}

export interface WorkspaceCard extends CardMeta {
  x: number
  y: number
  width: number
  height: number
}

export interface WorkspaceEdge {
  id: string
  source: string
  target: string
  /** Lado de saída no card de origem (top|right|bottom|left). Ausente = auto. */
  sourceHandle?: string
  /** Lado de entrada no card de destino (top|right|bottom|left). Ausente = auto. */
  targetHandle?: string
  /** control (padrão) = origem comanda destino; pipe = control + encaminha RESUMO */
  mode?: EdgeMode
}
export type EdgeMode = 'control' | 'pipe'
export interface LinkEdge {
  source: string
  target: string
  mode: EdgeMode
}

export interface Workspace {
  name: string
  cwd: string
  /** Pasta do projeto (o daemon lê root, senão cwd). */
  root?: string
  cards: WorkspaceCard[]
  edges: WorkspaceEdge[]
  viewport?: { x: number; y: number; zoom: number }
}

export interface NoteMeta {
  id: string
  title: string
  /** Caminho absoluto do .md */
  file: string
  workspace: string
}

export interface NoteCard extends NoteMeta {
  /** Só em listas com `from` (não persiste) */
  linked?: boolean
  x: number
  y: number
  width: number
  height: number
}

export interface LayoutItem { id: string; x: number; y: number; width: number; height: number }

/** Eventos main -> renderer disparados pela API local */
export type CanvasEvent =
  | { type: 'addCard'; card: CardMeta & { x?: number; y?: number; width?: number; height?: number }; near?: string }
  | { type: 'removeCard'; id: string }
  | { type: 'addNote'; note: NoteCard; near?: string }
  | { type: 'removeNote'; id: string }
  | { type: 'link'; source: string; target: string; mode: EdgeMode }
  | { type: 'unlink'; source: string; target: string }
  | { type: 'note-changed'; id: string; mtime: number }
  | { type: 'focusCard'; id: string }
  | { type: 'sent'; from: string; to: string }
  | { type: 'layout'; cards: LayoutItem[]; notes: LayoutItem[] }
  | { type: 'presets'; list: Preset[] }

/** Medidor de uso por agente de IA */
export interface UsageWindow {
  label: string
  pct: number | null
  used?: number
  limit?: number
  resetsAt?: number
}
export interface UsageProvider {
  id: 'claude' | 'opencode'
  label: string
  status: 'ok' | 'warn' | 'exhausted' | 'unknown'
  windows: UsageWindow[]
  detail?: string
  updatedAt?: number
}
export interface UsageReport {
  providers: UsageProvider[]
  opencodeDailyLimit?: number
}
export interface UsageSettings {
  opencodeDailyLimit?: number
}

/** Estado da conexão do app com o daemon (mostrado nos cards e no aviso global). */
export type DaemonConnState = { state: 'online' | 'reconnecting' | 'failed'; error?: string }

/** Status de um provider de IA (Provider Hub). */
export interface ProviderStatus {
  id: string
  label: string
  status: 'ok' | 'missing' | 'auth' | 'error'
  path?: string
  version?: string
  auth?: string
  detail?: string
  checkedAt?: number
}

/** Modelo de um provider, com custo e seleção no Hub. */
export interface ProviderModel {
  id: string
  /** Nome de exibição (nunca vazio). */
  name: string
  /** Id da seção (ex.: "opencode", "opencode-go", "claude"). */
  group: string
  /** Título da seção (ex.: "OpenCode Zen", "OpenCode Go", "Claude"). */
  groupLabel: string
  hint?: string
  free: boolean
  selected: boolean
}

/** Chave de API de um provider (Provider Hub, fase 3). */
export interface ProviderKeyStatus {
  id: string
  /** claude/codex têm chave gerenciada; opencode não. */
  supported: boolean
  /** cofre do sistema disponível neste computador. */
  available: boolean
  saved: boolean
  /** forma mascarada da chave (nunca o valor real). */
  masked: string
  /** injeção da chave nos cards novos ligada. */
  inject: boolean
}

/** mem.changed do daemon: RAM por card (MB, árvore de processos) e do sistema. */
export interface MemReport {
  cards: Record<string, number>
  availMB: number
  totalMB: number
  /** abaixo disso a RAM está apertada e agentes ociosos hibernam */
  lowMB: number
  /** card hibernado neste passe para liberar RAM */
  relieved?: string
}

/** Modo Chat: bloco de uma mensagem da conversa do Claude Code (lida do .jsonl pelo daemon). */
export type TranscriptBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool_use'; name: string; input: string; summary?: string; toolUseId?: string }
  | { kind: 'tool_result'; text: string; isError?: boolean; toolUseId?: string }
export interface TranscriptEntry {
  id: string
  /** Mesma mensagem do assistente gravada em várias linhas (a UI junta). */
  msgId?: string
  role: 'user' | 'assistant'
  ts?: string
  /** Byte do arquivo onde a entrada começa (0 = início ou desconhecido). */
  off?: number
  blocks: TranscriptBlock[]
}
export interface TranscriptResult {
  id: string
  /** Conversa atual do card (muda após /clear). */
  session: string
  found: boolean
  entries: TranscriptEntry[]
  /** Passe como `since` na próxima chamada. */
  offset: number
  /** O agente está trabalhando (inferido da conversa). */
  working: boolean
  /** Modelo da última resposta do assistente (ex.: claude-opus-5-5). */
  model?: string
  /** A conversa mudou/encolheu: descarte o que tinha. */
  reset?: boolean
  /** Há mensagens anteriores; passe olderOffset como `before` para carregá-las. */
  truncated?: boolean
  olderOffset?: number
  /** Resposta de uma chamada com `before` (página antiga). */
  older?: boolean
  /** Tamanho do arquivo da conversa (para contar mensagens novas). */
  size?: number
  /** O agente espera o usuário (pergunta, permissão ou plano). */
  waiting?: boolean
  waitingTool?: string
  question?: string
  options?: string[]
  /** Pergunta com várias partes (multiSelect ou mais de uma): só dá para responder no canvas. */
  waitingMulti?: boolean
  /** Origem da conversa: "claude" ou "opencode" (ausente = "claude"). */
  source?: string
}
