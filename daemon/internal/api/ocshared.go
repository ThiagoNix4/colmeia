package api

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"colmeia/daemon/internal/auth"
)

// Servidor opencode compartilhado: um "opencode serve" por config (WORKER/ORCHESTRATOR), subido sob
// demanda e reaproveitado pelos cards (mini --server URL) em vez de um servidor privado por card
// (--standalone, ~300MB cada). Falhou ao subir → o comando segue com --standalone.
// Porta: --port 0 e leitura da linha "server listening on URL" (sem corrida de porta).
// Senha: gerada aqui (OPENCODE_PASSWORD) e repassada ao env dos cards.
// Saúde: o vigia confere processo + GET leve; se cair/travar, religa e reinicia os cards na mesma
// sessão. Depois de ~60 s sem servidor, os cards caem sozinhos para --standalone.
type ocServer struct {
	cfg   string
	url   string
	pass  string
	cmd   *exec.Cmd
	kill  func() // derruba a árvore (job no Windows)
	dead  chan struct{}
	fails int // falhas seguidas do GET de saúde do vigia (protegido por ocMu)
	mu    sync.RWMutex
	once  sync.Once
}

func (o *ocServer) creds() (url, pass string) {
	o.mu.RLock()
	defer o.mu.RUnlock()
	return o.url, o.pass
}

func (o *ocServer) setURL(url string) {
	o.mu.Lock()
	o.url = url
	o.mu.Unlock()
}

func (o *ocServer) setPass(pass string) {
	o.mu.Lock()
	o.pass = pass
	o.mu.Unlock()
}

func (o *ocServer) stop() {
	if o == nil {
		return
	}
	o.once.Do(func() {
		if o.kill != nil {
			o.kill()
		}
	})
}

type ocCardRef struct {
	cfg, url, pass string
}

type ocOutageInfo struct {
	since  time.Time
	reason string
}

var (
	ocMu      sync.Mutex
	ocServers = map[string]*ocServer{}    // chave = OPENCODE_CONFIG_CONTENT
	ocRefs    = map[string]ocCardRef{}    // card → servidor compartilhado que ele está usando
	ocOutage  = map[string]ocOutageInfo{} // config → desde quando está sem servidor saudável
	ocStartMu = map[string]*sync.Mutex{}  // serializa o start por config (vigia x spawn)
	ocGen     uint64                      // incrementado em ocShutdown: start em voo não publica depois
)

// ocLockStart: trava o start de uma config (sempre pegar antes de ocMu, nunca o contrário).
func ocLockStart(cfg string) func() {
	ocMu.Lock()
	m := ocStartMu[cfg]
	if m == nil {
		m = &sync.Mutex{}
		ocStartMu[cfg] = m
	}
	ocMu.Unlock()
	m.Lock()
	return m.Unlock
}

// Injetáveis para testes (sem subir opencode de verdade).
var (
	ocLookPath      = exec.LookPath
	ocStartServer   = startOcServer
	ocHealthCheck   = checkOcHealth
	ocLogf          = log.Printf
	ocPidFilePath   = defaultOcPidFile
	ocHealthTimeout = 3 * time.Second
	ocStartTimeout  = 10 * time.Second
	ocStartWait     = 50 * time.Millisecond
	ocGrace         = 60 * time.Second
	ocWatchInterval = 5 * time.Second
)

var (
	ocListenRe = regexp.MustCompile(`server listening on (http://\S+)`)
	ocPassRe   = regexp.MustCompile(`server password (\S+)`)
)

// ocHealthFailLimit: falhas seguidas do GET de saúde (com processo vivo) antes de considerar o
// servidor travado e religá-lo. Tolera lentidão passageira (PC ocupado) sem derrubar agentes.
const ocHealthFailLimit = 3

func (o *ocServer) alive() bool {
	select {
	case <-o.dead:
		return false
	default:
		return true
	}
}

// ocParseLine extrai URL/senha de uma linha de saída do serve.
func ocParseLine(line string) (url, pass string) {
	if m := ocListenRe.FindStringSubmatch(line); m != nil {
		url = m[1]
	}
	if m := ocPassRe.FindStringSubmatch(line); m != nil {
		pass = m[1]
	}
	return
}

