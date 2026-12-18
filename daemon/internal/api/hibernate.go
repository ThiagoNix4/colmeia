package api

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

// ---- raiz do workspace ----

// root: pasta do projeto do workspace ativo ("" se não definida).
func (s *Server) root() string { s.mu.Lock(); defer s.mu.Unlock(); return s.curCwd }

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func under(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// resolveCwd: cwd do card existente (se existe, vale mesmo fora da raiz atual) ou, em card novo,
// só dentro da raiz do workspace (senão a raiz) → raiz → $HOME. Nunca cria a raiz.
func (s *Server) resolveCwd(cwd string, newCard bool) string {
	return resolveCwdIn(cwd, s.root(), newCard)
}

func resolveCwdIn(cwd, root string, newCard bool) string {
	if root != "" {
		if isDir(root) {
			if newCard {
				if cwd != "" && under(root, cwd) {
					if isDir(cwd) {
						return cwd
					}
					if os.MkdirAll(cwd, 0o755) == nil {
						return cwd
					}
				}
				return root // card novo: sem cwd ou fora da raiz cai na raiz (ex.: pasta do card pai)
			}
			// card existente: mantém a pasta salva dele se ela existir
			if cwd != "" && isDir(cwd) {
				return cwd
			}
			if cwd != "" && under(root, cwd) && os.MkdirAll(cwd, 0o755) == nil {
				return cwd
			}
			return root
		}
		log.Printf("raiz do workspace inexistente (%s): usando HOME", root)
	}
	if cwd != "" && isDir(cwd) {
		return cwd
	}
	home, _ := os.UserHomeDir()
	return home
}

// wsRootCmd: ws.root.get / ws.root.set (set: UI ou Manager).
func (s *Server) wsRootCmd(from, cmd string, a Args) (any, error) {
	if cmd == "ws.root.set" {
		if from != "" {
			if i, ok := s.cfg.Term.Get(from); !ok || i.Preset != store.ManagerID {
				return nil, errors.New("ws.root.set: só o Manager ou a UI")
			}
		}
		p, _ := a["path"].(string)
		p = strings.TrimSpace(p)
		if p != "" {
			if !filepath.IsAbs(p) {
				return nil, fmt.Errorf("caminho precisa ser absoluto: %s", p)
			}
			p = filepath.Clean(p)
			if !isDir(p) {
				return nil, fmt.Errorf("pasta inexistente: %s", p)
			}
		}
		ws := s.workspace()
		if err := store.SetWorkspaceRoot(ws, p); err != nil {
			return nil, err
		}
		s.mu.Lock()
		s.curCwd = store.WorkspaceRoot(store.LoadWorkspace(ws))
		s.mu.Unlock()
		s.broadcastUI(Args{"ev": "ws.changed", "root": p})
	}
	r := s.root()
	return Args{"root": r, "effective": s.resolveCwd("", false), "exists": r == "" || isDir(r)}, nil
}

// ---- hibernação ----

// waker: Manager que acorda cards hibernados antes de Send/Write/Key (nenhum texto se perde).
type waker struct {
	term.Manager
	s *Server
}

func (w waker) Send(id, text string, enter bool) bool {
	if err := w.sendErr(id, text, enter); err != nil {
		log.Printf("enviar %s: %v", id, err)
		return false
	}
	return true
}

// wakeReady: acorda o card (se hibernado) e, em card recém-criado, espera o TUI iniciar.
func (w waker) wakeReady(id string) error {
	info, found := w.Manager.Get(id)
	woke := found && info.Hibernated
	fresh := found && (info.Created.IsZero() || time.Since(info.Created) < 10*time.Second)
	if err := w.s.wake(id); err != nil {
		return err
	}
	if fresh && !woke { // card recém-criado: espera o TUI iniciar antes de digitar
		waitCardReady(w.Manager, id, 10*time.Second)
	}
	return nil
}

// sendErr: como Send, mas devolve o erro real (CLI/UI mostram o motivo).
func (w waker) sendErr(id, text string, enter bool) error {
	if err := w.wakeReady(id); err != nil {
		return err
	}
	if w.Manager.Send(id, text, enter) {
		return nil
	}
	if info, ok := w.Manager.Get(id); ok && info.Hibernated { // corrida com o sweeper
		if err := w.s.wake(id); err != nil {
			return err
		}
		if w.Manager.Send(id, text, enter) {
			return nil
		}
	}
	return errors.New("card encerrado")
}

// writeErr: como Write, mas devolve erro real e usa a mesma espera de sendErr.
func (w waker) writeErr(id string, data []byte) error {
	if err := w.wakeReady(id); err != nil {
		return err
	}
	err := w.Manager.Write(id, data)
	if err == nil {
		return nil
	}
	if info, ok := w.Manager.Get(id); ok && info.Hibernated { // corrida com o sweeper
		if werr := w.s.wake(id); werr != nil {
			return werr
		}
		return w.Manager.Write(id, data)
	}
	return err
}

// waitCardReady: espera um card recém-criado produzir a 1ª saída (boot do shell/TUI) e, no
// máximo cardReadyQuiet depois dela, ficar ocioso. TUI com spinner nunca fica quieto: segue
// em frente sem erro para não prender o comando por 10s.
func waitCardReady(t term.Manager, id string, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for {
		info, ok := t.Get(id)
		if !ok || !info.Alive || info.Created.IsZero() || info.LastActive.IsZero() || !info.LastActive.Before(info.Created) {
			break
		}
		if time.Now().After(deadline) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	if info, ok := t.Get(id); !ok || !info.Alive {
		return
	}
	rem := time.Until(deadline)
	if rem <= 0 {
		return
	}
	idle := 300 * time.Millisecond
	quiet := cardReadyQuiet
	if rem < quiet {
		quiet = rem
	}
	if idle > quiet {
		idle = quiet
	}
	if idle < 20*time.Millisecond {
		idle = 20 * time.Millisecond
	}
	t.WaitIdle(id, idle, quiet) // não ficar ocioso (spinner) não é erro: envia mesmo assim
}

const cardReadyQuiet = 2 * time.Second

func (w waker) Write(id string, data []byte) error {
	if err := w.s.wake(id); err != nil {
		return err
	}
	return w.Manager.Write(id, data)
}

func (w waker) Key(id, key string) error {
	if err := w.s.wake(id); err != nil {
		return err
	}
	return w.Manager.Key(id, key)
}

// wake: se o card está hibernado, remonta o comando (token/env novos, --resume) e espera ficar pronto.
func (s *Server) wake(id string) error { return s.wakeN(id, true) }

// wakeN: notify=false quando a UI que pediu (ela mesma refaz o replay).
func (s *Server) wakeN(id string, notify bool) error {
	t := s.cfg.Term
	info, ok := t.Get(id)
	if !ok || !info.Hibernated {
		return nil
	}
	if err := t.Wake(s.buildSpawn(spawnIn{ID: id, Preset: info.Preset, Title: info.Title, Cwd: info.Cwd})); err != nil {
		return fmt.Errorf("acordar %s: %w", id, err)
	}
	if notify {
		s.broadcastUI(Args{"ev": "pty.woke", "id": id})
	}
	t.WaitIdle(id, 1500*time.Millisecond, 10*time.Second)
	if now, ok := t.Get(id); ok && !now.Alive && !now.Hibernated {
		last := ""
		if txt, err := t.Read(id, 10); err == nil {
			last = lastCleanLine(txt)
		}
		if last != "" {
			return fmt.Errorf("card %s encerrou ao acordar: %s", id, last)
		}
		return fmt.Errorf("card %s encerrou ao acordar", id)
	}
	s.setBase(id, t.Descendants(id)) // árvore recém-subida = baseline do card
	return nil
}

// cleanStatusLine: tira box drawing/blocos e colapsa espaços; limita a ~120 caracteres.
func cleanStatusLine(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 0x2500 && r <= 0x259F {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if r := []rune(out); len(r) > 120 {
		out = string(r[:120])
	}
	return out
}

// lastCleanLine: última linha útil da tela (ignora linhas que viraram vazias após limpar).
func lastCleanLine(screen string) string {
	lines := tailLines(screen, 10)
	for i := len(lines) - 1; i >= 0; i-- {
		if l := cleanStatusLine(lines[i]); l != "" {
			return l
		}
	}
	return ""
}

// card.focus: a UI informa o card focado e os visíveis (nunca hibernam).
func (s *Server) cardFocus(a Args) {
	focus := map[string]bool{}
	if id, _ := a["id"].(string); id != "" {
		focus[id] = true
	}
	if arr, ok := a["visible"].([]any); ok {
		for _, v := range arr {
			if x, ok := v.(string); ok {
				focus[x] = true
			}
		}
	}
	s.mu.Lock()
	s.focused, s.focusAt = focus, time.Now()
	s.mu.Unlock()
}

func (s *Server) isAgent(i term.Info) bool {
	if i.Preset == "" {
		return false
	}
	s.mu.Lock()
	for _, p := range s.presets {
		if p.ID == i.Preset {
			s.mu.Unlock()
			return isResumableAgent(p)
		}
	}
	s.mu.Unlock()
	return false
}

// focusTTL: por quanto tempo o último card.focus da UI protege os cards focados/visíveis
// (o app reenvia a cada 60s; se fechar sem avisar, o foco expira e o sweeper volta a agir).
const focusTTL = 3 * time.Minute

// hibernateSweep: hiberna agentes ociosos há ≥ min minutos (um passe).
func (s *Server) hibernateSweep(min int) {
	if min <= 0 {
		return
	}
	t := s.cfg.Term
	focused := map[string]bool{}
	s.mu.Lock()
	if !s.focusAt.IsZero() && time.Since(s.focusAt) < focusTTL {
		for id := range s.focused {
			focused[id] = true
		}
	}
	s.mu.Unlock()
	infos := t.List()
	base := s.baseSnapshot()
	upd := map[string]int{}
	for _, i := range infos { // baseline de todo agente vivo a cada passe (antes do teste de ociosidade)
		if i.Alive && !i.Hibernated && s.isAgent(i) {
			n := t.Descendants(i.ID)
			if b, ok := base[i.ID]; !ok || n < b {
				upd[i.ID] = n
				base[i.ID] = n
			}
		}
	}
	s.updateBaselines(upd) // escreve no mapa sob s.mu (nunca no ponteiro do mapa)
	for _, i := range infos {
		if !i.Alive || i.Hibernated || i.Preset == store.ManagerID || !s.isAgent(i) {
			continue
		}
		if focused[i.ID] {
			continue
		}
		if time.Since(i.LastActive) < time.Duration(min)*time.Minute || store.CardFlag(i.ID, "noHibernate") {
			continue
		}
		// guarda: processos novos além do baseline (build longo, servidor) = card ocupado
		b, _ := s.baseAt(i.ID)
		if t.Descendants(i.ID) > b {
			continue
		}
		if err := t.Hibernate(i.ID); err != nil {
			log.Printf("hibernar %s: %v", i.ID, err)
		} else {
			s.dropBase(i.ID)
		}
	}
}

// sweepSafe: um passe do sweeper (hibernação por tempo, depois RAM); panic vira log
// (sem isso, um panic aqui derruba o daemon e todos os cards).
func (s *Server) sweepSafe() {
	min := store.HibernateMin()
	safely("sweeper", func() { s.hibernateSweep(min) })
	safely("monitor de RAM", func() { s.memPass(min) })
}

func safely(what string, f func()) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("panic no %s: %v\n%s", what, r, debug.Stack())
		}
	}()
	f()
}

