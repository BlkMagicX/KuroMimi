package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestExperimentNumbers(t *testing.T) {
	root := t.TempDir()
	for _, rel := range []string{"one/a/repeat", "one/b/repeat", "one/a/.cache", "two"} {
		if err := os.MkdirAll(filepath.Join(root, "experiments", rel), 0700); err != nil {
			t.Fatal(err)
		}
	}
	p := filepath.Join(root, "outputs/one/a/repeat")
	if err := os.MkdirAll(filepath.Join(p, "raw"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p, "result.png"), []byte("size"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p, "raw/dump.json"), []byte("ignored-raw-size"), 0600); err != nil {
		t.Fatal(err)
	}
	x, err := getIndex(Access{ID: "stages", Root: root, Workspace: "/stages"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { x.watcher.Close(); delete(indexes, x.id) }()
	s := activityState{Items: map[string]*subject{}}
	one := s.add("e:one", 0)
	s.add("e:two", 0)
	info, dirs, add := x.folders(&s, s.Items, true)
	if !add || len(info) != 4 || info["one/a"].Size != 4 || info["one"].Size != 4 || len(dirs) != 3 {
		t.Fatal(info, dirs)
	}
	if info["one/a/repeat"].Code != "" || info["one/b"].Code == info["one/a"].Code {
		t.Fatal(info)
	}
	if info["one"].Created != created(filepath.Join(root, "experiments/one")) {
		t.Fatal("wrong birth time")
	}
	saved, _ := json.Marshal(s)
	var restored activityState
	if err := json.Unmarshal(saved, &restored); err != nil {
		t.Fatal(err)
	}
	read, _, changed := x.folders(&restored, restored.Items, false)
	if changed || len(read) != 3 || read["one/a"].Code != info["one/a"].Code {
		t.Fatal(read)
	}
	// Legacy modules merge into the first-level unit; arbitrary output folders stay unnumbered.
	if err := os.MkdirAll(filepath.Join(root, "outputs/one/extra/same"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, m := range []string{"fig", "tab", "report"} {
		dir := filepath.Join(root, "outputs", "one", m, "a")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "old.csv"), []byte("old"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := x.scan(nil); err != nil {
		t.Fatal(err)
	}
	more, _, _ := x.folders(&restored, restored.Items, false)
	if len(more) != 3 || more["one/a"].Size != 13 || more["one/extra"].Code != "" {
		t.Fatal(more)
	}
	b := restored.Numbers[one.ID]
	b.Codes["extra"] = b.Codes[""] + "-11"
	b.Last[""] = 3 // stale counter, retained code 11 must still be respected
	more, _, _ = x.folders(&restored, restored.Items, false)
	if more["one/extra"].Code != b.Codes["extra"] || more["one/extra/same"].Code != "" {
		t.Fatal(more)
	}
	// Model a confirmed deletion, followed by a new distinct stage with the same name.
	restored.forgetStage(one.ID, "a")
	next, _, added := x.folders(&restored, restored.Items, true)
	if !added || next["one/b"].Code != info["one/b"].Code || next["one/a"].Code != b.Codes[""]+"-12" {
		t.Fatal(next)
	}
}
