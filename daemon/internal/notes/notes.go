// Package notes: índice de notas por workspace + arquivos .md (port de notesStore.ts).
package notes

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/fsutil"
	"colmeia/daemon/internal/store"
)

type NoteCard struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	File      string  `json:"file"`
	Workspace string  `json:"workspace"`
	X         float64 `json:"x"`
	Y         float64 `json:"y"`
	Width     float64 `json:"width"`
	Height    float64 `json:"height"`
	// Extra guarda campos desconhecidos (ex.: novos campos do renderer) sem perdê-los.
	Extra map[string]json.RawMessage `json:"-"`
}

type noteAlias NoteCard

func (n *NoteCard) UnmarshalJSON(b []byte) error {
	var a noteAlias
	if err := json.Unmarshal(b, &a); err != nil {
		return err
	}
	var all map[string]json.RawMessage
	if err := json.Unmarshal(b, &all); err != nil {
		return err
	}
	for _, k := range []string{"id", "title", "file", "workspace", "x", "y", "width", "height"} {
		delete(all, k)
	}
	a.Extra = nil
	if len(all) > 0 {
		a.Extra = all
	}
	*n = NoteCard(a)
	return nil
}

func (n NoteCard) MarshalJSON() ([]byte, error) {
	b, err := json.Marshal(noteAlias(n))
	if err != nil || len(n.Extra) == 0 {
		return b, err
	}
	m := map[string]json.RawMessage{}
	_ = json.Unmarshal(b, &m)
	for k, v := range n.Extra {
		if _, ok := m[k]; !ok {
			m[k] = v
		}
	}
	return json.Marshal(m)
}

type index struct {
	Workspace string     `json:"workspace"`
	Notes     []NoteCard `json:"notes"`
}

var (
	mu    sync.Mutex
	cache = map[string]*index{}
	root  struct {
		at time.Time
		v  string
	}
)

func indexDir() string     { return filepath.Join(auth.ConfigDir(), "notes") }
func configFile() string   { return filepath.Join(auth.ConfigDir(), "notes-config.json") }
func fallbackRoot() string { return filepath.Join(auth.ConfigDir(), "notes-files") }
func obsidianFile() string {
	if runtime.GOOS == "windows" {
		// Windows: o Obsidian guarda a lista de vaults em %APPDATA%/obsidian/obsidian.json
		if d, err := os.UserConfigDir(); err == nil {
			return filepath.Join(d, "obsidian", "obsidian.json")
		}
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".config", "obsidian", "obsidian.json")
}
func indexFile(ws string) string { return filepath.Join(indexDir(), store.SafeName(ws)+".json") }

func readJSON(file string, v any) bool {
	b, err := os.ReadFile(file)
	return err == nil && json.Unmarshal(b, v) == nil
}

// writeAtomic grava de forma atômica e durável (fsutil), com diretório 0700 e arquivo 0600.
func writeAtomic(file string, text []byte) error {
	dir := filepath.Dir(file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	_ = os.Chmod(dir, 0o700)
	return fsutil.WriteFileAtomic(file, text, 0o600)
}

var slugRe = regexp.MustCompile(`[^\w.-]+`)

func slugify(title string) string {
	s := slugRe.ReplaceAllString(strings.ToLower(title), "-")
	if r := []rune(s); len(r) > 64 {
		s = string(r[:64])
	}
	if s == "" {
		return "nota"
	}
	return store.ReserveDevice(s)
}

// Root: env → notes-config.json → vault do Obsidian → fallback (cache 3s).
func Root() string {
	mu.Lock()
	defer mu.Unlock()
	return rootLocked()
}

func rootLocked() string {
	if root.v != "" && time.Since(root.at) < 3*time.Second {
		return root.v
	}
	root.v, root.at = computeRoot(), time.Now()
	return root.v
}

func abs(p string) string { a, _ := filepath.Abs(p); return a }

func computeRoot() string {
	if e := os.Getenv("COLMEIA_NOTES_DIR"); e != "" {
		return abs(e)
	}
	var cfg struct {
		Root string `json:"root"`
	}
	if readJSON(configFile(), &cfg) && cfg.Root != "" {
		return abs(cfg.Root)
	}
	root := fallbackRoot()
	// Se já existem notas na pasta padrão antiga, continua nela mesmo depois de o Obsidian aparecer.
	if !hasNotes(root) {
		var obs struct {
			Vaults map[string]struct {
				Path string `json:"path"`
				Open bool   `json:"open"`
			} `json:"vaults"`
		}
		readJSON(obsidianFile(), &obs)
		pick := ""
		for _, v := range obs.Vaults {
			if v.Open && v.Path != "" {
				pick = v.Path
				break
			}
		}
		if pick == "" {
			for _, v := range obs.Vaults {
				if v.Path != "" {
					pick = v.Path
					break
				}
			}
		}
		if pick != "" {
			root = filepath.Join(pick, "Colmeia")
		}
	}
	saveRootConfig(root)
	return abs(root)
}

// hasNotes: já existe algum .md dentro da pasta (inclusive nas subpastas de workspace).
func hasNotes(dir string) bool {
	found := false
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if strings.EqualFold(d.Name(), "_deleted") {
				return fs.SkipDir
			}
			return nil
		}
		if strings.EqualFold(filepath.Ext(d.Name()), ".md") {
			found = true
			return fs.SkipAll
		}
		return nil
	})
	return found
}