func (s *Server) sweeper(stop <-chan struct{}) {
	tk := time.NewTicker(15 * time.Second) // com 1 min de limite, hiberna entre 1 min e 1 min 15 s
	defer tk.Stop()
	for {
		select {
		case <-stop:
			return
		case <-tk.C:
			s.sweepSafe()
		}
	}
}

// hibernateCmd: card.hibernate / card.wake / hibernate.get / hibernate.set (UI e Manager).
func (s *Server) hibernateCmd(from, cmd string, a Args) (any, error) {
	switch cmd {
	case "hibernate.get":
		return Args{"min": store.HibernateMin()}, nil
	case "hibernate.set":
		if from != "" {
			return nil, errors.New("hibernate.set: só a UI")
		}
		n := int(numArg(a, "min", 0))
		if err := store.SetHibernateMin(n); err != nil {
			return nil, err
		}
		return Args{"min": store.HibernateMin()}, nil
	}
	id, err := s.resolveCard(a["id"])
	if err != nil {
		return nil, err
	}
	if from != "" {
		if i, ok := s.cfg.Term.Get(from); !ok || i.Preset != store.ManagerID {
			return nil, errors.New(cmd + ": só o Manager ou a UI")
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
	}
	if cmd == "card.wake" {
		return Args{"id": id, "woke": true}, s.wakeN(id, from != "")
	}
	// só claude/opencode retomam a conversa; shell e outros perderiam o processo de vez
	if i, ok := s.cfg.Term.Get(id); !ok || !s.isAgent(i) {
		return nil, errors.New("card.hibernate: só cards de agente (claude/opencode) hibernam")
	}
	if err := s.cfg.Term.Hibernate(id); err != nil {
		return nil, err
	}
	s.dropBase(id)
	return Args{"id": id, "hibernated": true}, nil
}

// isResumableAgent: só claude/opencode retomam a conversa (--resume/--session); demais nunca hibernam.
func isResumableAgent(p store.Preset) bool {
	switch p.Tool {
	case "claude", "opencode":
		return true
	case "":
		f := strings.Fields(p.Command)
		if len(f) == 0 {
			return false
		}
		// separa por / e \ em qualquer SO (preset salvo no Windows lido no Linux e vice-versa)
		b := strings.ToLower(f[0][strings.LastIndexAny(f[0], `/\`)+1:])
		b = strings.TrimSuffix(strings.TrimSuffix(b, ".exe"), ".cmd")
		return b == "claude" || b == "opencode"
	}
	return false
}

// queueWrite: entrada da UI para card hibernado — acorda em segundo plano (sem travar o fluxo
// ordenado da conexão) e entrega depois, na ordem. Falha ao acordar/escrever descarta a fila
// e avisa a UI (nada some em silêncio).
func (s *Server) queueWrite(id string, data []byte) {
	s.mu.Lock()
	q, busy := s.wq[id]
	s.wq[id] = append(q, data)
	s.mu.Unlock()
	if busy {
		return
	}
	go func() {
		if err := s.wakeN(id, true); err != nil {
			s.failQueue(id, err)
			return
		}
		for {
			s.mu.Lock()
			q := s.wq[id]
			if len(q) == 0 {
				delete(s.wq, id)
				s.mu.Unlock()
				return
			}
			d := q[0]
			s.wq[id] = q[1:]
			s.mu.Unlock()
			if err := s.cfg.Term.Write(id, d); err != nil {
				s.failQueue(id, err)
				return
			}
		}
	}()
}

// failQueue: descarta o que estava na fila do card e avisa a UI com o motivo.
func (s *Server) failQueue(id string, err error) {
	s.mu.Lock()
	delete(s.wq, id)
	s.mu.Unlock()
	log.Printf("texto digitado em %s não entregue: %v", id, err)
	s.broadcastUI(Args{"ev": "pty.exit", "id": id, "code": 1, "error": "não consegui entregar o texto digitado: " + err.Error()})
}

// baseline de processos descendentes por card (guarda contra hibernar durante build longo).
// map protegido por s.mu; nunca devolver o ponteiro do mapa para uso fora do lock.
func (s *Server) baseSnapshot() map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]int, len(s.base))
	for k, v := range s.base {
		out[k] = v
	}
	return out
}

func (s *Server) updateBaselines(upd map[string]int) {
	if len(upd) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.base == nil {
		s.base = map[string]int{}
	}
	for id, n := range upd {
		if b, ok := s.base[id]; !ok || n < b {
			s.base[id] = n
		}
	}
}

func (s *Server) baseAt(id string) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.base[id]
	return b, ok
}

func (s *Server) setBase(id string, n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.base == nil {
		s.base = map[string]int{}
	}
	s.base[id] = n
}

func (s *Server) dropBase(id string) {
	s.mu.Lock()
	delete(s.base, id)
	s.mu.Unlock()
}

// seedBaseLater: baseline de um card recém-criado (antes de qualquer build), se ainda não houver.
func (s *Server) seedBaseLater(id string) {
	time.AfterFunc(15*time.Second, func() {
		n := s.cfg.Term.Descendants(id)
		s.mu.Lock()
		if _, has := s.base[id]; !has {
			if s.base == nil {
				s.base = map[string]int{}
			}
			s.base[id] = n
		}
		s.mu.Unlock()
	})
}

func (w waker) Kill(id string) error {
	w.s.dropBase(id)
	return w.Manager.Kill(id)
}
