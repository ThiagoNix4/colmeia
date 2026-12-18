// Package auth: token hmac por card + credenciais do peer no socket (SO_PEERCRED, só unix).
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Instance: identificador desta instalação ($COLMEIA_INSTANCE; padrão "colmeia").
//
// Separa tudo o que é por app: pasta de config, socket/pipe, lock, evento de parada.
// Uma variante (fork) do Colmeia usa outro identificador e ganha um daemon só dela;
// sem isso as duas cópias se conectam ao mesmo daemon e dividem workspaces, presets e cards.
// O app Electron define o valor a partir do "name" do package.json.
func Instance() string {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("COLMEIA_INSTANCE")))
	var b strings.Builder
	for _, r := range v {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		}
	}
	if s := strings.Trim(b.String(), "."); s != "" {
		return s
	}
	return "colmeia"
}

// ConfigDir: ~/.config/<instância> (ou $XDG_CONFIG_HOME/<instância>); padrão ~/.config/colmeia.
func ConfigDir() string {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		h, _ := os.UserHomeDir()
		base = filepath.Join(h, ".config")
	}
	return filepath.Join(base, Instance())
}

func secretFile() string { return filepath.Join(ConfigDir(), "secret") }

var (
	mu        sync.Mutex
	secret    []byte
	hexStr    string
	secretErr error
)

func readSecret() ([]byte, string, bool) {
	b, err := os.ReadFile(secretFile())
	if err != nil {
		return nil, "", false
	}
	t := strings.TrimSpace(string(b))
	if len(t) < 32 {
		return nil, "", false
	}
	raw, err := hex.DecodeString(t)
	if err != nil {
		raw = []byte(t) // como Buffer.from(t,'hex') tolerante: usa os bytes crus
	}
	return raw, t, true
}

func load() []byte {
	mu.Lock()
	defer mu.Unlock()
	if secret != nil {
		return secret
	}
	if secretErr != nil {
		return nil
	}
	if s, h, ok := readSecret(); ok {
		secret, hexStr = s, h
		return secret
	}
	fail := func(err error) []byte {
		secretErr = err
		log.Printf("segredo da UI: %v", err)
		return nil
	}
	if err := os.MkdirAll(ConfigDir(), 0o700); err != nil {
		return fail(fmt.Errorf("criar pasta de config: %w", err))
	}
	_ = os.Chmod(ConfigDir(), 0o700)
	fresh := make([]byte, 32)
	if _, err := rand.Read(fresh); err != nil {
		return fail(fmt.Errorf("gerar segredo: %w", err))
	}
	h := hex.EncodeToString(fresh)
	file := secretFile()
	f, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err == nil {
		werr := error(nil)
		if _, werr = f.WriteString(h); werr == nil {
			werr = f.Sync()
		}
		if cerr := f.Close(); werr == nil {
			werr = cerr
		}
		if werr != nil {
			_ = os.Remove(file)
			return fail(fmt.Errorf("gravar segredo: %w", werr))
		}
		_ = os.Chmod(file, 0o600)
		secret, hexStr = fresh, h
		return secret
	}
	// outro processo criou primeiro: lê o dele
	if s, hh, ok := readSecret(); ok {
		secret, hexStr = s, hh
		return secret
	}
	return fail(fmt.Errorf("criar segredo: %w", err))
}

// SecretHex: conteúdo de ~/.config/colmeia/secret (para ui.attach).
func SecretHex() string {
	if load() == nil {
		return ""
	}
	mu.Lock()
	defer mu.Unlock()
	return hexStr
}

// CheckSecret compara em tempo constante o segredo enviado pela UI.
func CheckSecret(s string) bool {
	expected := SecretHex()
	if expected == "" {
		return false
	}
	return hmac.Equal([]byte(strings.TrimSpace(s)), []byte(expected))
}

func TokenFor(cardID string) string {
	key := load()
	if key == nil {
		return ""
	}
	m := hmac.New(sha256.New, key)
	m.Write([]byte(cardID))
	return hex.EncodeToString(m.Sum(nil))[:32]
}

func VerifyToken(cardID string, token any) bool {
	t, ok := token.(string)
	if !ok || t == "" {
		return false
	}
	expected := TokenFor(cardID)
	if expected == "" {
		return false
	}
	return hmac.Equal([]byte(expected), []byte(t))
}

// Origin classifica o processo remoto.
//
// Risco residual (M2): a identificação por peer creds só vale para descendentes do daemon.
// Um processo fora da árvore (systemd-run --user, cron) cai em External e, sem
// token, é tratado como usuário; e quem lê ~/.config/colmeia/secret (mesmo uid) forja tokens.
// A fronteira de segurança é o uid, como no modelo anterior.
type Origin int

const (
	External Origin = iota // fora da árvore do daemon: usa from+token
	Card                   // descendente de um shell de card
	Orphan                 // descendente do daemon sem card (reparentado)
)

// Classify sobe a cadeia de ppid de pid; shells = pid do shell → id do card.
func Classify(pid, daemonPid int, shells map[int]string) (Origin, string) {
	for i := 0; pid > 1 && i < 64; i++ {
		if id, ok := shells[pid]; ok {
			return Card, id
		}
		if pid == daemonPid {
			return Orphan, ""
		}
		pid = Ppid(pid)
	}
	return External, ""
}
