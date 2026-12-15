package api

import (
	"regexp"
)

// stripRe: queries de terminal (pedidos que fazem o terminal responder). Ao
// reanexar, o xterm.js re-interpreta o replay e responde cada uma delas de novo;
// a resposta velha cai na entrada do shell novo. Removemos só as queries — SGR,
// cursor, mode set/reset, títulos OSC e texto ficam intactos.
var stripRe = regexp.MustCompile(
	`\x1b\[\??[0-9]+n` + // DSR / CPR (ESC[5n, ESC[6n, ESC[?6n…)
		`|\x1b\[[>=]?[0-9]*c` + // Device Attributes (ESC[c, ESC[>c, ESC[=c…)
		`|\x1b\[(?:14|16|18|19)t` + // relatório de janela/tamanho
		`|\x1b\[\??[0-9]+\$p` + // DECRQM
		`|\x1b\[\?u` + // kitty keyboard query
		`|\x1b\[>[0-9]*q` + // XTVERSION (ESC[>q, ESC[>0q)
		`|\x1b\](?:10|11|12|4;[0-9]+);\?(?:\x07|\x1b\\)` + // OSC cor (query)
		`|\x1bP\$q[^\x1b]*?\x1b\\`, // DECRQSS
)

// stripTermQueries remove as queries de terminal de um replay, sem mexer no resto.
func stripTermQueries(s string) string {
	return stripRe.ReplaceAllString(s, "")
}
