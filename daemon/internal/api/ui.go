package api

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/links"
	"colmeia/daemon/internal/notes"
	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
	"colmeia/daemon/internal/usage"
)

// daReplyRe: respostas de Device Attributes (ESC[?…c / ESC[>…c).
var daReplyRe = regexp.MustCompile(`\x1b\[[?>][0-9;]*c`)

// ptyListScreen: última classificação da tela por card; evita ReadScreen em todo poll sem saída nova.
type ptyListScreen struct {
	created    time.Time
	lastActive time.Time
	kind       string
}

var (
	ptyListMu    sync.Mutex
	ptyListCache = map[*Server]map[string]ptyListScreen{}
)

// handle: ui.* só para conexões anexadas; o resto passa por caller + comandos do CLI.
func (s *Server) handle(c *conn, cmd string, a Args) (any, error) {
	switch {
	case cmd == "ui.attach":
		return s.attach(c, a)
	case cmd == "ui.reply":
		if !c.ui.Load() {
			return nil, errors.New("ui.reply: conexão não anexada")
		}
		return nil, s.uiReply(c, a)
	case strings.Contains(cmd, ".") && c.ui.Load() && s.isUICmd(cmd):
		return s.handleUI(cmd, a)
	}
	from, err := s.caller(c, a)
	if err != nil {
		return nil, err
	}
	return s.handleCLI(from, cmd, a)
}

func (s *Server) isUICmd(cmd string) bool {
	switch cmd {
	case "note.list", "note.new", "note.read", "note.write", "note.path", "note.rm":
		return false
	}
	return true
}

func (s *Server) attach(c *conn, a Args) (any, error) {
	// M1: Electron iniciado de dentro de um card (dev) é descendente do daemon; o segredo vale como prova.
	// Só rejeita órfão sem card? Também aceita: quem tem o segredo (mesmo uid) já controla tudo.
	sec, _ := a["secret"].(string)
	if sec == "" || !auth.CheckSecret(sec) {
		return nil, errors.New("ui.attach: segredo inválido")
	}
	s.mu.Lock()
	if v, _ := a["appVersion"].(string); v != "" {
		s.cfg.AppVersion = v // daemon reaproveitado após update do app
	}
	added := false
	if !c.ui.Load() {
		c.ui.Store(true)
		s.uis = append(s.uis, c)
		s.focused, s.focusAt = nil, time.Time{} // nova UI: foco desconhecido até o primeiro card.focus
		added = true
	}
	s.mu.Unlock()
	if added {
		s.uiAttached()
	}
	log.Printf("ui.attach (origem=%d)", c.origin)
	go s.prune() // M8: sessões fora de qualquer workspace morrem (após responder)
	h, _ := os.UserHomeDir()
	return Args{"socketPath": s.cfg.SockPath, "presetsPath": store.PresetsPath(), "home": h, "cliDir": s.cfg.CliDir, "docsDir": s.cfg.DocsDir}, nil
}

func (s *Server) uiReply(c *conn, a Args) error {
	rid, _ := a["rid"].(string)
	s.mu.Lock()
	p := s.pendingUI[rid]
	delete(s.pendingUI, rid)
	s.mu.Unlock()
	if p == nil {
		return errors.New("ui.reply: rid desconhecido")
	}
	r := reply{ok: a["ok"] == true, result: a["result"]}
	if e, ok := a["error"].(string); ok {
		r.err = e
	}
	if !r.ok && r.err == "" {
		r.err = "falha na UI"
	}
	p.ch <- r
	return nil
}

func decode(v any, out any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, out)
}

