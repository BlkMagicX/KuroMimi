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
	put(".explore/index.json", "{\"versions\":[{\"experiments\":[\"old\"]},{}]}")
	put("experiments/old/run.py", "")
	put("experiments/new/run.py", "")
	put("outputs/new/raw/private.csv", "secret")
	put("outputs/new/tab/.private.csv", "secret")
	put("outputs/new/tab/raw/data.csv", "secret")
	put("outputs/new/tab/draft.partial.csv", "unfinished")
	put("outputs/new/report/code.py", "source")
	put("outputs/new/tab/table.csv", "rows")
	put("outputs/old/fig/old.pdf", "old")
	put("outputs/orphan/report/summary.md", "orphan")
	x, e := getIndex(Access{ID: "test", Root: root, Workspace: "/test"})
	if e != nil {
		t.Fatal(e)
	}
	defer func() { x.watcher.Close(); delete(indexes, x.id) }()
	w := httptest.NewRecorder()
	x.list(w, httptest.NewRequest("GET", "/index", nil))
	if !strings.Contains(w.Body.String(), "table.csv") {
		t.Fatal(w.Body)
	}
	for _, s := range []string{"private", "draft", "data.csv", "code.py", "old.pdf", "orphan"} {
		if strings.Contains(w.Body.String(), s) {
			t.Fatal(s)
		}
	}
	x.RLock()
	m := x.units["new/tab"]["new/tab/table.csv"]
	wake := x.wake
	x.RUnlock()
	body := fmt.Sprintf("[{\"path\":\"new/tab/table.csv\",\"mtime\":%d,\"size\":4}]", m[1])
	w = httptest.NewRecorder()
	x.batch(w, httptest.NewRequest("POST", "/batch", strings.NewReader(body)))
	if w.Code != 200 || w.Body.String() != "rows" {
		t.Fatal(w.Code)
	}
	put("outputs/new/tab/table.csv", "updated")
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
