package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"colmeia/daemon/internal/store"
)

// Conversa dos cartões opencode pelo servidor HTTP compartilhado (opencode 2.x).
//
// A API do opencode 2.6.1 instalado é:
//   GET /api/session/{id}/message?order=asc&limit=200&cursor=... -> { data: [...], cursor: { previous, next } }
//   GET /api/session/active                                      -> { data: { <sessionID>: { type: "running" } } }
//
// Autenticação: básica, usuário "opencode" e a senha do servidor (OPENCODE_PASSWORD).

const opencodeMsgPageLimit = 200

// Injetável só para testes (produção fica em 2 s, como no Claude).
var opencodeTranscriptTimeout = 2 * time.Second

var opencodeHTTP = &http.Client{}

type ocModelRef struct {
	ID         string `json:"id"`
	ProviderID string `json:"providerID"`
}

type ocPart struct {
	Type  string          `json:"type"`
	Text  string          `json:"text"`
	ID    string          `json:"id"`
	Name  string          `json:"name"`
	State json.RawMessage `json:"state"`
}

type ocToolContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
	URI  string `json:"uri"`
	Mime string `json:"mime"`
	Name string `json:"name"`
}

type ocToolState struct {
	Status  string          `json:"status"`
	Input   json.RawMessage `json:"input"`
	Content []ocToolContent `json:"content"`
	Error   *struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"error"`
}

type ocMessage struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	Text string `json:"text"`
	Time struct {
		Created int64 `json:"created"`
	} `json:"time"`
	Content []ocPart    `json:"content"`
	Model   *ocModelRef `json:"model"`
}

type ocMessagesPage struct {
	Data   []ocMessage `json:"data"`
	Cursor struct {
		Previous string `json:"previous"`
		Next     string `json:"next"`
	} `json:"cursor"`
}

// presetToolKind extrai o tipo do agente do preset (tool), senão do 1º termo do comando.
func presetToolKind(p store.Preset) string {
	tool := strings.ToLower(strings.TrimSpace(p.Tool))
	if tool != "" && tool != "custom" {
		return tool
	}
	if f := strings.Fields(p.Command); len(f) > 0 {
		b := strings.Trim(f[0], `"'`)
		b = strings.ToLower(filepath.Base(b))
		b = strings.TrimSuffix(strings.TrimSuffix(b, ".exe"), ".cmd")
		if b != "" {
			return b
		}
	}
	if p.ID == "shell" {
		return "shell"
	}
	return tool
}

// cardToolKind descobre o tipo do cartão pelo preset atual, legado ou último comando salvo.
func (s *Server) cardToolKind(cardID, presetID string) string {
	var p *store.Preset
	s.mu.Lock()
	for i := range s.presets {
		if s.presets[i].ID == presetID {
			cp := s.presets[i]
			p = &cp
			break
		}
	}
	s.mu.Unlock()
	if p == nil {
		if lp, ok := store.LegacyPreset(presetID); ok {
			p = &lp
		}
	}
	if p == nil {
		if fb, ok := cardFallback(cardID); ok {
			p = &fb
		}
	}
	if p == nil {
		if presetID == "shell" {
			return "shell"
		}
		return ""
	}
	return presetToolKind(*p)
}

// opencodeServerForCard: URL e senha do servidor compartilhado que o cartão está usando.
func opencodeServerForCard(cardID string) (string, string, bool) {
	ocMu.Lock()
	ref, ok := ocRefs[cardID]
	var u, pass string
	if ok {
		if o := ocServers[ref.cfg]; o != nil {
			u, pass = o.creds()
		} else {
			u, pass = ref.url, ref.pass
		}
	}
	ocMu.Unlock()
	if !ok || strings.TrimSpace(u) == "" {
		return "", "", false
	}
	return u, pass, true
}

func opencodeTS(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339Nano)
}

func opencodeModelString(m *ocModelRef) string {
	if m == nil {
		return ""
	}
	id := strings.TrimSpace(m.ID)
	prov := strings.TrimSpace(m.ProviderID)
	if id == "" {
		return ""
	}
	if prov != "" && !strings.HasPrefix(id, prov+"/") {
		return prov + "/" + id
	}
	return id
}

