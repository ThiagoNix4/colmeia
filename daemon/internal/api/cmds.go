package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/links"
	"colmeia/daemon/internal/notes"
	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

func str(v any, name string) (string, error) {
	s, ok := v.(string)
	if !ok || s == "" {
		return "", fmt.Errorf("parâmetro obrigatório: %s", name)
	}
	return s, nil
}

func newCardID() (string, error) {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("gerar id do card: %w", err)
	}
	return hex.EncodeToString(b), nil
}

type cardInfo struct {
	ID          string `json:"id"`
	Preset      string `json:"preset"`
	Title       string `json:"title"`
	Cwd         string `json:"cwd"`
	Alive       bool   `json:"alive"`
	ExitCode    *int   `json:"exitCode"`
	Pid         *int   `json:"pid"`
	Persistent  bool   `json:"persistent"`
	Linked      *bool  `json:"linked,omitempty"`
	Hibernated  bool   `json:"hibernated,omitempty"`
	LastActive  int64  `json:"lastActive,omitempty"`
	Waiting     bool   `json:"waiting,omitempty"`
	WaitingKind string `json:"waitingKind,omitempty"`
}

func toCard(i term.Info) cardInfo {
	c := cardInfo{ID: i.ID, Preset: i.Preset, Title: i.Title, Cwd: i.Cwd, Alive: i.Alive, ExitCode: i.ExitCode, Persistent: i.Persistent, Hibernated: i.Hibernated}
	if !i.LastActive.IsZero() {
		c.LastActive = i.LastActive.UnixMilli()
	}
	if i.Pid > 0 {
		p := i.Pid
		c.Pid = &p
	}
	return c
}

// visible: card do workspace ativo (ou ainda sem workspace conhecido). H2.
func (s *Server) visible(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	w, ok := s.cardWs[id]
	return !ok || w == s.curWs
}

// visibleInfos: sessões do workspace ativo (all=true: todas).
func (s *Server) visibleInfos(all bool) []term.Info {
	var out []term.Info
	for _, i := range s.cfg.Term.List() {
		if all || s.visible(i.ID) {
			out = append(out, i)
		}
	}
	return out
}

func (s *Server) cards(all bool) []cardInfo {
	out := []cardInfo{}
	for _, i := range s.visibleInfos(all) {
		out = append(out, toCard(i))
	}
	return out
}

func (s *Server) setCardWs(id, ws string) {
	s.mu.Lock()
	s.cardWs[id] = ws
	s.mu.Unlock()
}

// noUI: sem UI aberta, mutações do canvas vão direto ao JSON do workspace (H5).
func (s *Server) noUI() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.uis) == 0
}

func (s *Server) persist(err error) {
	if err != nil {
		log.Printf("persistência do workspace: %v", err)
	}
}

func (s *Server) workspace() string { s.mu.Lock(); defer s.mu.Unlock(); return s.curWs }
func (s *Server) cwd() string       { s.mu.Lock(); defer s.mu.Unlock(); return s.curCwd }

// resolveCard: id exato, título ou prefixo de id (sem diferenciar caixa).
func (s *Server) resolveCard(ref any) (string, error) {
	rs, err := str(ref, "id")
	if err != nil {
		return "", err
	}
	r := strings.ToLower(rs)
	cards := s.visibleInfos(false)
	for _, c := range cards {
		if c.ID == r {
			return c.ID, nil
		}
	}
	pick := func(match func(term.Info) bool) (string, bool, error) {
		var hit []string
		for _, c := range cards {
			if match(c) {
				hit = append(hit, c.ID)
			}
		}
		if len(hit) > 1 {
			return "", false, fmt.Errorf("referência ambígua: %v (%s)", ref, strings.Join(hit, ", "))
		}
		if len(hit) == 1 {
			return hit[0], true, nil
		}
		return "", false, nil
	}
	if id, ok, err := pick(func(c term.Info) bool { return strings.ToLower(c.Title) == r }); err != nil || ok {
		return id, err
	}
	if id, ok, err := pick(func(c term.Info) bool { return strings.HasPrefix(c.ID, r) }); err != nil || ok {
		return id, err
	}
	return "", fmt.Errorf(`card não encontrado: %v. Use "colmeia list".`, ref)
}