// saveRootConfig grava a escolha da pasta na primeira vez, preservando outras chaves.
func saveRootConfig(root string) {
	m := map[string]any{}
	if b, err := os.ReadFile(configFile()); err == nil {
		_ = json.Unmarshal(b, &m)
	}
	m["root"] = root
	b, _ := json.MarshalIndent(m, "", "  ")
	_ = writeAtomic(configFile(), b)
}

// NoteDir: diretório das notas do workspace, criado se faltar.
func NoteDir(ws string) string {
	mu.Lock()
	defer mu.Unlock()
	return noteDirLocked(ws)
}

func noteDirLocked(ws string) string {
	d := filepath.Join(rootLocked(), store.SafeName(ws))
	_ = os.MkdirAll(d, 0o700)
	_ = os.Chmod(d, 0o700)
	return d
}

func loadIndex(ws string) *index {
	ws = store.SafeName(ws)
	if i, ok := cache[ws]; ok {
		return i
	}
	var idx index
	if !readJSON(indexFile(ws), &idx) || idx.Notes == nil {
		idx = index{Notes: []NoteCard{}}
	}
	idx.Workspace = ws
	cache[ws] = &idx
	return &idx
}

func saveIndex(i *index) error {
	b, err := json.MarshalIndent(i, "", "  ")
	if err != nil {
		return err
	}
	if err := writeAtomic(indexFile(i.Workspace), b); err != nil {
		return err
	}
	cache[i.Workspace] = i
	return nil
}

// confine: resolve symlinks e exige que o arquivo .md fique dentro da pasta de notas do workspace.
func confine(ws, file string) (string, error) {
	a := abs(file)
	if !strings.EqualFold(filepath.Ext(a), ".md") {
		return "", fmt.Errorf("a pasta de notas só aceita arquivos .md: %s", file)
	}
	realDir, err := filepath.EvalSymlinks(noteDirLocked(ws))
	if err != nil {
		return "", fmt.Errorf("pasta de notas inválida: %w", err)
	}
	real := a
	if r, err := filepath.EvalSymlinks(a); err == nil {
		real = r
	} else if os.IsNotExist(err) {
		parent, perr := filepath.EvalSymlinks(filepath.Dir(a))
		if perr != nil {
			return "", fmt.Errorf("caminho fora da pasta de notas: %s", file)
		}
		real = filepath.Join(parent, filepath.Base(a))
	} else {
		return "", fmt.Errorf("caminho inválido: %w", err)
	}
	if !strings.EqualFold(filepath.Ext(real), ".md") {
		return "", fmt.Errorf("a pasta de notas só aceita arquivos .md: %s", file)
	}
	rel, err := filepath.Rel(realDir, real)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("caminho fora das notas do workspace: %s", file)
	}
	return real, nil
}

// Mtime em ms (0 se o arquivo não existe).
func Mtime(file string) float64 {
	fi, err := os.Stat(file)
	if err != nil {
		return 0
	}
	return float64(fi.ModTime().UnixNano()) / 1e6
}

func List(ws string) []NoteCard {
	mu.Lock()
	defer mu.Unlock()
	return append([]NoteCard{}, loadIndex(ws).Notes...)
}

