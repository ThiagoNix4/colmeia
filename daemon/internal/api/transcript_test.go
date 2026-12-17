package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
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

func TestClaudeProjectDirName(t *testing.T) {
	// Linux: a barra inicial vira "-"; espaços e acentos também
	if got := claudeProjectDirName("/home/ana/meu projeto/ç"); got != "-home-ana-meu-projeto--" {
		t.Fatalf("linux = %q", got)
	}
	if got := claudeProjectDirName(`C:\Users\ana\app`); got != "C--Users-ana-app" {
		t.Fatalf("windows = %q", got)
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

func TestWaitingDetection(t *testing.T) {
	ask := `{"type":"assistant","uuid":"a","message":{"id":"m","content":[{"type":"tool_use","id":"t1","name":"AskUserQuestion","input":{"questions":[{"question":"Qual cor?","options":[{"label":"Azul"},{"label":"Verde"}]}]}}]}}`
	bash := `{"type":"assistant","uuid":"b","message":{"id":"m2","content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"ls"}}]}}`
	res := `{"type":"user","uuid":"r","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t2","content":"ok"}]}}`
	txt := `{"type":"user","uuid":"u","message":{"role":"user","content":"oi"}}`

	if p := lastPendingTool([]byte(bash + "\n" + res + "\n")); p != nil {
		t.Fatalf("ferramenta com resultado não está pendente: %+v", p)
	}
	if p := lastPendingTool([]byte(bash + "\n" + txt + "\n")); p != nil {
		t.Fatalf("mensagem do usuário cancela a pendência: %+v", p)
	}
	p := lastPendingTool([]byte(txt + "\n" + bash + "\n"))
	if p == nil || p.Name != "Bash" {
		t.Fatalf("pendente = %+v", p)
	}

	// AskUserQuestion: espera na hora, com pergunta e opções do input
	pa := lastPendingTool([]byte(ask + "\n"))
	w := detectWaiting(pa, time.Second, "", false)
	if !w.Waiting || w.Tool != "AskUserQuestion" || w.Question != "Qual cor?" || len(w.Options) != 2 || w.Options[1] != "Verde" {
		t.Fatalf("ask = %+v", w)
	}
	// Bash recém-chamado, sem tela: ainda não; depois de 8 s: sim
	if w := detectWaiting(p, 2*time.Second, "", false); w.Waiting {
		t.Fatalf("cedo demais: %+v", w)
	}
	if w := detectWaiting(p, 9*time.Second, "", false); !w.Waiting || w.Tool != "Bash" {
		t.Fatalf("pendente > 8 s = %+v", w)
	}
	// tela legível sem pedido: ferramenta lenta não é espera
	if w := detectWaiting(p, 30*time.Second, "● Rodando npm install\n  ...", true); w.Waiting {
		t.Fatalf("ferramenta lenta com tela limpa: %+v", w)
	}
	// pedido de permissão na tela é o sinal forte
	screen := "╭────╮\n│ Bash command │\n│ rm -rf x │\n│ Do you want to proceed? │\n│ ❯ 1. Yes │\n│   2. Yes, and don't ask again │\n│   3. No, and tell Claude what to do differently │\n╰────╯\n  Esc to cancel"
	w = detectWaiting(p, time.Second, screen, true)
	if !w.Waiting || w.Tool != "Bash" || w.Question != "Do you want to proceed?" || len(w.Options) != 3 || w.Options[0] != "Yes" {
		t.Fatalf("permissão = %+v", w)
	}
	// sem ferramenta pendente mas com pedido na tela
	if w := detectWaiting(nil, 0, screen, true); !w.Waiting || w.Tool != "permission" {
		t.Fatalf("só tela = %+v", w)
	}
	if w := detectWaiting(nil, 0, "> \n  ? for shortcuts", true); w.Waiting {
		t.Fatalf("tela ociosa = %+v", w)
	}
	// resposta do próprio agente citando opções numeradas: sem cursor ❯ nem rodapé, não é pedido
	reply := "Would you like to continue?\n  1. Option A\n  2. Option B\n\n> \n  ? for shortcuts"
	if w := detectWaiting(nil, 0, reply, true); w.Waiting {
		t.Fatalf("resposta com lista numerada = %+v", w)
	}
	// só o cursor, ou só o rodapé, bastam
	cursorOnly := "Would you like to continue?\n❯ 1. Option A\n  2. Option B"
	if w := detectWaiting(nil, 0, cursorOnly, true); !w.Waiting || len(w.Options) != 2 {
		t.Fatalf("só cursor = %+v", w)
	}
	footerOnly := "Would you like to continue?\n  1. Option A\n  2. Option B\n  Esc to cancel"
	if w := detectWaiting(nil, 0, footerOnly, true); !w.Waiting || len(w.Options) != 2 {
		t.Fatalf("só rodapé = %+v", w)
	}
	// AskUserQuestion com multiSelect ou várias perguntas: multi
	multiIn := json.RawMessage(`{"questions":[{"question":"A?","multiSelect":true,"options":[{"label":"x"},{"label":"y"}]}]}`)
	if _, _, m := askQuestion(multiIn); !m {
		t.Fatal("multiSelect devia ser multi")
	}
	two := json.RawMessage(`{"questions":[{"question":"A?","options":[{"label":"x"}]},{"question":"B?","options":[{"label":"y"}]}]}`)
	if _, _, m := askQuestion(two); !m {
		t.Fatal("duas perguntas deviam ser multi")
	}
}

func TestTranscriptWindowBefore(t *testing.T) {
	var sb strings.Builder
	for i := 0; i < 10; i++ {
		sb.WriteString(fmt.Sprintf(`{"type":"user","uuid":"u%d","message":{"role":"user","content":"mensagem %d"}}`+"\n", i, i))
	}
	data := sb.String()
	size := int64(len(data))
	r := strings.NewReader(data)
	// primeira carga: só as 4 últimas; olderOffset aponta o início da u6
	es, used, older, err := transcriptWindow(r, 0, size, 4, true)
	if err != nil || len(es) != 4 || es[0].ID != "u6" || used != size {
		t.Fatalf("1ª carga: %v %d %+v", err, used, es)
	}
	if want := int64(strings.Index(data, `"uuid":"u6"`)) - int64(len(`{"type":"user",`)); older != want {
		t.Fatalf("olderOffset = %d, esperado %d", older, want)
	}
	// página anterior: termina em older; 3 entradas -> u3..u5, ainda há mais antes
	es, _, older2, err := transcriptWindow(r, 0, older, 3, true)
	if err != nil || len(es) != 3 || es[0].ID != "u3" || es[2].ID != "u5" || older2 == 0 {
		t.Fatalf("página 2: %v %+v older=%d", err, es, older2)
	}
	// última página: nada mais antes (olderOffset 0)
	es, _, older3, _ := transcriptWindow(r, 0, older2, 3, true)
	if len(es) != 3 || es[0].ID != "u0" || older3 != 0 {
		t.Fatalf("página 3: %+v older=%d", es, older3)
	}
	// janela que começa no meio de uma linha descarta a linha parcial
	mid := int64(strings.Index(data, "mensagem 5"))
	es, _, _, _ = transcriptWindow(r, mid, size, 100, false)
	if len(es) == 0 || es[0].ID != "u6" {
		t.Fatalf("meio de linha: %+v", es)
	}
}
