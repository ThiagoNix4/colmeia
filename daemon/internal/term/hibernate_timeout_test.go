package term

import (
	"strings"
	"testing"
	"time"
)

// processo que ignora o encerramento (done nunca fecha)
type stuckProc struct{ terms int }

func (p *stuckProc) Pid() int            { return 4242 }
func (p *stuckProc) Wait() (int, error)  { select {} }
func (p *stuckProc) Terminate(hard bool) { p.terms++ }

type nopPty struct{}

func (nopPty) Read([]byte) (int, error)    { select {} }
func (nopPty) Write(b []byte) (int, error) { return len(b), nil }
func (nopPty) Close() error                { return nil }
func (nopPty) Resize(int, int) error       { return nil }

// Hibernate com processo que não encerra: devolve erro e o card segue ativo (não fica preso como hibernado).
func TestHibernateTimeoutKeepsCardAlive(t *testing.T) {
	old := hibernateWait
	hibernateWait = 100 * time.Millisecond
	defer func() { hibernateWait = old }()

	m := New(Options{HistoryDir: t.TempDir()}).(*mgr)
	p := &stuckProc{}
	s := &session{meta: Info{ID: "s1"}, proc: p, ptmx: nopPty{}, alive: true, done: make(chan struct{})}
	m.mu.Lock()
	m.ss["s1"] = s
	m.mu.Unlock()

	ch, cancel := m.SubscribeAll()
	defer cancel()

	err := m.Hibernate("s1")
	if err == nil || !strings.Contains(err.Error(), "não encerrou") {
		t.Fatalf("esperava erro de tempo esgotado, veio %v", err)
	}
	if p.terms < 2 {
		t.Fatalf("devia tentar encerrar (suave e forçado), tentou %d", p.terms)
	}
	info, ok := m.Get("s1")
	if !ok || info.Hibernated || !info.Alive {
		t.Fatalf("card deve seguir ativo e não hibernado: %+v", info)
	}
	select {
	case e := <-ch:
		if e.Kind == "hibernated" {
			t.Fatal("não pode anunciar hibernated quando falhou")
		}
	case <-time.After(200 * time.Millisecond):
	}
	// segunda tentativa continua possível (não ficou travado)
	if err := m.Hibernate("s1"); err == nil {
		t.Fatal("segunda tentativa também deve falhar com o processo preso")
	}
	m.mu.Lock()
	delete(m.ss, "s1")
	m.mu.Unlock()
}
