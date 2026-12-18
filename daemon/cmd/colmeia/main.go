// colmeia: CLI do Colmeia (porta Go do antigo cli/colmeia.mjs). Controla os cards via socket do colmeiad.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var keys = []struct{ name, data string }{
	{"ctrl-c", "\x03"}, {"ctrl-d", "\x04"}, {"esc", "\x1b"}, {"enter", "\r"}, {"tab", "\t"},
	{"up", "\x1b[A"}, {"down", "\x1b[B"}, {"left", "\x1b[D"}, {"right", "\x1b[C"},
}

func main() {
	flush := guardStdout()
	if err := run_(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "colmeia: %s\n", err.Error())
		flush()
		os.Exit(1)
	}
	flush()
	os.Exit(exitCode)
}

// guardStdout: pipe fechado cedo (ex.: `| head`) → sai em silêncio com 0, como o node.
func guardStdout() func() {
	ignoreSigpipe()
	real := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		return func() {}
	}
	os.Stdout = w
	done := make(chan struct{})
	go func() {
		if _, err := io.Copy(real, r); err != nil {
			os.Exit(0)
		}
		close(done)
	}()
	return func() { w.Close(); <-done }
}

var exitCode int

var (
	reHelpCmd = regexp.MustCompile(`^  colmeia (\S+)`)
	reVersion = regexp.MustCompile(`^(--version|-v|version)$`)
	reIndent  = regexp.MustCompile(`^ {20,}`)
)

// helpFor: linhas de uso do HELP (+ continuações indentadas) ou o bloco de notas.
func helpFor(cmd string) string {
	src := helpText
	if cmd == "note" {
		src = noteHelp
	}
	out := []string{}
	on := false
	for _, l := range strings.Split(src, "\n") {
		if m := reHelpCmd.FindStringSubmatch(l); m != nil {
			on = m[1] == cmd || (reVersion.MatchString(cmd) && reVersion.MatchString(m[1])) || (cmd == "preset" && m[1] == "preset")
		} else if !reIndent.MatchString(l) {
			on = false
		}
		if on {
			out = append(out, l)
		}
	}
	if cmd == "note" {
		return noteHelp + "\n\n" + refNote
	}
	if len(out) > 0 {
		return strings.Join(out, "\n")
	}
	return fmt.Sprintf("sem ajuda para \"%s\"\n\n%s", cmd, helpText)
}

func waitArgs(ids []string, f map[string]any, dIdle, dTimeout float64) args {
	secs := func(v any, d float64) float64 {
		if v == nil || v == true {
			return math.Round(d * 1000)
		}
		return math.Round(num(v) * 1000)
	}
	idle, timeout := dIdle, dTimeout
	if f["idle"] != nil {
		idle = num(f["idle"])
	}
	if f["timeout"] != nil {
		timeout = num(f["timeout"])
	}
	mode := "all"
	if truthy(f["any"]) {
		mode = "any"
	}
	return args{"ids": ids, "id": ids[0], "mode": mode, "idle": idle, "timeout": timeout,
		"idleMs": secs(f["idle"], dIdle), "timeoutMs": secs(f["timeout"], dTimeout)}
}

// waitResults: resposta nova ({results}) ou legada ({idle, waitedMs}).
func waitResults(r any, ids []string) []map[string]any {
	m := asMap(r)
	if l, ok := m["results"].([]any); ok {
		out := []map[string]any{}
		for _, x := range l {
			out = append(out, asMap(x))
		}
		return out
	}
	id := ids[0]
	if v, ok := m["id"]; ok && v != nil {
		id = jsStr(v)
	}
	status := "timeout"
	if truthy(m["idle"]) {
		status = "ok"
	}
	ms, _ := m["waitedMs"].(float64)
	return []map[string]any{{"id": id, "title": id, "status": status, "seconds": math.Round(ms / 1000)}}
}

func version() (string, error) {
	exe, err := os.Executable()
	if err == nil {
		if p, e := filepath.EvalSymlinks(exe); e == nil {
			exe = p
		}
		dir := filepath.Dir(exe)
		for _, rel := range []string{"../package.json", "../../package.json", "../app/package.json", "../app.asar/package.json"} {
			b, e := os.ReadFile(filepath.Join(dir, rel))
			if e != nil {
				continue
			}
			var v struct{ Name, Version string }
			if json.Unmarshal(b, &v) == nil && v.Version != "" && (v.Name == "" || strings.Contains(strings.ToLower(v.Name), "colmeia")) {
				return v.Version, nil
			}
		}
	}
	r, err := call("ping", nil)
	if err != nil {
		return "", err
	}
	m := asMap(r)
	if av := mstr(m, "appVersion"); av != "" {
		return fmt.Sprintf("%s (%s)", av, mstr(m, "version")), nil
	}
	return mstr(m, "version"), nil
}

