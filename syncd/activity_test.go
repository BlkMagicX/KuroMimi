package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWorkspaceActivity(t *testing.T) {
	t.Chdir(t.TempDir())
	root := filepath.Join(t.TempDir(), "study")
	a := Access{ID: "study", Root: root, Workspace: "/study", Admin: "private-admin", AccessRevision: "1", Members: map[string]member{}}
	a.grant("private-reader", "read")
	a.grant("private-author", "experiment")
	put := func(path string, v any) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("access/study.json", a)
	put(filepath.Join(root, "experiments", "trial", "meta"), 0)
	put(filepath.Join(root, ".explore", "index.json"), result{"versions": []result{{}}})
	x, err := getIndex(a)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { x.watcher.Close(); delete(indexes, x.id) }()
	token := issue(a.ID, "private-reader", a.AccessRevision, time.Minute)
	request := func(body string, code int) map[string]*subject {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, "/activity", strings.NewReader(body))
		r.SetPathValue("id", a.ID)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		activityHandler(w, r)
		if w.Code != code || strings.Contains(w.Body.String(), "private-") {
			t.Fatal(w.Code, w.Body)
		}
		if code != 200 {
			return nil
		}
		var d struct {
			Self  int
			Items map[string]*subject
		}
		if json.Unmarshal(w.Body.Bytes(), &d) != nil || d.Self != 1 {
			t.Fatal(w.Body)
		}
		return d.Items
	}
	initial := request("", 200)
	obj := initial["e:trial"]
	if obj.Owner != 0 || len(obj.People) != 0 || initial["v:1"].Owner != 0 {
		t.Fatal(initial)
	}
	visit := "{\"visit\":\"" + obj.ID + "\"}"
	request(strings.Replace(visit, "}", ",\"owner\":1}", 1), 400)
	request("{\"visit\":\"unknown\"}", 410)
	got := request(visit, 200)["e:trial"]
	if got.People[1].Viewed == 0 || got.People[1].Edited != 0 || len(got.People) != 1 {
		t.Fatal(got)
	}
	put(filepath.Join(activityDir(a), "inbox", "001.json"), receipt{Action: "edit", Actor: digest("private-author"), Name: "e:trial", At: 100})
	got = request("", 200)["e:trial"]
	if got.People[2].Edited != 100 || got.People[1].Viewed == 0 || got.Owner != 0 {
		t.Fatal(got)
	}
	delete(a.Members, "private-reader")
	a.grant("third", "read")
	if a.seat("private-author") != 2 || a.seat("third") != 3 {
		t.Fatal("renumbered members")
	}
	put("access/study.json", a)
	request("", 401)
}
func TestActivityLifecycle(t *testing.T) {
	a := Access{Admin: "admin", Members: map[string]member{}}
	a.grant("editor", "full")
	s := activityState{Items: map[string]*subject{}}
	apply := func(action, name, target, who string) { s.apply(a, receipt{action, name, target, digest(who), 100}) }
	apply("create", "e:test", "", "editor")
	apply("publish", "v:2", "", "editor")
	id := s.Items["e:test"].ID
	apply("rename", "e:test", "e:new", "admin")
	apply("archive", "e:new", "", "admin")
	apply("restore", "e:new", "", "admin")
	if s.Items["e:test"] != nil || s.Items["e:new"].ID != id || s.Items["e:new"].Owner != 1 || s.Items["v:2"].Owner != 1 {
		t.Fatal(s)
	}
	apply("delete", "e:new", "", "admin")
	apply("create", "e:new", "", "admin")
	if s.Items["e:new"].ID == id || len(s.Items["e:new"].People) != 1 || s.Items["e:new"].Owner != 0 {
		t.Fatal(s)
	}
}