func getLocked(ws, ref string) *NoteCard {
	r := strings.TrimSpace(ref)
	if r == "" {
		return nil
	}
	ns := loadIndex(ws).Notes
	for i := range ns {
		if ns[i].ID == r {
			return &ns[i]
		}
	}
	for i := range ns {
		if strings.EqualFold(ns[i].Title, r) {
			return &ns[i]
		}
	}
	for i := range ns {
		if strings.HasPrefix(ns[i].ID, r) {
			return &ns[i]
		}
	}
	return nil
}

// Get resolve id exato, título (sem caixa) ou prefixo de id.
func Get(ws, ref string) (NoteCard, bool) {
	mu.Lock()
	defer mu.Unlock()
	if n := getLocked(ws, ref); n != nil {
		return *n, true
	}
	return NoteCard{}, false
}

func newID() (string, error) {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("gerar id da nota: %w", err)
	}
	return hex.EncodeToString(b), nil
}

// ClosedNote: arquivo .md que existe na pasta de notas do workspace mas não está no índice
// (nota fechada no canvas; o arquivo continua salvo no vault).
type ClosedNote struct {
	Title string `json:"title"`
	File  string `json:"file"`
}

func pathKey(p string) string {
	a, err := filepath.Abs(p)
	if err != nil {
		a = p
	}
	a = filepath.Clean(a)
	if runtime.GOOS == "windows" {
		return strings.ToLower(a)
	}
	return a
}

// noteTitleFromFile: primeiro título "# ..." do .md; senão o nome do arquivo sem extensão.
func noteTitleFromFile(file string) string {
	if b, err := os.ReadFile(file); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			l = strings.TrimSpace(l)
			if strings.HasPrefix(l, "#") {
				if t := strings.TrimSpace(strings.TrimLeft(l, "#")); t != "" {
					return t
				}
			}
		}
	}
	base := strings.TrimSuffix(filepath.Base(file), filepath.Ext(file))
	if base == "" {
		return "Nota"
	}
	return base
}

// Closed lista os .md da pasta de notas do workspace que não estão no índice.
func Closed(ws string) []ClosedNote {
	mu.Lock()
	defer mu.Unlock()
	ws = store.SafeName(ws)
	idx := loadIndex(ws)
	indexed := map[string]bool{}
	for _, n := range idx.Notes {
		indexed[pathKey(n.File)] = true
	}
	dir := noteDirLocked(ws)
	found := []ClosedNote{}
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != dir && (strings.EqualFold(d.Name(), "_deleted") || strings.HasPrefix(d.Name(), ".")) {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.EqualFold(filepath.Ext(d.Name()), ".md") {
			return nil
		}
		// Só lista o que Reopen aceita: mesmo caminho resolvido por confine, arquivo comum existente.
		f, cerr := confine(ws, p)
		if cerr != nil || indexed[pathKey(p)] || indexed[pathKey(f)] {
			return nil
		}
		if fi, serr := os.Stat(f); serr != nil || fi.IsDir() {
			return nil
		}
		found = append(found, ClosedNote{Title: noteTitleFromFile(f), File: p})
		return nil
	})
	sort.Slice(found, func(i, j int) bool {
		return strings.ToLower(found[i].Title) < strings.ToLower(found[j].Title)
	})
	return found
}

// Reopen devolve um .md já existente da pasta de notas ao índice do workspace.
func Reopen(ws, file string) (NoteCard, error) {
	mu.Lock()
	defer mu.Unlock()
	ws = store.SafeName(ws)
	idx := loadIndex(ws)
	file = strings.TrimSpace(file)
	if file == "" {
		return NoteCard{}, errors.New("nota não informada")
	}
	f, err := confine(ws, file)
	if err != nil {
		return NoteCard{}, err
	}
	for _, n := range idx.Notes {
		if pathKey(n.File) == pathKey(f) {
			return n, nil
		}
	}
	if fi, err := os.Stat(f); err != nil || fi.IsDir() {
		return NoteCard{}, fmt.Errorf("nota não encontrada no disco: %s", file)
	}
	id, err := newID()
	if err != nil {
		return NoteCard{}, err
	}
	n := NoteCard{ID: id, Title: noteTitleFromFile(f), File: f, Workspace: ws, Width: 420, Height: 320}
	idx.Notes = append(idx.Notes, n)
	if err := saveIndex(idx); err != nil {
		return NoteCard{}, err
	}
	return n, nil
}

