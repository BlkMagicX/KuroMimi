package main

import (
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Only experiments/ defines a chat or session. Sync mirrors outputs/<exp>/ 1:1
// (excluding raw/), giving every experiment and subexperiment one unique code (exp-1-1).
type numbering struct {
	Codes map[string]string
	Last  map[string]int
}
type folderInfo struct {
	Code    string `json:"code,omitempty"`
	Created int64  `json:"created"`
	Size    int64  `json:"size"`
}

func stageName(name string) bool {
	return name != "" && !strings.HasPrefix(name, ".") && !strings.HasPrefix(name, "__") &&
		!strings.HasPrefix(name, "~") && !strings.EqualFold(name, "raw") &&
		!strings.EqualFold(name, "__pycache__") && name != "node_modules" && name != "venv" &&
		!strings.ContainsAny(name, "\\/:\r\n") && !strings.HasSuffix(name, " ") && !strings.HasSuffix(name, ".")
}
func unitName(name string) bool {
	switch strings.ToLower(name) {
	case "fig", "tab", "report", "raw":
		return false
	}
	return stageName(name)
}

// Collapse legacy module-first paths before counting or numbering.
func unitPath(rel string) string {
	parts := strings.Split(rel, "/")
	if len(parts) < 2 {
		return rel
	}
	pos := 1
	switch strings.ToLower(parts[1]) {
	case "fig", "tab", "report":
		pos++
	}
	if len(parts) > pos && unitName(parts[pos]) {
		return parts[0] + "/" + parts[pos]
	}
	return parts[0]
}
func (x *Index) scanStages(rel string) {
	dir := filepath.Join(x.root, "experiments", rel)
	if yes, err := x.dir("experiments/" + rel); err != nil || !yes {
		return
	}
	x.stages[rel] = created(dir)
	if strings.Contains(rel, "/") {
		return
	}
	children, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range children {
		if e.IsDir() && unitName(e.Name()) {
			x.scanStages(rel + "/" + e.Name())
		}
	}
}

func (s *activityState) forgetStage(id, relative string) {
	b := s.Numbers[id]
	if b == nil {
		return
	}
	for key := range b.Codes {
		if key == relative || strings.HasPrefix(key, relative+"/") {
			delete(b.Codes, key)
			delete(b.Last, key)
		}
	}
}

// Assign a stable ordinal at each level. Never recycle numbers after deletion.
// Creation time sorts the first import. Exact paths break ties.
func (x *Index) folders(s *activityState, view map[string]*subject, writer bool) (map[string]folderInfo, map[string]int64, bool) {
	x.RLock()
	defer x.RUnlock()
	dirty := false
	if s.Numbers == nil {
		s.Numbers = map[string]*numbering{}
	}
	folders := map[string]folderInfo{}
	published := map[string]int64{}
	sizes := map[string]int64{}
	times := map[string]int64{}
	for k, v := range x.stages {
		times[k] = v
	}
	visible := map[string]bool{}
	for exp, entries := range x.units {
		for file, meta := range entries {
			key := unitPath(path.Dir(file))
			if key != exp {
				sizes[key] += meta[0]
			}
			sizes[exp] += meta[0]
		}
		for d, ts := range x.publishedDirs[exp] {
			published[d] = ts
			original := d
			d = unitPath(d)
			if d == exp {
				if original != exp {
					continue
				}
				if times[exp] == 0 && ts > 0 {
					times[exp] = ts
				}
				continue
			}
			visible[d] = true
			// Ordinary output folders cannot create new identities. Preserve
			// previously assigned direct codes, including output-only stages.
			if _, exists := x.stages[d]; !exists {
				obj := view["e:"+exp]
				if obj == nil {
					continue
				}
				b := s.Numbers[obj.ID]
				if b == nil || b.Codes[strings.TrimPrefix(d, exp+"/")] == "" {
					continue
				}
			}
			if _, hasCode := x.stages[d]; !hasCode && (times[d] == 0 || ts > 0 && ts < times[d]) {
				times[d] = ts
			}
		}
	}
	tree := map[string][]string{}
	for rel := range times {
		tree[path.Dir(rel)] = append(tree[path.Dir(rel)], rel)
	}
	for _, names := range tree {
		sort.Slice(names, func(i, j int) bool {
			a, b := names[i], names[j]
			if times[a] == times[b] {
				return a < b
			}
			return times[a] < times[b]
		})
	}
	// Older indexes may contain assigned codes beyond their saved counters.
	for _, b := range s.Numbers {
		if b == nil {
			continue
		}
		if n, err := strconv.Atoi(strings.TrimPrefix(b.Codes[""], "exp-")); err == nil && n > s.LastExperiment {
			s.LastExperiment = n
			dirty = true
		}
	}
	for _, exp := range tree["."] {
		obj := view["e:"+exp]
		if obj == nil {
			continue
		}
		b := s.Numbers[obj.ID]
		if b == nil {
			s.LastExperiment++
			b = &numbering{Codes: map[string]string{"": "exp-" + strconv.Itoa(s.LastExperiment)}, Last: map[string]int{}}
			s.Numbers[obj.ID] = b
			dirty = true
		}
		folders[exp] = folderInfo{b.Codes[""], times[exp], sizes[exp]}
		if b.Last == nil {
			b.Last = map[string]int{}
		}
		prefix := b.Codes[""] + "-"
		for rel, code := range b.Codes {
			if strings.Contains(rel, "/") || !strings.HasPrefix(code, prefix) {
				continue
			}
			if n, err := strconv.Atoi(strings.TrimPrefix(code, prefix)); err == nil && n > b.Last[""] {
				b.Last[""] = n
				dirty = true
			}
		}
		for _, child := range tree[exp] {
			sub := strings.TrimPrefix(child, exp+"/")
			if b.Codes[sub] == "" {
				// A deletion receipt can arrive before the watcher rescan.
				if !x.hasFolder(exp, sub) {
					continue
				}
				b.Last[""]++
				b.Codes[sub] = prefix + strconv.Itoa(b.Last[""])
				dirty = true
			}
			if writer || visible[child] {
				folders[child] = folderInfo{b.Codes[sub], times[child], sizes[child]}
			}
		}
	}
	return folders, published, dirty
}

func (x *Index) hasFolder(exp, rel string) bool {
	st, err := os.Lstat(filepath.Join(x.root, "experiments", exp, rel))
	return err == nil && st.IsDir()
}