// checkOcHealth: GET leve com timeout. Qualquer resposta HTTP (mesmo 401/404) prova que o
// servidor está vivo; 5xx, erro ou timeout = travado/morto.
func checkOcHealth(url string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), ocHealthTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(url, "/")+"/", nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	return resp.StatusCode < 500
}

func defaultOcPidFile() string {
	return filepath.Join(os.TempDir(), "colmeia-ocshared-"+auth.Instance()+".pids")
}

func ocPidFile() string {
	return ocPidFilePath()
}

// ocReapOrphans mata servidores deixados por um daemon anterior que caiu (pidfile). Só unix;
// confere a linha de comando para não matar um pid reaproveitado.
func ocReapOrphans() {
	b, err := os.ReadFile(ocPidFile())
	if err != nil {
		return
	}
	_ = os.Remove(ocPidFile())
	if runtime.GOOS == "windows" {
		return
	}
	for _, f := range strings.Fields(string(b)) {
		pid, err := strconv.Atoi(f)
		if err != nil || pid <= 1 {
			continue
		}
		out, err := exec.Command("ps", "-o", "args=", "-p", f).Output()
		if err != nil || !strings.Contains(string(out), "opencode") || !strings.Contains(string(out), "serve") {
			continue
		}
		if p, err := os.FindProcess(pid); err == nil {
			_ = p.Kill()
		}
	}
}

// ocWritePidsLocked regrava o pidfile com os servidores vivos (chamar com ocMu).
func ocWritePidsLocked() {
	var b strings.Builder
	for _, o := range ocServers {
		if o.cmd != nil && o.cmd.Process != nil {
			fmt.Fprintln(&b, o.cmd.Process.Pid)
		}
	}
	if b.Len() == 0 {
		_ = os.Remove(ocPidFile())
		return
	}
	_ = os.WriteFile(ocPidFile(), []byte(b.String()), 0o600)
}

func startOcServer(cfg string) (*ocServer, error) {
	bin, err := ocLookPath("opencode")
	if err != nil {
		return nil, fmt.Errorf("opencode não encontrado: %w", err)
	}
	rb := make([]byte, 24)
	if _, err := rand.Read(rb); err != nil {
		return nil, fmt.Errorf("gerar senha do opencode: %w", err)
	}
	pass := hex.EncodeToString(rb)
	c := exec.Command(bin, "serve", "--hostname", "127.0.0.1", "--port", "0")
	c.Env = append(os.Environ(), "OPENCODE_CONFIG_CONTENT="+cfg, "OPENCODE_PASSWORD="+pass)
	hideWindow(c)
	out, err := c.StdoutPipe()
	if err != nil {
		return nil, err
	}
	c.Stderr = nil
	if err := c.Start(); err != nil {
		return nil, err
	}
	o := &ocServer{cfg: cfg, pass: pass, cmd: c, kill: bindTree(c), dead: make(chan struct{})}
	urlCh := make(chan string, 1)
	go func() { // lê a saída até acabar (evita travar o filho por pipe cheio)
		sc := bufio.NewScanner(out)
		sent := false
		for sc.Scan() {
			u, p := ocParseLine(sc.Text())
			if p != "" {
				o.setPass(p) // o serve avisa a senha que está usando
			}
			if u != "" && !sent {
				sent = true
				urlCh <- u
			}
		}
		_ = c.Wait()
		close(o.dead)
	}()
	select {
	case u := <-urlCh:
		time.Sleep(ocStartWait) // a linha da senha vem logo depois da URL
		o.setURL(u)
		return o, nil
	case <-time.After(ocStartTimeout):
		o.stop()
		return nil, fmt.Errorf("opencode serve não anunciou a URL em %s", ocStartTimeout)
	case <-o.dead:
		o.stop()
		return nil, fmt.Errorf("opencode serve encerrou antes de anunciar a URL")
	}
}

