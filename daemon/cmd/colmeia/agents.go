package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var agentBins = []string{"claude", "opencode", "codex", "gemini", "qwen", "aider", "cursor-agent", "ollama", "crush", "goose"}

func cacheFile() string {
	u := ""
	if cu, err := user.Current(); err == nil {
		u = cu.Username
	}
	if u == "" {
		u = os.Getenv("USER")
	}
	if u == "" {
		u = os.Getenv("USERNAME")
	}
	if u == "" {
		u = "u"
	}
	if i := strings.LastIndexAny(u, `\/`); i >= 0 {
		u = u[i+1:] // DOMAIN\user (Windows)
	}
	u = regexp.MustCompile(`[^A-Za-z0-9._-]`).ReplaceAllString(u, "_")
	if u == "" {
		u = "u"
	}
	return filepath.Join(os.TempDir(), "colmeia-agents-"+u+".json")
}

// Cache compartilhado: inventário de agentes e overrides de custo.
func readCache() map[string]any {
	c := map[string]any{}
	if b, err := os.ReadFile(cacheFile()); err == nil {
		if json.Unmarshal(b, &c) != nil || c == nil {
			c = map[string]any{}
		}
	}
	return c
}

func writeCache(c map[string]any) {
	f := cacheFile()
	b, err := json.Marshal(c)
	if err != nil {
		return
	}
	if os.WriteFile(f+".tmp", b, 0o644) == nil {
		_ = os.Rename(f+".tmp", f)
	}
}

func setCost(model, value string) {
	c := readCache()
	cost := asMap(c["_cost"])
	if cost == nil {
		cost = map[string]any{}
	}
	if value == "auto" {
		delete(cost, strings.ToLower(model))
	} else {
		cost[strings.ToLower(model)] = value
	}
	c["_cost"] = cost
	writeCache(c)
}

var (
	reFree = regexp.MustCompile(`free|big-pickle`)
	reLoc  = regexp.MustCompile(`\b(local|lmstudio|llama\.cpp)\b`)
	rePaid = regexp.MustCompile(`anthropic|openai|google|claude|codex|gemini|gpt|opus|sonnet|\bo[134]\b`)
)

func costOf(tool, model string) string {
	m := strings.ToLower(tool + " " + model)
	if ov, _ := asMap(readCache()["_cost"])[strings.ToLower(model)].(string); ov == "free" || ov == "paid" {
		return ov
	}
	if reFree.MatchString(m) {
		return "free"
	}
	if tool == "ollama" || reLoc.MatchString(m) {
		return "local"
	}
	if rePaid.MatchString(m) {
		return "paid"
	}
	return "?"
}

func binDirs() []string {
	dirs := []string{}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		if d != "" {
			dirs = append(dirs, d)
		}
	}
	home, _ := os.UserHomeDir()
	if isWindows {
		ad := os.Getenv("APPDATA")
		if ad == "" && home != "" {
			ad = filepath.Join(home, "AppData", "Roaming")
		}
		if ad != "" {
			dirs = append(dirs, filepath.Join(ad, "npm"))
		}
	}
	if home != "" {
		dirs = append(dirs, filepath.Join(home, ".opencode", "bin"))
	}
	return dirs
}

func whichBin(bin string) string {
	exts := []string{""}
	if isWindows {
		exts = []string{".exe", ".cmd", ".bat", ""}
	}
	for _, d := range binDirs() {
		for _, x := range exts {
			p := filepath.Join(d, bin+x)
			if _, err := os.Stat(p); err == nil {
				return p
			}
		}
	}
	return ""
}

var reCmdArg = regexp.MustCompile(`^[\w./\\:=+@-]+$`)

func cmdArg(s string) string {
	if reCmdArg.MatchString(s) {
		return s
	}
	return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"`
}

