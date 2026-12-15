// Package term: sessões PTY, emulador vt, replay e histórico em disco (Contract A).
package term

import "time"

type SpawnReq struct {
	ID, Preset, Title, Cwd, Command string
	Args                            []string
	Env                             map[string]string
	Cols, Rows                      int
	// FreshBefore: sessão viva criada antes deste instante é encerrada e recriada (o app foi
	// reaberto e o card é um TUI que retoma a própria conversa, ex.: opencode). Zero = reaproveita.
	FreshBefore time.Time
	// NoHistory: não semeia o terminal com a saída da sessão anterior (o agente retoma a
	// conversa sozinho; repetir a saída antiga duplicaria a tela).
	NoHistory bool
}

type Info struct {
	ID, Preset, Title, Cwd string
	Alive                  bool
	ExitCode               *int
	Pid                    int
	Persistent             bool
	// Offset: bytes totais emitidos até o fim do replay devolvido por Ensure (0 nos demais usos).
	Offset int64
	// Created: instante em que a sessão foi criada.
	Created time.Time
	// Hibernated: processo encerrado por ociosidade; o stub guarda ring/título e acorda no Ensure/Wake.
	Hibernated bool
	// LastActive: última saída ou entrada do PTY.
	LastActive time.Time
}

// Event.Kind: "data" | "hibernated" | "exit" | "title" | "resync".
// Offset (data): posição do início do chunk no fluxo da sessão (mesma base de Info.Offset do Ensure).
// "resync": o assinante ficou para trás e perdeu eventos; refaça Ensure e descarte data com fim ≤ Offset.
type Event struct {
	Kind   string
	ID     string
	Data   []byte
	Code   int
	Offset int64
}

type Manager interface {
	Ensure(r SpawnReq) (replay string, info Info, err error)
	Restart(id string) error
	RestartWith(r SpawnReq) error // Restart com comando/env remontados (ex.: retomar a conversa do agente)
	Write(id string, data []byte) error
	Send(id, text string, enter bool) bool
	Key(id, key string) error
	Resize(id string, cols, rows int)
	SetMeta(id, title string)
	Kill(id string) error
	Hibernate(id string) error // encerra o processo, mantém stub (ring, título); sem evento exit
	Wake(r SpawnReq) error     // recria o processo de um stub hibernado, semeando com o ring
	Descendants(id string) int // nº de processos descendentes do shell do card (0 se parado)
	Detach(id string)
	FlushAll()
	Prune(keep []string) // apaga históricos e mata sessões vivas fora de keep (exceto criadas há <30s)
	List() []Info
	Get(id string) (Info, bool)
	Read(id string, lines int) (string, error)
	ReadScreen(id string) (string, error) // só a tela visível (sem scrollback)
	WaitIdle(id string, idle, timeout time.Duration) (idleOK bool, waited time.Duration)
	ShellPids() map[int]string
	// Subscribe: assinante externo (UI). Canal limitado; se encher, descarta e depois emite "resync".
	Subscribe() (<-chan Event, func())
	// SubscribeAll: assinante interno; fila ilimitada, nunca perde data/exit.
	SubscribeAll() (<-chan Event, func())
}

type Options struct {
	HistoryDir string // default ~/.config/colmeia/history
	HistoryCap int    // default 512KB
	Ring       int    // bytes do ring de replay; default = HistoryCap
}