// opencodeToolInput devolve o input como texto: estado "streaming" vem como string parcial;
// os demais vêm como objeto JSON.
func opencodeToolInput(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var str string
	if json.Unmarshal(raw, &str) == nil {
		return str
	}
	return string(raw)
}

func opencodeToolSummary(raw json.RawMessage) string {
	if s := toolSummary(raw); s != "" {
		return s
	}
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return ""
	}
	for _, k := range []string{"filePath", "file", "directory", "cmd", "title", "name"} {
		if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
			v = strings.Join(strings.Fields(v), " ")
			return truncRunes(v, 120)
		}
	}
	return ""
}

func opencodeContentText(parts []ocToolContent) string {
	var out []string
	for _, p := range parts {
		switch p.Type {
		case "text":
			if p.Text != "" {
				out = append(out, p.Text)
			}
		case "file":
			if strings.HasPrefix(strings.ToLower(p.Mime), "image/") {
				out = append(out, "[imagem]")
			} else if p.Name != "" {
				out = append(out, "[arquivo] "+p.Name)
			} else {
				out = append(out, "[arquivo]")
			}
		}
	}
	return strings.Join(out, "\n")
}

func opencodeToolResult(st ocToolState) (text string, isError, ok bool) {
	switch st.Status {
	case "completed":
		return opencodeContentText(st.Content), false, true
	case "error":
		t := opencodeContentText(st.Content)
		if strings.TrimSpace(t) == "" && st.Error != nil {
			t = strings.TrimSpace(st.Error.Message)
			if t == "" {
				t = strings.TrimSpace(st.Error.Type)
			}
		}
		return t, true, true
	}
	return "", false, false
}

// opencodeEntry converte uma mensagem do opencode em entrada do chat (só user/assistant).
func opencodeEntry(m ocMessage) (tEntry, bool) {
	if m.Type != "user" && m.Type != "assistant" {
		return tEntry{}, false
	}
	e := tEntry{ID: m.ID, Role: m.Type, Ts: opencodeTS(m.Time.Created)}
	if m.Type == "user" {
		t := strings.TrimSpace(sysReminderRe.ReplaceAllString(m.Text, ""))
		if t == "" || isNoiseText(t) {
			return tEntry{}, false
		}
		e.Blocks = []tBlock{{Kind: "text", Text: truncRunes(t, transcriptMsgMax)}}
		return e, true
	}
	for _, p := range m.Content {
		switch p.Type {
		case "text":
			t := strings.TrimSpace(sysReminderRe.ReplaceAllString(p.Text, ""))
			if t == "" || isNoiseText(t) {
				continue
			}
			e.Blocks = append(e.Blocks, tBlock{Kind: "text", Text: truncRunes(t, transcriptMsgMax)})
		case "tool":
			var st ocToolState
			if len(p.State) > 0 {
				_ = json.Unmarshal(p.State, &st)
			}
			in := strings.TrimSpace(opencodeToolInput(st.Input))
			e.Blocks = append(e.Blocks, tBlock{
				Kind:      "tool_use",
				Name:      p.Name,
				Input:     truncRunes(in, transcriptTextMax),
				Summary:   opencodeToolSummary(st.Input),
				ToolUseID: p.ID,
			})
			if text, isErr, ok := opencodeToolResult(st); ok {
				e.Blocks = append(e.Blocks, tBlock{
					Kind:      "tool_result",
					Text:      truncRunes(text, transcriptTextMax),
					IsError:   isErr,
					ToolUseID: p.ID,
				})
			}
		}
	}
	if len(e.Blocks) == 0 {
		return tEntry{}, false
	}
	return e, true
}

