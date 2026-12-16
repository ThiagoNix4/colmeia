package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"colmeia/daemon/internal/auth"
)

// Catálogo público de modelos (https://models.dev/api.json): nomes reais e se o modelo
// é grátis, por provider. O Provider Hub usa isso para mostrar "DeepSeek V4 Pro" no lugar
// do id cru "opencode-go/deepseek-v4-pro".

const (
	catalogURL     = "https://models.dev/api.json"
	catalogMaxAge  = 24 * time.Hour
	catalogFailMin = 10 * time.Minute
	catalogTimeout = 4 * time.Second
)

// catalog: forma enxuta do catálogo, cacheada em disco e memória.
type catalog struct {
	FetchedAt int64                      `json:"fetchedAt"`
	Providers map[string]catalogProvider `json:"providers"`
}

type catalogProvider struct {
	Name   string                  `json:"name"`
	Models map[string]catalogEntry `json:"models"`
}

type catalogEntry struct {
	Name string `json:"name"`
	Free bool   `json:"free"`
}

// Dependências injetáveis (testes nunca tocam a rede).
var (
	catalogFetch = defaultCatalogFetch
)

var (
	catalogMu      sync.Mutex // estado em memória (catalogLoaded, catalogFailAt)
	catalogFetchMu sync.Mutex // serializa os fetches de rede
	catalogLoaded  *catalog   // catálogo enxuto em memória (nil = não carregado)
	catalogFailAt  time.Time  // última falha de fetch (limite de 10 min)

	catalogRefreshing bool // refresh em background em andamento
)

// offline: desliga todo acesso à rede do catálogo (env COLMEIA_OFFLINE=1).
func offline() bool { return os.Getenv("COLMEIA_OFFLINE") == "1" }

// catalogFile: cache enxuto em disco (<config>/models-catalog.json).
func catalogFile() string {
	return filepath.Join(auth.ConfigDir(), "models-catalog.json")
}

// defaultCatalogFetch: baixa o catálogo público (client com timeout de 4 s).
func defaultCatalogFetch(ctx context.Context) ([]byte, error) {
	client := &http.Client{Timeout: catalogTimeout}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, catalogURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("catálogo: HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

// trimCatalog: reduz o JSON público (~7 MB) ao essencial (name, models[*].name, free).
// free = cost.input presente e == 0. nil se o JSON não decodificar.
func trimCatalog(b []byte) *catalog {
	var raw map[string]struct {
		Name   string `json:"name"`
		Models map[string]struct {
			Name string `json:"name"`
			Cost *struct {
				Input *float64 `json:"input"`
			} `json:"cost"`
		} `json:"models"`
	}
	if json.Unmarshal(b, &raw) != nil {
		return nil
	}
	c := &catalog{FetchedAt: time.Now().Unix(), Providers: make(map[string]catalogProvider, len(raw))}
	for pid, p := range raw {
		cp := catalogProvider{Name: p.Name, Models: make(map[string]catalogEntry, len(p.Models))}
		for mid, m := range p.Models {
			cp.Models[mid] = catalogEntry{Name: m.Name, Free: m.Cost != nil && m.Cost.Input != nil && *m.Cost.Input == 0}
		}
		c.Providers[pid] = cp
	}
	return c
}

// readCatalogFile: lê o cache em disco (nil se ausente ou inválido).
func readCatalogFile() *catalog {
	b, err := os.ReadFile(catalogFile())
	if err != nil {
		return nil
	}
	var c catalog
	if json.Unmarshal(b, &c) != nil || c.Providers == nil {
		return nil
	}
	return &c
}

// writeCatalogFile: escrita atômica (temp + rename).
func writeCatalogFile(c *catalog) {
	f := catalogFile()
	_ = os.MkdirAll(filepath.Dir(f), 0o755)
	b, err := json.Marshal(c)
	if err != nil {
		return
	}
	tmp := f + ".tmp"
	if os.WriteFile(tmp, b, 0o644) == nil {
		_ = os.Rename(tmp, f)
	}
}

// staleCatalog: cache mais velho que 24 h.
func staleCatalog(c *catalog) bool {
	return c != nil && time.Since(time.Unix(c.FetchedAt, 0)) > catalogMaxAge
}

// fetchCatalog: baixa e monta o catálogo, gravando o cache. Respeita offline e o limite
// de uma tentativa por 10 min em falha. nil quando não há catálogo disponível.
func fetchCatalog() *catalog {
	if offline() {
		return nil
	}
	catalogFetchMu.Lock()
	defer catalogFetchMu.Unlock()

	catalogMu.Lock()
	// outro fetch já trouxe um catálogo novo, ou falhou há pouco: não baixa de novo.
	if (catalogLoaded != nil && !staleCatalog(catalogLoaded)) || time.Since(catalogFailAt) < catalogFailMin {
		catalogMu.Unlock()
		return catalogLoaded
	}
	catalogMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), catalogTimeout)
	defer cancel()
	b, err := catalogFetch(ctx)
	if err != nil {
		catalogMu.Lock()
		catalogFailAt = time.Now()
		catalogMu.Unlock()
		return nil
	}
	c := trimCatalog(b)
	if c == nil {
		catalogMu.Lock()
		catalogFailAt = time.Now()
		catalogMu.Unlock()
		return nil
	}
	writeCatalogFile(c)
	catalogMu.Lock()
	catalogLoaded = c
	catalogFailAt = time.Time{}
	catalogMu.Unlock()
	return c
}

