package api

import (
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"colmeia/daemon/internal/store"
)

// Provider Hub (fase 2): geração de presets a partir dos modelos de cada provider.
// providers.models (só leitura) e providers.presets.set (só UI, como hibernate.set).

// providerModel: um modelo disponível de um provider, agrupado por plano do provider.
type providerModel struct {
	ID         string `json:"id"`
	Name       string `json:"name"`       // nome de exibição, nunca vazio
	Group      string `json:"group"`      // id da seção, ex.: "opencode", "opencode-go", "claude"
	GroupLabel string `json:"groupLabel"` // título da seção, ex.: "OpenCode Zen", "OpenCode Go", "Claude"
	Hint       string `json:"hint,omitempty"`
	Free       bool   `json:"free"`
	Selected   bool   `json:"selected"`
}

// Modelos estáticos por provider (opencode é descoberto em tempo de execução).
var (
	claudeModels = []string{"opus", "sonnet", "haiku", "fable"}
	codexModels  = []string{"gpt-5-codex"}
)

// ocModelsFn: opencodeModels injetável (testes não rodam o opencode real).
var ocModelsFn = opencodeModels

// Rótulo curto (não "Claude Code") e cor por provider, para o preset do Hub.
var providerShortLabel = map[string]string{
	"claude":   "Claude",
	"opencode": "opencode",
	"codex":    "Codex",
}

var providerHubColor = map[string]string{
	"claude":   "#98c379",
	"opencode": "#61afef",
	"codex":    "#56b6c2",
}

var hubSlugRe = regexp.MustCompile(`[^a-z0-9]+`)

// hubModelRe: modelo do Hub (claude/codex/opencode) é só identificador, nunca trecho de shell.
var hubModelRe = regexp.MustCompile(`^[A-Za-z0-9._:/-]+$`)

// hubSlug: id do preset a partir do modelo (mesma regra do AddUserPreset).
func hubSlug(model string) string {
	return strings.Trim(hubSlugRe.ReplaceAllString(strings.ToLower(model), "-"), "-")
}

// hubPresetID: id do preset do Hub. Claude usa prefixo próprio para não cair em removedPresets
// (claude-haiku/sonnet/opus são ids legados descartados no reload) e sobreviver ao reinício.
func hubPresetID(provider, model string) string {
	slug := hubSlug(model)
	if provider == "claude" {
		return "hub-claude-" + slug
	}
	return provider + "-" + slug
}

func knownProvider(id string) bool {
	for _, d := range providerDefs {
		if d.id == id {
			return true
		}
	}
	return false
}

// modelFree: modelo é grátis? Só opencode tem a regra; claude/codex são sempre pagos.
func modelFree(provider, model string) bool {
	if provider != "opencode" {
		return false
	}
	if strings.HasPrefix(model, "opencode/big-pickle") {
		return true
	}
	return strings.Contains(strings.ToLower(model), "free")
}

// claudeLabel: nome e dica dos aliases estáticos do Claude.
func claudeLabel(model string) (name, hint string) {
	switch model {
	case "opus":
		return "Claude Opus", "o mais capaz"
	case "sonnet":
		return "Claude Sonnet", "equilibrado"
	case "haiku":
		return "Claude Haiku", "o mais rápido"
	case "fable":
		return "Claude Fable", "para os problemas mais difíceis"
	case "default":
		return "Claude Padrão", "escolha padrão do Claude"
	}
	return prettyModelName(model), ""
}

// splitOpencode: separa provider/modelo de um id opencode (ex.: "opencode-go/deepseek-v4-pro").
func splitOpencode(model string) (pid, mid string) {
	if i := strings.IndexByte(model, '/'); i >= 0 {
		return model[:i], model[i+1:]
	}
	return "opencode", model
}

// opencodeGroupLabel: título da seção de um pid opencode.
func opencodeGroupLabel(pid string) string {
	switch pid {
	case "opencode":
		return "OpenCode Zen"
	case "opencode-go":
		return "OpenCode Go"
	}
	if n, ok := catalogProviderName(pid); ok {
		return n
	}
	return pid
}