func providerSymbol(status string) string {
	switch status {
	case "ok":
		return "✓"
	case "missing":
		return "✗"
	case "auth":
		return "!"
	}
	return "?"
}

func printRead(flags map[string]any, id any, defLines int) error {
	r, err := call("read", args{"id": id, "lines": linesFlag(flags, defLines)})
	if err != nil {
		return err
	}
	t := mstr(asMap(r), "text")
	if truthy(flags["raw"]) {
		fmt.Println(t)
	} else {
		fmt.Println(compact(t))
	}
	return nil
}

func run_(argv []string) error {
	if len(argv) == 0 {
		fmt.Println(helpText)
		return nil
	}
	cmd := argv[0]
	p := parse(argv[1:])
	flags := p.flags
	self, hasSelf := os.LookupEnv("COLMEIA_CARD_ID")
	var selfV any
	if hasSelf {
		selfV = self
	}
	near := func() any {
		if flags["near"] != nil {
			return flags["near"]
		}
		return selfV
	}
	if truthy(flags["help"]) && cmd != "help" && cmd != "-h" && cmd != "--help" {
		fmt.Println(helpFor(cmd))
		return nil
	}
	void := func(c string, a args) error { _, err := call(c, a); return err }

	switch cmd {
	case "help", "-h", "--help":
		if len(p.pos) > 0 {
			fmt.Println(helpFor(p.pos[0]))
		} else {
			fmt.Println(helpText)
		}
	case "--version", "-v", "version":
		v, err := version()
		if err != nil {
			return err
		}
		fmt.Println(v)
	case "whoami":
		if hasSelf {
			fmt.Println(self)
		} else {
			fmt.Println("(fora do Colmeia)")
		}
	case "list":
		r, err := call("list", nil)
		if err != nil {
			return err
		}
		if truthy(flags["json"]) {
			b, _ := json.MarshalIndent(r, "", "  ")
			fmt.Println(string(b))
			return nil
		}
		cards := asList(r)
		if len(cards) == 0 {
			fmt.Println("(nenhum card)")
			return nil
		}
		for _, cv := range cards {
			c := asMap(cv)
			title := mstr(c, "title")
			if mstr(c, "id") == self && hasSelf {
				title += " (você)"
			}
			state := "saiu"
			switch {
			case truthy(c["hibernated"]):
				state = "hibernado"
			case truthy(c["alive"]):
				state = "ativo"
			case c["exitCode"] != nil:
				state += " " + jsStr(c["exitCode"])
			}
			linked := ""
			if truthy(c["linked"]) {
				linked = "  [ligado]"
			}
			fmt.Printf("%s  %s %s %s  %s%s\n", mstr(c, "id"), padEnd(title, 26), padEnd(mstr(c, "preset"), 18), state, mstr(c, "cwd"), linked)
		}
	case "agents":
		if p.s(0) == "set" {
			model, value := p.s(1), p.s(2)
			if model == "" || (value != "free" && value != "paid" && value != "auto") {
				return errors.New("uso: colmeia agents set <modelo> free|paid|auto")
			}
			setCost(model, value)
			fmt.Printf("%s: %s\n", model, value)
			return nil
		}
		agentsCmd(flags)
	case "policy":
		if v := p.s(0); v != "" && v != "free" && v != "ask" && v != "all" {
			return errors.New("uso: colmeia policy [free|ask|all]")
		}
		a := args{}
		if v := p.s(0); v != "" {
			a["set"] = v
		}
		r, err := call("policy", a)
		if err != nil {
			return err
		}
		fmt.Println(show(r))
	case "presets":
		r, err := call("presets", nil)
		if err != nil {
			return err
		}
		for _, pv := range asList(r) {
			pm := asMap(pv)
			cmdl := mstr(pm, "command")
			model := modelOf(cmdl)
			if model != "" {
				model = " " + model
			}
			fmt.Printf("%s %s %s%s\n", padEnd(mstr(pm, "id"), 20), padEnd(mstr(pm, "label"), 14), firstWord(cmdl), model)
		}
	case "preset":
		use := "uso: colmeia preset new <título> --tool claude|opencode|codex|gemini --model <m> [--worker] | preset rm <id> | preset reset <id>"
		rest := strings.Join(p.pos[min(1, len(p.pos)):], " ")
		switch {
		case p.s(0) == "new" && len(p.pos) > 1:
			r, err := call("preset.new", args{"title": rest, "tool": flags["tool"], "model": flags["model"], "worker": flags["worker"] == true})
			if err != nil {
				return err
			}
			fmt.Println(show(asMap(r)["id"]))
		case p.s(0) == "rm" && len(p.pos) > 1:
			return void("preset.rm", args{"id": rest})
		case p.s(0) == "reset" && len(p.pos) > 1:
			return void("preset.reset", args{"id": rest})
		default:
			return errors.New(use)
		}
	case "tidy":
		r, err := call("tidy", nil)
		if err != nil {
			return err
		}
		m := asMap(r)
		fmt.Printf("ok: %s cards, %s notas\n", jsStr(m["cards"]), jsStr(m["notes"]))
	case "spawn":
		cwd, _ := os.Getwd()
		if s, ok := flags["cwd"].(string); ok && s != "" {
			cwd, _ = filepath.Abs(s)
		}
		r, err := call("spawn", args{"preset": p.at(0), "title": flags["title"], "cwd": cwd, "near": near(), "model": flags["model"]})
		if err != nil {
			return err
		}
		fmt.Println(show(asMap(r)["id"]))
	case "send":
		t, err := readText(tail(p.pos, 1))
		if err != nil {
			return err
		}
		return void("send", args{"id": p.at(0), "text": t, "enter": notFalse(flags["enter"])})
	case "key":
		data, ok := "", false
		for _, k := range keys {
			if k.name == strings.ToLower(p.s(1)) {
				data, ok = k.data, true
			}
		}
		if !ok {
			names := []string{}
			for _, k := range keys {
				names = append(names, k.name)
			}
			return fmt.Errorf("tecla desconhecida. Use: %s", strings.Join(names, ", "))
		}
		return void("key", args{"id": p.at(0), "data": data})
	case "broadcast":
		var ids any
		if s, ok := flags["ids"].(string); ok {
			ids = strings.Split(s, ",")
		}
		t, err := readText(p.pos)
		if err != nil {
			return err
		}
		r, err := call("broadcast", args{"text": t, "ids": ids, "exclude": selfV, "enter": notFalse(flags["enter"])})
		if err != nil {
			return err
		}
		sent := []string{}
		for _, x := range asList(asMap(r)["sent"]) {
			sent = append(sent, jsStr(x))
		}
		list := strings.Join(sent, ", ")
		if list == "" {
			list = "(ninguém)"
		}
		fmt.Printf("enviado para: %s\n", list)
		for _, x := range asList(asMap(r)["failed"]) {
			f := asMap(x)
			fmt.Printf("falhou %s: %s\n", jsStr(f["id"]), jsStr(f["error"]))
		}
	case "read":
		def := defaultLines
		if truthy(flags["raw"]) {
			def = rawLinesRead
		}
		return printRead(flags, p.at(0), def)
	case "result":
		r, err := call("read", args{"id": p.at(0), "lines": linesFlag(flags, resultLines)})
		if err != nil {
			return err
		}
		printResult(mstr(asMap(r), "text"))
	case "wait":
		ids := p.pos
		if len(ids) == 0 {
			return errors.New("uso: colmeia wait <id...> [--all|--any] [--idle N] [--timeout N]")
		}
		r, err := call("wait", waitArgs(ids, flags, 5, 600))
		if err != nil {
			return err
		}
		bad := false
		for _, x := range waitResults(r, ids) {
			title := mstr(x, "title")
			if title == "" {
				title = mstr(x, "id")
			}
			sec, _ := x["seconds"].(float64)
			s := int64(math.Round(sec))
			switch st := mstr(x, "status"); st {
			case "ok":
				if truthy(x["hibernated"]) {
					fmt.Printf("%s: ok (hibernado) após %ds\n", title, s)
				} else {
					fmt.Printf("%s: ok após %ds\n", title, s)
				}
			case "error":
				bad = true
				ll := ""
				if truthy(x["lastLine"]) {
					ll = " — " + mstr(x, "lastLine")
				}
				fmt.Printf("%s: ERRO após %ds%s\n", title, s, ll)
			case "exited":
				ec, has := x["exitCode"].(float64)
				if !has || ec != 0 {
					bad = true
				}
				if !has {
					fmt.Printf("%s: saiu\n", title)
				} else {
					fmt.Printf("%s: saiu (code %s)\n", title, jsStr(ec))
				}
			case "timeout":
				bad = true
				fmt.Printf("%s: timeout\n", title)
			default:
				fmt.Printf("%s: %s após %ds\n", title, st, s)
			}
		}
		if bad {
			exitCode = 1
		}
	case "ask":
		id := p.at(0)
		t, err := readText(tail(p.pos, 1))
		if err != nil {
			return err
		}
		if err := void("send", args{"id": id, "text": t}); err != nil {
			return err
		}
		time.Sleep(1500 * time.Millisecond)
		ids := []string{p.s(0)}
		r, err := call("wait", waitArgs(ids, flags, 8, 900))
		if err != nil {
			return err
		}
		w := waitResults(r, ids)[0]
		status := mstr(w, "status")
		if status != "ok" {
			sec := "0"
			if w["seconds"] != nil {
				sec = jsStr(w["seconds"])
			}
			fmt.Fprintf(os.Stderr, "[%s após %ss, card pode não ter terminado]\n", status, sec)
		}
		if truthy(flags["result"]) {
			rr, err := call("read", args{"id": id, "lines": linesFlag(flags, resultLines)})
			if err != nil {
				return err
			}
			printResult(mstr(asMap(rr), "text"))
		} else {
			def := defaultLines
			if truthy(flags["raw"]) {
				def = rawLinesAsk
			}
			if err := printRead(flags, id, def); err != nil {
				return err
			}
		}
		if truthy(flags["clear"]) {
			if status == "ok" {
				return void("clear", args{"id": id})
			}
			fmt.Fprintf(os.Stderr, "[--clear ignorado: status %s]\n", status)
		}
	case "clear":
		if len(p.pos) == 0 {
			return errors.New("uso: colmeia clear <id>")
		}
		return void("clear", args{"id": p.pos[0]})
	case "link":
		mode := "control"
		if truthy(flags["pipe"]) {
			mode = "pipe"
		}
		return void("link", args{"a": p.at(0), "b": p.at(1), "mode": mode})
	case "unlink":
		return void("unlink", args{"a": p.at(0), "b": p.at(1)})
	case "focus", "kill", "detach":
		return void(cmd, args{"id": p.at(0)})
	case "workspace":
		if p.s(0) != "root" {
			return errors.New("uso: colmeia workspace root [<pasta>]")
		}
		var r any
		var err error
		if len(p.pos) > 1 {
			dir := p.pos[1]
			if dir != "" { // "" limpa a raiz
				dir, _ = filepath.Abs(dir)
			}
			r, err = call("ws.root.set", args{"path": dir})
		} else {
			r, err = call("ws.root.get", nil)
		}
		if err != nil {
			return err
		}
		m := asMap(r)
		if root := mstr(m, "root"); root != "" {
			if !truthy(m["exists"]) {
				root += "  (não existe)"
			}
			fmt.Println(root)
		} else {
			fmt.Printf("(sem pasta; efetiva: %s)\n", mstr(m, "effective"))
		}
	case "hibernate", "wake":
		if len(p.pos) == 0 {
			return fmt.Errorf("uso: colmeia %s <id>", cmd)
		}
		return void("card."+cmd, args{"id": p.pos[0]})
	case "transcript":
		a := args{"id": p.at(0)}
		if flags["since"] != nil {
			a["since"] = num(flags["since"])
		}
		r, err := call("transcript", a)
		if err != nil {
			return err
		}
		if truthy(flags["json"]) {
			b, _ := json.MarshalIndent(r, "", "  ")
			fmt.Println(string(b))
			return nil
		}
		m := asMap(r)
		if !truthy(m["found"]) {
			fmt.Println("(sem conversa gravada ainda)")
			return nil
		}
		for _, ev := range asList(m["entries"]) {
			e := asMap(ev)
			who := "você"
			if mstr(e, "role") == "assistant" {
				who = "claude"
			}
			for _, bv := range asList(e["blocks"]) {
				b := asMap(bv)
				switch mstr(b, "kind") {
				case "text":
					fmt.Printf("%s: %s\n", who, mstr(b, "text"))
				case "tool_use":
					fmt.Printf("  [%s] %s\n", mstr(b, "name"), mstr(b, "summary"))
				case "tool_result":
					fmt.Printf("  -> %s\n", strings.ReplaceAll(mstr(b, "text"), "\n", " "))
				}
			}
		}
		fmt.Printf("(offset %s%s)\n", show(m["offset"]), map[bool]string{true: ", trabalhando", false: ""}[truthy(m["working"])])
	case "mem":
		r, err := call("mem", nil)
		if err != nil {
			return err
		}
		if truthy(flags["json"]) {
			b, _ := json.MarshalIndent(r, "", "  ")
			fmt.Println(string(b))
			return nil
		}
		m := asMap(r)
		num := func(v any) float64 { f, _ := v.(float64); return f }
		var sum float64
		for _, cv := range asList(m["cards"]) {
			c := asMap(cv)
			st := fmt.Sprintf("%7.0f MB", num(c["mb"]))
			switch {
			case truthy(c["hibernated"]):
				st = " hibernado"
			case !truthy(c["alive"]):
				st = "      saiu"
			}
			sum += num(c["mb"])
			fmt.Printf("%s  %s %s\n", mstr(c, "id"), padEnd(mstr(c, "title"), 26), st)
		}
		avail, total := num(m["availMB"]), num(m["totalMB"])
		if total == 0 {
			fmt.Println("(medição de RAM indisponível nesta plataforma)")
			return nil
		}
		fmt.Printf("cards: %.0f MB · sistema: %.0f MB livres de %.0f MB", sum, avail, total)
		if avail < num(m["lowMB"]) {
			fmt.Print("  ⚠ RAM apertada (agentes ociosos hibernam)")
		}
		fmt.Println()
	case "providers":
		if p.s(0) == "models" {
			id := p.s(1)
			if id == "" {
				return errors.New("uso: colmeia providers models <id> [--json]")
			}
			r, err := call("providers.models", args{"id": id})
			if err != nil {
				return err
			}
			if truthy(flags["json"]) {
				b, _ := json.MarshalIndent(r, "", "  ")
				fmt.Println(string(b))
				return nil
			}
			m := asMap(r)
			for _, mv := range asList(m["models"]) {
				mm := asMap(mv)
				cost := "pago"
				if truthy(mm["free"]) {
					cost = "grátis"
				}
				mark := " "
				if truthy(mm["selected"]) {
					mark = "✓"
				}
				fmt.Printf("%s %s  %s\n", mark, padEnd(mstr(mm, "id"), 40), cost)
			}
			return nil
		}
		rcmd := "providers.list"
		if truthy(flags["refresh"]) {
			rcmd = "providers.refresh"
		}
		r, err := call(rcmd, nil)
		if err != nil {
			return err
		}
		if truthy(flags["json"]) {
			b, _ := json.MarshalIndent(r, "", "  ")
			fmt.Println(string(b))
			return nil
		}
		m := asMap(r)
		list := asList(m["providers"])
		if truthy(flags["short"]) {
			parts := []string{}
			for _, pv := range list {
				p := asMap(pv)
				parts = append(parts, mstr(p, "id")+" "+providerSymbol(mstr(p, "status")))
			}
			fmt.Println(strings.Join(parts, " · "))
			return nil
		}
		for _, pv := range list {
			p := asMap(pv)
			status := mstr(p, "status")
			version, auth, path := mstr(p, "version"), mstr(p, "auth"), mstr(p, "path")
			if version == "" {
				version = "-"
			}
			if auth == "" {
				auth = "-"
			}
			if path == "" {
				path = "-"
			}
			fmt.Printf("%s %s  %s  %s  %s\n", providerSymbol(status), padEnd(mstr(p, "label"), 14), padEnd(version, 8), padEnd(auth, 8), path)
			if status != "ok" {
				if detail := mstr(p, "detail"); detail != "" {
					fmt.Printf("  %s\n", detail)
				}
			}
		}
	case "sessions":
		r, err := call("sessions", nil)
		if err != nil {
			return err
		}
		cards := asList(r)
		if len(cards) == 0 {
			fmt.Println("(nenhum card)")
			return nil
		}
		for _, cv := range cards {
			c := asMap(cv)
			st, ps := "saiu", "-"
			if truthy(c["alive"]) {
				st = "ativo"
			}
			if truthy(c["persistent"]) {
				ps = "daemon"
			}
			fmt.Printf("%s  %s %s %s\n", mstr(c, "id"), padEnd(mstr(c, "title"), 26), padEnd(st, 6), ps)
		}
	case "screenshot":
		f := p.s(0)
		if len(p.pos) == 0 {
			f = "colmeia-" + strconv.FormatInt(time.Now().UnixMilli(), 10) + ".png"
		}
		abs, _ := filepath.Abs(f)
		r, err := call("screenshot", args{"file": abs})
		if err != nil {
			return err
		}
		fmt.Println(show(asMap(r)["file"]))
	case "note":
		return noteCmd(p, flags, near())
	case "ping":
		r, err := call("ping", nil)
		if err != nil {
			return err
		}
		fmt.Println(show(r))
	default:
		return fmt.Errorf("comando desconhecido: %s\n\n%s", cmd, helpText)
	}
	return nil
}