// loadedCatalog: catálogo em memória. Carrega do disco na primeira vez. Com cache em disco
// (mesmo velho) nunca bloqueia: devolve o cache e atualiza em background. Sem cache nenhum,
// a primeira chamada pode bloquear até o timeout (4 s) e depois ficar sem nomes.
func loadedCatalog() *catalog {
	catalogMu.Lock()
	if catalogLoaded == nil {
		catalogLoaded = readCatalogFile()
	}
	c := catalogLoaded
	if c == nil {
		catalogMu.Unlock()
		return fetchCatalog()
	}
	// um único refresh em background por vez (várias chamadas não empilham goroutines).
	if staleCatalog(c) && !catalogRefreshing {
		catalogRefreshing = true
		go func() {
			fetchCatalog()
			catalogMu.Lock()
			catalogRefreshing = false
			catalogMu.Unlock()
		}()
	}
	catalogMu.Unlock()
	return c
}

// catalogModel: nome, flag grátis e existência de um modelo no catálogo.
func catalogModel(providerID, modelID string) (name string, free bool, ok bool) {
	c := loadedCatalog()
	if c == nil {
		return "", false, false
	}
	p, ok := c.Providers[providerID]
	if !ok {
		return "", false, false
	}
	m, ok := p.Models[modelID]
	if !ok {
		return "", false, false
	}
	return m.Name, m.Free, true
}

// catalogProviderName: nome do provider no catálogo.
func catalogProviderName(providerID string) (string, bool) {
	c := loadedCatalog()
	if c == nil {
		return "", false
	}
	p, ok := c.Providers[providerID]
	if !ok || p.Name == "" {
		return "", false
	}
	return p.Name, true
}

// acronyms: siglas que ficam inteiras em maiúsculas no prettyModelName.
var acronyms = map[string]string{
	"gpt": "GPT",
	"glm": "GLM",
	"ai":  "AI",
}

// prettyModelName: nome bonito para um id fora do catálogo. Descarta o prefixo até a
// última "/", quebra em "-" e "_", capitaliza a primeira letra de cada palavra e mantém
// siglas e tokens de versão (v4 → V4, 4.1 → 4.1).
func prettyModelName(id string) string {
	if i := strings.LastIndexByte(id, '/'); i >= 0 {
		id = id[i+1:]
	}
	parts := strings.FieldsFunc(id, func(r rune) bool { return r == '-' || r == '_' })
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			continue
		}
		if up, ok := acronyms[strings.ToLower(p)]; ok {
			out = append(out, up)
			continue
		}
		r := []rune(p)
		r[0] = unicode.ToUpper(r[0])
		out = append(out, string(r))
	}
	return strings.Join(out, " ")
}
