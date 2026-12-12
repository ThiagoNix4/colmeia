package term

import (
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

func spawnSh(t *testing.T) (Manager, string) {
	dir := t.TempDir()
	m := New(Options{HistoryDir: dir})
	t.Cleanup(func() { _ = m.Kill("c1") })
	// windows: nome relativo de propósito (cobre a resolução via PATH no ConPTY);
	// os comandos dos testes (echo $((…)), sleep) funcionam no sh e no PowerShell
	if _, _, err := m.Ensure(SpawnReq{ID: "c1", Command: testShell(), Args: testShellArgs(), Cwd: dir, Cols: 80, Rows: 24}); err != nil {
		t.Fatal(err)
	}
	return m, dir
}

func testShell() string {
	if runtime.GOOS == "windows" {
		return "powershell.exe"
	}
	return "sh"
}

func testShellArgs() []string {
	if runtime.GOOS == "windows" {
		return []string{"-NoLogo", "-NoProfile"}
	}
	return nil
}

func TestSendRead(t *testing.T) {
	m, _ := spawnSh(t)
	if !m.Send("c1", "echo hi-$((20+22))", true) {
		t.Fatal("send")
	}
	for i := 0; i < 60; i++ {
		if out, _ := m.Read("c1", 20); strings.Contains(out, "hi-42") {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	out, _ := m.Read("c1", 20)
	t.Fatalf("read sem hi-42: %q", out)
}

func TestWaitIdle(t *testing.T) {
	m, _ := spawnSh(t)
	ok, _ := m.WaitIdle("c1", 300*time.Millisecond, 5*time.Second)
	if !ok {
		t.Fatal("não ficou ocioso")
	}
	m.Send("c1", "sleep 3", true)
	if ok, _ := m.WaitIdle("c1", 5*time.Second, 400*time.Millisecond); ok {
		t.Fatal("deveria estourar timeout")
	}
}

func TestKillRemovesHistory(t *testing.T) {
	m, dir := spawnSh(t)
	m.Send("c1", "echo x", true)
	time.Sleep(400 * time.Millisecond)
	m.Detach("c1")
	if _, err := os.Stat(dir + "/c1.log"); err != nil {
		t.Fatal("histórico não gravado:", err)
	}
	_ = m.Kill("c1")
	if _, err := os.Stat(dir + "/c1.log"); err == nil {
		t.Fatal("histórico não removido")
	}
	if _, ok := m.Get("c1"); ok {
		t.Fatal("sessão ainda existe")
	}
}

func TestHibernateWake(t *testing.T) {
	m, dir := spawnSh(t)
	ch, cancel := m.SubscribeAll()
	defer cancel()
	m.Send("c1", "echo old-$((1+2))", true)
	for i := 0; i < 60; i++ {
		if out, _ := m.Read("c1", 20); strings.Contains(out, "old-3") {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	before, _ := m.Get("c1")
	if err := m.Hibernate("c1"); err != nil {
		t.Fatal(err)
	}
	info, _ := m.Get("c1")
	if !info.Hibernated || info.Alive || info.Pid != 0 {
		t.Fatalf("stub: %+v", info)
	}
	if m.Write("c1", []byte("x")) == nil || m.Send("c1", "x", true) {
		t.Fatal("escrita em hibernado deve falhar")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal(err)
	}
	hib := false
	for drain := true; drain; {
		select {
		case e := <-ch:
			if e.Kind == "exit" {
				t.Fatal("hibernar não emite exit")
			}
			hib = hib || e.Kind == "hibernated"
		case <-time.After(300 * time.Millisecond):
			drain = false
		}
	}
	if !hib {
		t.Fatal("sem evento hibernated")
	}
	req := SpawnReq{ID: "c1", Command: testShell(), Args: testShellArgs(), Cwd: dir, Cols: 80, Rows: 24}
	if _, st, err := m.Ensure(req); err != nil || !st.Hibernated {
		t.Fatalf("ensure em stub não acorda: %+v %v", st, err)
	}
	if err := m.Wake(req); err != nil {
		t.Fatal(err)
	}
	replay, after, err := m.Ensure(req)
	if err != nil {
		t.Fatal(err)
	}
	if !after.Alive || after.Hibernated || after.Pid == before.Pid || !strings.Contains(replay, "old-3") {
		t.Fatalf("wake: %+v replay=%q", after, replay)
	}
	if err := m.Hibernate("c1"); err != nil {
		t.Fatal(err)
	}
	_ = m.Kill("c1")
	if _, ok := m.Get("c1"); ok {
		t.Fatal("kill deve remover o stub")
	}
}
