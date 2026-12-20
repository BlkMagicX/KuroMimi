package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/fsnotify/fsnotify"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type meta [4]int64
type unit map[string]meta
type edition struct{ Experiments, Archived []string }
type Index struct {
	stages             map[string]int64
	publishedDirs      map[string]map[string]int64
	activityRev, inbox string
	activityWake       chan struct{}
	sync.RWMutex
	id, workspace, root string
	watcher             *fsnotify.Watcher
	watches             map[string]bool
	units               map[string]unit
	names               []string
	history             []edition
	rev, prev           string
	changed             []string
	wake                chan struct{}
	broken              bool
}

var indexes = map[string]*Index{}
var guard sync.Mutex

func getIndex(a Access) (*Index, error) {
	guard.Lock()
	defer guard.Unlock()
	root := filepath.Clean(a.Root)
	if x := indexes[a.ID]; x != nil {
		if x.root == root && x.workspace == a.Workspace {
			x.RLock()
			bad := x.broken
			x.RUnlock()
			if !bad {
				return x, nil
			}
		}
		x.watcher.Close()
		delete(indexes, a.ID)
	}
	w, e := fsnotify.NewBufferedWatcher(2048)
	if e != nil {
		return nil, e
	}
	x := &Index{activityRev: random(), activityWake: make(chan struct{}), id: a.ID, root: root, workspace: a.Workspace, watcher: w, wake: make(chan struct{}), watches: map[string]bool{}}
	if a.Admin != "" {
		x.inbox, _ = filepath.Abs(filepath.Join(activityDir(a), "inbox"))
		if os.MkdirAll(x.inbox, 0700) == nil {
			_ = w.Add(x.inbox)
		}
	}
	if e = x.scan(nil); e != nil {
		w.Close()
		return nil, e
	}
	indexes[a.ID] = x
	go x.watch()
	return x, nil
}

var formats = map[string]string{
	"fig":    " .pdf .png .svg .jpg .jpeg .eps .tif .tiff .webp ",
	"tab":    " .csv .json .jsonl ",
	"report": " .json .jsonl .md .markdown .pdf .html .htm .txt .docx .tex .rst .ipynb ",
}
var readableFormats = " .pdf .png .svg .jpg .jpeg .eps .tif .tiff .webp .csv .json .jsonl .md .markdown .html .htm .txt .docx .tex .rst .ipynb "

