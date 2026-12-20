package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Only this service writes the snapshot. Signed workspace operations on the
// SSH side leave small atomic receipts, even while the HTTPS service is down.
type stamp struct {
	Viewed int64 "json:\"viewed\""
	Edited int64 "json:\"edited,omitempty\""
}
type subject struct {
	ID     string        "json:\"id\""
	Owner  int           "json:\"owner\""
	People map[int]stamp "json:\"people\""
}
type activityState struct {
	LastExperiment int
	Numbers        map[string]*numbering
	Workspace      string
	Items          map[string]*subject
	Applied        map[string]bool "json:\",omitempty\""
}
type receipt struct {
	Action, Name, Target, Actor string
	At                          int64
}

var activityMu sync.Mutex
var errGone = errors.New("subject no longer available")

func (a *Access) seat(key string) int {
	if key == a.Admin {
		return 0
	}
	return a.position(digest(key))
}
func (a *Access) position(id string) int {
	if id == digest(a.Admin) {
		return 0
	}
	for j, v := range a.Order {
		if id == v {
			return j + 1
		}
	}
	return -1
}
func (a *Access) assign() bool {
	// Legacy grants lack timestamps. Give them a deterministic initial order.
	var ids []string
	for k := range a.Members {
		if a.seat(k) < 0 {
			ids = append(ids, digest(k))
		}
	}
	sort.Strings(ids)
	a.Order = append(a.Order, ids...)
	return len(ids) > 0
}
func activityDir(a Access) string {
	return filepath.Join("activity", digest(a.ID+"\n"+a.Workspace+"\n"+a.Admin))
}
func (s *activityState) add(k string, owner int) *subject {
	t := &subject{ID: random(), Owner: owner, People: map[int]stamp{}}
	s.Items[k] = t
	return t
}
func (t *subject) touch(who int, at int64, edit bool) bool {
	p := t.People[who]
	if !edit && p.Viewed > 0 && at-p.Viewed < 60 {
		return false
	}
	if at > p.Viewed {
		p.Viewed = at
	}
	if edit && at > p.Edited {
		p.Edited = at
	}
	t.People[who] = p
	return true
}
func (s *activityState) apply(a Access, e receipt) {
	n := a.position(e.Actor)
	if n < 0 || e.At <= 0 {
		return
	}
	t := s.Items[e.Name]
	switch e.Action {
	case "delete_stage":
		if t != nil {
			s.forgetStage(t.ID, e.Target)
			t.touch(n, e.At, true)
		}
		return
	case "delete", "delete_archive":
		if t != nil {
			delete(s.Numbers, t.ID)
		}
		delete(s.Items, e.Name)
		return
	case "create", "publish":
		// A filesystem event can seed the entry before its create receipt arrives.
		if t == nil {
			t = s.add(e.Name, n)
		} else {
			t.Owner = n
		}
	case "edit", "archive", "restore", "rename":
		if t == nil {
			t = s.add(e.Name, 0)
		}
		if e.Action == "rename" {
			delete(s.Items, e.Name)
			s.Items[e.Target] = t
		}
	default:
		return
	}
	t.touch(n, e.At, true)
}
func saveActivity(path string, s *activityState) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".stage-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(s)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
func (x *Index) subjects() map[string]bool {
	x.RLock()
	defer x.RUnlock()
	names := map[string]bool{}
	for i, v := range x.history {
		names["v:"+strconv.Itoa(i+1)] = true
		for _, n := range v.Experiments {
			names["e:"+n] = true
		}
		for _, n := range v.Archived {
			names["e:"+n] = true
		}
	}
	for _, n := range x.names {
		names["e:"+n] = true
	}
	if entries, err := os.ReadDir(filepath.Join(x.root, ".archive")); err == nil {
		for _, p := range entries {
			if p.IsDir() && safe(p.Name()) {
				names["e:"+p.Name()] = true
			}
		}
	}
	return names
}

