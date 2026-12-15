package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"colmeia/daemon/internal/keyring"
	"colmeia/daemon/internal/store"
)

// fakeKeyring: cofre em memória (mapa), para nunca tocar o cofre real nos testes.
type fakeKeyring struct {
	m map[string]string
}

func newFakeKeyring() *fakeKeyring { return &fakeKeyring{m: map[string]string{}} }

func (f *fakeKeyring) set(name, secret string) error { f.m[name] = secret; return nil }
func (f *fakeKeyring) get(name string) (string, error) {
	if s, ok := f.m[name]; ok {
		return s, nil
	}
	return "", keyring.ErrNotFound
}
func (f *fakeKeyring) del(name string) error { delete(f.m, name); return nil }

// resetKeys instala o cofre fake e um validador que aceita tudo; devolve o cofre fake.
func resetKeys(t *testing.T) *fakeKeyring {
	t.Helper()
	fk := newFakeKeyring()
	oldSet, oldGet, oldDel, oldAvail := krSet, krGet, krDelete, krAvail
	oldValidate := providerKeyValidate
	krSet, krGet, krDelete, krAvail = fk.set, fk.get, fk.del, func() bool { return true }
	providerKeyValidate = func(provider, key string) error { return nil }
	t.Cleanup(func() {
		krSet, krGet, krDelete, krAvail = oldSet, oldGet, oldDel, oldAvail
		providerKeyValidate = oldValidate
	})
	return fk
}

func TestKeySetValid(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)
	key := "sk-ant-api03-abcdefgh1234567890abcd"
	r, err := s.providersKeySet("", "claude", key)
	if err != nil {
		t.Fatal(err)
	}
	if r["saved"] != true {
		t.Fatalf("saved = %v", r["saved"])
	}
	if r["masked"] != maskKey(key) {
		t.Fatalf("masked = %v", r["masked"])
	}
	if strings.Contains(fmt.Sprintf("%v", r), key) {
		t.Fatal("resposta contém a chave crua")
	}
	if got, _ := fk.get(keyName("claude")); got != key {
		t.Fatalf("cofre = %q", got)
	}
}

func TestKeySetRejectedSanitizesKey(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)
	key := "chave-invalida-1234567890"
	providerKeyValidate = func(provider, k string) error {
		return fmt.Errorf("provedor recusou %s", k)
	}
	_, err := s.providersKeySet("", "claude", key)
	if err == nil {
		t.Fatal("esperava erro")
	}
	if strings.Contains(err.Error(), key) {
		t.Fatalf("erro ecoa a chave: %v", err)
	}
	if !strings.Contains(err.Error(), maskKey(key)) {
		t.Fatalf("erro deveria mascarar a chave: %v", err)
	}
	if _, ok := fk.m[keyName("claude")]; ok {
		t.Fatal("chave recusada não pode ser gravada")
	}
}

func TestKeySetNetworkErrorNotSaved(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)
	key := "sk-ant-api03-abcdefgh1234567890abcd"
	providerKeyValidate = func(provider, k string) error {
		return errors.New("sem conexão para validar a chave")
	}
	_, err := s.providersKeySet("", "claude", key)
	if err == nil || err.Error() != "sem conexão para validar a chave" {
		t.Fatalf("err = %v", err)
	}
	if _, ok := fk.m[keyName("claude")]; ok {
		t.Fatal("sem conexão não pode gravar")
	}
}

func TestKeyCmdsRejectFrom(t *testing.T) {
	s := newProviderServer(t)
	resetKeys(t)
	if _, err := s.providersKeySet("card-1", "claude", "sk-ant-1234"); err == nil {
		t.Fatal("set de card deveria ser rejeitado")
	}
	if _, err := s.providersKeyRm("card-1", "claude"); err == nil {
		t.Fatal("rm de card deveria ser rejeitado")
	}
	if _, err := s.providersKeyInject("card-1", "claude", true); err == nil {
		t.Fatal("inject de card deveria ser rejeitado")
	}
}

func TestKeyCmdsAbsentFromCLI(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.handleCLI("", "providers.key.status", Args{"id": "claude"}); err == nil {
		t.Fatal("providers.key.status não pode estar no CLI")
	}
	if _, err := s.handleCLI("", "providers.key.set", Args{"id": "claude", "key": "x"}); err == nil {
		t.Fatal("providers.key.set não pode estar no CLI")
	}
}

