package main

import (
	"fmt"
	"os"
	"regexp"
	"strings"
	"unicode/utf16"
)

// Espaço no sentido do JS (\s): inclui BOM e NBSP, não inclui U+0085.
func isJSSpace(r rune) bool {
	switch r {
	case ' ', '\t', '\n', '\v', '\f', '\r', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

func trimRightJS(s string) string { return strings.TrimRightFunc(s, isJSSpace) }

// padEnd por unidades UTF-16 (como String.prototype.padEnd).
func padEnd(s string, n int) string {
	l := len(utf16.Encode([]rune(s)))
	if l >= n {
		return s
	}
	return s + strings.Repeat(" ", n-l)
}

func u16len(s string) int { return len(utf16.Encode([]rune(s))) }

const (
	defaultLines = 40
	rawLinesRead = 60
	rawLinesAsk  = 80
	resultLines  = 200
	resumoMax    = 40
)

var (
	footer = []*regexp.Regexp{
		regexp.MustCompile(`(?i)auto mode on`), regexp.MustCompile(`(?i)shift\+tab to cycle`),
		regexp.MustCompile(`(?i)esc to interrupt`), regexp.MustCompile(`(?i)ctrl\+p commands`),
		regexp.MustCompile(`(?i)\? for shortcuts`), regexp.MustCompile(`(?i)^\s*tip:`),
	}
	letterOrDigit = regexp.MustCompile(`[\p{L}\p{N}]`)
	resumoLine    = regexp.MustCompile(`^[\s\x{FEFF}\p{Z}⏺•●*>\-│]*RESUMO:`)
	resumoEmpty   = regexp.MustCompile(`RESUMO:\s*$`)
	blank         = regexp.MustCompile(`^\s*$`)
	shellPrompt   = regexp.MustCompile(`^PS [A-Za-z]:\\[^>]*>\s*$|^\S+@\S+:\S*[$#%]\s*$|^[$%#>❯]\s*$`)
	resumoEnd     = []*regexp.Regexp{
		blank, shellPrompt, regexp.MustCompile(`▣`), regexp.MustCompile(`(?i)^\s*build\s+·`),
		regexp.MustCompile(`^\s*[>$❯]\s*$`), regexp.MustCompile(`^\s*·`),
	}
)

func anyMatch(res []*regexp.Regexp, s string) bool {
	for _, re := range res {
		if re.MatchString(s) {
			return true
		}
	}
	return false
}

// compact remove ruído de TUI: espaços à direita, molduras, rodapés e vazias repetidas.
func compact(text string) string {
	out := []string{}
	for _, raw := range strings.Split(text, "\n") {
		line := trimRightJS(raw)
		if line == "" {
			if len(out) > 0 && out[len(out)-1] != "" {
				out = append(out, "")
			}
			continue
		}
		if !letterOrDigit.MatchString(line) || anyMatch(footer, line) {
			continue
		}
		out = append(out, line)
	}
	for len(out) > 0 && out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return strings.Join(out, "\n")
}

// printResult imprime o bloco do último RESUMO: (até 40 linhas).
func printResult(text string) {
	all := strings.Split(compact(text), "\n")
	idx := -1
	for i, l := range all {
		if resumoLine.MatchString(l) {
			idx = i
		}
	}
	if idx < 0 {
		fmt.Fprintln(os.Stderr, "[sem RESUMO: na tela; mostrando as últimas 40 linhas]")
		if len(all) > 40 {
			all = all[len(all)-40:]
		}
		fmt.Println(strings.Join(all, "\n"))
		return
	}
	out := []string{}
	for _, line := range all[idx:] {
		if len(out) >= resumoMax {
			break
		}
		if len(out) == 1 && resumoEmpty.MatchString(out[0]) && blank.MatchString(line) {
			continue
		}
		if anyMatch(resumoEnd, line) {
			break
		}
		out = append(out, line)
	}
	for len(out) > 1 && shellPrompt.MatchString(out[len(out)-1]) {
		out = out[:len(out)-1]
	}
	fmt.Println(strings.Join(out, "\n"))
}
