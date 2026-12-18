import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

/** Rede de segurança global: erro de renderização mostra uma tela amigável com "Recarregar". */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[colmeia] erro inesperado na interface', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="fatal" role="alert">
        <div className="fatal-card">
          <div className="fatal-icon" aria-hidden="true">
            !
          </div>
          <h1>Algo deu errado</h1>
          <p>O Colmeia encontrou um erro inesperado na interface. Seus agentes continuam rodando em segundo plano.</p>
          <pre className="fatal-detail">{error.message || String(error)}</pre>
          <button className="primary" type="button" onClick={() => window.location.reload()}>
            Recarregar
          </button>
        </div>
      </div>
    )
  }
}