func (s *Server) handleUI(cmd string, a Args) (any, error) {
	t := term.Manager(waker{s.cfg.Term, s})
	id, _ := a["id"].(string)
	ws, _ := a["ws"].(string)
	switch cmd {
	case "ws.root.get", "ws.root.set":
		return s.wsRootCmd("", cmd, a)
	case "card.hibernate", "card.wake", "hibernate.get", "hibernate.set":
		return s.hibernateCmd("", cmd, a)
	case "daemon.keep.get", "daemon.keep.set", "daemon.keep.session":
		return s.keepCmd("", cmd, a)
	case "daemon.quit":
		return s.quitCmd()
	case "card.focus":
		s.cardFocus(a)
		return nil, nil
	case "pty.ensure":
		var in spawnIn
		if err := decode(a["req"], &in); err != nil || in.ID == "" {
			return nil, errors.New("parâmetro obrigatório: req")
		}
		if err := s.checkPresetModel(in.Preset, in.Model); err != nil {
			return nil, err
		}
		s.mu.Lock()
		if m := strings.TrimSpace(in.Model); m != "" {
			s.cardModel[in.ID] = m
		}
		if e := strings.TrimSpace(in.Effort); e != "" {
			s.cardEffort[in.ID] = e
		}
		in.NewCard = s.newCards[in.ID]
		if in.NewCard {
			delete(s.newCards, in.ID)
		}
		s.mu.Unlock()
		// pty vivo (e não obsoleto): só anexa, sem remontar comando/servidor/sessão a cada remount
		req := term.SpawnReq{ID: in.ID, Cols: in.Cols, Rows: in.Rows}
		warning := ""
		if cur, ok := t.Get(in.ID); !ok || !cur.Alive || (in.FreshBefore > 0 && cur.Created.Before(time.UnixMilli(in.FreshBefore))) {
			req, warning = s.buildSpawnWarn(in)
		} else if in.FreshBefore > 0 {
			req.FreshBefore = time.UnixMilli(in.FreshBefore)
		}
		replay, info, err := t.Ensure(req)
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		s.attachAt[in.ID] = time.Now()
		if info.Alive && time.Since(info.Created) < time.Minute {
			s.seedBaseLater(in.ID)
		}
		if _, ok := s.cardWs[in.ID]; !ok {
			s.cardWs[in.ID] = s.curWs
		}
		s.mu.Unlock()
		res := Args{"replay": stripTermQueries(replay), "offset": info.Offset, "info": toCard(info)}
		if warning != "" {
			res["warning"] = warning
		}
		return res, nil
	case "pty.restart":
		// remonta o comando: a sessão do agente pode já existir (--session-id → --resume)
		model, _ := a["model"].(string)
		model = strings.TrimSpace(model)
		effort, _ := a["effort"].(string)
		effort = strings.TrimSpace(effort)
		if model != "" && !modelOK.MatchString(model) {
			return nil, errors.New("modelo inválido")
		}
		if effort != "" && !validEffort(effort) {
			return nil, errors.New("esforço inválido")
		}
		if info, ok := t.Get(id); ok && info.Preset != "" {
			if err := s.checkPresetModel(info.Preset, model); err != nil {
				return nil, err
			}
			// preserva o modelo/esforço atuais quando o restart não pede troca
			if model == "" {
				s.mu.Lock()
				model = s.cardModel[id]
				s.mu.Unlock()
				if model == "" {
					model = store.CardModel(id)
				}
			}
			if effort == "" {
				s.mu.Lock()
				effort = s.cardEffort[id]
				s.mu.Unlock()
				if effort == "" {
					effort = store.CardEffort(id)
				}
			}
			req, warning := s.buildSpawnWarn(spawnIn{ID: id, Preset: info.Preset, Title: info.Title, Cwd: info.Cwd, Model: model, Effort: effort})
			if err := t.RestartWith(req); err != nil {
				return nil, err
			}
			s.mu.Lock()
			if model != "" {
				s.cardModel[id] = model
			}
			if effort != "" {
				s.cardEffort[id] = effort
			}
			s.mu.Unlock()
			if warning != "" {
				return Args{"warning": warning}, nil
			}
			return nil, nil
		}
		return nil, t.Restart(id)
	case "pty.write":
		data, _ := a["data"].(string)
		// causa do `[?1;2c` no prompt: o xterm.js do renderer responde ao DA (ESC[c) que o shell
		// emitiu no boot (ao anexar/replay) e a resposta cai na entrada do shell. Nos primeiros
		// segundos do card, descarta só respostas DA (nunca CPR/DSR, que os TUIs precisam).
		// (vale também logo após cada attach/replay: o histórico reenvia o ESC[c do boot)
		s.mu.Lock()
		at := s.attachAt[id]
		s.mu.Unlock()
		if info, ok := t.Get(id); (ok && !info.Created.IsZero() && time.Since(info.Created) < 8*time.Second) || (!at.IsZero() && time.Since(at) < 8*time.Second) {
			data = daReplyRe.ReplaceAllString(data, "")
		}
		if data == "" {
			return nil, nil
		}
		s.mu.Lock()
		_, queued := s.wq[id] // ainda drenando: nova entrada entra na fila (ordem)
		s.mu.Unlock()
		if info, ok := s.cfg.Term.Get(id); queued || (ok && info.Hibernated) {
			s.queueWrite(id, []byte(data)) // acorda fora da fila ordenada da conexão
			return nil, nil
		}
		if err := t.Write(id, []byte(data)); err != nil {
			return nil, err
		}
		return nil, nil
	case "pty.resize":
		t.Resize(id, int(numArg(a, "cols", 0)), int(numArg(a, "rows", 0)))
		return nil, nil
	case "pty.kill":
		if err := t.Kill(id); err != nil {
			return nil, err
		}
		return nil, nil
	case "pty.detachAll":
		for _, i := range t.List() {
			t.Detach(i.ID)
		}
		return nil, nil
	case "pty.killAll":
		var wg sync.WaitGroup
		ids, _ := a["\x00ids"].([]string)
		for _, id := range ids {
			wg.Add(1)
			go func(id string) { defer wg.Done(); _ = t.Kill(id) }(id)
		}
		wg.Wait()
		return nil, nil
	case "pty.setMeta":
		var p struct {
			Title *string `json:"title"`
		}
		if err := decode(a["patch"], &p); err != nil {
			return nil, errors.New("pty.setMeta: título inválido")
		}
		if p.Title != nil {
			t.SetMeta(id, *p.Title)
		}
		return nil, nil
	case "pty.send":
		text, _ := a["text"].(string)
		ids := []string{}
		if arr, ok := a["ids"].([]any); ok {
			for _, v := range arr {
				if x, ok := v.(string); ok {
					ids = append(ids, x)
				}
			}
		}
		// como o send/broadcast da CLI: não digita texto+Enter em cima de diálogo de confiança/menu aberto.
		// Lote: card bloqueado não derruba os saudáveis; devolve enviados e bloqueados por id.
		w := waker{s.cfg.Term, s}
		sent := []string{}
		blocked := []Args{}
		for _, x := range ids {
			info, found := t.Get(x)
			if !found || !info.Alive && !info.Hibernated {
				blocked = append(blocked, Args{"id": x, "error": "card encerrado"})
				continue
			}
			if info.Hibernated {
				go func(id string) { _ = w.sendErr(id, text, true) }(x) // acorda em segundo plano; não trava a conexão
				sent = append(sent, x)
				continue
			}
			if err := trustBlocked(t, x); err != nil {
				entry := Args{"id": x, "error": err.Error()}
				if code := errorCode(err); code != "" {
					entry["code"] = code
				}
				blocked = append(blocked, entry)
				continue
			}
			if err := w.sendErr(x, text, true); err != nil {
				entry := Args{"id": x, "error": err.Error()}
				if code := errorCode(err); code != "" {
					entry["code"] = code
				}
				blocked = append(blocked, entry)
				continue
			}
			sent = append(sent, x)
		}
		return Args{"sent": sent, "blocked": blocked}, nil
	case "pty.list":
		infos := s.visibleInfos(false)
		out := make([]cardInfo, 0, len(infos))
		ptyListMu.Lock()
		defer ptyListMu.Unlock()
		cache := ptyListCache[s]
		if cache == nil {
			cache = map[string]ptyListScreen{}
			ptyListCache[s] = cache
		}
		seen := make(map[string]bool, len(infos))
		for _, i := range infos {
			c := toCard(i)
			if i.Alive && !i.Hibernated {
				seen[i.ID] = true
				e, ok := cache[i.ID]
				// só relê a tela quando o card nasceu de novo ou teve saída/entrada nova
				if !ok || !e.created.Equal(i.Created) || !e.lastActive.Equal(i.LastActive) {
					kind := ""
					if screen, err := t.ReadScreen(i.ID); err == nil {
						if trustDialog(screen) {
							kind = "trust"
						} else if openMenu(screen) != "" {
							kind = "menu"
						} else if _, _, ok := screenPrompt(screen); ok {
							kind = "permission"
						}
					}
					e = ptyListScreen{created: i.Created, lastActive: i.LastActive, kind: kind}
					cache[i.ID] = e
				}
				if e.kind != "" {
					c.Waiting, c.WaitingKind = true, e.kind
				}
			} else {
				delete(cache, i.ID)
			}
			out = append(out, c)
		}
		for id := range cache {
			if !seen[id] {
				delete(cache, id)
			}
		}
		return out, nil
	case "app.newId":
		id, err := newCardID()
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		if s.newCards == nil {
			s.newCards = map[string]bool{}
		}
		s.newCards[id] = true
		s.mu.Unlock()
		return id, nil
	case "app.flush":
		t.FlushAll()
		return nil, nil
	case "opencode.models":
		return opencodeModels(), nil
	case "presets.get":
		s.mu.Lock()
		p := store.LoadPresets()
		s.presets = p
		s.mu.Unlock()
		return p, nil
	case "presets.save":
		var list []map[string]any
		if err := decode(a["list"], &list); err != nil || list == nil {
			return nil, errors.New("lista de agentes inválida")
		}
		p, err := store.SavePresets(list)
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		s.presets = p
		s.mu.Unlock()
		return p, nil
	case "ws.list":
		return store.ListWorkspaces(), nil
	case "ws.load":
		name, _ := a["name"].(string)
		isNew := !store.WorkspaceExists(name)
		w := store.LoadWorkspace(name)
		s.mu.Lock()
		s.curCwd, s.curWs = store.WorkspaceRoot(w), store.WorkspaceName(w)
		cur := s.curWs
		s.mu.Unlock()
		s.syncCards(cur, w)
		if isNew {
			seedNotes(w)
		}
		links.SetEdges(links.FromStore(store.EdgesOf(w)))
		s.watch.Watch(cur)
		return w, nil
	case "ws.save":
		w, ok := a["ws"].(map[string]any)
		if !ok {
			return nil, errors.New("parâmetro obrigatório: ws")
		}
		s.mu.Lock()
		s.curCwd = store.WorkspaceRoot(w)
		s.curWs = store.WorkspaceName(w)
		cur := s.curWs
		s.mu.Unlock()
		s.syncCards(cur, w)
		if err := store.SaveWorkspace(w); err != nil {
			return nil, err
		}
		pruneCardFallbacks()
		s.watch.Watch(cur)
		return nil, nil
	case "ws.delete":
		name, _ := a["name"].(string)
		if name == "" {
			return nil, errors.New("parâmetro obrigatório: name")
		}
		s.mu.Lock()
		var killIDs []string
		for id, w := range s.cardWs {
			if w == name {
				killIDs = append(killIDs, id)
			}
		}
		wasCur := s.curWs == name
		s.mu.Unlock()
		if err := store.DeleteWorkspace(name); err != nil {
			return nil, err
		}
		notes.DeleteWorkspace(name)
		pruneCardFallbacks()
		s.mu.Lock()
		for _, id := range killIDs {
			delete(s.cardWs, id)
		}
		s.mu.Unlock()
		for _, id := range killIDs {
			_ = t.Kill(id)
		}
		if wasCur { // o workspace ativo sumiu: passa para outro (ou o padrão)
			next := ""
			if names := store.ListWorkspaces(); len(names) > 0 {
				next = names[0]
			}
			w := store.LoadWorkspace(next)
			s.mu.Lock()
			s.curWs, s.curCwd = store.WorkspaceName(w), store.WorkspaceRoot(w)
			cur := s.curWs
			s.mu.Unlock()
			s.syncCards(cur, w)
			links.SetEdges(links.FromStore(store.EdgesOf(w)))
			s.watch.Watch(cur)
		}
		return nil, nil
	case "ws.rename":
		from, _ := a["from"].(string)
		to, _ := a["to"].(string)
		name, err := store.RenameWorkspace(from, to)
		if err != nil {
			return nil, err
		}
		notes.RenameWorkspace(from, name)
		s.mu.Lock()
		renamed := s.curWs == from
		if renamed {
			s.curWs = name
		}
		for id, w := range s.cardWs { // L2
			if w == from {
				s.cardWs[id] = name
			}
		}
		s.mu.Unlock()
		if renamed {
			s.watch.Watch(name)
		}
		return name, nil
	case "links.set":
		var list []links.Edge
		if v, ok := a["edges"]; ok && v != nil {
			if err := decode(v, &list); err != nil {
				return nil, errors.New("links.set: arestas inválidas")
			}
		}
		s.edges.Set(s.cfg.Term, s.workspace(), list)
		return nil, nil
	case "notes.list":
		return notes.List(ws), nil
	case "notes.create":
		title, _ := a["title"].(string)
		return notes.Create(ws, title, nil)
	case "notes.update":
		patch, _ := a["patch"].(map[string]any)
		return notes.Update(ws, id, patch)
	case "notes.remove":
		return nil, notes.Remove(ws, id, a["deleteFile"] == true)
	case "notes.read":
		ref, _ := a["ref"].(string)
		r, err := notes.ReadNote(ws, ref)
		if err != nil {
			return nil, err
		}
		if n, ok := notes.Get(ws, ref); ok {
			s.watch.MarkSeen(n.ID, r.Mtime)
		}
		return r, nil
	case "notes.write":
		ref, _ := a["ref"].(string)
		text, _ := a["text"].(string)
		var base *float64
		if f, ok := a["baseMtime"].(float64); ok {
			base = &f
		}
		m, err := notes.Write(ws, ref, text, base)
		if err != nil {
			return nil, err
		}
		if n, ok := notes.Get(ws, ref); ok {
			s.watch.MarkSeen(n.ID, m) // escrita do próprio renderer: sem note-changed
		}
		return Args{"mtime": m}, nil
	case "notes.root":
		return notes.Root(), nil
	case "notes.closed":
		return notes.Closed(ws), nil
	case "notes.reopen":
		file, _ := a["file"].(string)
		return notes.Reopen(ws, file)
	case "notes.dir":
		return notes.NoteDir(ws), nil
	case "notes.vault":
		return Args{"dir": notes.NoteDir(ws), "vault": notes.ObsidianVault()}, nil
	case "ws.live":
		s.mu.Lock()
		counts := map[string]int{}
		for _, i := range s.cfg.Term.List() {
			if !i.Alive || i.Hibernated {
				continue
			}
			w := s.cardWs[i.ID]
			if w == "" {
				w = s.curWs
			}
			counts[w]++
		}
		s.mu.Unlock()
		return counts, nil
	case "ws.policy":
		name, _ := a["name"].(string)
		if v, ok := a["set"].(string); ok {
			if err := store.SetPolicy(name, v); err != nil {
				return nil, err
			}
		}
		return store.GetPolicy(name), nil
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
		return s.providersPresetsSet("", id, models)
	case "providers.preset.add":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		model, _ := a["model"].(string)
		return s.providersPresetAdd("", id, model)
	case "providers.key.status":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		return s.providersKeyStatus(id)
	case "providers.key.set":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		key, _ := a["key"].(string)
		return s.providersKeySet("", id, key)
	case "providers.key.rm":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		return s.providersKeyRm("", id)
	case "providers.key.inject":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		on, _ := a["on"].(bool)
		return s.providersKeyInject("", id, on)
	case "usage.get":
		return usage.GetReport(), nil
	case "usage.setSettings":
		st, _ := a["s"].(map[string]any)
		return usage.SetSettings(st), nil
	}
	return nil, errors.New("comando desconhecido: " + cmd)
}

// syncCards: cards do workspace ws passam a pertencer a ele (H2).
func (s *Server) syncCards(ws string, w map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, n := range s.cardWs {
		if n == ws {
			delete(s.cardWs, id)
		}
	}
	for _, id := range store.CardIDsOf(w) {
		s.cardWs[id] = ws
	}
}

// prune: M8 — mata/limpa sessões que não estão em nenhum workspace.
func (s *Server) prune() { s.cfg.Term.Prune(store.AllCardIDs()) }
