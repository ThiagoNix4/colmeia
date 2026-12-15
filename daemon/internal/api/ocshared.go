package api

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"fmt"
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
type ocServer struct {
	url, pass string
	cmd       *exec.Cmd
	kill      func() // derruba a árvore (job no Windows)
	dead      chan struct{}
}

var (
	ocMu      sync.Mutex
	ocServers = map[string]*ocServer{} // chave = OPENCODE_CONFIG_CONTENT
)

var (
	ocListenRe = regexp.MustCompile(`server listening on (http://\S+)`)
	ocPassRe   = regexp.MustCompile(`server password (\S+)`)
)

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

func ocPidFile() string {
	return filepath.Join(os.TempDir(), "colmeia-ocshared-"+auth.Instance()+".pids")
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

// ocWritePids regrava o pidfile com os servidores vivos (chamar com ocMu).
func ocWritePids() {
	var b strings.Builder
	for _, o := range ocServers {
		if o.cmd.Process != nil {
			fmt.Fprintln(&b, o.cmd.Process.Pid)
		}
	}
	if b.Len() == 0 {
		_ = os.Remove(ocPidFile())
		return
	}
	_ = os.WriteFile(ocPidFile(), []byte(b.String()), 0o600)
}

// ocSharedURL devolve URL e senha do servidor compartilhado para esta config (sobe se preciso); "" se falhar.
func ocSharedURL(cfg string) (string, string) {
	ocMu.Lock()
	defer ocMu.Unlock()
	if o := ocServers[cfg]; o != nil && o.alive() {
		return o.url, o.pass
	}
	bin, err := exec.LookPath("opencode")
	if err != nil {
		return "", ""
	}
	rb := make([]byte, 24)
	_, _ = rand.Read(rb)
	pass := hex.EncodeToString(rb)
	c := exec.Command(bin, "serve", "--hostname", "127.0.0.1", "--port", "0")
	c.Env = append(os.Environ(), "OPENCODE_CONFIG_CONTENT="+cfg, "OPENCODE_PASSWORD="+pass)
	hideWindow(c)
	out, err := c.StdoutPipe()
	if err != nil {
		return "", ""
	}
	c.Stderr = nil
	if err := c.Start(); err != nil {
		return "", ""
	}
	o := &ocServer{pass: pass, cmd: c, kill: bindTree(c), dead: make(chan struct{})}
	urlCh := make(chan string, 1)
	go func() { // lê a saída até acabar (evita travar o filho por pipe cheio)
		sc := bufio.NewScanner(out)
		sent := false
		for sc.Scan() {
			u, p := ocParseLine(sc.Text())
			if p != "" {
				o.pass = p // o serve avisa a senha que está usando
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
		time.Sleep(50 * time.Millisecond) // a linha da senha vem logo depois da URL
		o.url = u
		ocServers[cfg] = o
		ocWritePids()
		return o.url, o.pass
	case <-time.After(10 * time.Second):
	case <-o.dead:
	}
	o.kill()
	return "", ""
}

// ocUseShared troca "--standalone" por "--server URL" no comando; devolve também a senha (OPENCODE_PASSWORD
// dos cards). Sem servidor, mantém o comando.
func ocUseShared(cmd, cfg string) (string, string) {
	if !strings.Contains(cmd, " --standalone") {
		return cmd, ""
	}
	u, pass := ocSharedURL(cfg)
	if u == "" {
		return cmd, ""
	}
	return strings.Replace(cmd, " --standalone", " --server "+u, 1), pass
}

// ocShutdown encerra os servidores compartilhados (Server.Close).
func ocShutdown() {
	ocMu.Lock()
	defer ocMu.Unlock()
	for k, o := range ocServers {
		o.kill()
		delete(ocServers, k)
	}
	ocWritePids()
}
