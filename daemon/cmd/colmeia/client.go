package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"

	"colmeia/daemon/internal/auth"
)

type args = map[string]any

// sockPath: $COLMEIA_SOCK, $COLMEIA_SOCK_PATH ou o padrão da instância.
func sockPath() string {
	if v := os.Getenv("COLMEIA_SOCK"); v != "" {
		return v
	}
	if v := os.Getenv("COLMEIA_SOCK_PATH"); v != "" {
		return v
	}
	return defaultSock(auth.Instance())
}

// callTimeout: prazo padrão das chamadas ao daemon (evita CLI presa para sempre).
// wait/ask são longos por natureza e ficam sem prazo.
const callTimeout = 60 * time.Second

// call: uma linha JSON por conexão; devolve o "result" decodificado.
func call(cmd string, a args) (any, error) {
	if a == nil {
		a = args{}
	}
	if from := os.Getenv("COLMEIA_CARD_ID"); from != "" {
		if _, ok := a["from"]; !ok {
			a["from"] = from
		}
	}
	if tok := os.Getenv("COLMEIA_TOKEN"); tok != "" {
		if _, ok := a["token"]; !ok {
			a["token"] = tok
		}
	}
	for k, v := range a { // undefined do JS: chave omitida
		if v == nil {
			delete(a, k)
		} else if f, ok := v.(float64); ok && (math.IsNaN(f) || math.IsInf(f, 0)) {
			a[k] = nil
		}
	}
	sock := sockPath()
	conn, err := dial(sock)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) {
			return nil, fmt.Errorf("Colmeia não está aberto (socket %s)", sock)
		}
		return nil, err
	}
	defer conn.Close()
	if cmd != "wait" && cmd != "ask" {
		_ = conn.SetDeadline(time.Now().Add(callTimeout))
	}
	b, _ := json.Marshal(map[string]any{"id": 1, "cmd": cmd, "args": a})
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return nil, err
	}
	line, err := bufio.NewReaderSize(conn, 1<<16).ReadBytes('\n')
	if err != nil && !(errors.Is(err, io.EOF) && len(line) > 0) {
		return nil, errors.New("resposta inválida do Colmeia")
	}
	var res struct {
		OK     bool            `json:"ok"`
		Result json.RawMessage `json:"result"`
		Error  any             `json:"error"`
	}
	if json.Unmarshal(line, &res) != nil {
		return nil, errors.New("resposta inválida do Colmeia")
	}
	if !res.OK {
		return nil, errors.New(jsStr(res.Error))
	}
	var out any
	if len(res.Result) > 0 {
		_ = json.Unmarshal(res.Result, &out)
	}
	return out, nil
}

// jsStr: String(v) do JS para valores JSON.
func jsStr(v any) string {
	switch x := v.(type) {
	case nil:
		return "undefined"
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// show: console.log(v) para o que a CLI imprime direto.
func show(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return jsStr(v)
}

func asMap(v any) map[string]any { m, _ := v.(map[string]any); return m }
func asList(v any) []any         { l, _ := v.([]any); return l }
func mstr(m map[string]any, k string) string {
	if v, ok := m[k]; ok && v != nil {
		return jsStr(v)
	}
	return ""
}

// ---- flags ----

var boolFlags = map[string]bool{"pipe": true, "all": true, "any": true, "raw": true, "result": true, "clear": true, "json": true, "file": true, "enter": true, "worker": true, "help": true, "free": true, "short": true}

type parsed struct {
	pos   []string
	flags map[string]any
}

func parse(argv []string) parsed {
	p := parsed{flags: map[string]any{}}
	for i := 0; i < len(argv); i++ {
		a := argv[i]
		if strings.HasPrefix(a, "--") {
			k := a[2:]
			switch {
			case strings.HasPrefix(k, "no-"):
				p.flags[k[3:]] = false
			case !boolFlags[k] && i+1 < len(argv) && !strings.HasPrefix(argv[i+1], "--"):
				i++
				p.flags[k] = argv[i]
			default:
				p.flags[k] = true
			}
		} else {
			p.pos = append(p.pos, a)
		}
	}
	return p
}

func (p parsed) at(i int) any {
	if i < len(p.pos) {
		return p.pos[i]
	}
	return nil
}
func (p parsed) s(i int) string {
	if i < len(p.pos) {
		return p.pos[i]
	}
	return ""
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	}
	return true
}

// num: Number(v) do JS (true→1, ""→0, inválido→NaN).
func num(v any) float64 {
	switch x := v.(type) {
	case bool:
		if x {
			return 1
		}
		return 0
	case string:
		t := strings.TrimFunc(x, isJSSpace)
		if t == "" {
			return 0
		}
		f, err := strconv.ParseFloat(t, 64)
		if err != nil {
			return math.NaN()
		}
		return f
	}
	return math.NaN()
}

func notFalse(v any) bool { b, ok := v.(bool); return !(ok && !b) } // flags.enter !== false

func linesFlag(f map[string]any, def int) any {
	if truthy(f["lines"]) {
		return num(f["lines"])
	}
	return def
}

// readText: "-" lê do stdin (sem BOM; CRLF→LF no Windows; sem \n final).
func readText(parts []string) (string, error) {
	if len(parts) == 1 && parts[0] == "-" {
		b, err := io.ReadAll(os.Stdin)
		if err != nil {
			return "", err
		}
		b = []byte(strings.TrimPrefix(string(b), "\ufeff"))
		s := strings.ToValidUTF8(string(b), "�")
		if isWindows {
			s = strings.ReplaceAll(s, "\r\n", "\n")
		}
		return strings.TrimSuffix(s, "\n"), nil
	}
	return strings.Join(parts, " "), nil
}