// resolveAny: PTY primeiro, depois nota (link/focus).
func (s *Server) resolveAny(ref any) (string, error) {
	if id, err := s.resolveCard(ref); err == nil {
		return id, nil
	}
	r, err := str(ref, "ref")
	if err != nil {
		return "", err
	}
	if n, ok := notes.Get(s.workspace(), r); ok {
		return n.ID, nil
	}
	return "", fmt.Errorf(`card ou nota não encontrado: %v. Use "colmeia list" ou "colmeia note ls".`, ref)
}

// callerWs: o ativo, ou (card sem PTY aqui) o workspace achado em disco.
func (s *Server) callerWs(from string) string {
	if from == "" {
		return s.workspace()
	}
	s.mu.Lock()
	w, ok := s.cardWs[from]
	s.mu.Unlock()
	if ok {
		return w
	}
	if _, ok := s.cfg.Term.Get(from); ok {
		return s.workspace()
	}
	if w := store.WorkspaceOfCard(from); w != "" {
		return w
	}
	return s.workspace()
}

func (s *Server) resolveNote(from string, ref any, check bool) (notes.NoteCard, error) {
	r, err := str(ref, "ref")
	if err != nil {
		return notes.NoteCard{}, err
	}
	n, ok := notes.Get(s.callerWs(from), r)
	if !ok {
		return n, fmt.Errorf(`nota não encontrada: %v. Use "colmeia note ls".`, ref)
	}
	if check {
		if err := s.need(from, n.ID); err != nil {
			return n, err
		}
	}
	return n, nil
}

// activeOnly: mutações do canvas só valem no ws ativo.
func (s *Server) activeOnly(from string) error {
	if from != "" && s.callerWs(from) != s.workspace() {
		return errors.New("seu card é de outro workspace (inativo): troque para ele no Colmeia para alterar o canvas")
	}
	return nil
}

// can: from pode agir sobre id (é ele, controla o card, ou tem aresta com a nota).
func (s *Server) can(from, id string) bool {
	if from == id {
		return true
	}
	ws := s.callerWs(from)
	var diskEdges []store.Edge
	inactive := ws != s.workspace()
	if inactive {
		diskEdges = store.LoadEdges(ws)
	}
	has := func(x, y string) bool {
		if !inactive {
			return links.Controls(x, y)
		}
		for _, e := range diskEdges {
			if e.Source == x && e.Target == y {
				return true
			}
		}
		return false
	}
	if _, isNote := notes.Get(ws, id); isNote {
		return has(from, id) || has(id, from)
	}
	return has(from, id)
}

// need: exige acesso de quem chama ao alvo. Sem from (usuário) = sem restrição.
func (s *Server) need(from, target string) error {
	if from == "" || s.can(from, target) {
		return nil
	}
	if _, ok := s.cfg.Term.Get(from); !ok && store.WorkspaceOfCard(from) == "" {
		return fmt.Errorf(`COLMEIA_CARD_ID desatualizado (%s). Rode "colmeia list", ache seu card e: export COLMEIA_CARD_ID=<seu id>`, from)
	}
	t := target
	if i, ok := s.cfg.Term.Get(target); ok {
		t = i.Title
	} else if n, ok := notes.Get(s.callerWs(from), target); ok {
		t = n.Title
	}
	return fmt.Errorf(`sem link: "%s" não está ligado a você. Ligue no canvas (aresta %s→%s) ou peça ao usuário.`, t, from, target)
}

