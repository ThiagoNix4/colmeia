package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestOcSharedURLStartsOnceConcurrently(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	newO := fakeOcServer("http://127.0.0.1:7777", "p7", false)
	var mu sync.Mutex
	tries := 0
	ocStartServer = func(got string) (*ocServer, error) {
		if got != cfg {
			t.Errorf("cfg: %q", got)
		}
		mu.Lock()
		tries++
		mu.Unlock()
		time.Sleep(50 * time.Millisecond)
		return newO, nil
	}
	ocHealthCheck = func(u string) bool { return u == newO.url }

	results := make(chan [2]string, 6)
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u, p := ocSharedURL(cfg)
			results <- [2]string{u, p}
		}()
	}
	wg.Wait()
	close(results)
	mu.Lock()
	n := tries
	mu.Unlock()
	if n != 1 {
		t.Fatalf("start deveria ser único por cfg, houve %d", n)
	}
	for r := range results {
		if r[0] != newO.url || r[1] != "p7" {
			t.Fatalf("todos deveriam receber o mesmo servidor: %v", r)
		}
	}
	ocMu.Lock()
	cur := ocServers[cfg]
	ocMu.Unlock()
	if cur != newO {
		t.Fatalf("servidor no mapa: %v", cur)
	}
}

func TestOcWatchShutdownDuringStartStopsNewServer(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", true)
	stoppedOld := false
	old.kill = func() { stoppedOld = true }
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	newO := fakeOcServer("http://127.0.0.1:8888", "p8", false)
	stoppedNew := false
	newO.kill = func() { stoppedNew = true }
	started := make(chan struct{})
	release := make(chan struct{})
	logs := &logSink{}
	deps := ocWatchDeps{
		health: func(u string) bool { return u == newO.url },
		start: func(string) (*ocServer, error) {
			close(started)
			<-release
			return newO, nil
		},
		cardAlive: func(string) bool { return true },
		logf:      logs.logf,
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		ocWatchOnce(deps)
	}()
	<-started
	ocShutdown()
	close(release)
	<-done

	if !stoppedOld {
		t.Fatal("servidor antigo deveria ter sido encerrado")
	}
	if !stoppedNew {
		t.Fatal("servidor que terminou o start depois do shutdown deveria ser encerrado")
	}
	ocMu.Lock()
	cur := ocServers[cfg]
	ocMu.Unlock()
	if cur != nil {
		t.Fatalf("servidor não pode ficar no mapa depois do shutdown: %v", cur)
	}
}

func TestOcParseLine(t *testing.T) {
	u, p := ocParseLine("server listening on http://127.0.0.1:34061")
	if u != "http://127.0.0.1:34061" || p != "" {
		t.Fatal(u, p)
	}
	if u, p = ocParseLine("server password abc_DEF-1"); u != "" || p != "abc_DEF-1" {
		t.Fatal(u, p)
	}
}

func TestOcUseSharedNoStandalone(t *testing.T) {
	if c, p := ocUseShared("opencode mini -m x", "{}", "c1"); c != "opencode mini -m x" || p != "" {
		t.Fatal(c, p)
	}
}

func isolateOc(t *testing.T) {
	t.Helper()
	ocMu.Lock()
	oldServers, oldRefs, oldOutage := ocServers, ocRefs, ocOutage
	oldStartMu, oldGen := ocStartMu, ocGen
	ocServers = map[string]*ocServer{}
	ocRefs = map[string]ocCardRef{}
	ocOutage = map[string]ocOutageInfo{}
	ocStartMu = map[string]*sync.Mutex{}
	ocGen = 0
	ocMu.Unlock()
	oldPid := ocPidFilePath
	pidDir := t.TempDir()
	ocPidFilePath = func() string { return filepath.Join(pidDir, "oc.pids") }
	oldStart, oldHealth, oldLog := ocStartServer, ocHealthCheck, ocLogf
	oldGrace, oldInterval, oldTimeout := ocGrace, ocWatchInterval, ocHealthTimeout
	t.Cleanup(func() {
		ocMu.Lock()
		ocServers, ocRefs, ocOutage = oldServers, oldRefs, oldOutage
		ocStartMu, ocGen = oldStartMu, oldGen
		ocMu.Unlock()
		ocPidFilePath = oldPid
		ocStartServer, ocHealthCheck, ocLogf = oldStart, oldHealth, oldLog
		ocGrace, ocWatchInterval, ocHealthTimeout = oldGrace, oldInterval, oldTimeout
	})
}