// ObsidianVault devolve a pasta do vault do Obsidian que contém a pasta de notas ("" = não é vault do Obsidian).
func ObsidianVault() string {
	root := Root()
	var obs struct {
		Vaults map[string]struct {
			Path string `json:"path"`
		} `json:"vaults"`
	}
	readJSON(obsidianFile(), &obs)
	best := ""
	rootKey := pathKey(root)
	for _, v := range obs.Vaults {
		if v.Path == "" {
			continue
		}
		vk := pathKey(v.Path)
		rel, err := filepath.Rel(vk, rootKey)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			continue
		}
		if len(vk) > len(best) {
			best = v.Path
		}
	}
	if best != "" {
		return best
	}
	// fallback: pasta com marcador .obsidian
	if fi, err := os.Stat(filepath.Join(root, ".obsidian")); err == nil && fi.IsDir() {
		return root
	}
	parent := filepath.Dir(root)
	if parent != root {
		if fi, err := os.Stat(filepath.Join(parent, ".obsidian")); err == nil && fi.IsDir() {
			return parent
		}
	}
	return ""
}

func Create(ws, title string, body *string) (NoteCard, error) {
	mu.Lock()
	defer mu.Unlock()
	ws = store.SafeName(ws)
	dir := noteDirLocked(ws)
	idx := loadIndex(ws)
	base := slugify(title)
	taken := map[string]bool{}
	for _, n := range idx.Notes {
		taken[n.File] = true
	}
	slug := base
	exists := func(s string) bool {
		f := filepath.Join(dir, s+".md")
		_, err := os.Stat(f)
		return err == nil || taken[f]
	}
	for i := 2; exists(slug); i++ {
		slug = fmt.Sprintf("%s-%d", base, i)
	}
	file := filepath.Join(dir, slug+".md")
	text := fmt.Sprintf("# %s\n\n", title)
	if body != nil {
		text = *body
	}
	id, err := newID()
	if err != nil {
		return NoteCard{}, err
	}
	if err := writeAtomic(file, []byte(text)); err != nil {
		return NoteCard{}, err
	}
	n := NoteCard{ID: id, Title: title, File: file, Workspace: ws, Width: 420, Height: 320}
	idx.Notes = append(idx.Notes, n)
	if err := saveIndex(idx); err != nil {
		return NoteCard{}, err
	}
	return n, nil
}

// Update aplica um patch parcial (id, workspace e file não mudam).
func Update(ws, id string, patch map[string]any) (NoteCard, error) {
	mu.Lock()
	defer mu.Unlock()
	idx := loadIndex(ws)
	for i := range idx.Notes {
		if idx.Notes[i].ID != id {
			continue
		}
		cur := idx.Notes[i]
		m := map[string]any{}
		b, _ := json.Marshal(cur)
		_ = json.Unmarshal(b, &m)
		for k, v := range patch {
			if k == "id" || k == "workspace" || k == "file" {
				continue // campos estruturais: o renderer não escolhe o arquivo nem muda de workspace
			}
			m[k] = v
		}
		m["id"], m["workspace"], m["file"] = cur.ID, cur.Workspace, cur.File
		b, _ = json.Marshal(m)
		next := cur
		if err := json.Unmarshal(b, &next); err != nil {
			next = cur
		}
		next.File = cur.File
		idx.Notes[i] = next
		if err := saveIndex(idx); err != nil {
			return next, err
		}
		return next, nil
	}
	return NoteCard{}, fmt.Errorf("nota não encontrada: %s", id)
}

func Remove(ws, id string, deleteFile bool) error {
	mu.Lock()
	defer mu.Unlock()
	idx := loadIndex(ws)
	var note *NoteCard
	kept := make([]NoteCard, 0, len(idx.Notes))
	for i := range idx.Notes {
		if idx.Notes[i].ID == id {
			n := idx.Notes[i]
			note = &n
			continue
		}
		kept = append(kept, idx.Notes[i])
	}
	if note == nil {
		return nil
	}
	idx.Notes = kept
	if err := saveIndex(idx); err != nil {
		return err
	}
	if deleteFile {
		f, err := confine(ws, note.File)
		if err != nil {
			return err
		}
		_ = os.Remove(f)
	}
	return nil
}

type Read struct {
	Body  string  `json:"body"`
	Mtime float64 `json:"mtime"`
}