func (s *Server) makeLink(from, source, target, mode string) error {
	ws := s.workspace()
	_, sn := notes.Get(ws, source)
	_, tn := notes.Get(ws, target)
	if sn && tn {
		return errors.New("nota ↔ nota não pode ser ligada")
	}
	if mode == "pipe" && (sn || tn) {
		return errors.New("pipe só entre terminais")
	}
	if from != "" {
		if err := s.need(from, source); err != nil {
			return err
		}
		if err := s.need(from, target); err != nil {
			return err
		}
	}
	had := links.Controls(source, target)
	links.Add(source, target, mode)
	if s.noUI() {
		s.persist(store.AddEdge(ws, source, target, mode))
	}
	s.emit(Args{"type": "link", "source": source, "target": target, "mode": mode})
	if !had {
		links.NotifyNoteLink(s.cfg.Term, ws, links.Edge{Source: source, Target: target, Mode: mode})
	}
	return nil
}

// resetCmd devolve o comando que zera a conversa do agente do preset (claude → /clear, opencode → /new).
func (s *Server) resetCmd(presetID string) (string, error) {
	s.mu.Lock()
	var p *store.Preset
	for i := range s.presets {
		if s.presets[i].ID == presetID {
			cp := s.presets[i]
			p = &cp
		}
	}
	s.mu.Unlock()
	if p == nil {
		if lp, ok := store.LegacyPreset(presetID); ok {
			p = &lp
		}
	}
	if p == nil {
		return "", errors.New("clear: card sem preset de agente (shell)")
	}
	tool := p.Tool
	if tool == "" {
		if f := strings.Fields(p.Command); len(f) > 0 {
			tool = strings.TrimSuffix(strings.ToLower(filepath.Base(f[0])), ".exe")
		}
	}
	switch tool {
	case "claude":
		return "/clear", nil
	case "opencode":
		return "/new", nil
	}
	return "", fmt.Errorf("clear: ferramenta não suportada (%q)", tool)
}

// isClaudePreset: preset do card é da ferramenta claude.
func (s *Server) isClaudePreset(presetID string) bool {
	r, err := s.resetCmd(presetID)
	return err == nil && r == "/clear"
}

func numArg(a Args, k string, def float64) float64 {
	if f, ok := a[k].(float64); ok {
		return f
	}
	return def
}

