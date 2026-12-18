package api

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// failQueue avisa a UI no pty.exit com id, code e o texto do erro (não descarta em silêncio).
func TestFailQueueExitCarriesError(t *testing.T) {
	s := &Server{wq: map[string][][]byte{"c1": {[]byte("texto")}}}
	c := &conn{out: make(chan []byte, 4), done: make(chan struct{})}
	s.uis = []*conn{c}
	s.failQueue("c1", errors.New("sem buffer"))
	if _, ok := s.wq["c1"]; ok {
		t.Fatal("fila do card deveria ser limpa")
	}
	select {
	case b := <-c.out:
		var ev map[string]any
		if err := json.Unmarshal(b, &ev); err != nil {
			t.Fatal(err)
		}
		if ev["ev"] != "pty.exit" || ev["id"] != "c1" || ev["code"] != float64(1) {
			t.Fatalf("evento inesperado: %v", ev)
		}
		msg, _ := ev["error"].(string)
		if !strings.Contains(msg, "sem buffer") || !strings.Contains(msg, "texto digitado") {
			t.Fatalf("texto do erro deveria ir no pty.exit, veio %q", msg)
		}
	default:
		t.Fatal("failQueue deveria emitir pty.exit para a UI")
	}
}