func run(bin string, a []string, timeout time.Duration) string {
	file := whichBin(bin)
	if file == "" {
		file = bin
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	var c *exec.Cmd
	lf := strings.ToLower(file)
	if isWindows && (strings.HasSuffix(lf, ".cmd") || strings.HasSuffix(lf, ".bat")) {
		sh := os.Getenv("ComSpec")
		if sh == "" {
			sh = "cmd.exe"
		}
		parts := []string{}
		for _, x := range append([]string{file}, a...) {
			parts = append(parts, cmdArg(x))
		}
		c = exec.CommandContext(ctx, sh)
		setCmdLine(c, sh+` /d /s /c "`+strings.Join(parts, " ")+`"`)
	} else {
		c = exec.CommandContext(ctx, file, a...)
	}
	out, err := c.Output()
	if err != nil {
		return ""
	}
	return string(out)
}

func cached(key string, ttl time.Duration, fn func() string) string {
	c := readCache()
	if e := asMap(c[key]); e != nil {
		if t, ok := e["t"].(float64); ok && float64(time.Now().UnixMilli())-t < float64(ttl.Milliseconds()) {
			if v, ok := e["v"].(string); ok && v != "" {
				return v
			}
		}
	}
	v := fn()
	if v == "" {
		return v
	}
	c[key] = map[string]any{"t": float64(time.Now().UnixMilli()), "v": v}
	writeCache(c)
	return v
}

var reModel = regexp.MustCompile(`(?:--model|-m)\s+(\S+)`)

func modelOf(cmd string) string {
	if m := reModel.FindStringSubmatch(cmd); m != nil {
		return m[1]
	}
	return ""
}

func firstWord(cmd string) string {
	f := strings.Fields(cmd)
	if len(f) == 0 {
		return "shell"
	}
	return f[0]
}

func agentsCmd(flags map[string]any) {
	type row = [5]string
	rows := []*row{}
	seen := map[string]*row{}
	add := func(tool, model, preset string) {
		if model == "" {
			model = "-"
		}
		k := tool + "|" + model
		if r := seen[k]; r != nil {
			if r[4] == "-" {
				r[4] = preset
			}
			return
		}
		exe := "-"
		if tool != "shell" {
			if exe = whichBin(tool); exe == "" {
				exe = "✗"
			}
		}
		m := model
		if m == "-" {
			m = ""
		}
		r := &row{tool, model, costOf(tool, m), exe, preset}
		seen[k] = r
		rows = append(rows, r)
	}
	pr, err := call("presets", nil)
	if err != nil {
		pr = nil
	}
	for _, pv := range asList(pr) {
		p := asMap(pv)
		cmd := mstr(p, "command")
		add(firstWord(cmd), modelOf(cmd), mstr(p, "id"))
	}
	present := map[string]bool{}
	for _, b := range agentBins {
		if whichBin(b) == "" {
			continue
		}
		present[b] = true
		has := false
		for k := range seen {
			if strings.HasPrefix(k, b+"|") {
				has = true
			}
		}
		if !has {
			add(b, "", "-")
		}
	}
	if present["opencode"] {
		out := cached("opencode", 600*time.Second, func() string { return run("opencode", []string{"models"}, 10*time.Second) })
		for _, l := range strings.Split(out, "\n") {
			if l = strings.TrimFunc(l, isJSSpace); l != "" {
				add("opencode", l, "-")
			}
		}
	}
	if present["ollama"] {
		out := cached("ollama", 600*time.Second, func() string { return run("ollama", []string{"list"}, 5*time.Second) })
		for i, l := range strings.Split(out, "\n") {
			if f := strings.Fields(l); i > 0 && len(f) > 0 {
				add("ollama", f[0], "-")
			}
		}
	}
	polv, err := call("policy", nil)
	pol := "ask (default)"
	if err == nil {
		pol = jsStr(polv)
	}
	sel := rows
	if t, ok := flags["tool"].(string); ok {
		f := []*row{}
		for _, r := range sel {
			if r[0] == t {
				f = append(f, r)
			}
		}
		sel = f
	}
	if truthy(flags["free"]) {
		f := []*row{}
		for _, r := range sel {
			if r[2] == "free" || r[2] == "local" {
				f = append(f, r)
			}
		}
		sel = f
	}
	if truthy(flags["short"]) {
		ok := []*row{}
		for _, r := range sel {
			if r[3] != "✗" {
				ok = append(ok, r)
			}
		}
		isAsk := strings.HasPrefix(pol, "ask")
		pick := func(costs ...string) string {
			for _, c := range costs {
				var first *row
				var named *row
				for _, r := range ok {
					if r[2] != c {
						continue
					}
					if first == nil {
						first = r
					}
					if named == nil && r[1] != "-" {
						named = r
					}
				}
				r := named
				if r == nil {
					r = first
				}
				if r != nil {
					s := r[0]
					if r[1] != "-" {
						s += " --model " + r[1]
					}
					ask := ""
					if (r[2] == "paid" || r[2] == "?") && isAsk {
						ask = ", ask user"
					}
					return fmt.Sprintf("%s (%s%s)", s, r[2], ask)
				}
			}
			return "none"
		}
		isFree := strings.HasPrefix(pol, "free")
		var cheap, strong string
		if isFree {
			cheap = pick("free", "local")
		} else {
			cheap = pick("free", "local", "paid", "?")
		}
		if isFree || isAsk {
			strong = cheap
		} else {
			strong = pick("paid", "free", "local", "?")
		}
		fmt.Printf("scout: %s\nverifier: %s\nworker: %s\nreviewer: %s\npolicy: %s\n", cheap, cheap, strong, strong, pol)
		if truthy(flags["free"]) {
			fmt.Println(freeModelsNote)
		}
		return
	}
	if len(sel) == 0 {
		fmt.Printf("(nenhum agente)\npolicy: %s\n", pol)
		if truthy(flags["free"]) {
			fmt.Println(freeModelsNote)
		}
		return
	}
	var w [4]int
	for _, r := range sel {
		for i := 0; i < 4; i++ {
			if n := u16len(r[i]); n > w[i] {
				w[i] = n
			}
		}
	}
	for _, r := range sel {
		fmt.Printf("%s  %s  %s  %s  %s\n", padEnd(r[0], w[0]), padEnd(r[1], w[1]), padEnd(r[2], w[2]), padEnd(r[3], w[3]), r[4])
	}
	fmt.Printf("policy: %s\n", pol)
	if truthy(flags["free"]) {
		fmt.Println(freeModelsNote)
	}
}

const freeModelsNote = "nota: modelos grátis podem ter limite de cota e falhar mesmo listados aqui"