// handleCLI: comandos do CLI (nomes/args/resultados/erros idênticos ao apiServer.ts).
func (s *Server) handleCLI(from, cmd string, a Args) (any, error) {
	t := term.Manager(waker{s.cfg.Term, s})
	ws := s.callerWs(from)
	switch cmd {
	case "ws.root.get", "ws.root.set":
		return s.wsRootCmd(from, cmd, a)
	case "card.hibernate", "card.wake", "hibernate.get":
		return s.hibernateCmd(from, cmd, a)
	case "daemon.keep.get", "daemon.keep.set":
		return s.keepCmd(from, cmd, a)
	case "mem":
		return s.memCmd()
	case "transcript":
		return s.transcriptCmd(from, a)
	case "providers.list", "providers.refresh", "providers.test":
		return s.providersCmd(cmd, a)
	case "providers.models":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		return s.providersModels(id)
	case "providers.presets.set":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		var models []string
		if err := decode(a["models"], &models); err != nil || models == nil {
			return nil, errors.New("parâmetro obrigatório: models")
		}
		return s.providersPresetsSet(from, id, models)
	case "ping":
		s.mu.Lock()
		av := s.cfg.AppVersion
		s.mu.Unlock()
		return Args{"pong": "pong", "version": s.cfg.Version, "appVersion": av, "cliDir": s.cfg.CliDir, "docsDir": s.cfg.DocsDir, "instance": auth.Instance()}, nil
	case "policy":
		if v, ok := a["set"].(string); ok {
			if err := store.SetPolicy(ws, v); err != nil {
				return nil, err
			}
		}
		return store.GetPolicy(ws), nil
	case "presets":
		s.mu.Lock()
		defer s.mu.Unlock()
		out := []Args{}
		for _, p := range s.presets {
			out = append(out, Args{"id": p.ID, "label": p.Label, "command": p.Command})
		}
		return out, nil
	case "preset.new":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		title, err := str(a["title"], "title")
		if err != nil {
			return nil, err
		}
		tool, _ := a["tool"].(string)
		model, _ := a["model"].(string)
		if model != "" && !modelOK.MatchString(strings.TrimSpace(model)) {
			return nil, fmt.Errorf("modelo inválido: %s", model)
		}
		worker, _ := a["worker"].(bool)
		s.mu.Lock()
		list, p, err := store.AddUserPreset(s.presets, title, tool, model, worker)
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		s.presets = list
		s.mu.Unlock()
		s.emit(Args{"type": "presets", "list": list}) // fora do lock: emit pega s.mu
		return Args{"id": p.ID, "label": p.Label, "command": p.Command}, nil
	case "preset.rm":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		key, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		list, id, err := store.RemoveUserPreset(s.presets, key)
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		s.presets = list
		s.mu.Unlock()
		s.emit(Args{"type": "presets", "list": list})
		return Args{"id": id, "removed": true}, nil
	case "tidy":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		return s.tidy(), nil
	case "preset.reset":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		key, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		list, id, err := store.ResetBuiltinPreset(s.presets, key)
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
		s.presets = list
		s.mu.Unlock()
		s.emit(Args{"type": "presets", "list": list})
		return Args{"id": id, "reset": true}, nil
	case "list":
		cs := s.cards(a["all"] == true)
		if from != "" {
			for i := range cs {
				l := s.can(from, cs[i].ID)
				cs[i].Linked = &l
			}
		}
		return cs, nil
	case "sessions":
		out := []Args{}
		for _, i := range s.visibleInfos(a["all"] == true) {
			out = append(out, Args{"id": i.ID, "title": i.Title, "alive": i.Alive, "persistent": i.Persistent})
		}
		return out, nil
	case "detach":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		t.Detach(id)
		s.setCardWs(id, "\x00detached") // L3: some de list/resolve
		if s.noUI() {
			s.persist(store.RemoveCard(s.workspace(), id))
			pruneCardFallbacks()
		}
		s.emit(Args{"type": "removeCard", "id": id})
		return Args{"id": id, "detached": true}, nil
	case "spawn":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		presetID, err := str(a["preset"], "preset")
		if err != nil {
			return nil, err
		}
		var label string
		var ids []string
		s.mu.Lock()
		for _, p := range s.presets {
			ids = append(ids, p.ID)
			if p.ID == presetID {
				label = p.Label
			}
		}
		if label == "" { // aceita o título do preset (ex.: Apis-A)
			var hits []string
			for _, p := range s.presets {
				if strings.EqualFold(p.Label, presetID) {
					hits = append(hits, p.ID)
					label = p.Label
				}
			}
			if len(hits) > 1 {
				s.mu.Unlock()
				return nil, fmt.Errorf("preset ambíguo: %s (%s)", presetID, strings.Join(hits, ", "))
			}
			if len(hits) == 1 {
				presetID = hits[0]
			}
		}
		s.mu.Unlock()
		if label == "" {
			return nil, fmt.Errorf("preset desconhecido: %s. Disponíveis: %s", presetID, strings.Join(ids, ", "))
		}
		model, _ := a["model"].(string)
		model = strings.TrimSpace(model)
		if model != "" && !modelOK.MatchString(model) {
			return nil, fmt.Errorf("modelo inválido: %s", model)
		}
		if err := s.checkPresetModel(presetID, model); err != nil {
			return nil, err
		}
		id, err := newCardID()
		if err != nil {
			return nil, err
		}
		title, _ := a["title"].(string)
		if title == "" {
			title = label
		}
		cwd, _ := a["cwd"].(string)
		if cwd == "" {
			cwd = s.cwd()
		}
		var near string
		if a["near"] != nil && a["near"] != "" && a["near"] != false {
			if near, err = s.resolveCard(a["near"]); err != nil {
				return nil, err
			}
			if err := s.need(from, near); err != nil {
				return nil, err
			}
		}
		if model != "" {
			s.mu.Lock()
			s.cardModel[id] = model
			s.mu.Unlock()
		}
		s.titleMu.Lock() // reserva o título até o card existir
		title = s.uniqueTitle(t, title)
		_, info, err := t.Ensure(s.buildSpawn(spawnIn{ID: id, Preset: presetID, Title: title, Cwd: cwd, Cols: 110, Rows: 32, Model: model, NewCard: true}))
		s.titleMu.Unlock()
		if err != nil {
			return nil, err
		}
		s.seedBaseLater(id)
		s.setCardWs(id, s.workspace())
		card := Args{"id": id, "preset": presetID, "title": title, "cwd": info.Cwd}
		if model != "" {
			card["model"] = model
		}
		if r, ok := s.cardSlot(id); ok { // posição sugerida na grade (UI valida colisão)
			card["x"], card["y"], card["width"], card["height"] = r.X, r.Y, r.W, r.H
		}
		noUI := s.noUI()
		if noUI {
			s.persist(store.AddCard(s.workspace(), card, near))
		}
		ev := Args{"type": "addCard", "card": card}
		if near != "" {
			ev["near"] = near
		}
		s.emit(ev)
		if near != "" {
			links.Add(near, id, "control")
			if noUI {
				s.persist(store.AddEdge(s.workspace(), near, id, "control"))
			}
			s.emit(Args{"type": "link", "source": near, "target": id, "mode": "control"})
		}
		return toCard(info), nil
	case "send":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		text, err := str(a["text"], "text")
		if err != nil {
			return nil, err
		}
		if err := trustBlocked(t, id); err != nil {
			return nil, err
		}
		if err := (waker{s.cfg.Term, s}).sendErr(id, text, a["enter"] != false); err != nil {
			return nil, err
		}
		if from != "" { // a UI mostra um pulso no link
			s.emit(Args{"type": "sent", "from": from, "to": id})
		}
		return Args{"id": id, "sent": true}, nil
	case "clear":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		info, ok := t.Get(id)
		if !ok {
			return nil, errors.New("card encerrado")
		}
		reset, err := s.resetCmd(info.Preset)
		if err != nil {
			return nil, err
		}
		if err := trustBlocked(t, id); err != nil {
			return nil, err
		}
		if err := (waker{s.cfg.Term, s}).sendErr(id, reset, true); err != nil {
			return nil, err
		}
		return Args{"id": id, "cleared": reset}, nil
	case "key":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		data, err := str(a["data"], "data")
		if err != nil {
			return nil, err
		}
		if err := (waker{s.cfg.Term, s}).writeErr(id, []byte(data)); err != nil {
			return nil, err
		}
		return Args{"id": id}, nil
	case "broadcast":
		text, err := str(a["text"], "text")
		if err != nil {
			return nil, err
		}
		var ids []string
		if arr, ok := a["ids"].([]any); ok && len(arr) > 0 {
			for _, r := range arr {
				id, err := s.resolveCard(r)
				if err != nil {
					return nil, err
				}
				ids = append(ids, id)
			}
		} else {
			for _, i := range s.visibleInfos(false) {
				if from == "" || links.Controls(from, i.ID) {
					ids = append(ids, i.ID)
				}
			}
		}
		if from != "" {
			for _, id := range ids {
				if err := s.need(from, id); err != nil {
					return nil, err
				}
			}
		}
		self, _ := a["exclude"].(string)
		w := waker{s.cfg.Term, s}
		sent := []string{}
		blocked := []string{}
		failed := []Args{}
		for _, id := range ids {
			if id == self {
				continue
			}
			if err := trustBlocked(t, id); err != nil {
				blocked = append(blocked, err.Error())
				failed = append(failed, Args{"id": id, "error": err.Error()})
				continue
			}
			if err := w.sendErr(id, text, a["enter"] != false); err != nil {
				failed = append(failed, Args{"id": id, "error": err.Error()})
				continue
			}
			sent = append(sent, id)
		}
		out := Args{"sent": sent, "failed": failed}
		if len(blocked) > 0 {
			out["blocked"] = blocked
		}
		return out, nil
	case "read":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		text, err := t.Read(id, int(numArg(a, "lines", 60)))
		if err != nil {
			return nil, err
		}
		return Args{"id": id, "text": text}, nil
	case "wait":
		var refs []any
		if arr, ok := a["ids"].([]any); ok {
			refs = arr
		}
		if len(refs) == 0 {
			refs = []any{a["id"]}
		}
		var ids []string
		for _, r := range refs {
			id, err := s.resolveCard(r)
			if err != nil {
				return nil, err
			}
			if err := s.need(from, id); err != nil {
				return nil, err
			}
			ids = append(ids, id)
		}
		// idle/timeout em segundos (§0); idleMs/timeoutMs aceitos de CLIs antigas
		idle := time.Duration(numArg(a, "idleMs", 5000)) * time.Millisecond
		if v, ok := a["idle"]; ok && v != nil {
			idle = time.Duration(numArg(a, "idle", 5) * float64(time.Second))
		}
		timeout := time.Duration(numArg(a, "timeoutMs", 10*60_000)) * time.Millisecond
		if v, ok := a["timeout"]; ok && v != nil {
			timeout = time.Duration(numArg(a, "timeout", 600) * float64(time.Second))
		}
		anyMode := a["mode"] == "any"
		ctx, cancelWait := context.WithCancel(context.Background())
		defer cancelWait()
		out := make(chan Args, len(ids))
		for _, id := range ids {
			go func(id string) { out <- waitOneCtx(ctx, t, s.isClaudePreset, id, idle, timeout) }(id)
		}
		results := []Args{}
		for range ids {
			results = append(results, <-out)
			if anyMode {
				cancelWait() // encerra as goroutines dos demais cards
				break
			}
		}
		return Args{"results": results}, nil
	case "link", "unlink":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		source, err := s.resolveAny(a["a"])
		if err != nil {
			return nil, err
		}
		target, err := s.resolveAny(a["b"])
		if err != nil {
			return nil, err
		}
		if cmd == "link" {
			mode := "control"
			if a["mode"] == "pipe" {
				mode = "pipe"
			}
			if err := s.makeLink(from, source, target, mode); err != nil {
				return nil, err
			}
			return Args{"source": source, "target": target, "mode": mode}, nil
		}
		if from != "" {
			if err := s.need(from, source); err != nil {
				return nil, err
			}
			if err := s.need(from, target); err != nil {
				return nil, err
			}
		}
		links.Remove(source, target)
		if s.noUI() {
			s.persist(store.RemoveEdge(s.workspace(), source, target))
		}
		s.emit(Args{"type": "unlink", "source": source, "target": target})
		return Args{"source": source, "target": target}, nil
	case "focus":
		id, err := s.resolveAny(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		s.emit(Args{"type": "focusCard", "id": id})
		return Args{"id": id}, nil
	case "note.list":
		all := notes.List(ws)
		if from == "" {
			return all, nil
		}
		out := []Args{}
		for _, n := range all {
			linked := links.NoteAccess(from, n.ID)
			if linked || a["all"] == true {
				out = append(out, noteMap(n, &linked))
			}
		}
		return out, nil
	case "note.new":
		if err := s.activeOnly(from); err != nil {
			return nil, err
		}
		title, err := str(a["title"], "title")
		if err != nil {
			return nil, err
		}
		near := from
		if a["near"] != nil && a["near"] != "" {
			if near, err = s.resolveCard(a["near"]); err != nil {
				return nil, err
			}
		}
		if near != "" {
			if err := s.need(from, near); err != nil {
				return nil, err
			}
		}
		var body *string
		if b, ok := a["body"].(string); ok {
			body = &b
		}
		slot := noteSlot(len(notes.List(ws)))
		note, err := notes.Create(ws, title, body)
		if err != nil {
			return nil, err
		}
		if n2, err := notes.Update(ws, note.ID, map[string]any{"x": slot.X, "y": slot.Y, "width": slot.W, "height": slot.H}); err == nil {
			note = n2
		}
		ev := Args{"type": "addNote", "note": note}
		if near != "" {
			ev["near"] = near
		}
		s.emit(ev)
		if near != "" {
			links.Add(near, note.ID, "control")
			if s.noUI() {
				s.persist(store.AddEdge(ws, near, note.ID, "control"))
			}
			s.emit(Args{"type": "link", "source": near, "target": note.ID, "mode": "control"})
		}
		return note, nil
	case "note.read":
		n, err := s.resolveNote(from, a["ref"], true)
		if err != nil {
			return nil, err
		}
		r, err := notes.ReadNote(ws, n.ID)
		if err != nil {
			return nil, err
		}
		return Args{"ref": n.ID, "title": n.Title, "file": n.File, "text": r.Body}, nil
	case "note.write":
		n, err := s.resolveNote(from, a["ref"], true)
		if err != nil {
			return nil, err
		}
		text, err := str(a["text"], "text")
		if err != nil {
			return nil, err
		}
		var mtime float64
		if a["append"] == true {
			mtime, err = notes.Append(ws, n.ID, text)
		} else {
			mtime, err = notes.Write(ws, n.ID, text, nil)
		}
		if err != nil {
			return nil, err
		}
		s.watch.Announce(n.ID, mtime)
		return Args{"ref": n.ID, "file": n.File}, nil
	case "note.path":
		n, err := s.resolveNote(from, a["ref"], true)
		if err != nil {
			return nil, err
		}
		return Args{"ref": n.ID, "file": n.File}, nil
	case "note.rm":
		n, err := s.resolveNote(from, a["ref"], true)
		if err != nil {
			return nil, err
		}
		if err := notes.Remove(ws, n.ID, a["file"] == true); err != nil {
			return nil, err
		}
		if s.noUI() {
			s.persist(store.RemoveEdgesOf(ws, n.ID))
		}
		s.emit(Args{"type": "removeNote", "id": n.ID})
		return Args{"ref": n.ID, "removed": true}, nil
	case "screenshot":
		f, err := str(a["file"], "file")
		if err != nil {
			return nil, err
		}
		if !strings.EqualFold(filepath.Ext(f), ".png") {
			return nil, errors.New("screenshot: o arquivo precisa ter extensão .png")
		}
		file, _ := filepath.Abs(f)
		roots := []string{os.TempDir()}
		if from != "" {
			if i, ok := t.Get(from); ok && i.Cwd != "" {
				roots = append(roots, i.Cwd)
			}
		} else if w := s.root(); w != "" {
			roots = append(roots, w)
		}
		// resolve symlinks do destino (pai real se o arquivo ainda não existe) e valida contra as raízes reais
		real := ""
		if _, lerr := os.Lstat(file); lerr == nil {
			r, err := filepath.EvalSymlinks(file)
			if err != nil {
				return nil, fmt.Errorf("screenshot: caminho inválido: %v", err)
			}
			real = r
		} else if os.IsNotExist(lerr) {
			parent, perr := filepath.EvalSymlinks(filepath.Dir(file))
			if perr != nil {
				return nil, fmt.Errorf("screenshot: pasta inválida: %v", perr)
			}
			real = filepath.Join(parent, filepath.Base(file))
		} else {
			return nil, fmt.Errorf("screenshot: caminho inválido: %v", lerr)
		}
		if !strings.EqualFold(filepath.Ext(real), ".png") {
			return nil, errors.New("screenshot: o arquivo precisa ter extensão .png")
		}
		if st, err := os.Stat(real); err == nil && st.IsDir() {
			return nil, errors.New("screenshot: o caminho é uma pasta")
		}
		inside := false
		for _, r := range roots {
			rr, err := filepath.EvalSymlinks(r)
			if err != nil {
				continue
			}
			rel, err := filepath.Rel(rr, real)
			if err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel) {
				inside = true
				break
			}
		}
		if !inside {
			return nil, fmt.Errorf("screenshot: caminho fora de %s", strings.Join(roots, " ou "))
		}
		file = real
		res, err := s.askUI("screenshot", Args{"file": file})
		if err != nil {
			return nil, err
		}
		if p, ok := res.(string); ok && p != "" {
			file = p
		}
		return Args{"file": file}, nil
	case "kill":
		id, err := s.resolveCard(a["id"])
		if err != nil {
			return nil, err
		}
		if err := s.need(from, id); err != nil {
			return nil, err
		}
		if err := t.Kill(id); err != nil {
			return nil, err
		}
		if s.noUI() {
			s.persist(store.RemoveCard(s.workspace(), id))
			pruneCardFallbacks()
		}
		s.emit(Args{"type": "removeCard", "id": id})
		return Args{"id": id, "killed": true}, nil
	}
	return nil, fmt.Errorf("comando desconhecido: %s", cmd)
}

