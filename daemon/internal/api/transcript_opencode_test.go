package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

type transcriptTestTerm struct {
	fakeTerm
	info term.Info
}

func (t transcriptTestTerm) Get(id string) (term.Info, bool) {
	if id == t.info.ID {
		return t.info, true
	}
	return term.Info{}, false
}

func (t transcriptTestTerm) List() []term.Info { return []term.Info{t.info} }

type fakeOpenCodeAPI struct {
	t     *testing.T
	sid   string
	pass  string
	mu    sync.Mutex
	msgs  []any
	busy  bool
	fail  int
	calls int
}

func (f *fakeOpenCodeAPI) setMsgsJSON(s string) {
	f.t.Helper()
	var list []any
	if err := json.Unmarshal([]byte(s), &list); err != nil {
		f.t.Fatalf("fixture JSON: %v", err)
	}
	f.mu.Lock()
	f.msgs = list
	f.mu.Unlock()
}

func (f *fakeOpenCodeAPI) setBusy(v bool) {
	f.mu.Lock()
	f.busy = v
	f.mu.Unlock()
}

func (f *fakeOpenCodeAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	u, p, ok := r.BasicAuth()
	if !ok || u != "opencode" || p != f.pass {
		f.t.Errorf("autenticação básica errada: user=%q pass=%q ok=%v", u, p, ok)
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	if f.fail != 0 {
		http.Error(w, "falha", f.fail)
		return
	}
	switch r.URL.Path {
	case "/api/session/" + f.sid + "/message":
		if r.URL.Query().Get("order") != "asc" {
			f.t.Errorf("ordem das mensagens = %q", r.URL.Query().Get("order"))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data":   f.msgs,
			"cursor": map[string]any{"previous": nil, "next": nil},
		})
	case "/api/session/active":
		data := map[string]any{}
		if f.busy {
			data[f.sid] = map[string]any{"type": "running"}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	default:
		http.NotFound(w, r)
	}
}

const fakeOpenCodeMsgs = `[
  {"id":"msg_u1","type":"user","text":"Oi, tudo bem?","time":{"created":1700000000000}},
  {"id":"msg_a1","type":"assistant","time":{"created":1700000001000},
   "model":{"id":"deepseek-v4-pro","providerID":"opencode-go"},
   "content":[
     {"type":"reasoning","text":"pensando..."},
     {"type":"text","text":"Vou ver a pasta."},
     {"type":"tool","id":"call_1","name":"bash","state":{"status":"completed","input":{"command":"ls -la","description":"Lista arquivos"},"content":[{"type":"text","text":"a.txt\nb.txt"}]}},
     {"type":"tool","id":"call_2","name":"bash","state":{"status":"error","input":{"command":"rm x"},"error":{"type":"not_found","message":"sem permissão"}}},
     {"type":"text","text":"Pronto."}
   ]}
]`

func setupOpenCodeTranscript(t *testing.T, f *fakeOpenCodeAPI, sessionID string) *Server {
	t.Helper()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	isolateOc(t)
	if f != nil {
		if f.pass == "" {
			f.pass = "senha-teste"
		}
		srv := httptest.NewServer(f)
		t.Cleanup(srv.Close)
		ocMu.Lock()
		ocRefs["c1"] = ocCardRef{cfg: "cfg", url: srv.URL, pass: f.pass}
		ocMu.Unlock()
	}
	if err := writeSessionRecord("opencode", "c1", sessionID); err != nil {
		t.Fatal(err)
	}
	info := term.Info{ID: "c1", Preset: "oc1", Title: "OC", Cwd: t.TempDir(), Alive: true}
	return &Server{
		cfg:     Config{Term: transcriptTestTerm{info: info}},
		presets: []store.Preset{{ID: "oc1", Tool: "opencode", Command: "opencode"}},
	}
}

func runTranscript(t *testing.T, s *Server, a Args) Args {
	t.Helper()
	out, err := s.transcriptCmd("", a)
	if err != nil {
		t.Fatal(err)
	}
	res, ok := out.(Args)
	if !ok {
		t.Fatalf("resposta não é Args: %T", out)
	}
	return res
}

func transcriptEntries(t *testing.T, res Args) []tEntry {
	t.Helper()
	es, ok := res["entries"].([]tEntry)
	if !ok {
		t.Fatalf("entries não é []tEntry: %T", res["entries"])
	}
	return es
}

func TestOpencodeTranscriptConversion(t *testing.T) {
	f := &fakeOpenCodeAPI{t: t, sid: "ses_teste", pass: "senha-teste"}
	f.setMsgsJSON(fakeOpenCodeMsgs)
	s := setupOpenCodeTranscript(t, f, "ses_teste")

	res := runTranscript(t, s, Args{"id": "c1", "since": float64(0)})
	if res["found"] != true || res["source"] != "opencode" || res["session"] != "ses_teste" {
		t.Fatalf("resposta base: %+v", res)
	}
	if res["working"] != false || res["waiting"] != false {
		t.Fatalf("working/waiting: %+v", res)
	}
	if res["offset"] != int64(2) || res["model"] != "opencode-go/deepseek-v4-pro" {
		t.Fatalf("offset/model: offset=%v model=%v", res["offset"], res["model"])
	}
	es := transcriptEntries(t, res)
	if len(es) != 2 {
		t.Fatalf("entradas = %d: %+v", len(es), es)
	}
	u := es[0]
	if u.ID != "msg_u1" || u.Role != "user" || u.Ts != "2023-11-14T22:13:20Z" || len(u.Blocks) != 1 || u.Blocks[0].Kind != "text" || u.Blocks[0].Text != "Oi, tudo bem?" {
		t.Fatalf("user: %+v", u)
	}
	a := es[1]
	if a.ID != "msg_a1" || a.Role != "assistant" || a.Ts != "2023-11-14T22:13:21Z" || len(a.Blocks) != 6 {
		t.Fatalf("assistant: %+v", a)
	}
	if b := a.Blocks[0]; b.Kind != "text" || b.Text != "Vou ver a pasta." {
		t.Fatalf("texto 1: %+v", b)
	}
	if b := a.Blocks[1]; b.Kind != "tool_use" || b.Name != "bash" || b.ToolUseID != "call_1" || b.Summary != "Lista arquivos" || !strings.Contains(b.Input, `"ls -la"`) {
		t.Fatalf("tool_use 1: %+v", b)
	}
	if b := a.Blocks[2]; b.Kind != "tool_result" || b.ToolUseID != "call_1" || b.IsError || b.Text != "a.txt\nb.txt" {
		t.Fatalf("tool_result 1: %+v", b)
	}
	if b := a.Blocks[3]; b.Kind != "tool_use" || b.Name != "bash" || b.ToolUseID != "call_2" || b.Summary != "rm x" {
		t.Fatalf("tool_use 2: %+v", b)
	}
	if b := a.Blocks[4]; b.Kind != "tool_result" || b.ToolUseID != "call_2" || !b.IsError || b.Text != "sem permissão" {
		t.Fatalf("tool_result 2 (erro): %+v", b)
	}
	if b := a.Blocks[5]; b.Kind != "text" || b.Text != "Pronto." {
		t.Fatalf("texto 2: %+v", b)
	}
}

func TestOpencodeTranscriptSinceWorkingAndReset(t *testing.T) {
	f := &fakeOpenCodeAPI{t: t, sid: "ses_teste", pass: "senha-teste"}
	f.setMsgsJSON(fakeOpenCodeMsgs)
	f.setBusy(true)
	s := setupOpenCodeTranscript(t, f, "ses_teste")

	// primeira carga: todas as mensagens
	res := runTranscript(t, s, Args{"id": "c1", "since": float64(0)})
	if es := transcriptEntries(t, res); len(es) != 2 || res["offset"] != int64(2) || res["working"] != true {
		t.Fatalf("1ª carga: %d %v %+v", len(es), res["offset"], res)
	}
	// já leu tudo, mas trabalhando: a última volta inteira com o mesmo id
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(2), "session": "ses_teste"})
	es := transcriptEntries(t, res)
	if res["offset"] != int64(2) || len(es) != 1 || es[0].ID != "msg_a1" || len(es[0].Blocks) != 6 {
		t.Fatalf("reenvio da última: offset=%v %+v", res["offset"], es)
	}
	// terminou: sem novidade, nada é reenviado
	f.setBusy(false)
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(2), "session": "ses_teste"})
	if es := transcriptEntries(t, res); len(es) != 0 || res["working"] != false || res["offset"] != int64(2) {
		t.Fatalf("parado: %d %+v", len(es), res)
	}
	// mensagem nova entra pelo since anterior
	f.setMsgsJSON(`[
      {"id":"msg_u1","type":"user","text":"Oi","time":{"created":1700000000000}},
      {"id":"msg_a1","type":"assistant","time":{"created":1700000001000},"content":[{"type":"text","text":"Feito."}]},
      {"id":"msg_u2","type":"user","text":"Mais uma","time":{"created":1700000002000}}
    ]`)
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(2), "session": "ses_teste"})
	es = transcriptEntries(t, res)
	if res["offset"] != int64(3) || len(es) != 1 || es[0].ID != "msg_u2" || es[0].Blocks[0].Text != "Mais uma" {
		t.Fatalf("nova mensagem: offset=%v %+v", res["offset"], es)
	}
	// sessão diferente (ex.: /new): reset e recomeça do zero
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(3), "session": "ses_antiga"})
	if res["reset"] != true || res["offset"] != int64(3) || len(transcriptEntries(t, res)) != 3 {
		t.Fatalf("reset por sessão: %+v", res)
	}
	// since maior que o total: reset e recomeça
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(99), "session": "ses_teste"})
	if res["reset"] != true || res["offset"] != int64(3) || len(transcriptEntries(t, res)) != 3 {
		t.Fatalf("reset por since: %+v", res)
	}
	// statusOnly: offset total, sem entradas (usado pelo monitor de não lidos)
	f.setBusy(true)
	res = runTranscript(t, s, Args{"id": "c1", "since": float64(0), "statusOnly": true})
	if res["found"] != true || res["working"] != true || res["offset"] != int64(3) || len(transcriptEntries(t, res)) != 0 {
		t.Fatalf("statusOnly: %+v", res)
	}
}

