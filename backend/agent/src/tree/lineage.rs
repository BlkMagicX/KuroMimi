//! Trace only incoming references. An experiment ID, not a label or a
//! caller-supplied source name, authorizes each hop in a bound experiment.
use super::*;

struct Edge {
    version: usize,
    name: String,
    child: V,
}

fn excerpt(v: &V, n: usize) -> String {
    let mut chars = v.as_str().unwrap_or("").chars();
    let mut s: String = chars.by_ref().take(n).collect();
    if chars.next().is_some() {
        return blocks::excerpt(&s);
    }
    s
}
impl Workspace {
    fn available_stage(&self, n: &str, k: usize) -> bool {
        k > 0
            && k <= self.head
            && valid(n)
            && self.edition_members(k).contains(&n)
            && !list(&self.data["versions"][k - 1]["archived"]).any(|s| s == n)
            && !self.archived.iter().any(|s| s == n)
            && safe(format!("experiments/{n}")).is_ok_and(|p| p.is_dir())
    }
    fn lineage(&self, a: &V, cap: usize) -> Vec<Edge> {
        let mut name = get(a, "boundExperiment");
        let mut k = cap;
        if a["registration"] != self.id || !self.available_stage(name, k) {
            return vec![];
        }
        let mut seen = HashSet::from([name]);
        let mut out = Vec::new();
        loop {
            let child = &self.data["leaves"][name];
            let link = &child["continuation"];
            let edge = json!({"continuation":link,"continuedFrom":child["continuedFrom"],"experimentId":child["experimentId"],"version":k});
            let Some(prev) = self.progress_parent(&edge) else {
                break;
            };
            let Ok(v) = version(link, 0) else { break };
            if !self.available_stage(prev, v) || !seen.insert(get(link, "source")) {
                break;
            }
            out.push(Edge {
                version: v,
                name: prev.to_owned(),
                child: edge,
            });
            name = get(link, "source");
            k = v;
        }
        out
    }
    pub(crate) fn upstream_names(&self, a: &V, cap: usize) -> HashSet<String> {
        self.lineage(a, cap).into_iter().map(|e| e.name).collect()
    }
    fn project_edge(&self, edge: &Edge, full: bool) -> R<V> {
        let name = &edge.name;
        let mut leaf = self.leaf(name)?;
        // Personal knowledge notes never follow an edge, even on the author's device.
        if leaf["included"] != true {
            leaf.as_object_mut().unwrap().remove("knowledge");
        }
        let source = text(&conclusion(name)?)?;
        knowledge::project(self, name, &mut leaf, &source, full);
        let changed = self.upstream_changed(&edge.child);
        let link = &edge.child["continuation"];
        let mut record = json!({"experiment":name,"experimentId":leaf["experimentId"],"version":edge.version,
          "verdict":leaf["verdict"],"readOnly":true,"relation":link["relation"],"sourceRevision":leaf["sourceRevision"],
          "basisRevision":link["sourceRevision"],"changed":changed,"needsReview":leaf["needsReview"]==true||changed,
          "included":leaf["included"]==true});
        if full {
            record["summary"] = leaf["summary"].clone();
            record["basis"] = link["basis"].clone();
            record["purpose"] = leaf["hypothesis"].clone();
            record["conclusion"] = json!(source);
            record["knowledge"] = leaf["knowledge"].clone();
            record["evidenceState"] = leaf["evidenceState"].clone();
            record["evidence"] = leaf["evidence"].clone();
            match self.progress_snapshot(&edge.child) {
                Ok(Some(old)) => record["atCreation"] = old,
                Ok(None) => {}
                Err(_) => {
                    record["snapshotUnavailable"] = json!(true);
                    record["needsReview"] = json!(true);
                    record["changed"] = json!(true);
                }
            }
        } else {
            record["basis"] = json!(excerpt(&link["basis"], 1600));
            record["purpose"] = json!(excerpt(&leaf["hypothesis"], 1600));
            record["summary"] = json!(excerpt(&leaf["summary"], 900));
            // Bound distant stages separately from the full direct parent.
            let mut chars = source.chars();
            let mut preview: String = chars.by_ref().take(16000).collect();
            if chars.next().is_some() {
                preview = blocks::excerpt(&preview);
                record["excerpt"] = json!(true);
            }
            record["conclusion"] = json!(preview);
        }
        Ok(record)
    }
    pub(super) fn upstream_view(&self, a: &V, k: usize, cap: usize) -> R<V> {
        let name = field(a, "experiment")?;
        let edge = self
            .lineage(a, cap)
            .into_iter()
            .find(|e| {
                e.name == name
                    && (get(a, "version").is_empty() && !a["version"].is_number() || e.version == k)
            })
            .ok_or("未找到当前实验获准查阅的上游节点。")?;
        let mut record = self.project_edge(&edge, true)?;
        record["view"] = json!("upstream");
        let revision = knowledge::digest(record.to_string().as_bytes());
        check(
            a.get("expectedRevision").is_none_or(|v| v == &revision),
            "上游依据已变化，请重新核验。",
        )?;
        record["revision"] = json!(revision);
        Ok(record)
    }
    pub(super) fn attach_path(&self, a: &V, cap: usize, focus: &mut V) -> R<()> {
        let edges = self.lineage(a, cap);
        if edges.is_empty() {
            if focus["continuation"]["references"] == true {
                focus["unavailableUpstream"] = json!(true);
            }
            return Ok(());
        }
        let mut rows = Vec::new();
        for (i, edge) in edges.iter().enumerate() {
            let mut row = self.project_edge(edge, i == 0)?;
            if i == 0 {
                row["conclusionPreview"] = json!(excerpt(&row["conclusion"], 600));
                // Full creation records are returned only by an explicit comparison.
                if let Some(snapshot) = row.as_object_mut().unwrap().remove("atCreation") {
                    if row["changed"] == true {
                        row["original"] = json!({"purpose":excerpt(&snapshot["purpose"],1000),"verdict":snapshot["verdict"],"conclusion":excerpt(&snapshot["conclusion"],1800)});
                    }
                }
                focus["priorWork"] = row;
            } else {
                rows.push(row)
            }
        }
        focus["upstreamChanged"] = json!(
            focus["priorWork"]["changed"] == true || rows.iter().any(|r| r["changed"] == true)
        );
        focus["ancestors"] = json!(rows);
        Ok(())
    }
}
