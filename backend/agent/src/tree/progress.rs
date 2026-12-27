//! Read-only research provenance. Private cards, conversations, raw contents and
//! task environments are never copied into a shared experiment snapshot.
use super::*;

impl Workspace {
    pub(super) fn progress_source(&self, n: &str) -> R<Vec<u8>> {
        let mut source = self.leaf(n)?;
        if source["included"] != true {
            source.as_object_mut().unwrap().remove("knowledge");
        }
        let content = text(&conclusion(n)?)?;
        knowledge::project(self, n, &mut source, &content, false);
        // Paths owned by this experiment are relative in the snapshot so a
        // controlled rename does not change its scientific content.
        let prefix = format!("outputs/{n}/");
        let mut evidence = Vec::new();
        let mut states = json!({});
        for path in list(&source["evidence"]).filter_map(V::as_str) {
            let key = path
                .strip_prefix(&prefix)
                .map(str::to_owned)
                .unwrap_or_else(|| format!("/{path}"));
            let mut state = source["evidenceState"][path].clone();
            if state["status"] == "unchanged" {
                state["status"] = json!("verified");
            }
            states[&key] = state;
            evidence.push(key);
        }
        Ok(serde_json::to_vec(&json!({
            "experimentId":source["experimentId"],"purpose":source["hypothesis"],
            "verdict":source["verdict"],"conclusion":content,"knowledge":source["knowledge"],
            "evidence":evidence,"evidenceState":states
        }))?)
    }

    // Only a live, identified parent may supply context. A stale key that
    // another experiment has reused cannot make historical data readable.
    pub(crate) fn progress_parent<'a>(&self, leaf: &'a V) -> Option<&'a str> {
        let link = &leaf["continuation"];
        if link["references"] != true {
            return None;
        }
        let n = link["source"].as_str()?;
        let k = version(link, 0).ok()?;
        let child = version(leaf, self.head).ok()?;
        if !valid(n)
            || k == 0
            || k > self.head
            || child > self.head
            || k > child
            || (k == child) != (link["relation"] == "progress")
            || (k == self.head && self.active.binary_search_by(|s| s.as_str().cmp(n)).is_err())
            || (k < self.head
                && (self.past.get(&fold(n)) != Some(&k)
                    || !list(&self.data["versions"][k - 1]["experiments"]).any(|v| v == n)
                    || list(&self.data["versions"][k - 1]["archived"]).any(|v| v == n)))
            || self.data["leaves"][n]
                .get("experimentId")
                .is_some_and(|id| id != &leaf["continuedFrom"])
            || !safe(Path::new("experiments").join(n)).is_ok_and(|p| p.is_dir())
            || leaf["continuedFrom"] != knowledge::identity(&self.id, n)
        {
            return None;
        }
        Some(n)
    }

    pub(crate) fn progress_snapshot(&self, leaf: &V) -> R<Option<V>> {
        let Some(name) = self.progress_parent(leaf) else {
            return Ok(None);
        };
        let Some(rev) = leaf["continuation"]["sourceRevision"].as_str() else {
            return Ok(None);
        };
        check(
            rev.len() == 64 && rev.bytes().all(|b| b.is_ascii_hexdigit()),
            "无效的上游版本。",
        )?;
        let path = safe(format!(".explore/.upstream/{rev}.json"))?;
        let bytes = fs::read(path)?;
        check(knowledge::digest(&bytes) == rev, "上游快照已变化。")?;
        let mut saved: V = serde_json::from_slice(&bytes)?;
        check(
            saved["experimentId"] == leaf["continuedFrom"],
            "上游归属已变化。",
        )?;
        let mut states = json!({});
        let mut paths = vec![];
        for key in list(&saved["evidence"]).filter_map(V::as_str) {
            let path = key
                .strip_prefix('/')
                .map(str::to_owned)
                .unwrap_or_else(|| format!("outputs/{name}/{key}"));
            states[&path] = saved["evidenceState"][key].clone();
            paths.push(path);
        }
        saved["evidence"] = json!(paths);
        saved["evidenceState"] = states;
        Ok(Some(saved))
    }

    pub(crate) fn upstream_changed(&self, leaf: &V) -> bool {
        let Some(rev) = leaf["continuation"]["sourceRevision"].as_str() else {
            return false;
        };
        self.progress_parent(leaf)
            .and_then(|n| self.progress_source(n).ok())
            .is_none_or(|bytes| knowledge::digest(&bytes) != rev)
    }

    pub(crate) fn mark_upstream(&self, leaves: &mut V) {
        let Some(rows) = leaves.as_object_mut() else {
            return;
        };
        let mut children: HashMap<String, Vec<String>> = HashMap::new();
        let mut revisions: HashMap<String, Option<String>> = HashMap::new();
        let mut changed = vec![];
        for (name, row) in rows.iter_mut() {
            let link = &row["continuation"];
            if link["references"] != true {
                continue;
            }
            let Some(parent) = self.progress_parent(row) else {
                row["upstreamChanged"] = json!(true);
                changed.push(name.clone());
                continue;
            };
            children
                .entry(parent.into())
                .or_default()
                .push(name.clone());
            if let Some(rev) = link["sourceRevision"].as_str() {
                let actual = revisions.entry(parent.into()).or_insert_with(|| {
                    self.progress_source(parent)
                        .ok()
                        .map(|bytes| knowledge::digest(&bytes))
                });
                if actual.as_deref() != Some(rev) {
                    row["upstreamChanged"] = json!(true);
                    changed.push(name.clone());
                }
            }
        }
        // Iterative propagation also handles arbitrarily deep trees without
        // recursion. Derived flags stay out of the saved index.
        while let Some(name) = changed.pop() {
            for child in children.remove(&name).unwrap_or_default() {
                if let Some(row) = rows.get_mut(&child) {
                    if row["upstreamChanged"] != true {
                        row["upstreamChanged"] = json!(true);
                        row["upstreamIndirect"] = json!(true);
                        changed.push(child);
                    }
                }
            }
        }
    }
}