func tail(s []string, n int) []string {
	if len(s) <= n {
		return nil
	}
	return s[n:]
}

func noteCmd(p parsed, flags map[string]any, near any) error {
	sub := p.s(0)
	ref := p.at(1)
	refS := p.s(1)
	hasRef := len(p.pos) > 1
	switch sub {
	case "", "help", "-h", "--help":
		fmt.Printf("%s\n\n%s\n", noteHelp, refNote)
	case "ls":
		a := args{}
		if truthy(flags["all"]) {
			a["all"] = true
		}
		r, err := call("note.list", a)
		if err != nil {
			return err
		}
		notes := asList(r)
		if len(notes) == 0 {
			fmt.Println("(nenhuma nota)")
			return nil
		}
		for _, nv := range notes {
			n := asMap(nv)
			l := ""
			if truthy(flags["all"]) && truthy(n["linked"]) {
				l = "  [ligada]"
			}
			fmt.Printf("%s  %s %s%s\n", mstr(n, "id"), padEnd(mstr(n, "title"), 26), mstr(n, "file"), l)
		}
	case "new":
		title := strings.Join(tail(p.pos, 1), " ")
		if title == "" {
			return errors.New("uso: colmeia note new <título> [--near ID]")
		}
		r, err := call("note.new", args{"title": title, "near": near})
		if err != nil {
			return err
		}
		fmt.Println(show(asMap(r)["file"]))
	case "read":
		if !hasRef || refS == "" {
			return fmt.Errorf("uso: colmeia note read <ref>\n\n%s", refNote)
		}
		r, err := call("note.read", args{"ref": ref})
		if err != nil {
			return err
		}
		t := mstr(asMap(r), "text")
		os.Stdout.WriteString(t)
		if st, e := os.Stdout.Stat(); e == nil && st.Mode()&os.ModeCharDevice != 0 && !strings.HasSuffix(t, "\n") {
			os.Stdout.WriteString("\n")
		}
	case "path":
		if refS == "" {
			return fmt.Errorf("uso: colmeia note path <ref>\n\n%s", refNote)
		}
		r, err := call("note.path", args{"ref": ref})
		if err != nil {
			return err
		}
		fmt.Println(show(asMap(r)["file"]))
	case "write", "append":
		uso := "uso: colmeia note " + sub + " <ref> <texto...|->"
		if refS == "" {
			return fmt.Errorf("%s\n\n%s", uso, refNote)
		}
		if len(p.pos) < 3 {
			return errors.New(uso)
		}
		t, err := readText(p.pos[2:])
		if err != nil {
			return err
		}
		r, err := call("note.write", args{"ref": ref, "text": t, "append": sub == "append"})
		if err != nil {
			return err
		}
		fmt.Println(show(asMap(r)["file"]))
	case "rm":
		if refS == "" {
			return fmt.Errorf("uso: colmeia note rm <ref> [--file]\n\n%s", refNote)
		}
		var f any
		if flags["file"] == true {
			f = true
		}
		_, err := call("note.rm", args{"ref": ref, "file": f})
		return err
	default:
		return fmt.Errorf("subcomando desconhecido: note %s\n\n%s", sub, noteHelp)
	}
	return nil
}
