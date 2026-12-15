package api

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/keyring"
	"colmeia/daemon/internal/store"
)

// Provider Hub (fase 3): chaves de API no cofre do sistema. O segredo nunca passa por
// disco do Colmeia, log, evento ou resposta — só a forma mascarada. Todos os comandos
// providers.key.* são SÓ da UI (rejeitam from != "", como hibernate.set).

// Dependências injetáveis (testes nunca tocam o cofre nem a rede reais).
var (
	krSet    = keyring.Set
	krGet    = keyring.Get
	krDelete = keyring.Delete
	krAvail  = keyring.Available

	// providerKeyValidate: valida a chave com uma chamada barata ao provedor.
	providerKeyValidate = validateProviderKeyHTTP

	// providerKeyBaseURL: endpoints de validação (injetável p/ httptest nos testes).
	providerKeyBaseURL = map[string]string{
		"claude": "https://api.anthropic.com",
		"codex":  "https://api.openai.com",
	}
)

// providerKeyEnvNames: variável de ambiente que recebe a chave de cada provider.
var providerKeyEnvNames = map[string]string{
	"claude": "ANTHROPIC_API_KEY",
	"codex":  "OPENAI_API_KEY",
}

// keyName: nome do segredo no cofre (instância + provider).
func keyName(providerID string) string {
	return auth.Instance() + ":provider-key:" + providerID
}

// maskKey: forma mascarada da chave (primeiros 7 + … + últimos 4; <16: … + últimos 2).
func maskKey(key string) string {
	r := []rune(key)
	if len(r) < 16 {
		if len(r) <= 2 {
			return "…" + string(r)
		}
		return "…" + string(r[len(r)-2:])
	}
	return string(r[:7]) + "…" + string(r[len(r)-4:])
}

// sanitizeKeyErr: garante que nenhum erro ecoe a chave (troca por mascarada).
func sanitizeKeyErr(err error, key string) error {
	if err == nil || key == "" {
		return err
	}
	msg := err.Error()
	if strings.Contains(msg, key) {
		msg = strings.ReplaceAll(msg, key, maskKey(key))
	}
	return errors.New(msg)
}

// validateProviderKeyHTTP: uma chamada GET barata (10 s) para confirmar a chave.
func validateProviderKeyHTTP(provider, key string) error {
	base, ok := providerKeyBaseURL[provider]
	if !ok {
		return fmt.Errorf("provider sem validação de chave: %s", provider)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	req, err := http.NewRequest(http.MethodGet, base+"/v1/models", nil)
	if err != nil {
		return err
	}
	switch provider {
	case "claude":
		req.Header.Set("x-api-key", key)
		req.Header.Set("anthropic-version", "2023-06-01")
	case "codex":
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("sem conexão para validar a chave")
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusUnauthorized, http.StatusForbidden:
		return errors.New("chave recusada pelo provedor")
	default:
		return fmt.Errorf("falha ao validar (HTTP %d)", resp.StatusCode)
	}
}

// providersKeyStatus: { id, supported, available, saved, masked, inject }.
func (s *Server) providersKeyStatus(id string) (Args, error) {
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	supported := id == "claude" || id == "codex"
	available := krAvail()
	saved := false
	masked := ""
	inject := false
	if supported {
		inject = store.ProviderKeyInject(id)
		if available {
			if k, err := krGet(keyName(id)); err == nil {
				saved = true
				masked = maskKey(k)
			}
		}
	}
	return Args{"id": id, "supported": supported, "available": available, "saved": saved, "masked": masked, "inject": inject}, nil
}

// providersKeySet: valida (uma chamada barata) e grava no cofre. Só a UI.
func (s *Server) providersKeySet(from, id, key string) (Args, error) {
	if from != "" {
		return nil, errors.New("providers.key.set: só a UI")
	}
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	if id != "claude" && id != "codex" {
		return nil, errors.New("este provider não usa chave gerenciada pelo Colmeia")
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return nil, errors.New("parâmetro obrigatório: key")
	}
	if strings.ContainsFunc(key, unicode.IsSpace) {
		return nil, errors.New("a chave não pode conter espaços ou quebras de linha")
	}
	if err := providerKeyValidate(id, key); err != nil {
		return nil, sanitizeKeyErr(err, key)
	}
	if err := krSet(keyName(id), key); err != nil {
		return nil, err
	}
	s.emitProvidersChanged()
	return Args{"saved": true, "masked": maskKey(key)}, nil
}

// providersKeyRm: apaga do cofre e desliga a injeção. Só a UI.
func (s *Server) providersKeyRm(from, id string) (Args, error) {
	if from != "" {
		return nil, errors.New("providers.key.rm: só a UI")
	}
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	if id != "claude" && id != "codex" {
		return nil, errors.New("este provider não usa chave gerenciada pelo Colmeia")
	}
	if err := krDelete(keyName(id)); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return nil, err
	}
	_ = store.SetProviderKeyInject(id, false)
	s.emitProvidersChanged()
	return Args{"saved": false}, nil
}

// providersKeyInject: liga/desliga a injeção da chave nos cards novos (flag não secreta).
func (s *Server) providersKeyInject(from, id string, on bool) (Args, error) {
	if from != "" {
		return nil, errors.New("providers.key.inject: só a UI")
	}
	if !knownProvider(id) {
		return nil, fmt.Errorf("provider desconhecido: %s", id)
	}
	if id != "claude" && id != "codex" {
		return nil, errors.New("este provider não usa chave gerenciada pelo Colmeia")
	}
	if on {
		if _, err := krGet(keyName(id)); err != nil {
			return nil, errors.New("nenhuma chave salva para este provider")
		}
	}
	if err := store.SetProviderKeyInject(id, on); err != nil {
		return nil, err
	}
	return Args{"id": id, "inject": on}, nil
}

// providerKeyEnv: env extra com a chave do provider para cards novos (injeção opt-in).
// Vazio quando a flag está desligada ou não há chave no cofre.
func providerKeyEnv(tool string) map[string]string {
	if tool != "claude" && tool != "codex" {
		return nil
	}
	if !store.ProviderKeyInject(tool) {
		return nil
	}
	k, err := krGet(keyName(tool))
	if err != nil {
		log.Printf("chave do %s indisponível", tool)
		return nil
	}
	return map[string]string{providerKeyEnvNames[tool]: k}
}

// emitProvidersChanged: avisa as UIs que o estado de providers mudou (mantém a lista atual).
func (s *Server) emitProvidersChanged() {
	ev := Args{"ev": "providers.changed"}
	if list := providersLoaded(); list != nil {
		ev["providers"] = list
	}
	s.broadcastUI(ev)
}