func TestKeyInjectAndEnv(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)

	// sem chave salva: recusa ligar
	if _, err := s.providersKeyInject("", "claude", true); err == nil {
		t.Fatal("inject sem chave deveria dar erro")
	}

	// salva e liga → env do card recebe a chave
	key := "sk-ant-api03-abcdefgh1234567890abcd"
	fk.set(keyName("claude"), key)
	if _, err := s.providersKeyInject("", "claude", true); err != nil {
		t.Fatal(err)
	}
	if !store.ProviderKeyInject("claude") {
		t.Fatal("flag deveria estar ligada")
	}
	if got := providerKeyEnv("claude"); got == nil || got["ANTHROPIC_API_KEY"] != key {
		t.Fatalf("env claude = %v", got)
	}

	// codex → OPENAI_API_KEY
	fk.set(keyName("codex"), "sk-openai-1234")
	if _, err := s.providersKeyInject("", "codex", true); err != nil {
		t.Fatal(err)
	}
	if got := providerKeyEnv("codex"); got == nil || got["OPENAI_API_KEY"] != "sk-openai-1234" {
		t.Fatalf("env codex = %v", got)
	}

	// desliga → env ausente
	if _, err := s.providersKeyInject("", "claude", false); err != nil {
		t.Fatal(err)
	}
	if providerKeyEnv("claude") != nil {
		t.Fatal("inject off deveria não injetar")
	}

	// opencode não tem chave gerenciada
	if got := providerKeyEnv("opencode"); got != nil {
		t.Fatalf("opencode não deveria injetar: %v", got)
	}
}

func TestKeyRm(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)
	fk.set(keyName("claude"), "sk-ant-api03-abcdefgh1234567890abcd")
	if _, err := s.providersKeyInject("", "claude", true); err != nil {
		t.Fatal(err)
	}
	r, err := s.providersKeyRm("", "claude")
	if err != nil {
		t.Fatal(err)
	}
	if r["saved"] != false {
		t.Fatalf("saved = %v", r["saved"])
	}
	if _, ok := fk.m[keyName("claude")]; ok {
		t.Fatal("cofre deveria estar vazio")
	}
	if store.ProviderKeyInject("claude") {
		t.Fatal("inject deveria estar desligado")
	}
}

func TestKeyStatus(t *testing.T) {
	s := newProviderServer(t)
	fk := resetKeys(t)
	key := "sk-ant-api03-abcdefgh1234567890abcd"
	fk.set(keyName("claude"), key)

	st, err := s.providersKeyStatus("claude")
	if err != nil {
		t.Fatal(err)
	}
	if st["supported"] != true || st["available"] != true || st["saved"] != true {
		t.Fatalf("status = %v", st)
	}
	if st["masked"] != maskKey(key) {
		t.Fatalf("masked = %v", st["masked"])
	}
	if strings.Contains(fmt.Sprintf("%v", st), key) {
		t.Fatal("status contém a chave crua")
	}

	// opencode: sem chave gerenciada
	oc, err := s.providersKeyStatus("opencode")
	if err != nil {
		t.Fatal(err)
	}
	if oc["supported"] != false || oc["saved"] != false {
		t.Fatalf("opencode status = %v", oc)
	}
}

func TestMaskKey(t *testing.T) {
	if got := maskKey("sk-ant-api03-abcdefgh1234567890abcd"); got != "sk-ant-…abcd" {
		t.Fatalf("mask longa = %q", got)
	}
	if got := maskKey("abc123"); got != "…23" {
		t.Fatalf("mask curta = %q", got)
	}
}

// TestValidateProviderKeyHTTP exercita a validação real com servidor httptest (sem rede).
func TestValidateProviderKeyHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			w.WriteHeader(404)
			return
		}
		switch {
		case r.Header.Get("x-api-key") == "boa" || r.Header.Get("Authorization") == "Bearer boa":
			w.WriteHeader(200)
		case r.Header.Get("x-api-key") == "ruim" || r.Header.Get("Authorization") == "Bearer ruim":
			w.WriteHeader(401)
		default:
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()

	old := providerKeyBaseURL
	providerKeyBaseURL = map[string]string{"claude": srv.URL, "codex": srv.URL}
	defer func() { providerKeyBaseURL = old }()

	if err := validateProviderKeyHTTP("claude", "boa"); err != nil {
		t.Fatalf("200 → %v", err)
	}
	if err := validateProviderKeyHTTP("codex", "boa"); err != nil {
		t.Fatalf("200 codex → %v", err)
	}
	if err := validateProviderKeyHTTP("claude", "ruim"); err == nil || err.Error() != "chave recusada pelo provedor" {
		t.Fatalf("401 → %v", err)
	}
	if err := validateProviderKeyHTTP("codex", "outra"); err == nil || err.Error() != "falha ao validar (HTTP 500)" {
		t.Fatalf("500 → %v", err)
	}
}