// modelDisplay: monta o providerModel (nome, grupo, grátis, dica) de um provider+modelo.
func modelDisplay(provider, model string) providerModel {
	switch provider {
	case "claude":
		name, hint := claudeLabel(model)
		return providerModel{ID: model, Name: name, Group: "claude", GroupLabel: "Claude", Hint: hint}
	case "codex":
		name := prettyModelName(model)
		if n, _, ok := catalogModel("openai", model); ok && n != "" {
			name = n
		}
		return providerModel{ID: model, Name: name, Group: "codex", GroupLabel: "Codex"}
	case "opencode":
		pid, mid := splitOpencode(model)
		name := prettyModelName(model)
		free := modelFree(provider, model)
		if n, f, ok := catalogModel(pid, mid); ok {
			if n != "" {
				name = n
			}
			if pid == "opencode" && f {
				free = true
			}
		}
		return providerModel{ID: model, Name: name, Group: pid, GroupLabel: opencodeGroupLabel(pid), Free: free}
	}
	return providerModel{ID: model, Name: prettyModelName(model)}
}

// hubPreset monta o preset do Hub para provider+modelo (comando conforme AC5).
func hubPreset(provider, model string) store.Preset {
	id := hubPresetID(provider, model)
	var cmd string
	if provider == "claude" {
		cmd = store.WorkerCommand(model)
	} else {
		cmd = provider
		if provider == "opencode" {
			cmd += " mini"
		}
		cmd += " -m " + model
	}
	return store.Preset{
		ID:        id,
		Label:     modelDisplay(provider, model).Name,
		Command:   cmd,
		Color:     providerHubColor[provider],
		KeepShell: true,
		Tool:      provider,
		Model:     model,
		Hub:       true,
	}
}

// providersModels: modelos de um provider, com free e selected (Hub preset existente).
func (s *Server) providersModels(id string) (Args, error) {
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	var ids []string
	switch id {
	case "claude":
		ids = claudeModels
	case "opencode":
		ids = ocModelsFn()
	case "codex":
		ids = codexModels
	}
	s.mu.Lock()
	sel := map[string]bool{}
	for _, p := range s.presets {
		if p.Hub && p.Tool == id {
			sel[p.Model] = true
		}
	}
	s.mu.Unlock()
	out := make([]providerModel, 0, len(ids))
	for _, m := range ids {
		pm := modelDisplay(id, m)
		pm.Selected = sel[m]
		out = append(out, pm)
	}
	sortProviderModels(out)
	s.relabelHubPresets()
	return Args{"id": id, "models": out}, nil
}

// claudeIndex: ordem fixa dos aliases do Claude (opus, sonnet, haiku).
func claudeIndex(id string) int {
	for i, m := range claudeModels {
		if m == id {
			return i
		}
	}
	return len(claudeModels)
}