func ReadNote(ws, ref string) (Read, error) {
	mu.Lock()
	defer mu.Unlock()
	n := getLocked(ws, ref)
	if n == nil {
		return Read{}, fmt.Errorf("nota não encontrada: %s", ref)
	}
	f, err := confine(ws, n.File)
	if err != nil {
		return Read{}, err
	}
	b, err := os.ReadFile(f)
	if err != nil {
		return Read{}, nil // .md apagado por fora: leitura nunca falha
	}
	return Read{string(b), Mtime(f)}, nil
}

// Write grava; baseMtime != nil e o disco mudou depois dele → erro "conflict".
func Write(ws, ref, text string, baseMtime *float64) (float64, error) {
	mu.Lock()
	defer mu.Unlock()
	n := getLocked(ws, ref)
	if n == nil {
		return 0, fmt.Errorf("nota não encontrada: %s", ref)
	}
	f, err := confine(ws, n.File)
	if err != nil {
		return 0, err
	}
	if baseMtime != nil && Mtime(f) > *baseMtime {
		return 0, errors.New("conflict")
	}
	if err := writeAtomic(f, []byte(text)); err != nil {
		return 0, err
	}
	return Mtime(f), nil
}

func Append(ws, ref, text string) (float64, error) {
	mu.Lock()
	defer mu.Unlock()
	n := getLocked(ws, ref)
	if n == nil {
		return 0, fmt.Errorf("nota não encontrada: %s", ref)
	}
	f, err := confine(ws, n.File)
	if err != nil {
		return 0, err
	}
	cur, _ := os.ReadFile(f)
	if len(cur) > 0 && cur[len(cur)-1] != '\n' && !strings.HasPrefix(text, "\n") {
		cur = append(cur, '\n')
	}
	if err := writeAtomic(f, append(cur, text...)); err != nil {
		return 0, err
	}
	return Mtime(f), nil
}

// RenameWorkspace move índice + pasta ao renomear o workspace (mescla se o destino existe).
func RenameWorkspace(from, to string) {
	mu.Lock()
	defer mu.Unlock()
	a, b := store.SafeName(from), store.SafeName(to)
	if a == b {
		return
	}
	idxA, idxB := loadIndex(a), loadIndex(b)
	r := rootLocked()
	oldDir, newDir := filepath.Join(r, a), filepath.Join(r, b)
	mapped := map[string]string{}
	if ents, err := os.ReadDir(oldDir); err == nil {
		_ = os.MkdirAll(newDir, 0o700)
		for _, e := range ents {
			f := e.Name()
			ext := filepath.Ext(f)
			base := strings.TrimSuffix(f, ext)
			dest := filepath.Join(newDir, f)
			for i := 2; ; i++ {
				if _, err := os.Stat(dest); err != nil {
					break
				}
				dest = filepath.Join(newDir, fmt.Sprintf("%s-%d%s", base, i, ext))
			}
			if os.Rename(filepath.Join(oldDir, f), dest) == nil {
				mapped[filepath.Join(oldDir, f)] = dest
			}
		}
		_ = os.Remove(oldDir)
	}
	taken := map[string]bool{}
	for _, n := range idxB.Notes {
		taken[n.ID] = true
	}
	next := &index{Workspace: b, Notes: append([]NoteCard{}, idxB.Notes...)}
	for _, n := range idxA.Notes {
		n.Workspace = b
		if d, ok := mapped[n.File]; ok {
			n.File = d
		}
		if !taken[n.ID] {
			next.Notes = append(next.Notes, n)
		}
	}
	_, statErr := os.Stat(indexFile(a))
	if len(next.Notes) > 0 || statErr == nil {
		_ = saveIndex(next)
	}
	delete(cache, a)
	_ = os.Remove(indexFile(a))
}

// DeleteWorkspace remove o índice e guarda os .md em <raiz>/_deleted/<ws>-<ts>/.
func DeleteWorkspace(ws string) {
	mu.Lock()
	defer mu.Unlock()
	ws = store.SafeName(ws)
	delete(cache, ws)
	_ = os.Remove(indexFile(ws))
	dir := filepath.Join(rootLocked(), ws)
	if _, err := os.Stat(dir); err != nil {
		return
	}
	dest := filepath.Join(rootLocked(), "_deleted", fmt.Sprintf("%s-%d", ws, time.Now().UnixMilli()))
	_ = os.MkdirAll(filepath.Dir(dest), 0o700)
	_ = os.Rename(dir, dest)
}