func fakeOcServer(url, pass string, dead bool) *ocServer {
	ch := make(chan struct{})
	if dead {
		close(ch)
	}
	return &ocServer{url: url, pass: pass, dead: ch}
}

type logSink struct{ lines []string }

func (l *logSink) logf(format string, args ...any) {
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *logSink) text() string { return strings.Join(l.lines, "\n") }

func TestOcWatchRestartsCardsWhenServerExits(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", true)
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	newO := fakeOcServer("http://127.0.0.1:2222", "p2", false)
	var restarted []string
	logs := &logSink{}
	now := time.Unix(1000, 0)
	deps := ocWatchDeps{
		now:    func() time.Time { return now },
		health: func(u string) bool { return u == newO.url },
		start: func(gotCfg string) (*ocServer, error) {
			if gotCfg != cfg {
				t.Fatalf("cfg: %q", gotCfg)
			}
			return newO, nil
		},
		restart: func(id string, force bool) error {
			restarted = append(restarted, fmt.Sprintf("%s:%v", id, force))
			if !force {
				ocSetRef(id, ocCardRef{cfg: cfg, url: newO.url, pass: newO.pass})
			}
			return nil
		},
		cardAlive: func(id string) bool { return id == "c1" },
		logf:      logs.logf,
		grace:     60 * time.Second,
	}
	ocWatchOnce(deps)
	if !stopped {
		t.Fatal("servidor morto deveria ter sido encerrado")
	}
	ocMu.Lock()
	cur := ocServers[cfg]
	_, outage := ocOutage[cfg]
	ref := ocRefs["c1"]
	ocMu.Unlock()
	if cur != newO {
		t.Fatalf("servidor novo não entrou no mapa: %v", cur)
	}
	if outage {
		t.Fatal("outage deveria zerar ao religar")
	}
	if len(restarted) != 1 || restarted[0] != "c1:false" {
		t.Fatalf("deveria reiniciar o card na mesma sessão (sem standalone): %v", restarted)
	}
	if ref.url != newO.url || ref.pass != newO.pass {
		t.Fatalf("card deveria apontar para o servidor novo: %+v", ref)
	}
	if !strings.Contains(logs.text(), "processo do servidor encerrou") || !strings.Contains(logs.text(), "religado") {
		t.Fatalf("log deveria registrar motivo e religação: %q", logs.text())
	}
	ocWatchOnce(deps)
	if len(restarted) != 1 {
		t.Fatalf("não pode reiniciar de novo com o card já no servidor novo: %v", restarted)
	}
}

func TestOcWatchReplacesStuckServerAndRestartsCards(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", false) // processo vivo, mas travado
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	newO := fakeOcServer("http://127.0.0.1:3333", "p3", false)
	var restarted []string
	logs := &logSink{}
	deps := ocWatchDeps{
		health: func(u string) bool { return u == newO.url },
		start: func(string) (*ocServer, error) {
			return newO, nil
		},
		restart: func(id string, force bool) error {
			restarted = append(restarted, fmt.Sprintf("%s:%v", id, force))
			return nil
		},
		cardAlive: func(id string) bool { return id == "c1" },
		logf:      logs.logf,
	}
	for i := 1; i < ocHealthFailLimit; i++ {
		ocWatchOnce(deps)
		if stopped || len(restarted) != 0 {
			t.Fatalf("falha %d/%d não pode derrubar servidor vivo: stopped=%v restarted=%v", i, ocHealthFailLimit, stopped, restarted)
		}
	}
	ocWatchOnce(deps)
	if !stopped {
		t.Fatal("servidor travado deveria ter sido derrubado após 3 falhas seguidas")
	}
	if len(restarted) != 1 || restarted[0] != "c1:false" {
		t.Fatalf("card preso deveria reiniciar no servidor novo: %v", restarted)
	}
	if !strings.Contains(logs.text(), "sem resposta") {
		t.Fatalf("log deveria dizer que o servidor não respondeu: %q", logs.text())
	}
	ocMu.Lock()
	cur := ocServers[cfg]
	ocMu.Unlock()
	if cur != newO {
		t.Fatal("servidor novo não ficou ativo")
	}
}

