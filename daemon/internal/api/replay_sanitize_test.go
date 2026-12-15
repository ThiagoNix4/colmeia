package api

import "testing"

func TestStripTermQueries(t *testing.T) {
	// in: entrada; want: o que deve sobrar ("" = query removida por inteiro).
	cases := []struct {
		name, in, want string
	}{
		// DSR / CPR
		{"DSR 5n", "\x1b[5n", ""},
		{"DSR 6n", "\x1b[6n", ""},
		{"DSR ?6n", "\x1b[?6n", ""},
		// Device Attributes
		{"DA c", "\x1b[c", ""},
		{"DA 0c", "\x1b[0c", ""},
		{"DA >c", "\x1b[>c", ""},
		{"DA >0c", "\x1b[>0c", ""},
		{"DA =c", "\x1b[=c", ""},
		{"DA =0c", "\x1b[=0c", ""},
		// janela/tamanho
		{"win 14t", "\x1b[14t", ""},
		{"win 16t", "\x1b[16t", ""},
		{"win 18t", "\x1b[18t", ""},
		{"win 19t", "\x1b[19t", ""},
		// DECRQM
		{"DECRQM ?", "\x1b[?2026$p", ""},
		{"DECRQM", "\x1b[2026$p", ""},
		// kitty keyboard
		{"kitty ?u", "\x1b[?u", ""},
		// XTVERSION
		{"XTVERSION >q", "\x1b[>q", ""},
		{"XTVERSION >0q", "\x1b[>0q", ""},
		// OSC cor (BEL e ST)
		{"OSC 10;?", "\x1b]10;?\x07", ""},
		{"OSC 11;?", "\x1b]11;?\x07", ""},
		{"OSC 12;?", "\x1b]12;?\x07", ""},
		{"OSC 4;n;?", "\x1b]4;5;?\x07", ""},
		{"OSC 10;? ST", "\x1b]10;?\x1b\\", ""},
		// DECRQSS
		{"DECRQSS", "\x1bP$q\"r\"\x1b\\", ""},

		// deve manter
		{"SGR cor", "\x1b[1;31m", "\x1b[1;31m"},
		{"SGR reset", "\x1b[0m", "\x1b[0m"},
		{"cursor H", "\x1b[1;1H", "\x1b[1;1H"},
		{"cursor A", "\x1b[2A", "\x1b[2A"},
		{"erase K", "\x1b[2K", "\x1b[2K"},
		{"mode h", "\x1b[?1004h", "\x1b[?1004h"},
		{"mode l", "\x1b[?25l", "\x1b[?25l"},
		{"paste h", "\x1b[?2004h", "\x1b[?2004h"},
		{"titulo OSC", "\x1b]0;title\x07", "\x1b]0;title\x07"},
		{"titulo OSC2", "\x1b]2;title\x07", "\x1b]2;title\x07"},
		{"OSC cor set", "\x1b]10;red\x07", "\x1b]10;red\x07"},
		{"win 2t", "\x1b[2t", "\x1b[2t"},
		{"win 8t", "\x1b[8;20;40t", "\x1b[8;20;40t"},
		{"DA reply", "\x1b[?1;2c", "\x1b[?1;2c"},
		{"CPR reply", "\x1b[1;1R", "\x1b[1;1R"},
		{"texto", "echo hi\r\n", "echo hi\r\n"},
	}
	for _, c := range cases {
		if got := stripTermQueries(c.in); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestStripTermQueriesMixed(t *testing.T) {
	in := "\x1b[32muser@host\x1b[0m:~$ " + // prompt com SGR
		"\x1b[6n" + // query (some)
		"echo hi\r\n" +
		"\x1b[c" + // query (some)
		"\x1b]0;title\x07" + // título (fica)
		"\x1b[?2004h" + // bracketed paste (fica)
		"done"
	want := "\x1b[32muser@host\x1b[0m:~$ " +
		"echo hi\r\n" +
		"\x1b]0;title\x07" +
		"\x1b[?2004h" +
		"done"
	if got := stripTermQueries(in); got != want {
		t.Errorf("mistura: got %q, want %q", got, want)
	}
}
