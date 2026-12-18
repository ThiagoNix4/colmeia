package api

import (
	"testing"
	"time"

	"colmeia/daemon/internal/term"
)

type waitInfoMgr struct {
	term.Manager
	info term.Info
	text string
}

func (w waitInfoMgr) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) {
	return true, 0
}
func (w waitInfoMgr) Get(string) (term.Info, bool) { return w.info, true }
func (w waitInfoMgr) Read(string, int) (string, error) {
	if w.text != "" {
		return w.text, nil
	}
	return "done", nil
}
func (w waitInfoMgr) ReadScreen(string) (string, error) { return "", nil }

func TestWaitHibernatedIsDone(t *testing.T) {
	m := waitInfoMgr{info: term.Info{ID: "c1", Title: "Worker", Alive: false, Hibernated: true}}
	res := waitOne(m, func(string) bool { return false }, "c1", 0, 0)
	if res["status"] != "ok" || res["hibernated"] != true {
		t.Fatalf("hibernado deve ser ok, veio %v", res)
	}
}

func TestWaitHibernatedWithErrorIsError(t *testing.T) {
	m := waitInfoMgr{
		info: term.Info{ID: "c1", Title: "Worker", Alive: false, Hibernated: true},
		text: "PS C:\\x> comando\nCommandNotFoundException\nPS C:\\x> \n",
	}
	res := waitOne(m, func(string) bool { return false }, "c1", 0, 0)
	if res["status"] != "error" {
		t.Fatalf("erro antes de hibernar deve prevalecer, veio %v", res)
	}
	if res["hibernated"] == true {
		t.Fatalf("erro não pode ser marcado como hibernado ok: %v", res)
	}
}

func TestWaitCrashStaysExited(t *testing.T) {
	code := 2
	m := waitInfoMgr{info: term.Info{ID: "c1", Title: "Worker", Alive: false, ExitCode: &code}}
	res := waitOne(m, func(string) bool { return false }, "c1", 0, 0)
	if res["status"] != "exited" || res["exitCode"] != 2 {
		t.Fatalf("crash deve continuar exited com código, veio %v", res)
	}
}