func noteMap(n notes.NoteCard, linked *bool) Args {
	m := Args{"id": n.ID, "title": n.Title, "file": n.File, "workspace": n.Workspace, "x": n.X, "y": n.Y, "width": n.Width, "height": n.Height}
	if linked != nil {
		m["linked"] = *linked
	}
	return m
}

// uniqueTitle: acrescenta " 2", " 3"… se outro card do mesmo workspace já usa o título.
func (s *Server) uniqueTitle(t term.Manager, title string) string {
	used := map[string]bool{}
	for _, c := range t.List() {
		if !s.visible(c.ID) {
			continue
		}
		used[strings.ToLower(c.Title)] = true
	}
	out := title
	for n := 2; used[strings.ToLower(out)]; n++ {
		out = fmt.Sprintf("%s %d", title, n)
	}
	return out
}

// codedError: erro com código estável para a UI (ex.: trust|menu|permission no pty.send).
type codedError struct {
	Code string
	Msg  string
}

func (e *codedError) Error() string { return e.Msg }

// errorCode: código do erro quando ele é um codedError ("" caso contrário).
func errorCode(err error) string {
	var ce *codedError
	if errors.As(err, &ce) {
		return ce.Code
	}
	return ""
}

// trustBlocked: erro se o diálogo de confiança do Claude está na tela do card.
// O erro carrega o código (trust|menu|permission) e a mensagem real para a UI mapear.
func trustBlocked(t term.Manager, id string) error {
	text, _ := t.ReadScreen(id)
	title := id
	if info, ok := t.Get(id); ok && info.Title != "" {
		title = info.Title
	}
	if trustDialog(text) {
		return &codedError{Code: "trust", Msg: fmt.Sprintf("accept trust dialog in card %s", title)}
	}
	if line := openMenu(text); line != "" {
		return &codedError{Code: "menu", Msg: fmt.Sprintf("card %s has an open menu (%s); answer it in the card or 'colmeia key %s esc'", title, line, id)}
	}
	if q, _, ok := screenPrompt(text); ok {
		msg := fmt.Sprintf("card %s is waiting for permission", title)
		if q != "" {
			msg = fmt.Sprintf("card %s is waiting for permission (%s)", title, q)
		}
		return &codedError{Code: "permission", Msg: msg + "; answer it in the card"}
	}
	return nil
}