func safe(n string) bool {
	return n != "" && !strings.HasPrefix(n, ".") && !strings.HasPrefix(n, "~") &&
		!strings.ContainsAny(n, "\\/:") && !strings.EqualFold(n, "raw") &&
		!strings.EqualFold(n, "__pycache__") && n != "node_modules" && n != "venv"
}
func eligible(group, name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	low := strings.ToLower(name)
	allowed := readableFormats
	if group != "" {
		allowed = formats[group]
	}
	return safe(name) && ext != "" && strings.Contains(allowed, " "+ext+" ") &&
		!strings.HasSuffix(low, ".tmp.csv") && !strings.HasSuffix(low, ".partial.csv") &&
		!strings.HasSuffix(low, ".tmp") && !strings.HasSuffix(low, ".partial")
}
func (x *Index) dir(rel string) (bool, error) {
	p := filepath.Join(x.root, rel)
	s, e := os.Lstat(p)
	if os.IsNotExist(e) {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	if !s.IsDir() || s.Mode()&os.ModeSymlink != 0 {
		return false, nil
	}
	if !x.watches[p] {
		if e = x.watcher.Add(p); e != nil {
			return false, e
		}
		x.watches[p] = true
	}
	return true, nil
}
func (x *Index) scanUnit(exp string) error {
	delete(x.units, exp)
	delete(x.publishedDirs, exp)
	base := "outputs/" + exp
	ok, e := x.dir(base)
	if e != nil || !ok {
		return e
	}
	entries := unit{}
	dirs := map[string]int64{}
	e = filepath.WalkDir(filepath.Join(x.root, base), func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		rel, _ := filepath.Rel(x.root, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if !safe(d.Name()) {
				return filepath.SkipDir
			}
			ok, e := x.dir(rel)
			if e != nil {
				return e
			}
			if !ok {
				return filepath.SkipDir
			}
			dirs[rel[8:]] = created(p)
			return nil
		}
		if !eligible("", d.Name()) || d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		st, e := d.Info()
		if e != nil {
			return e
		}
		if st.Mode().IsRegular() {
			entries[rel[8:]] = metadata(st)
		}
		return nil
	})
	if e == nil {
		x.units[exp] = entries
		x.publishedDirs[exp] = dirs
	}
	return e
}
func metadata(s fs.FileInfo) meta {
	return meta{s.Size(), s.ModTime().UnixNano(), s.ModTime().UnixNano(), 0}
}
func (x *Index) scan(dirty map[string]bool) error {
	x.Lock()
	defer x.Unlock()
	x.changed = nil
	foldersChanged := dirty == nil
	if dirty == nil {
		for p := range x.watches {
			x.watcher.Remove(p)
		}
		x.watches = map[string]bool{}
		x.units = map[string]unit{}
		x.stages = map[string]int64{}
		x.publishedDirs = map[string]map[string]int64{}
		x.names = []string{}
		x.history = nil
		for _, d := range []string{"", "experiments", "outputs", ".explore"} {
			ok, e := x.dir(d)
			if e != nil {
				return e
			}
			if !ok {
				continue
			}
			if d == ".explore" {
				p := filepath.Join(x.root, d, "index.json")
				if st, e := os.Lstat(p); e != nil || !st.Mode().IsRegular() {
					return errors.New("missing history")
				}
				b, e := os.ReadFile(p)
				if e != nil {
					return e
				}
				var h struct{ Versions []edition }
				if json.Unmarshal(b, &h) != nil || h.Versions == nil {
					return errors.New("invalid history")
				}
				x.history = h.Versions
			}
			if d == "experiments" {
				dirs, e := os.ReadDir(filepath.Join(x.root, d))
				if e != nil {
					return e
				}
				for _, p := range dirs {
					if p.IsDir() && !strings.HasPrefix(p.Name(), "__") && safe(p.Name()) {
						x.names = append(x.names, p.Name())
						x.scanStages(p.Name())
					}
				}
			}
		}
		if x.watches[filepath.Join(x.root, "outputs")] {
			for _, exp := range x.names {
				if e := x.scanUnit(exp); e != nil {
					return e
				}
			}
		}
	} else {
		for exp := range dirty {
			if slices.Contains(x.names, exp) {
				prior := x.publishedDirs[exp]
				if e := x.scanUnit(exp); e != nil {
					return e
				}
				foldersChanged = foldersChanged || !maps.Equal(prior, x.publishedDirs[exp])
				x.changed = append(x.changed, exp)
			}
		}
	}
	if foldersChanged {
		x.activityRev = random()
		close(x.activityWake)
		x.activityWake = make(chan struct{})
	}
	x.prev = x.rev
	x.rev = random()
	close(x.wake)
	x.wake = make(chan struct{})
	return nil
}
func (x *Index) watch() {
	defer func() { x.Lock(); x.broken = true; close(x.wake); close(x.activityWake); x.Unlock() }()
	var trigger, receipts <-chan time.Time
	dirty := map[string]bool{}
	for {
		select {
		case <-receipts:
			receipts = nil
			if a, ok := access(x.id); ok && a.Workspace == x.workspace {
				if _, err := x.activity(a, 0, ""); err != nil {
					x.signalActivity()
				}
			}
		case ev, ok := <-x.watcher.Events:
			if !ok {
				return
			}
			if filepath.Dir(ev.Name) == x.inbox {
				if strings.HasSuffix(ev.Name, ".json") && !ev.Has(fsnotify.Remove) && receipts == nil {
					receipts = time.After(120 * time.Millisecond)
				}
				continue
			}
			rel, _ := filepath.Rel(x.root, ev.Name)
			p := strings.Split(filepath.ToSlash(rel), "/")
			if ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename) {
				for dir := range x.watches {
					if dir == ev.Name || strings.HasPrefix(dir, ev.Name+string(os.PathSeparator)) {
						x.watcher.Remove(dir)
						delete(x.watches, dir)
					}
				}
			}
			switch p[0] {
			case ".explore":
				if len(p) > 1 && p[1] != "index.json" {
					continue
				}
				dirty = nil
			case "experiments":
				if len(p) > 2 {
					if !stageName(p[len(p)-1]) || !ev.Has(fsnotify.Create|fsnotify.Remove|fsnotify.Rename) {
						continue
					}
					x.RLock()
					_, was := x.stages[strings.Join(p[1:], "/")]
					x.RUnlock()
					st, err := os.Lstat(ev.Name)
					if !was && (err != nil || !st.IsDir()) {
						continue
					}
				}
				if ev.Op == fsnotify.Write {
					continue
				}
				dirty = nil
			case "outputs":
				if len(p) <= 2 {
					if ev.Op == fsnotify.Write {
						continue
					}
					dirty = nil
				} else if safe(p[1]) {
					inRaw := false
					for _, seg := range p[2:] {
						if strings.EqualFold(seg, "raw") {
							inRaw = true
							break
						}
					}
					if inRaw {
						continue
					}
					if dirty != nil {
						dirty[p[1]] = true
					}
				} else {
					continue
				}
			default:
				continue
			}
		case _, ok := <-x.watcher.Errors:
			if !ok {
				return
			}
			dirty = nil
		case <-trigger:
			if dirty == nil || len(dirty) > 0 {
				if e := x.scan(dirty); e != nil {
					time.Sleep(250 * time.Millisecond)
					if x.scan(nil) != nil {
						return
					}
				}
			}
			trigger = nil
			dirty = map[string]bool{}
			continue
		}
		if trigger == nil {
			trigger = time.After(140 * time.Millisecond)
		}
	}
}
func (x *Index) matches(exp string, v int) bool {
	if !slices.Contains(x.names, exp) {
		return false
	}
	if v > 0 {
		return v < len(x.history) && slices.Contains(x.history[v-1].Experiments, exp) && !slices.Contains(x.history[v-1].Archived, exp)
	}
	for i, h := range x.history {
		if i < len(x.history)-1 && slices.ContainsFunc(h.Experiments, func(s string) bool { return strings.EqualFold(exp, s) }) {
			return false
		}
	}
	return true
}
func (x *Index) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	v, _ := strconv.Atoi(q.Get("version"))
	mod := q.Get("module")
	x.RLock()
	if v < 0 || v > 0 && v >= len(x.history) || (mod != "" && formats[mod] == "") {
		x.RUnlock()
		w.WriteHeader(409)
		return
	}
	partial := q.Get("since") != "" && q.Get("since") == x.prev && len(x.changed) > 0
	names := []string{}
	units := map[string]unit{}
	removed := []string{}
	for _, n := range x.names {
		if x.matches(n, v) {
			names = append(names, n)
		}
	}
	for exp, entries := range x.units {
		if q.Get("names") == "1" {
			break
		}
		if (partial && !slices.Contains(x.changed, exp)) || (q.Get("experiment") != "" && exp != q.Get("experiment")) || !slices.Contains(names, exp) {
			continue
		}
		if mod == "" {
			units[exp] = entries
		} else {
			filtered := unit{}
			for file, m := range entries {
				if eligible(mod, filepath.Base(file)) {
					filtered[file] = m
				}
			}
			units[exp] = filtered
		}
	}
	if partial {
		for _, k := range x.changed {
			if _, ok := units[k]; !ok {
				removed = append(removed, k)
			}
		}
	}
	data := map[string]any{"id": x.id, "workspace": x.workspace, "versionCount": len(x.history), "experiments": names, "units": units, "rev": x.rev, "partial": partial, "removed": removed}
	x.RUnlock()
	json.NewEncoder(w).Encode(data)
}

