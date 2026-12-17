package api

import (
	"strings"
	"testing"
)

const transcriptFixture = `{"type":"summary","summary":"x"}
{"type":"user","uuid":"u1","timestamp":"2026-01-01T00:00:00Z","message":{"role":"user","content":"Oi, <b>tudo</b> bem?"}}
{"type":"user","uuid":"u0","isMeta":true,"message":{"role":"user","content":"meta"}}
{"type":"user","uuid":"u2","message":{"role":"user","content":"<command-name>/model</command-name>"}}
{"type":"user","uuid":"u3","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>ruido</system-reminder>"}]}}
{"type":"assistant","uuid":"a1","isSidechain":true,"message":{"id":"m0","content":[{"type":"text","text":"lateral"}]}}
{"type":"assistant","uuid":"a2","timestamp":"2026-01-01T00:00:01Z","message":{"id":"m1","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Tudo **bem**."}]}}
{"type":"assistant","uuid":"a3","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls -la","description":"Lista arquivos"}}]}}
{"type":"user","uuid":"u4","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"a.txt"}],"is_error":false}]}}
{"type":"assistant","uuid":"a4","message":{"id":"m2","content":[{"type":"text","text":"parcial`

func TestParseTranscript(t *testing.T) {
	entries, used := parseTranscript([]byte(transcriptFixture))
	if len(entries) != 4 {
		t.Fatalf("entradas = %d: %+v", len(entries), entries)
	}
	if want := strings.LastIndex(transcriptFixture, "\n") + 1; used != want {
		t.Fatalf("consumiu %d, esperado %d (linha parcial não conta)", used, want)
	}
	if e := entries[0]; e.Role != "user" || e.Blocks[0].Text != "Oi, <b>tudo</b> bem?" {
		t.Fatalf("user = %+v", e)
	}
	if e := entries[1]; e.Role != "assistant" || e.MsgID != "m1" || len(e.Blocks) != 1 || e.Blocks[0].Text != "Tudo **bem**." {
		t.Fatalf("assistant (thinking deve sumir) = %+v", e)
	}
	if b := entries[2].Blocks[0]; b.Kind != "tool_use" || b.Name != "Bash" || b.Summary != "Lista arquivos" || b.ToolUseID != "t1" || !strings.Contains(b.Input, "ls -la") {
		t.Fatalf("tool_use = %+v", b)
	}
	if b := entries[3].Blocks[0]; b.Kind != "tool_result" || b.Text != "a.txt" || b.ToolUseID != "t1" || b.IsError {
		t.Fatalf("tool_result = %+v", b)
	}
	// o resto da linha parcial chega depois e passa a valer
	rest := transcriptFixture[used:] + `"}]}}` + "\n"
	more, _ := parseTranscript([]byte(rest))
	if len(more) != 1 || more[0].Blocks[0].Text != "parcial" {
		t.Fatalf("parcial completada = %+v", more)
	}
}

func TestTruncRunes(t *testing.T) {
	got := truncRunes(strings.Repeat("é", 50), 11)
	if !strings.HasSuffix(got, "…") || len([]rune(got)) > 7 {
		t.Fatalf("truncado = %q", got)
	}
}

func TestTailState(t *testing.T) {
	user := `{"type":"user","uuid":"u","message":{"role":"user","content":"oi"}}`
	asstEnd := `{"type":"assistant","uuid":"a","message":{"id":"m","model":"claude-opus-5-5","stop_reason":"end_turn","content":[{"type":"text","text":"ola"}]}}`
	asstTool := `{"type":"assistant","uuid":"a","message":{"id":"m","model":"claude-opus-5-5","stop_reason":"tool_use","content":[{"type":"tool_use","id":"t","name":"Bash","input":{}}]}}`
	turnEnd := `{"type":"system","subtype":"turn_duration","durationMs":600}`
	junk := `{"type":"data-flow-records"}
{"type":"ai-title","title":"x"}`
	cases := []struct {
		name, in, state string
	}{
		{"turno terminado com lixo depois", user + "\n" + asstEnd + "\n" + turnEnd + "\n" + junk + "\n", "end"},
		{"fim por stop_reason", user + "\n" + asstEnd + "\n" + junk + "\n", "end"},
		{"ferramenta pendente", user + "\n" + asstTool + "\n" + junk + "\n", "tool"},
		{"usuário acabou de enviar", asstEnd + "\n" + turnEnd + "\n" + user + "\n", "user"},
		{"interrompido", user + "\n" + `{"type":"user","uuid":"i","message":{"role":"user","content":"[Request interrupted by user]"}}` + "\n", "end"},
	}
	for _, c := range cases {
		st, model := tailState([]byte(c.in))
		if st != c.state {
			t.Fatalf("%s: estado %q, esperado %q", c.name, st, c.state)
		}
		if strings.Contains(c.in, "claude-opus-5-5") && model != "claude-opus-5-5" {
			t.Fatalf("%s: modelo %q", c.name, model)
		}
	}
}