// sortProviderModels: grupos em ordem opencode, opencode-go, demais em ordem alfabética;
// dentro do grupo, grátis primeiro e depois por nome (sem caixa). Claude mantém a ordem fixa.
func sortProviderModels(models []providerModel) {
	groupOrder := func(g string) int {
		switch g {
		case "opencode":
			return 0
		case "opencode-go":
			return 1
		}
		return 2
	}
	sort.SliceStable(models, func(i, j int) bool {
		a, b := models[i], models[j]
		ao, bo := groupOrder(a.Group), groupOrder(b.Group)
		if ao != bo {
			return ao < bo
		}
		if ao == 2 && a.Group != b.Group {
			return strings.ToLower(a.Group) < strings.ToLower(b.Group)
		}
		if a.Group == "claude" {
			return claudeIndex(a.ID) < claudeIndex(b.ID)
		}
		if a.Free != b.Free {
			return a.Free // grátis primeiro
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
}

// relabelHubPresets: migra presets do Hub com rótulo no formato antigo
// ("<rótulo curto> <modelo>") para o nome de exibição. Nunca mexe em rótulos que o usuário
// editou (qualquer coisa diferente do formato antigo). Barato quando nada muda.
func (s *Server) relabelHubPresets() {
	// 1) acha os rótulos antigos sob o lock; 2) calcula os nomes FORA do lock (o catálogo pode
	// ir à rede); 3) aplica sob o lock só onde o rótulo ainda está no formato antigo.
	type item struct{ id, tool, model, old string }
	var todo []item
	s.mu.Lock()
	for _, p := range s.presets {
		if p.Hub && p.Label == providerShortLabel[p.Tool]+" "+p.Model {
			todo = append(todo, item{p.ID, p.Tool, p.Model, p.Label})
		}
	}
	s.mu.Unlock()
	if len(todo) == 0 {
		return
	}
	names := map[string]string{}
	for _, it := range todo {
		if n := modelDisplay(it.tool, it.model).Name; n != "" && n != it.old {
			names[it.id] = n
		}
	}
	if len(names) == 0 {
		return
	}
	s.mu.Lock()
	out := append([]store.Preset(nil), s.presets...) // cópia: não escreve no array de s.presets
	changed := false
	for i := range out {
		p := &out[i]
		if n, ok := names[p.ID]; ok && p.Hub && p.Label == providerShortLabel[p.Tool]+" "+p.Model {
			p.Label = n
			changed = true
		}
	}
	if !changed {
		s.mu.Unlock()
		return
	}
	list, err := store.SavePresets(store.UserMaps(out))
	if err != nil {
		s.mu.Unlock()
		return
	}
	s.presets = list
	s.mu.Unlock()
	s.emit(Args{"type": "presets", "list": list}) // fora do lock: emit pega s.mu
}

// providersPresetsSet: cria/atualiza presets do Hub para os modelos pedidos e remove os
// presets do Hub deste provider que saíram da lista. Nunca toca em presets não-Hub nem
// nos presets do Hub de outros providers.
func (s *Server) providersPresetsSet(from, id string, models []string) (Args, error) {
	if from != "" {
		return nil, errors.New("providers.presets.set: só a UI")
	}
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	if models == nil {
		return nil, errors.New("parâmetro obrigatório: models")
	}

	s.mu.Lock()
	cur := s.presets

	// ids ocupados por presets que NÃO são do Hub deste provider (não podem ser sobrescritos).
	reserved := map[string]bool{}
	for _, p := range cur {
		if p.Hub && p.Tool == id {
			continue
		}
		reserved[p.ID] = true
	}

	// modelo → preset desejado (dedupe por id, valida opencode).
	desired := map[string]store.Preset{}
	var order []string
	var skipped []string
	for _, m := range models {
		m = strings.TrimSpace(m)
		if m == "" {
			continue
		}
		if id == "opencode" {
			if err := store.ValidOpencodeModel(m); err != nil {
				skipped = append(skipped, m)
				continue
			}
		} else if !hubModelRe.MatchString(m) {
			skipped = append(skipped, m)
			continue
		}
		p := hubPreset(id, m)
		if reserved[p.ID] {
			skipped = append(skipped, m)
			continue
		}
		if _, dup := desired[p.ID]; dup {
			continue
		}
		desired[p.ID] = p
		order = append(order, p.ID)
	}

	// reconstrói a lista: presets do Hub deste provider saem/atualizam; o resto fica intacto.
	var out []store.Preset
	var removed []string
	added := map[string]bool{}
	for _, p := range cur {
		if p.Hub && p.Tool == id {
			if np, ok := desired[p.ID]; ok {
				out = append(out, np)
				added[p.ID] = true
			} else {
				removed = append(removed, p.ID)
			}
			continue
		}
		out = append(out, p)
	}
	for _, pid := range order {
		if added[pid] {
			continue
		}
		out = append(out, desired[pid])
	}

	list, err := store.SavePresets(store.UserMaps(out))
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.presets = list
	s.mu.Unlock()
	s.emit(Args{"type": "presets", "list": list}) // fora do lock: emit pega s.mu
	return Args{"presets": order, "removed": removed, "skipped": skipped}, nil
}

// providersPresetAdd: cria (ou devolve) UM preset do Hub para provider+modelo, sem mexer
// nos demais presets. Nunca sobrescreve um preset não-Hub (do usuário).
func (s *Server) providersPresetAdd(from, id, model string) (Args, error) {
	if from != "" {
		return nil, errors.New("providers.preset.add: só a UI")
	}
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	model = strings.TrimSpace(model)
	if model == "" {
		return nil, errors.New("parâmetro obrigatório: model")
	}
	if id == "opencode" {
		if err := store.ValidOpencodeModel(model); err != nil {
			return nil, err
		}
	} else if !hubModelRe.MatchString(model) {
		return nil, fmt.Errorf("modelo inválido: %s", model)
	}
	p := hubPreset(id, model)

	s.mu.Lock()
	for _, cur := range s.presets {
		if cur.ID != p.ID {
			continue
		}
		if cur.Hub && cur.Tool == id {
			// já é um preset do Hub deste provider: mantém como está.
			s.mu.Unlock()
			return Args{"preset": p.ID, "created": false}, nil
		}
		// não-Hub (do usuário): não sobrescreve.
		s.mu.Unlock()
		if cur.Tool == id && cur.Model == model {
			return Args{"preset": cur.ID, "created": false}, nil
		}
		return nil, errors.New("já existe um agente com esse id")
	}
	out := append(append([]store.Preset(nil), s.presets...), p) // cópia: não escreve no array de s.presets
	list, err := store.SavePresets(store.UserMaps(out))
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.presets = list
	s.mu.Unlock()
	s.emit(Args{"type": "presets", "list": list}) // fora do lock: emit pega s.mu
	return Args{"preset": p.ID, "created": true}, nil
}