// ocSharedURL devolve URL e senha do servidor compartilhado para esta config (sobe ou religa se preciso); "" se falhar.
// Processo vivo mas lento no GET continua sendo usado; o vigia decide se está travado.
func ocSharedURL(cfg string) (string, string) {
	for {
		ocMu.Lock()
		if o := ocServers[cfg]; o != nil {
			u, p := o.creds()
			if o.alive() {
				ocMu.Unlock()
				if ocHealthCheck(u) {
					ocMu.Lock()
					if ocServers[cfg] == o {
						o.fails = 0
						delete(ocOutage, cfg)
						ocMu.Unlock()
						return u, p
					}
					ocMu.Unlock()
					continue
				}
				// Processo vivo: não derruba por uma lentidão; devolve a URL atual.
				ocMu.Lock()
				same := ocServers[cfg] == o
				ocMu.Unlock()
				if same {
					return u, p
				}
				continue
			}
			reason := "processo encerrado"
			delete(ocServers, cfg)
			if _, ok := ocOutage[cfg]; !ok {
				ocOutage[cfg] = ocOutageInfo{since: time.Now(), reason: reason}
				ocLogf("servidor compartilhado opencode %s: %s; subindo outro", u, reason)
			}
			ocMu.Unlock()
			o.stop()
			continue
		}
		ocMu.Unlock()

		unlock := ocLockStart(cfg)
		ocMu.Lock()
		if o := ocServers[cfg]; o != nil { // outro caminho subiu enquanto esperava
			ocMu.Unlock()
			unlock()
			continue
		}
		gen := ocGen
		ocMu.Unlock()
		o, err := ocStartServer(cfg)
		if err != nil || o == nil {
			unlock()
			if err != nil {
				ocLogf("subir servidor compartilhado opencode: %v", err)
			}
			return "", ""
		}
		o.cfg = cfg
		ocMu.Lock()
		if gen != ocGen { // ocShutdown durante o start: não publica e derruba o processo
			ocMu.Unlock()
			unlock()
			o.stop()
			return "", ""
		}
		if cur := ocServers[cfg]; cur != nil { // perdeu a corrida: derruba o perdedor
			ocMu.Unlock()
			unlock()
			o.stop()
			continue
		}
		ocServers[cfg] = o
		ocWritePidsLocked()
		u, p := o.creds()
		ocMu.Unlock()
		unlock()
		return u, p
	}
}

func ocDropRef(cardID string) {
	if cardID == "" {
		return
	}
	ocMu.Lock()
	delete(ocRefs, cardID)
	ocMu.Unlock()
}

func ocSetRef(cardID string, ref ocCardRef) {
	if cardID == "" {
		return
	}
	ocMu.Lock()
	ocRefs[cardID] = ref
	ocMu.Unlock()
}

// ocUseShared troca "--standalone" por "--server URL" no comando; devolve também a senha (OPENCODE_PASSWORD
// dos cards). Sem servidor, mantém o comando (--standalone) e solta o card do servidor antigo.
func ocUseShared(cmd, cfg, cardID string) (string, string) {
	if !strings.Contains(cmd, " --standalone") {
		return cmd, ""
	}
	u, pass := ocSharedURL(cfg)
	if u == "" {
		ocDropRef(cardID)
		return cmd, ""
	}
	ocSetRef(cardID, ocCardRef{cfg: cfg, url: u, pass: pass})
	return strings.Replace(cmd, " --standalone", " --server "+u, 1), pass
}

// ocShutdown encerra os servidores compartilhados (Server.Close).
func ocShutdown() {
	ocMu.Lock()
	ocGen++
	var list []*ocServer
	for k, o := range ocServers {
		list = append(list, o)
		delete(ocServers, k)
	}
	ocRefs = map[string]ocCardRef{}
	ocOutage = map[string]ocOutageInfo{}
	ocWritePidsLocked()
	ocMu.Unlock()
	for _, o := range list {
		o.stop()
	}
}

// ocWatchDeps: funções injetáveis do vigia (testes usam fakes; produção usa term/opencode reais).
type ocWatchDeps struct {
	now       func() time.Time
	health    func(url string) bool
	start     func(cfg string) (*ocServer, error)
	restart   func(id string, forceStandalone bool) error
	cardAlive func(id string) bool
	logf      func(format string, args ...any)
	grace     time.Duration
}