func TestOpencodeTranscriptPagination(t *testing.T) {
	page1 := make([]map[string]any, opencodeMsgPageLimit)
	for i := range page1 {
		page1[i] = map[string]any{
			"id": fmt.Sprintf("msg_%03d", i), "type": "user",
			"text": fmt.Sprintf("mensagem %d", i), "time": map[string]any{"created": 1700000000000 + int64(i)},
		}
	}
	last := map[string]any{"id": "msg_ultima", "type": "user", "text": "última", "time": map[string]any{"created": 1700000001000}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "opencode" || p != "pw" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		q := r.URL.Query()
		switch r.URL.Path {
		case "/api/session/ses_pag/message":
			w.Header().Set("Content-Type", "application/json")
			if q.Get("cursor") == "" {
				if q.Get("order") != "asc" || q.Get("limit") != "200" {
					t.Errorf("1ª página: order=%q limit=%q", q.Get("order"), q.Get("limit"))
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"data": page1, "cursor": map[string]any{"previous": nil, "next": "pagina2"}})
				return
			}
			if q.Get("order") != "" || q.Get("cursor") != "pagina2" {
				t.Errorf("cursor não pode ir junto com order: %v", q)
				http.Error(w, "cursor+order", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{last}, "cursor": map[string]any{"previous": nil, "next": nil}})
		case "/api/session/active":
			_, _ = w.Write([]byte(`{"data":{}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	isolateOc(t)
	ocMu.Lock()
	ocRefs["c1"] = ocCardRef{cfg: "cfg", url: srv.URL, pass: "pw"}
	ocMu.Unlock()
	if err := writeSessionRecord("opencode", "c1", "ses_pag"); err != nil {
		t.Fatal(err)
	}
	info := term.Info{ID: "c1", Preset: "oc1", Title: "OC", Cwd: t.TempDir(), Alive: true}
	s := &Server{
		cfg:     Config{Term: transcriptTestTerm{info: info}},
		presets: []store.Preset{{ID: "oc1", Tool: "opencode", Command: "opencode"}},
	}
	res := runTranscript(t, s, Args{"id": "c1", "since": float64(0)})
	es := transcriptEntries(t, res)
	if res["found"] != true || res["offset"] != int64(opencodeMsgPageLimit+1) || len(es) != opencodeMsgPageLimit+1 {
		t.Fatalf("paginação: found=%v offset=%v entradas=%d", res["found"], res["offset"], len(es))
	}
	if es[0].ID != "msg_000" || es[len(es)-1].ID != "msg_ultima" {
		t.Fatalf("ordem das páginas: primeira=%q última=%q", es[0].ID, es[len(es)-1].ID)
	}
}

func TestOpencodeTranscriptNetworkError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	deadURL := srv.URL
	srv.Close()

	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	isolateOc(t)
	ocMu.Lock()
	ocRefs["c1"] = ocCardRef{cfg: "cfg", url: deadURL, pass: "pw"}
	ocMu.Unlock()
	if err := writeSessionRecord("opencode", "c1", "ses_morta"); err != nil {
		t.Fatal(err)
	}
	info := term.Info{ID: "c1", Preset: "oc1", Title: "OC", Cwd: t.TempDir(), Alive: true}
	s := &Server{
		cfg:     Config{Term: transcriptTestTerm{info: info}},
		presets: []store.Preset{{ID: "oc1", Tool: "opencode", Command: "opencode"}},
	}
	res := runTranscript(t, s, Args{"id": "c1", "since": float64(0)})
	if res["found"] != false || res["source"] != "opencode" || res["session"] != "ses_morta" {
		t.Fatalf("erro de rede: %+v", res)
	}
	if es := transcriptEntries(t, res); len(es) != 0 || res["offset"] != int64(0) || res["working"] != false {
		t.Fatalf("erro de rede devolveu dados: %+v", res)
	}
}

func TestOpencodeTranscriptTimeout(t *testing.T) {
	old := opencodeTranscriptTimeout
	opencodeTranscriptTimeout = 60 * time.Millisecond
	t.Cleanup(func() { opencodeTranscriptTimeout = old })

	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(250 * time.Millisecond)
		_, _ = w.Write([]byte(`{"data":[],"cursor":{}}`))
	}))
	t.Cleanup(slow.Close)

	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	isolateOc(t)
	ocMu.Lock()
	ocRefs["c1"] = ocCardRef{cfg: "cfg", url: slow.URL, pass: "pw"}
	ocMu.Unlock()
	if err := writeSessionRecord("opencode", "c1", "ses_lenta"); err != nil {
		t.Fatal(err)
	}
	info := term.Info{ID: "c1", Preset: "oc1", Title: "OC", Cwd: t.TempDir(), Alive: true}
	s := &Server{
		cfg:     Config{Term: transcriptTestTerm{info: info}},
		presets: []store.Preset{{ID: "oc1", Tool: "opencode", Command: "opencode"}},
	}
	start := time.Now()
	res := runTranscript(t, s, Args{"id": "c1", "since": float64(0)})
	if res["found"] != false || time.Since(start) > time.Second {
		t.Fatalf("timeout: %+v em %s", res, time.Since(start))
	}
}

func TestTranscriptSourceByCardType(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	isolateOc(t)

	cases := []struct {
		id, preset, tool, cmd, want string
	}{
		{"c-claude", "cl1", "claude", "claude", "claude"},
		{"c-codex", "cx1", "codex", "codex", "codex"},
		{"c-shell", "shell", "", "", "shell"},
	}
	for _, c := range cases {
		info := term.Info{ID: c.id, Preset: c.preset, Title: c.id, Cwd: t.TempDir(), Alive: true}
		s := &Server{
			cfg:     Config{Term: transcriptTestTerm{info: info}},
			presets: []store.Preset{{ID: c.preset, Tool: c.tool, Command: c.cmd}},
		}
		res := runTranscript(t, s, Args{"id": c.id, "since": float64(0)})
		if res["found"] != false || res["source"] != c.want {
			t.Fatalf("%s: found=%v source=%v, esperado source=%s", c.id, res["found"], res["source"], c.want)
		}
	}
}