func TestOcWatchToleratesSlowServerBeforeReplacing(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", false)
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	var restarted []string
	startTries := 0
	logs := &logSink{}
	deps := ocWatchDeps{
		health: func(string) bool { return false },
		start: func(string) (*ocServer, error) {
			startTries++
			return fakeOcServer("http://127.0.0.1:5555", "p5", false), nil
		},
		restart: func(id string, force bool) error {
			restarted = append(restarted, fmt.Sprintf("%s:%v", id, force))
			return nil
		},
		cardAlive: func(id string) bool { return id == "c1" },
		logf:      logs.logf,
	}
	for i := 1; i <= 2; i++ {
		ocWatchOnce(deps)
		if stopped || startTries != 0 || len(restarted) != 0 {
			t.Fatalf("falha %d: não pode derrubar nem reiniciar: stopped=%v startTries=%d restarted=%v", i, stopped, startTries, restarted)
		}
		ocMu.Lock()
		cur := ocServers[cfg]
		_, outage := ocOutage[cfg]
		fails := old.fails
		ocMu.Unlock()
		if cur != old || outage || fails != i {
			t.Fatalf("falha %d: deveria manter o servidor e contar %d falhas: cur=%v outage=%v fails=%d", i, i, cur, outage, fails)
		}
	}
	if n := strings.Count(logs.text(), "servidor lento, aguardando"); n != 1 {
		t.Fatalf("deveria logar lentidão só na 1ª falha (1 vez), logou %d: %q", n, logs.text())
	}
}

func TestOcWatchHealthSuccessResetsFailureCount(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", false)
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	results := []bool{false, true, false}
	healthCalls := 0
	startTries := 0
	var restarted []string
	logs := &logSink{}
	deps := ocWatchDeps{
		health: func(u string) bool {
			if u != old.url {
				return true
			}
			ok := results[healthCalls]
			healthCalls++
			return ok
		},
		start: func(string) (*ocServer, error) {
			startTries++
			return fakeOcServer("http://127.0.0.1:6666", "p6", false), nil
		},
		restart: func(id string, force bool) error {
			restarted = append(restarted, fmt.Sprintf("%s:%v", id, force))
			return nil
		},
		cardAlive: func(id string) bool { return id == "c1" },
		logf:      logs.logf,
	}
	for i := 0; i < 3; i++ {
		ocWatchOnce(deps)
	}
	if stopped || startTries != 0 || len(restarted) != 0 {
		t.Fatalf("falha, sucesso, falha não pode derrubar nem reiniciar: stopped=%v startTries=%d restarted=%v", stopped, startTries, restarted)
	}
	ocMu.Lock()
	cur := ocServers[cfg]
	_, outage := ocOutage[cfg]
	fails := old.fails
	ocMu.Unlock()
	if cur != old || outage || fails != 1 {
		t.Fatalf("contador deveria zerar no sucesso e ficar em 1: cur=%v outage=%v fails=%d", cur, outage, fails)
	}
}

func TestOcWatchFallsBackToStandaloneAfterGrace(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", false)
	old.kill = func() {}
	ocServers[cfg] = old
	ocRefs["c1"] = ocCardRef{cfg: cfg, url: old.url, pass: old.pass}

	var restarted []string
	logs := &logSink{}
	now := time.Unix(2000, 0)
	startTries := 0
	deps := ocWatchDeps{
		now:    func() time.Time { return now },
		health: func(string) bool { return false },
		start: func(string) (*ocServer, error) {
			startTries++
			return nil, errors.New("opencode indisponível")
		},
		restart: func(id string, force bool) error {
			restarted = append(restarted, fmt.Sprintf("%s:%v", id, force))
			return nil
		},
		cardAlive: func(id string) bool { return id == "c1" },
		logf:      logs.logf,
		grace:     60 * time.Second,
	}

	for i := 1; i <= ocHealthFailLimit; i++ {
		ocWatchOnce(deps)
		if i < ocHealthFailLimit && (len(restarted) != 0 || startTries != 0) {
			t.Fatalf("falha %d: ainda não podia religar: restarted=%v startTries=%d", i, restarted, startTries)
		}
	}
	if len(restarted) != 0 || startTries != 1 {
		t.Fatalf("3ª falha: restarted=%v startTries=%d", restarted, startTries)
	}
	now = now.Add(30 * time.Second)
	ocWatchOnce(deps)
	if len(restarted) != 0 {
		t.Fatalf("antes dos 60s não pode cair para standalone: %v", restarted)
	}
	now = now.Add(31 * time.Second)
	ocWatchOnce(deps)
	if len(restarted) != 1 || restarted[0] != "c1:true" {
		t.Fatalf("depois de ~60s deveria reiniciar em --standalone: %v", restarted)
	}
	if !strings.Contains(logs.text(), "--standalone") || !strings.Contains(logs.text(), "sem resposta") {
		t.Fatalf("log deveria registrar motivo e fallback: %q", logs.text())
	}
	ocMu.Lock()
	_, stillRef := ocRefs["c1"]
	ocMu.Unlock()
	if stillRef {
		t.Fatal("card em standalone não pode continuar dependendo do servidor")
	}
	ocWatchOnce(deps)
	if len(restarted) != 1 {
		t.Fatalf("não pode reiniciar de novo depois do fallback: %v", restarted)
	}
}

