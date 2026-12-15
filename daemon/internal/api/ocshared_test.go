package api

import "testing"

func TestOcParseLine(t *testing.T) {
	u, p := ocParseLine("server listening on http://127.0.0.1:34061")
	if u != "http://127.0.0.1:34061" || p != "" {
		t.Fatal(u, p)
	}
	if u, p = ocParseLine("server password abc_DEF-1"); u != "" || p != "abc_DEF-1" {
		t.Fatal(u, p)
	}
}

func TestOcUseSharedNoStandalone(t *testing.T) {
	if c, p := ocUseShared("opencode mini -m x", "{}"); c != "opencode mini -m x" || p != "" {
		t.Fatal(c, p)
	}
}
