package api

import (
	"errors"
	"log"
	"time"

	"colmeia/daemon/internal/store"
)

// uiGrace: janela para a UI reanexar antes de o daemon encerrar sozinho (reload/reconexão).
// Variável de pacote para os testes encurtarem.
var uiGrace = 10 * time.Second

// uiAttached: uma UI anexou. Cancela a saída pendente (reanexou a tempo).
// Chamada após anexar a s.uis.
func (s *Server) uiAttached() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.uiEver = true
	s.sessionKeep = false // "manter ao fechar" vale só para a sessão que fechou
	if s.uiGraceT != nil {
		s.uiGraceT.Stop()
		s.uiGraceT = nil
	}
}

// uiDetached: uma UI saiu. Se foi a última e o daemon não deve persistir, agenda a saída.
// Chamada após remover de s.uis.
func (s *Server) uiDetached() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.uis) > 0 || !s.uiEver || store.KeepDaemon() || s.sessionKeep {
		return
	}
	if s.uiGraceT == nil {
		s.uiGraceT = time.AfterFunc(uiGrace, s.uiGraceFired)
	}
}

// uiGraceFired: a janela venceu sem UI; encerra se ainda não há UI (fora do lock: Quit pode bloquear).
func (s *Server) uiGraceFired() {
	s.mu.Lock()
	s.uiGraceT = nil
	quit := len(s.uis) == 0 && s.uiEver && !store.KeepDaemon() && !s.sessionKeep && s.cfg.Quit != nil
	s.mu.Unlock()
	if quit {
		log.Printf("nenhuma UI há %s: encerrando (manter ao fechar desligado)", uiGrace)
		s.cfg.Quit()
	}
}

// keepCmd: daemon.keep.get / daemon.keep.set (set: só a UI).
func (s *Server) keepCmd(from, cmd string, a Args) (any, error) {
	switch cmd {
	case "daemon.keep.get":
		return Args{"keep": store.KeepDaemon()}, nil
	case "daemon.keep.session":
		// "Manter rodando e fechar": vale só para esta sessão (não grava config.json)
		if from != "" {
			return nil, errors.New("daemon.keep.session: só a UI")
		}
		s.mu.Lock()
		s.sessionKeep = true
		s.mu.Unlock()
		return Args{"keep": true}, nil
	case "daemon.keep.set":
		if from != "" {
			return nil, errors.New("daemon.keep.set: só a UI")
		}
		keep, _ := a["keep"].(bool)
		if err := store.SetKeepDaemon(keep); err != nil {
			return nil, err
		}
		return Args{"keep": store.KeepDaemon()}, nil
	}
	return nil, errors.New("comando desconhecido: " + cmd)
}

// quitCmd: daemon.quit — responde já e encerra em seguida (a resposta chega antes da queda).
func (s *Server) quitCmd() (any, error) {
	if s.cfg.Quit != nil {
		log.Printf("daemon.quit: a UI pediu para encerrar")
		time.AfterFunc(100*time.Millisecond, s.cfg.Quit)
	}
	return nil, nil
}