func TestOcUseSharedKeepsAliveServerOnHealthFailure(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", false)
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	newO := fakeOcServer("http://127.0.0.1:4444", "p4", false)
	startTries := 0
	ocStartServer = func(string) (*ocServer, error) {
		startTries++
		return newO, nil
	}
	ocHealthCheck = func(string) bool { return false }

	cmd, pass := ocUseShared("opencode mini --standalone -m x/y", cfg, "c9")
	if stopped || startTries != 0 {
		t.Fatalf("processo vivo com GET falhando não pode ser derrubado: stopped=%v startTries=%d", stopped, startTries)
	}
	if cmd != "opencode mini --server "+old.url+" -m x/y" || pass != "p1" {
		t.Fatalf("comando/senha: %q %q", cmd, pass)
	}
	ocMu.Lock()
	ref := ocRefs["c9"]
	cur := ocServers[cfg]
	_, outage := ocOutage[cfg]
	fails := old.fails
	ocMu.Unlock()
	if cur != old || ref.url != old.url || ref.pass != "p1" {
		t.Fatalf("deveria manter o servidor atual: cur=%v ref=%+v", cur, ref)
	}
	if outage {
		t.Fatal("falha isolada de GET no spawn não pode criar outage")
	}
	if fails != 0 {
		t.Fatalf("falha no spawn não deve contar como falha do vigia: fails=%d", fails)
	}
}

func TestOcUseSharedReplacesDeadServer(t *testing.T) {
	isolateOc(t)
	cfg := `{"instructions":["WORKER.md"]}`
	old := fakeOcServer("http://127.0.0.1:1111", "p1", true)
	stopped := false
	old.kill = func() { stopped = true }
	ocServers[cfg] = old
	newO := fakeOcServer("http://127.0.0.1:4444", "p4", false)
	startTries := 0
	ocStartServer = func(string) (*ocServer, error) {
		startTries++
		return newO, nil
	}
	ocHealthCheck = func(u string) bool { return u == newO.url }

	cmd, pass := ocUseShared("opencode mini --standalone -m x/y", cfg, "c9")
	if !stopped || startTries != 1 {
		t.Fatalf("processo morto deveria ser derrubado e religado: stopped=%v startTries=%d", stopped, startTries)
	}
	if cmd != "opencode mini --server "+newO.url+" -m x/y" || pass != "p4" {
		t.Fatalf("comando/senha: %q %q", cmd, pass)
	}
	ocMu.Lock()
	ref := ocRefs["c9"]
	cur := ocServers[cfg]
	_, outage := ocOutage[cfg]
	ocMu.Unlock()
	if cur != newO || ref.url != newO.url || ref.pass != "p4" {
		t.Fatalf("deveria apontar para o servidor novo: cur=%v ref=%+v", cur, ref)
	}
	if !outage {
		t.Fatal("queda detectada no spawn deveria manter o registro de outage para o vigia")
	}
}

func TestOcHealthCheck(t *testing.T) {
	isolateOc(t)
	ocHealthTimeout = 100 * time.Millisecond
	ok := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized) // qualquer resposta < 500 = vivo
	}))
	defer ok.Close()
	if !checkOcHealth(ok.URL) {
		t.Fatal("resposta HTTP 401 deveria contar como servidor vivo")
	}
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer bad.Close()
	if checkOcHealth(bad.URL) {
		t.Fatal("HTTP 5xx deveria contar como não saudável")
	}
	hang := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer hang.Close()
	if checkOcHealth(hang.URL) {
		t.Fatal("GET sem resposta deveria falhar no timeout")
	}
}

func TestOpencodeSessionPickerKeepsRecordedSession(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	writeSessionRecord("opencode", "c1", "ses_colmeia_c1_abc")
	if got := opencodeSessionPicker("c1", t.TempDir(), true)(); got != "ses_colmeia_c1_abc" {
		t.Fatalf("recuperação deve manter a sessão registrada, veio %q", got)
	}
}
