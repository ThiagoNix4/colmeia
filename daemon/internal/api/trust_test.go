package api

import (
	"testing"
	"time"

	"colmeia/daemon/internal/term"
)

func TestTrustDetect(t *testing.T) {
	if !trustDialog("❯ 1. Yes, I trust this folder") || trustDialog("hello") {
		t.Fatal("trustDialog")
	}
	if !trustExited("folder isn't trusted") || trustExited("ok") {
		t.Fatal("trustExited")
	}
	if !endsAtPrompt("x\nuser@h:~$ \n") || endsAtPrompt("curl: cert isn't trusted\nworking") {
		t.Fatal("endsAtPrompt")
	}
}

type listMgr struct {
	term.Manager
	infos []term.Info
}

func (l listMgr) List() []term.Info { return l.infos }

func TestUniqueTitle(t *testing.T) {
	s := &Server{}
	m := listMgr{infos: []term.Info{{Title: "A"}, {Title: "a-2"}}}
	if got := s.uniqueTitle(m, "A"); got != "A-3" {
		t.Fatal(got)
	}
	if got := s.uniqueTitle(m, "B"); got != "B" {
		t.Fatal(got)
	}
}

func TestOpenMenu(t *testing.T) {
	menus := []string{
		"Teach auto mode\n\n❯ 1. Yes\n  2. No\n\nEnter to confirm · Esc to cancel",
		"Bash command\n  ls\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel",
		"Pick\n❯ 1. A\n  2. B\n↑/↓ to navigate",
	}
	for _, m := range menus {
		if openMenu(m) == "" {
			t.Fatal(m)
		}
	}
	if openMenu("╭──╮\n│ > │\n╰──╯\n  ? for shortcuts") != "" {
		t.Fatal("idle prompt")
	}
}

func TestOpenMenuTrustFixture(t *testing.T) {
	scr := "Do you trust the files in this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit"
	if !trustDialog(scr) {
		t.Fatal("trust fixture")
	}
}

func TestOpenMenuAnswered(t *testing.T) {
	answered := "Do you want to proceed?\n❯ 1. Yes\n  2. No\n\n● Ran ls\n  file.txt\n\n> \n  ? for shortcuts"
	if openMenu(answered) != "" {
		t.Fatal("answered prompt blocked")
	}
	live := "Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel"
	if openMenu(live) == "" {
		t.Fatal("live menu")
	}
}

type waitMgr struct {
	term.Manager
	preset, text string
}

func (w waitMgr) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) { return true, 0 }
func (w waitMgr) Get(string) (term.Info, bool) {
	return term.Info{Title: "b", Preset: w.preset, Alive: true}, true
}
func (w waitMgr) Read(string, int) (string, error)  { return w.text, nil }
func (w waitMgr) ReadScreen(string) (string, error) { return w.text, nil }

func TestTrustExitedBashCard(t *testing.T) {
	txt := "curl: cert isn't trusted\nuser@h:~$ \n"
	bash := func(string) bool { return false }
	cl := func(string) bool { return true }
	if r := waitOne(waitMgr{preset: "sh", text: txt}, bash, "b", 0, 0); r["status"] == "saiu" {
		t.Fatal("bash card reported saiu")
	}
	if r := waitOne(waitMgr{preset: "c", text: txt}, cl, "b", 0, 0); r["status"] != "saiu" {
		t.Fatal("claude card should be saiu")
	}
}