var changed = errors.New("stale file")

func (x *Index) open(name string, version int, mtime int64) (*os.File, os.FileInfo, error) {
	p := strings.Split(name, "/")
	if len(p) < 2 || version < 0 {
		return nil, nil, os.ErrNotExist
	}
	x.RLock()
	m, ok := x.units[p[0]][name]
	ok = ok && x.matches(p[0], version)
	x.RUnlock()
	if !ok {
		return nil, nil, os.ErrNotExist
	}
	if mtime != m[1] {
		return nil, nil, changed
	}
	root, e := os.OpenRoot(x.root)
	if e != nil {
		return nil, nil, e
	}
	defer root.Close()
	rel := "outputs"
	for _, n := range p {
		rel += "/" + n
		st, e := root.Lstat(rel)
		if e != nil || st.Mode()&os.ModeSymlink != 0 {
			return nil, nil, changed
		}
	}
	f, e := root.Open(rel)
	if e != nil {
		return nil, nil, e
	}
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || metadata(st) != m {
		f.Close()
		return nil, nil, changed
	}
	return f, st, nil
}
func (x *Index) file(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	v, _ := strconv.Atoi(q.Get("version"))
	mtime, _ := strconv.ParseInt(q.Get("mtime"), 10, 64)
	name := q.Get("path")
	f, st, e := x.open(name, v, mtime)
	if errors.Is(e, os.ErrNotExist) {
		w.WriteHeader(404)
		return
	}
	if e != nil {
		w.WriteHeader(409)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("ETag", fmt.Sprintf("\"%d-%d\"", st.Size(), mtime))
	http.ServeContent(w, r, name, st.ModTime(), f)
}

// Only a client-specified, bounded list of published outputs. File boundaries
// are the checked sizes in request order. No archive paths are ever extracted.
func (x *Index) batch(w http.ResponseWriter, r *http.Request) {
	var items []struct {
		Path        string
		Mtime, Size int64
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&items) != nil || len(items) == 0 || len(items) > 48 {
		w.WriteHeader(400)
		return
	}
	var total int64
	for _, i := range items {
		if i.Size < 0 || i.Size > 256<<10 {
			w.WriteHeader(400)
			return
		}
		total += i.Size
	}
	if total > 2<<20 {
		w.WriteHeader(413)
		return
	}
	buf := bytes.NewBuffer(make([]byte, 0, total))
	for _, i := range items {
		if r.Context().Err() != nil {
			return
		}
		f, st, e := x.open(i.Path, 0, i.Mtime)
		if e != nil {
			w.WriteHeader(409)
			return
		}
		if st.Size() != i.Size {
			f.Close()
			w.WriteHeader(409)
			return
		}
		_, err := io.CopyN(buf, f, i.Size)
		after, e := f.Stat()
		f.Close()
		if err != nil || e != nil || metadata(st) != metadata(after) {
			w.WriteHeader(409)
			return
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	w.Write(buf.Bytes())
}

func (x *Index) events(w http.ResponseWriter, r *http.Request, allowed func() bool) {
	w.Header().Set("Content-Type", "text/event-stream")
	rc := http.NewResponseController(w)
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	since := r.URL.Query().Get("since")
	for {
		x.RLock()
		rev, ch, bad := x.rev, x.wake, x.broken
		if r.URL.Query().Get("channel") == "activity" {
			rev, ch = x.activityRev, x.activityWake
		}
		x.RUnlock()
		if bad || !allowed() {
			return
		}
		rc.SetWriteDeadline(time.Now().Add(25 * time.Second))
		if rev != since {
			fmt.Fprintf(w, "data: %s\n\n", rev)
			since = rev
		} else {
			fmt.Fprint(w, ": alive\n\n")
		}
		if rc.Flush() != nil {
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-ch:
		case <-tick.C:
		}
	}
}

// Only the three public edition documents. No directory endpoint or arbitrary path reads.
func (x *Index) document(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	name := q.Get("path")
	v, e := strconv.Atoi(q.Get("version"))
	x.RLock()
	count := len(x.history)
	x.RUnlock()
	if e != nil || v < 1 || v > count || !slices.Contains([]string{"mainline.md", "baseline.md", "evolution.md"}, name) {
		w.WriteHeader(404)
		return
	}
	root, e := os.OpenRoot(x.root)
	if e != nil {
		w.WriteHeader(409)
		return
	}
	defer root.Close()
	rel := ""
	for _, n := range []string{".explore", strconv.Itoa(v), name} {
		rel = filepath.Join(rel, n)
		st, e := root.Lstat(rel)
		if e != nil || st.Mode()&os.ModeSymlink != 0 {
			w.WriteHeader(404)
			return
		}
	}
	f, e := root.Open(rel)
	if e != nil {
		w.WriteHeader(404)
		return
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Size() > 24<<20 {
		w.WriteHeader(409)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeContent(w, r, name, st.ModTime(), f)
}

// Never send the publication device list, project sources or unpublished files.
func (x *Index) summary(w http.ResponseWriter, a Access, token string) {
	mu.Lock()
	key := sessions[token].Key
	mu.Unlock()
	x.RLock()
	defer x.RUnlock()
	names := []string{}
	for _, n := range x.names {
		if x.matches(n, 0) {
			names = append(names, n)
		}
	}
	type leafMeta struct {
		Summary    string   `json:"summary,omitempty"`
		Verdict    string   `json:"verdict"`
		Included   *bool    `json:"included,omitempty"`
		Hypothesis string   `json:"hypothesis"`
		Evidence   []string `json:"evidence"`
	}
	type entry struct {
		Version     int      `json:"version"`
		Title       string   `json:"title"`
		Summary     string   `json:"summary"`
		Basis       []string `json:"basis"`
		Date        string   `json:"date"`
		Updated     string   `json:"updated"`
		Baseline    bool     `json:"baseline"`
		Experiments []string `json:"experiments"`
		Archived    []string `json:"archived"`
		Attachments []string `json:"attachments"`
	}
	h := struct {
		Versions []entry
		Revision string
		Goal     string
		Leaves   map[string]leafMeta
	}{[]entry{}, "initial", "", map[string]leafMeta{}}
	path := filepath.Join(x.root, ".explore", "index.json")
	if info, e := os.Lstat(path); e == nil && info.Mode().IsRegular() {
		root, e := os.OpenRoot(x.root)
		if e != nil {
			w.WriteHeader(409)
			return
		}
		defer root.Close()
		raw, e := root.ReadFile(".explore/index.json")
		if e != nil || json.Unmarshal(raw, &h) != nil || len(h.Versions) != len(x.history) {
			w.WriteHeader(409)
			return
		}
	}
	if h.Leaves == nil {
		h.Leaves = map[string]leafMeta{}
	}
	for j := range h.Versions {
		v := &h.Versions[j]
		v.Attachments = []string{}
		if v.Archived == nil {
			v.Archived = []string{}
		}
		if v.Basis == nil {
			v.Basis = []string{}
		}
		if j == len(h.Versions)-1 {
			v.Experiments = names
		}
	}
	pending := 0
	if key == a.Admin {
		for _, i := range a.Invitations {
			if i.valid(time.Now().Unix()) {
				for _, v := range i.Applications {
					if v.State == "pending" && !a.allows(v.Device) {
						pending++
					}
				}
			}
		}
	}
	json.NewEncoder(w).Encode(result{
		"id": x.id, "workspace": x.workspace, "role": a.role(key),
		"experiments": names, "versions": h.Versions, "revision": h.Revision,
		"goal": h.Goal, "leaves": h.Leaves,
		"accessRevision": a.AccessRevision, "pending": pending,
	})
}