func (d *ocWatchDeps) fill() {
	if d.now == nil {
		d.now = time.Now
	}
	if d.health == nil {
		d.health = func(u string) bool { return ocHealthCheck(u) }
	}
	if d.start == nil {
		d.start = func(cfg string) (*ocServer, error) { return ocStartServer(cfg) }
	}
	if d.restart == nil {
		d.restart = func(string, bool) error { return nil }
	}
	if d.cardAlive == nil {
		d.cardAlive = func(string) bool { return true }
	}
	if d.logf == nil {
		d.logf = ocLogf
	}
	if d.grace <= 0 {
		d.grace = ocGrace
	}
}

// ocWatchOnce: um passe do vigia dos servidores compartilhados.
func ocWatchOnce(d ocWatchDeps) {
	d.fill()
	now := d.now()

	ocMu.Lock()
	allRefs := make(map[string]ocCardRef, len(ocRefs))
	for id, r := range ocRefs {
		allRefs[id] = r
	}
	cfgs := map[string]bool{}
	for cfg := range ocServers {
		cfgs[cfg] = true
	}
	ocMu.Unlock()

	byCfg := map[string]map[string]ocCardRef{}
	for id, r := range allRefs {
		if !d.cardAlive(id) {
			ocMu.Lock()
			if cur, ok := ocRefs[id]; ok && cur == r {
				delete(ocRefs, id)
			}
			ocMu.Unlock()
			continue
		}
		m := byCfg[r.cfg]
		if m == nil {
			m = map[string]ocCardRef{}
			byCfg[r.cfg] = m
		}
		m[id] = r
		cfgs[r.cfg] = true
	}

	for cfg := range cfgs {
		refs := byCfg[cfg]
		ocMu.Lock()
		o := ocServers[cfg]
		var url, pass string
		alive := false
		if o != nil {
			url, pass = o.creds()
			alive = o.alive()
		}
		outage, hasOutage := ocOutage[cfg]
		ocMu.Unlock()

		if len(refs) == 0 && o == nil {
			if hasOutage {
				ocMu.Lock()
				delete(ocOutage, cfg)
				ocMu.Unlock()
			}
			continue
		}

		healthy := false
		softFail := false // processo vivo, GET falhou e ainda não chegou ao limite
		reason := ""
		if o == nil {
			reason = "servidor compartilhado ausente"
		} else if !alive {
			reason = "processo do servidor encerrou"
		} else if d.health(url) {
			healthy = true
		} else {
			reason = "servidor sem resposta (GET de saúde falhou)"
			softFail = true
		}

		if healthy {
			ocMu.Lock()
			if ocServers[cfg] == o {
				if o != nil {
					o.fails = 0
				}
				delete(ocOutage, cfg)
			}
			ocMu.Unlock()
			for id, r := range refs {
				if r.url != url || r.pass != pass {
					if err := d.restart(id, false); err != nil {
						d.logf("reiniciar card %s no servidor opencode novo: %v", id, err)
					}
				}
			}
			continue
		}

		if softFail {
			ocMu.Lock()
			if ocServers[cfg] != o || o == nil {
				ocMu.Unlock()
				continue
			}
			o.fails++
			if o.fails < ocHealthFailLimit {
				if o.fails == 1 {
					d.logf("servidor compartilhado opencode %s: servidor lento, aguardando", url)
				}
				ocMu.Unlock()
				continue
			}
			ocMu.Unlock()
		}

		ocMu.Lock()
		gen := ocGen
		if !hasOutage {
			ocOutage[cfg] = ocOutageInfo{since: now, reason: reason}
			outage = ocOutage[cfg]
			if o != nil {
				d.logf("servidor compartilhado opencode %s: %s; religando", url, reason)
			} else {
				d.logf("servidor compartilhado opencode: %s; religando", reason)
			}
		} else {
			outage = ocOutage[cfg]
		}
		if ocServers[cfg] == o {
			delete(ocServers, cfg)
		}
		ocMu.Unlock()
		if o != nil {
			o.stop()
			ocMu.Lock()
			ocWritePidsLocked()
			ocMu.Unlock()
		}
		if len(refs) == 0 {
			ocMu.Lock()
			delete(ocOutage, cfg)
			ocMu.Unlock()
			continue
		}

		unlock := ocLockStart(cfg)
		ocMu.Lock()
		if gen != ocGen { // ocShutdown enquanto esperava: não sobe nada
			ocMu.Unlock()
			unlock()
			continue
		}
		cur := ocServers[cfg]
		curAlive := cur != nil && cur.alive()
		var curURL, curPass string
		if cur != nil {
			curURL, curPass = cur.creds()
		}
		ocMu.Unlock()
		if curAlive { // outro caminho (spawn) já subiu o servidor nesta config
			unlock()
			if d.health(curURL) {
				ocMu.Lock()
				if ocServers[cfg] == cur {
					delete(ocOutage, cfg)
				}
				ocMu.Unlock()
				for id, r := range refs {
					if r.url != curURL || r.pass != curPass {
						if err := d.restart(id, false); err != nil {
							d.logf("reiniciar card %s no servidor opencode novo: %v", id, err)
						}
					}
				}
			}
			continue
		}

		var newO *ocServer
		var startErr error
		newO, startErr = d.start(cfg)
		recovered := false
		var newURL, newPass string
		if startErr == nil && newO != nil {
			newO.cfg = cfg
			nu, np := newO.creds()
			healthy := d.health(nu)
			ocMu.Lock()
			aborted := gen != ocGen
			var existing *ocServer
			if !aborted {
				if cur := ocServers[cfg]; cur != nil && cur != newO {
					existing = cur
				} else {
					ocServers[cfg] = newO
					ocWritePidsLocked()
					if healthy {
						delete(ocOutage, cfg)
					}
				}
			}
			ocMu.Unlock()
			if aborted || existing != nil {
				newO.stop() // ocShutdown ou perdeu a corrida: nunca deixa processo órfão
				unlock()
				continue
			}
			if healthy {
				d.logf("servidor compartilhado opencode religado em %s", nu)
				recovered = true
				newURL, newPass = nu, np
			} else {
				d.logf("servidor compartilhado opencode subiu em %s mas ainda não respondeu", nu)
			}
		} else if startErr != nil {
			d.logf("religar servidor compartilhado opencode: %v", startErr)
		}
		unlock()

		if recovered {
			for id, r := range refs {
				if r.url != newURL || r.pass != newPass {
					if err := d.restart(id, false); err != nil {
						d.logf("reiniciar card %s no servidor opencode novo: %v", id, err)
					}
				}
			}
			continue
		}

		if now.Sub(outage.since) >= d.grace {
			d.logf("servidor compartilhado opencode sem servidor há %s (%s): reiniciando %d card(s) em --standalone",
				now.Sub(outage.since).Round(time.Second), outage.reason, len(refs))
			for id, r := range refs {
				if err := d.restart(id, true); err != nil {
					d.logf("reiniciar card %s em --standalone: %v", id, err)
					continue
				}
				ocMu.Lock()
				if cur, ok := ocRefs[id]; ok && cur == r {
					delete(ocRefs, id)
				}
				ocMu.Unlock()
			}
		}
	}
}

// ocWatchDeps do Server real: reinicia o card com o mesmo registro de sessão opencode.
func (s *Server) watchDeps() ocWatchDeps {
	return ocWatchDeps{
		cardAlive: func(id string) bool {
			info, ok := s.cfg.Term.Get(id)
			return ok && info.Alive && !info.Hibernated
		},
		restart: func(id string, forceStandalone bool) error {
			info, ok := s.cfg.Term.Get(id)
			if !ok || !info.Alive || info.Hibernated {
				return nil
			}
			req := s.buildSpawn(spawnIn{
				ID: id, Preset: info.Preset, Title: info.Title, Cwd: info.Cwd,
				KeepSession: true, ForceStandalone: forceStandalone,
			})
			return s.cfg.Term.RestartWith(req)
		},
	}
}

func (s *Server) ocWatcher(stop <-chan struct{}) {
	tk := time.NewTicker(ocWatchInterval)
	defer tk.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tk.C:
			safely("vigia do servidor opencode", func() {
				ocWatchOnce(s.watchDeps())
			})
		}
	}
}
