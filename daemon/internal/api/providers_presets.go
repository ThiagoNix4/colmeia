package api

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"colmeia/daemon/internal/store"
)

// Provider Hub (fase 2): geração de presets a partir dos modelos de cada provider.
// providers.models (só leitura) e providers.presets.set (só UI, como hibernate.set).

// providerModel: um modelo disponível de um provider.
type providerModel struct {
	ID       string `json:"id"`
	Free     bool   `json:"free"`
	Selected bool   `json:"selected"`
}

// Modelos estáticos por provider (opencode é descoberto em tempo de execução).
var (
	claudeModels = []string{"opus", "sonnet", "haiku"}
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

// hubSlug: id do preset a partir do modelo (mesma regra do AddUserPreset).
func hubSlug(model string) string {
	return strings.Trim(hubSlugRe.ReplaceAllString(strings.ToLower(model), "-"), "-")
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

// hubPreset monta o preset do Hub para provider+modelo (comando conforme AC5).
func hubPreset(provider, model string) store.Preset {
	id := provider + "-" + hubSlug(model)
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
		Label:     providerShortLabel[provider] + " " + model,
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
		out = append(out, providerModel{ID: m, Free: modelFree(id, m), Selected: sel[m]})
	}
	return Args{"id": id, "models": out}, nil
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
