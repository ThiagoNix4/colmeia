package api

import (
	"errors"
	"strings"
	"testing"

	"colmeia/daemon/internal/term"
)

// trustBlocked devolve o erro real com o código estável (trust|menu|permission).
func TestTrustBlockedCode(t *testing.T) {
	cases := []struct {
		name, screen, code, msg string
	}{
		{
			"trust",
			"Do you trust the files in this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit",
			"trust",
			"trust dialog",
		},
		{
			"menu",
			"Bash command\n  ls\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel",
			"menu",
			"open menu",
		},
		{
			"permission",
			"Do you want to allow this?\n❯ 1. Yes\n  2. No",
			"permission",
			"permission",
		},
	}
	for _, c := range cases {
		err := trustBlocked(&screenMgr{screen: c.screen}, "c1")
		if err == nil {
			t.Fatalf("%s: esperava bloqueio", c.name)
		}
		if got := errorCode(err); got != c.code {
			t.Fatalf("%s: código = %q, esperava %q (err=%v)", c.name, got, c.code, err)
		}
		if !strings.Contains(err.Error(), c.msg) {
			t.Fatalf("%s: mensagem real esperada (%q), veio %q", c.name, c.msg, err.Error())
		}
		var ce *codedError
		if !errors.As(err, &ce) {
			t.Fatalf("%s: erro deveria ser codedError: %T", c.name, err)
		}
	}
}

// pty.send em lote: o bloqueado sai por id com código e mensagem real; os saudáveis recebem.
func TestUIPtySendBatchBlockedCarriesCode(t *testing.T) {
	m := &batchSendMgr{
		infos: map[string]*term.Info{
			"ok":   {ID: "ok", Preset: "agent", Alive: true},
			"menu": {ID: "menu", Preset: "agent", Alive: true},
		},
		screens: map[string]string{
			"ok":   "> \n  ? for shortcuts",
			"menu": "Bash command\n  ls\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel",
		},
	}
	s := newHibServer(t, nil)
	s.cfg.Term = m
	out, err := s.handleUI("pty.send", Args{"ids": []any{"ok", "menu"}, "text": "oi"})
	if err != nil {
		t.Fatalf("lote com bloqueado não pode abortar: %v", err)
	}
	sent, blocked := sendResult(t, out)
	if strings.Join(sent, ",") != "ok" {
		t.Fatalf("enviados = %v", sent)
	}
	if len(blocked) != 1 || blocked[0]["id"] != "menu" || blocked[0]["code"] != "menu" {
		t.Fatalf("bloqueados = %v", blocked)
	}
	if msg, _ := blocked[0]["error"].(string); !strings.Contains(msg, "open menu") {
		t.Fatalf("erro real do menu esperado, veio %q", msg)
	}
}