// visit is an opaque subject ID, never a device, role, owner or timestamp.
func (x *Index) activity(a Access, who int, visit string) (result, error) {
	activityMu.Lock()
	defer activityMu.Unlock()
	dir := activityDir(a)
	queue := filepath.Join(dir, "inbox")
	if err := os.MkdirAll(queue, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "state.json")
	s := activityState{Workspace: a.Workspace, Items: map[string]*subject{}}
	raw, err := os.ReadFile(path)
	dirty := errors.Is(err, os.ErrNotExist)
	if !dirty && (err != nil || json.Unmarshal(raw, &s) != nil || s.Workspace != a.Workspace || s.Items == nil) {
		return nil, conflict
	}
	files, err := os.ReadDir(queue)
	if err != nil {
		return nil, err
	}
	applied := map[string]bool{}
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".json") || !f.Type().IsRegular() {
			continue
		}
		applied[f.Name()] = true
		if s.Applied[f.Name()] {
			continue
		}
		b, err := os.ReadFile(filepath.Join(queue, f.Name()))
		var e receipt
		if err != nil || json.Unmarshal(b, &e) != nil {
			return nil, conflict
		}
		s.apply(a, e)
		dirty = true
	}
	s.Applied = applied
	names := x.subjects()
	view := map[string]*subject{}
	found := visit == ""
	for k := range names {
		t := s.Items[k]
		if t == nil {
			// A rename or deletion can precede the filesystem index notification.
			if strings.HasPrefix(k, "e:") && !x.exists(k[2:]) {
				continue
			}
			t = s.add(k, 0)
			dirty = true
		}
		if t.ID == visit && who >= 0 {
			found = true
			dirty = t.touch(who, time.Now().Unix(), false) || dirty
		}
		view[k] = t
	}
	writer := who == 0
	for k, v := range a.Members {
		if a.seat(k) == who {
			writer = v.Role == "full" || v.Role == "experiment"
		}
	}
	folders, published, added := x.folders(&s, view, writer)
	if dirty || added {
		if err := saveActivity(path, &s); err != nil {
			return nil, err
		}
		x.signalActivity()
	}
	for name := range applied {
		os.Remove(filepath.Join(queue, name))
	}
	if !found {
		return nil, errGone
	}
	members := map[int]result{0: {"role": "admin"}}
	for k, v := range a.Members {
		if slot := a.seat(k); slot > 0 {
			members[slot] = result{"role": v.Role, "label": v.Label}
		}
	}
	return result{"folders": folders, "publishedDirs": published, "self": who, "members": members, "items": view, "workspace": a.Workspace, "id": a.ID}, nil
}
func (x *Index) exists(n string) bool {
	for _, d := range []string{"experiments", ".archive"} {
		if st, e := os.Lstat(filepath.Join(x.root, d, n)); e == nil && st.IsDir() {
			return true
		}
	}
	return false
}
func (x *Index) signalActivity() {
	x.Lock()
	defer x.Unlock()
	if x.broken {
		return
	}
	x.activityRev = random()
	close(x.activityWake)
	x.activityWake = make(chan struct{})
}
func activityHandler(w http.ResponseWriter, r *http.Request) {
	a, ok := access(r.PathValue("id"))
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || !lookup(a, token, false) {
		w.WriteHeader(401)
		return
	}
	mu.Lock()
	key := sessions[token].Key
	mu.Unlock()
	who := a.seat(key)
	if who < 0 {
		w.WriteHeader(403)
		return
	}
	var req struct{ Visit string }
	if r.Method == "POST" {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512))
		d.DisallowUnknownFields()
		if d.Decode(&req) != nil || d.Decode(&struct{}{}) != io.EOF || req.Visit == "" {
			w.WriteHeader(400)
			return
		}
	}
	x, err := getIndex(a)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	out, err := x.activity(a, who, req.Visit)
	if err == errGone {
		w.WriteHeader(410)
		return
	}
	if err == conflict {
		w.WriteHeader(409)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	json.NewEncoder(w).Encode(out)
}

// Seed each existing registered workspace without opening research files for write.
func seedActivity() {
	entries, _ := os.ReadDir("access")
	for _, file := range entries {
		if !strings.HasSuffix(file.Name(), ".json") {
			continue
		}
		id := strings.TrimSuffix(file.Name(), ".json")
		a, ok := access(id)
		if !ok {
			continue
		}
		if x, err := getIndex(a); err == nil {
			_, _ = x.activity(a, 0, "")
		}
	}
}
