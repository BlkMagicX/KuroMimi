package main

import (
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPublishedScope(t *testing.T) {
	root := t.TempDir()
	put := func(name, text string) {
		t.Helper()
		p := filepath.Join(root, name)
		if e := os.MkdirAll(filepath.Dir(p), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(p, []byte(text), 0600); e != nil {
			t.Fatal(e)
		}
	}
	put(".explore/index.json", `{"versions":[{"experiments":["old"]},{}],"goal":"Unify",
		"leaves":{"old":{"verdict":"refute","included":false},"new":{"verdict":"refute","included":true}}}`)
	put("experiments/old/run.py", "")
	put("experiments/new/run.py", "")
	put("outputs/new/conclusion.md", "insight")
	put("outputs/new/overview.png", "pngdata")
	put("outputs/new/sub/ablation.csv", "rows")
	put("outputs/new/sub/raw/heavy.json", "secret")
	put("outputs/new/raw/private.csv", "secret")
	put("outputs/new/.private.csv", "secret")
	put("outputs/new/draft.partial.csv", "unfinished")
	put("outputs/new/code.py", "source")
	// Legacy fig/tab/report subfolder remains naturally compatible as an ordinary subfolder:
	put("outputs/new/tab/legacy.csv", "legacy")
	put("outputs/old/fig/old.pdf", "old")
	put("outputs/orphan/summary.md", "orphan")
	x, e := getIndex(Access{ID: "test", Root: root, Workspace: "/test"})
	if e != nil {
		t.Fatal(e)
	}
	defer func() { x.watcher.Close(); delete(indexes, x.id) }()
	w := httptest.NewRecorder()
	x.summary(w, Access{}, "")
	for _, flag := range []string{`"included":false`, `"included":true`} {
		if !strings.Contains(w.Body.String(), flag) {
			t.Fatalf("missing %s in shared summary: %s", flag, w.Body.String())
		}
	}
	w = httptest.NewRecorder()
	x.list(w, httptest.NewRequest("GET", "/index", nil))
	bodyStr := w.Body.String()
	for _, want := range []string{"conclusion.md", "overview.png", "sub/ablation.csv", "tab/legacy.csv"} {
		if !strings.Contains(bodyStr, want) {
			t.Fatalf("missing %s in %s", want, bodyStr)
		}
	}
	for _, s := range []string{"private", "heavy.json", "draft", "code.py", "old.pdf", "orphan"} {
		if strings.Contains(bodyStr, s) {
			t.Fatalf("unexpected %s in %s", s, bodyStr)
		}
	}
	x.RLock()
	m := x.units["new"]["new/sub/ablation.csv"]
	wake := x.wake
	x.RUnlock()
	body := fmt.Sprintf("[{\"path\":\"new/sub/ablation.csv\",\"mtime\":%d,\"size\":4}]", m[1])
	w = httptest.NewRecorder()
	x.batch(w, httptest.NewRequest("POST", "/batch", strings.NewReader(body)))
	if w.Code != 200 || w.Body.String() != "rows" {
		t.Fatal(w.Code)
	}
	put("outputs/new/sub/ablation.csv", "updated")
	select {
	case <-wake:
	case <-time.After(4 * time.Second):
		t.Fatal("missed change")
	}
	w = httptest.NewRecorder()
	x.batch(w, httptest.NewRequest("POST", "/batch", strings.NewReader(body)))
	if w.Code != 409 {
		t.Fatal("stale batch")
	}
}
func TestMembership(t *testing.T) {
	a := Access{ID: "demo", Admin: "owner", AccessRevision: "first"}
	token := issue(a.ID, "owner", a.AccessRevision, time.Minute)
	if !lookup(a, token, false) || a.allows("") || a.allows("unknown") {
		t.Fatal("access")
	}
	a.AccessRevision = "next"
	if lookup(a, token, false) {
		t.Fatal("stale access")
	}
	nonce := issue(a.ID, "", a.AccessRevision, time.Minute)
	if !lookup(a, nonce, true) || lookup(a, nonce, true) || lookup(a, nonce, false) {
		t.Fatal("challenge reused")
	}
}