// opencodeWindow monta as entradas a partir de since (quantidade de mensagens já lidas).
// offset é o total de mensagens da sessão. Enquanto working, a última entrada é reenviada
// inteira com o mesmo id (a tela substitui pela id).
func opencodeWindow(all []ocMessage, since int64, working bool) (entries []tEntry, offset int64, model string) {
	offset = int64(len(all))
	for _, m := range all {
		if m.Type == "assistant" {
			if s := opencodeModelString(m.Model); s != "" {
				model = s
			}
		}
	}
	if since < 0 {
		since = 0
	}
	entries = []tEntry{}
	var last tEntry
	lastIdx := int64(-1)
	for i, m := range all {
		e, ok := opencodeEntry(m)
		if !ok {
			continue
		}
		last, lastIdx = e, int64(i)
		if int64(i) >= since {
			entries = append(entries, e)
		}
	}
	if working && lastIdx >= 0 && lastIdx < since {
		entries = append(entries, last)
	}
	return entries, offset, model
}

func opencodeGet(ctx context.Context, baseURL, pass, path string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+path, nil)
	if err != nil {
		return nil, err
	}
	if pass != "" {
		req.SetBasicAuth("opencode", pass)
	}
	return opencodeHTTP.Do(req)
}

func fetchOpencodeMessages(ctx context.Context, baseURL, pass, sessionID string) ([]ocMessage, bool) {
	all := []ocMessage{}
	cursor := ""
	seen := map[string]bool{}
	for page := 0; page < 1000; page++ {
		// "order" só vale na primeira página; o cursor já carrega a ordem.
		p := "/api/session/" + url.PathEscape(sessionID) + "/message?limit=" + strconv.Itoa(opencodeMsgPageLimit)
		if cursor == "" {
			p += "&order=asc"
		} else {
			p += "&cursor=" + url.QueryEscape(cursor)
		}
		resp, err := opencodeGet(ctx, baseURL, pass, p)
		if err != nil {
			return nil, false
		}
		if resp.StatusCode != http.StatusOK {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			return nil, false
		}
		var pg ocMessagesPage
		err = json.NewDecoder(resp.Body).Decode(&pg)
		_ = resp.Body.Close()
		if err != nil {
			return nil, false
		}
		all = append(all, pg.Data...)
		if len(pg.Data) < opencodeMsgPageLimit {
			break
		}
		next := pg.Cursor.Next
		if next == "" || seen[next] {
			break
		}
		seen[next] = true
		cursor = next
	}
	return all, true
}

func fetchOpencodeWorking(ctx context.Context, baseURL, pass, sessionID string) bool {
	resp, err := opencodeGet(ctx, baseURL, pass, "/api/session/active")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return false
	}
	var out struct {
		Data map[string]json.RawMessage `json:"data"`
	}
	if json.NewDecoder(resp.Body).Decode(&out) != nil {
		return false
	}
	_, busy := out.Data[sessionID]
	return busy
}

func (s *Server) opencodeTranscriptCmd(id string, a Args) any {
	sessionID := readSessionRecord("opencode", id)
	if sessionID == "" {
		sessionID = "ses_colmeia_" + safeSessionPart(id)
	}
	res := Args{
		"id": id, "session": sessionID, "entries": []tEntry{}, "offset": int64(0),
		"found": false, "working": false, "waiting": false, "model": "", "source": "opencode",
	}
	baseURL, pass, ok := opencodeServerForCard(id)
	if !ok {
		return res
	}
	ctx, cancel := context.WithTimeout(context.Background(), opencodeTranscriptTimeout)
	defer cancel()
	msgs, ok := fetchOpencodeMessages(ctx, baseURL, pass, sessionID)
	if !ok {
		return res
	}
	working := fetchOpencodeWorking(ctx, baseURL, pass, sessionID)
	res["found"] = true
	res["working"] = working
	since := int64(numArg(a, "since", 0))
	if prev, _ := a["session"].(string); prev != "" && prev != sessionID {
		res["reset"] = true
		since = 0
	}
	total := int64(len(msgs))
	if since < 0 || since > total {
		if since > total {
			res["reset"] = true
		}
		since = 0
	}
	entries, offset, model := opencodeWindow(msgs, since, working)
	res["offset"] = offset
	res["model"] = model
	if a["statusOnly"] == true {
		return res
	}
	res["entries"] = entries
	return res
}
