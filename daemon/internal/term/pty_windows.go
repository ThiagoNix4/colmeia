//go:build windows

package term

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/charmbracelet/x/conpty"
	"golang.org/x/sys/windows"
)

// DefaultShell: $COLMEIA_SHELL, senão pwsh.exe, senão powershell.exe.
func DefaultShell() (string, []string) {
	if sh := os.Getenv("COLMEIA_SHELL"); sh != "" {
		return sh, []string{"-NoLogo"}
	}
	if p, err := exec.LookPath("pwsh.exe"); err == nil {
		return p, []string{"-NoLogo"}
	}
	return "powershell.exe", []string{"-NoLogo"}
}

// backend: ConPTY do sistema (charmbracelet/x/conpty) ou o moderno (conpty_modern_windows.go).
type backend interface {
	ptyIO
	spawn(name string, args []string, dir string, env []string) (pid int, h uintptr, err error)
}

type inboxPTY struct{ *conpty.ConPty }

func (p inboxPTY) spawn(name string, args []string, dir string, env []string) (int, uintptr, error) {
	// ComposeCommandLine (padrão do conpty) escapa cada arg no estilo CommandLineToArgvW
	return p.Spawn(name, append([]string{name}, args...), &syscall.ProcAttr{Dir: dir, Env: env})
}

type winPTY struct {
	c      backend
	legacy bool // conhost do sistema no Win10: aplica o workaround das células de controle
}

// legacyConhost: conhost do Windows 10 / Server até 2022 (o do Windows 11 trata SI/SO como controle).
var legacyConhost = func() bool {
	_, _, build := windows.RtlGetNtVersionNumbers()
	return build < 22000
}()

func (p winPTY) Read(b []byte) (int, error) {
	n, err := p.c.Read(b)
	if p.legacy {
		blankControlCells(b[:n])
	}
	return n, err
}

// blankControlCells troca por espaço os bytes de controle que o conhost antigo devolve como célula.
// Com a página de código UTF-8 (Claude Code, opencode…), um SI (0x0F) escrito pelo programa vira uma
// célula no buffer do conhost: o cursor dele anda uma coluna e o byte volta cru na saída do ConPTY.
// O xterm.js (e o emulador do daemon) ignoram o byte, então tudo que vem depois na linha sai uma
// coluna à esquerda e o que é apagado fica na tela até a linha ser repintada. Espaço ocupa a mesma
// célula que o conhost contou; os controles que ele emite de verdade (BEL, BS, TAB, LF, CR, ESC) ficam.
// Troca de 1 byte por 1 byte, todos < 0x80: não quebra UTF-8 nem muda o tamanho do chunk.
func blankControlCells(b []byte) {
	for i, c := range b {
		switch {
		case c == 0x07, c == 0x08, c == 0x09, c == 0x0a, c == 0x0d, c == 0x1b:
		case c < 0x20, c == 0x7f:
			b[i] = ' '
		}
	}
}

func (p winPTY) Write(b []byte) (int, error) { return p.c.Write(b) }
func (p winPTY) Close() error                { return p.c.Close() }
func (p winPTY) Resize(cols, rows int) error { return p.c.Resize(cols, rows) }

type winProc struct {
	pid    int
	h      windows.Handle // processo (fechado APENAS pela goroutine dona em startProc)
	job    windows.Handle // job com KILL_ON_JOB_CLOSE: mata a árvore
	closed bool
	soft   func() // fase suave (Ctrl-C via ConPTY)
	mu     sync.Mutex
	done   chan struct{} // fechado quando o processo saiu e o handle já foi fechado
	code   uint32
	err    error
}

func (p *winProc) Pid() int { return p.pid }

func (p *winProc) Wait() (int, error) {
	<-p.done
	p.mu.Lock()
	code, werr := p.code, p.err
	p.mu.Unlock()
	if werr != nil {
		return -1, werr
	}
	// o processo acabou: sobras da árvore caem junto com o job
	p.Terminate(true)
	if code != 0 {
		return int(code), fmt.Errorf("exit status %d", code)
	}
	return 0, nil
}

// Terminate: mata o job inteiro (não há SIGHUP no Windows; hard só difere no fallback).
func (p *winProc) Terminate(hard bool) {
	if !hard {
		// M5: fase suave = Ctrl-C no console; o manager chama hard após 1,5s
		if p.soft != nil {
			p.soft()
		}
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.job != 0 && !p.closed {
		_ = windows.TerminateJobObject(p.job, 1)
		if hard {
			_ = windows.CloseHandle(p.job)
			p.closed = true
		}
		return
	}
	if p.h != 0 {
		_ = windows.TerminateProcess(p.h, 1)
	}
}

func newJob() windows.Handle {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return 0
	}
	return job
}

func startProc(name string, args []string, dir string, env []string, cols, rows int) (ptyIO, procHandle, error) {
	// conpty.Spawn junta nome relativo com attr.Dir (semântica de syscall.StartProcess)
	// e nunca consulta o PATH: "powershell.exe" virava <cwd>\powershell.exe.
	if filepath.Base(name) == name {
		if lp, err := exec.LookPath(name); err == nil {
			name = lp
		}
	}
	var (
		cp     backend
		pid    int
		handle uintptr
	)
	if modernConpty() {
		if m, err := newModernPTY(cols, rows); err != nil {
			log.Printf("conpty moderno indisponível (%v); usando ConPTY do sistema", err)
		} else if pid, handle, err = m.spawn(name, args, dir, env); err != nil {
			_ = m.Close()
			log.Printf("conpty moderno falhou ao iniciar (%v); usando ConPTY do sistema", err)
		} else {
			cp = m
		}
	}
	if cp == nil {
		c, err := conpty.New(cols, rows, 0)
		if err != nil {
			return nil, nil, err
		}
		ib := inboxPTY{c}
		if pid, handle, err = ib.spawn(name, args, dir, env); err != nil {
			_ = c.Close()
			return nil, nil, err
		}
		cp = ib
	}
	p := &winProc{pid: pid, h: windows.Handle(handle), done: make(chan struct{})}
	p.soft = func() { _, _ = cp.Write([]byte{0x03}) }
	// H2: o ConPTY só dá EOF ao leitor quando fechado; fecha após o filho sair
	// (pequena folga para o leitor drenar o que restou no pipe).
	// Único dono do handle do processo: só esta goroutine espera nele e o fecha (sem use-after-close);
	// Wait() só aguarda o canal done.
	go func(h windows.Handle) {
		rc, werr := windows.WaitForSingleObject(h, windows.INFINITE)
		var code uint32
		var gerr error
		switch {
		case werr != nil:
			gerr = werr
		case rc != windows.WAIT_OBJECT_0:
			gerr = fmt.Errorf("WaitForSingleObject: 0x%x", rc)
		default:
			gerr = windows.GetExitCodeProcess(h, &code)
		}
		p.mu.Lock()
		p.code, p.err = code, gerr
		if p.h != 0 {
			_ = windows.CloseHandle(p.h)
			p.h = 0
		}
		p.mu.Unlock()
		close(p.done)
		time.Sleep(300 * time.Millisecond)
		_ = cp.Close()
	}(p.h)
	if job := newJob(); job != 0 {
		if err := windows.AssignProcessToJobObject(job, p.h); err != nil {
			_ = windows.CloseHandle(job)
		} else {
			p.job = job
		}
	}
	return winPTY{c: cp, legacy: legacyConhost && !modernConpty()}, p, nil
}
