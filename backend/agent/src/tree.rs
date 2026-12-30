use super::*;
#[path = "../../src/blocks.rs"]
mod blocks;
#[path = "../../src/context_entry.rs"]
mod context_entry;
mod continuation;
pub(crate) mod knowledge;
mod lineage;
pub(crate) mod publish;
pub fn label(s: &str) -> bool {
    matches!(s, "support" | "refute" | "anomaly")
}
// A per-request storage budget is independent of the short L0 context.
const TEXT_BYTES: usize = 24 << 20;
fn clean(v: &V, limit: usize) -> R<String> {
    let s = v.as_str().ok_or("无效文本。")?.trim();
    check(
        !s.contains('\0') && s.chars().count() <= limit,
        "请检查文本长度。",
    )?;
    Ok(s.into())
}
fn modified(p: &Path) -> u64 {
    p.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |t| t.as_millis() as u64)
}
fn stamp(p: &Path) -> String {
    p.metadata()
        .map(|s| {
            format!(
                "{}:{}:{}",
                s.ino(),
                s.mtime() as i128 * 1000000000 + s.mtime_nsec() as i128,
                s.len()
            )
        })
        .unwrap_or_default()
}
pub fn conclusion(n: &str) -> R<PathBuf> {
    check(valid(n), "无效实验。")?;
    let p = safe(format!("outputs/{n}/conclusion.md"))?;
    let legacy = safe(format!("outputs/{n}/report/conclusion.md"))?;
    let f = if !p.try_exists()? && legacy.try_exists()? {
        legacy
    } else {
        p
    };
    check(!f.try_exists()? || f.is_file(), "结论路径异常。")?;
    Ok(f)
}
pub fn text(p: &Path) -> R<String> {
    if !p.try_exists()? {
        return Ok(String::new());
    }
    check(p.metadata()?.len() <= TEXT_BYTES as u64, "实验结论过长。")?;
    Ok(fs::read_to_string(p)?
        .trim_start_matches('\u{feff}')
        .to_owned())
}
fn version(a: &V, default: usize) -> R<usize> {
    match a.get("version") {
        None => Ok(default),
        Some(v) if v == "" => Ok(default),
        Some(v) => Ok(v.as_u64().map_or_else(
            || v.as_str().unwrap_or_default().parse(),
            |n| Ok(n as usize),
        )?),
    }
}
impl Workspace {
    pub fn persist(&mut self) -> R<()> {
        let dir = safe(".explore")?;
        fs::create_dir_all(&dir)?;
        let d = &mut self.data;
        d["revision"] = json!(format!(
            "{:032x}",
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        let record = json!({"versions":d["versions"],"devices":[d["admin"].clone()],"revision":d["revision"],"goal":d["goal"],"leaves":d["leaves"]});
        write(
            &dir.join("index.json"),
            &serde_json::to_vec_pretty(&record)?,
        )
    }
    fn conclusion(&mut self, n: &str, a: &V, save: bool) -> R<V> {
        let v = version(a, 0)?;
        check(
            (v == 0 && self.active.iter().any(|s| s == n)
                || !save
                    && v > 0
                    && v < self.head
                    && self.past.get(&fold(n)) == Some(&v)
                    && list(&self.data["versions"][v - 1]["experiments"]).any(|s| s == n)
                    && !list(&self.data["versions"][v - 1]["archived"]).any(|s| s == n))
                && valid(n),
            "实验归属已变化。",
        )?;
        let p = conclusion(n)?;
        let code = safe(format!("experiments/{n}"))?;
        let head = self.head;
        let revision = || -> R<String> {
            let m = code.metadata()?;
            let token = if p.try_exists()? {
                let s = p.metadata()?;
                format!(
                    "{}:{}:{}:{}:{}",
                    s.dev(),
                    s.ino(),
                    s.mtime() as i128 * 1000000000 + s.mtime_nsec() as i128,
                    s.ctime() as i128 * 1000000000 + s.ctime_nsec() as i128,
                    s.len()
                )
            } else {
                "new".into()
            };
            Ok(format!("{}:{}:{}:{token}", head, m.dev(), m.ino()))
        };
        if save {
            let s = a["content"]
                .as_str()
                .ok_or("请提供结论。")?
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            check(
                !s.contains('\0') && s.len() <= TEXT_BYTES,
                "请使用不含空字符的 UTF-8 文本，单次不超过 24 MiB。",
            )?;
            check(a["revision"] == revision()?, "结论已变化。")?;
            fs::create_dir_all(p.parent().unwrap())?;
            check(a["revision"] == revision()?, "结论已变化。")?;
            let clear = s.trim().is_empty();
            check(
                clear == (a["clear"] == true),
                "请明确确认清空结论并取消纳入。",
            )?;
            if clear {
                // Withdraw before truncating so an interrupted clear cannot
                // cause a later replacement to silently re-enter the context.
                let mut leaf = self.leaf(n)?;
                leaf["included"] = json!(false);
                leaf.as_object_mut().unwrap().remove("conclusionStamp");
                self.store_leaf(n, leaf)?;
                self.persist()?;
            }
            check(a["revision"] == revision()?, "结论已变化。")?;
            write(&p, if clear { b"" } else { s.as_bytes() })?;
            let _ = self.activity("edit", &format!("e:{n}"), "");
        }
        let body = text(&p)?;
        Ok(
            json!({"text":body,"sourceRevision":knowledge::digest(body.as_bytes()),"treeRevision":self.data["revision"],"revision":revision()?,"sourceStamp":stamp(&p),"path":p,"modified":modified(&p)}),
        )
    }
    fn leaf(&self, n: &str) -> R<V> {
        let mut item = json!({"verdict":"active","included":false,"hypothesis":"","evidence":[]});
        if let Some(row) = self.data["leaves"][n].as_object() {
            item.as_object_mut().unwrap().extend(row.clone())
        }
        if !item["experimentId"].is_string() {
            item["experimentId"] = json!(knowledge::identity(&self.id, n));
        }
        if !item["lineageId"].is_string() {
            item["lineageId"] = item["experimentId"].clone();
        }
        item["version"] = json!(self.past.get(&fold(n)).copied().unwrap_or(self.head));
        if item["included"] != true {
            let p = self.private_card(&item);
            if p.try_exists()? {
                item["knowledge"] = read(p)?;
            }
        }
        let f = conclusion(n)?;
        if item["sourceStamp"] != stamp(&f) || !f.is_file() {
            let m = item.as_object_mut().unwrap();
            if let Some(summary) = m.remove("summary") {
                m.insert("previousSummary".into(), summary);
            }
            m.remove("sourceStamp");
        }
        Ok(item)
    }
    // Keep personal notes outside the workspace and its shared index.
    fn private_card(&self, leaf: &V) -> PathBuf {
        let key = knowledge::digest(
            json!([self.id, self.actor, leaf["experimentId"]])
                .to_string()
                .as_bytes(),
        );
        self.acl_dir.join(format!("knowledge-{key}.private"))
    }

    fn store_leaf(&mut self, n: &str, mut leaf: V) -> R<()> {
        if leaf["included"] != true {
            if let Some(card) = leaf.as_object_mut().unwrap().remove("knowledge") {
                if card.is_object() {
                    write(&self.private_card(&leaf), &serde_json::to_vec(&card)?)?;
                }
            }
        }
        self.data["leaves"][n] = leaf;
        Ok(())
    }

    // A structural continuation remains a child even when its creator opted
    // out of loading source material. This traversal never grants read access.
    fn prune_descendants(&self, root: &str) -> R<Vec<String>> {
        let mut children = std::collections::HashMap::<String, Vec<String>>::new();
        let edition = |name: &str| self.past.get(&fold(name)).copied().unwrap_or(self.head);
        let available = |name: &str| {
            let k = edition(name);
            k > 0
                && k <= self.head
                && valid(name)
                && self.edition_members(k).contains(&name)
                && !list(&self.data["versions"][k - 1]["archived"]).any(|v| v == name)
                && !self.archived.iter().any(|n| n == name)
                && safe(format!("experiments/{name}")).is_ok_and(|p| p.is_dir())
        };
        for (name, row) in self.data["leaves"].as_object().into_iter().flatten() {
            let edge = &row["continuation"];
            let Some(parent) = edge["source"].as_str() else {
                continue;
            };
            let k = edition(parent);
            if k > edition(name)
                || version(edge, 0)? != k
                || (k == edition(name)) != (edge["relation"] == "progress")
                || !available(name)
                || !available(parent)
                || row["continuedFrom"] != knowledge::identity(&self.id, parent)
                || self.data["leaves"][parent]
                    .get("experimentId")
                    .is_some_and(|id| id != &row["continuedFrom"])
                || row
                    .get("experimentId")
                    .is_some_and(|id| id != &knowledge::identity(&self.id, name))
            {
                continue;
            }
            children
                .entry(parent.to_owned())
                .or_default()
                .push(name.clone());
        }
        let mut seen = HashSet::from([root.to_owned()]);
        let mut pending = vec![root.to_owned()];
        let mut out = vec![];
        while let Some(parent) = pending.pop() {
            if let Some(mut next) = children.remove(&parent) {
                next.sort();
                for child in next.into_iter().rev() {
                    if seen.insert(child.clone()) {
                        pending.push(child);
                    }
                }
            }
            if parent != root && self.data["leaves"][&parent]["verdict"] != "pruned" {
                out.push(parent);
            }
        }
        Ok(out)
    }

    fn save_leaf(&mut self, n: &str, a: &V) -> R<V> {
        check(a.get("historyVisible").is_none(), "不支持此操作。")?;
        if let Some(&k) = self.past.get(&fold(n)) {
            // Historical edits may only change the verdict, never the frozen experiment.
            check(
                matches!(self.role, "experiment" | "full")
                    && version(a, 0)? == k
                    && k > 0
                    && k < self.head
                    && self.edition_members(k).contains(&n)
                    && !list(&self.data["versions"][k - 1]["archived"]).any(|x| x == n)
                    && a["revision"].is_string()
                    && a["revision"] == self.data["revision"],
                "历史实验归属或版本已变化，请刷新后重新核对。",
            )?;
            check(
                a["verdict"].is_string()
                    && [
                        "included",
                        "hypothesis",
                        "summary",
                        "knowledge",
                        "evidence",
                        "rawIndex",
                    ]
                    .iter()
                    .all(|key| a.get(*key).is_none()),
                "历史实验只能修改裁决。",
            )?;
        } else {
            check(
                version(a, self.head)? == self.head
                    && self.active.iter().any(|s| s == n)
                    && !self.archived.iter().any(|s| s == n),
                "实验归属已变化。",
            )?;
        }
        let mut leaf = self.leaf(n)?;
        let before = leaf.clone();
        let pruning = a["verdict"] == "pruned";
        let descendants = if pruning {
            self.prune_descendants(n)?
        } else {
            vec![]
        };
        if a["prunePreview"] == true {
            check(pruning, "请先选择剪枝。")?;
            return Ok(json!({"revision":self.data["revision"],"descendants":descendants}));
        }
        if pruning && (!descendants.is_empty() || a.get("pruneTargets").is_some()) {
            check(
                a["revision"].is_string()
                    && a["revision"] == self.data["revision"]
                    && a["pruneTargets"] == json!(descendants),
                "下游范围已变化，请刷新并重新确认剪枝。",
            )?;
        }
        let path = conclusion(n)?;
        if let Some(v) = a["verdict"].as_str().filter(|v| leaf["verdict"] != *v) {
            check(matches!(v, "active" | "pruned") || label(v), "未知裁决。")?;
            check(a["included"] != true, "请先确认裁决，再单独加入上下文。")?;
            leaf["verdict"] = json!(v);
            leaf["included"] = json!(false);
        }
        if let Some(include) = a["included"].as_bool() {
            check(
                !include || label(get(&leaf, "verdict")) && !text(&path)?.trim().is_empty(),
                "请先填写结论并裁决。",
            )?;
            leaf["included"] = json!(include)
        }
        if let Some(s) = a.get("summary") {
            check(
                !text(&path)?.trim().is_empty()
                    && a["sourceStamp"] == stamp(&path)
                    && !get(a, "sourceStamp").is_empty()
                    && a["sourceVerdict"] == leaf["verdict"]
                    && get(a, "sourcePurpose") == leaf["hypothesis"],
                "摘要依据已变化。",
            )?;
            leaf["summary"] = json!(clean(s, TEXT_BYTES)?);
            leaf.as_object_mut().unwrap().remove("previousSummary");
            leaf["sourceStamp"] = a["sourceStamp"].clone()
        }
        if let Some(s) = a.get("hypothesis") {
            leaf["hypothesis"] = json!(clean(s, TEXT_BYTES)?);
        }
        if leaf["hypothesis"] != before["hypothesis"] || leaf["verdict"] != before["verdict"] {
            if let Some(summary) = leaf.as_object_mut().unwrap().remove("summary") {
                leaf["previousSummary"] = summary;
            }
            leaf.as_object_mut().unwrap().remove("sourceStamp");
        }
        if let Some(raw) = a.get("evidence") {
            let ev = if let Some(s) = raw.as_str() {
                serde_json::from_str(if s.trim().is_empty() { "[]" } else { s })?
            } else {
                raw.clone()
            };
            let paths = ev.as_array().ok_or("Invalid evidence")?;
            let mut bound = vec![];
            for item in paths {
                let part = item.as_str().ok_or("Invalid evidence")?.trim();
                let full = if part.starts_with("outputs/") {
                    part.to_owned()
                } else {
                    format!("outputs/{n}/{part}")
                };
                let (owner, name) = full
                    .strip_prefix("outputs/")
                    .and_then(|s| s.split_once('/'))
                    .ok_or("无效的证据路径。")?;
                check(
                    !name.contains('\\')
                        && name
                            .split('/')
                            .all(|p| valid(p) && !p.starts_with(['~', '.'])),
                    "无效的证据路径。",
                )?;
                let existing = list(&before["evidence"]).any(|v| v == &full);
                check(
                    owner == n
                        || (self.active.iter().any(|v| v == owner)
                            && self.data["leaves"][owner]["included"] == true
                            && self.data["leaves"][owner]["verdict"] != "pruned"
                            && !text(&conclusion(owner)?)?.trim().is_empty()),
                    "跨实验证据须来自本版已纳入的实验。",
                )?;
                check(
                    !knowledge::raw(&full) || existing || a["rawIndex"] == true,
                    "请在面板明确授权建立原始数据索引。",
                )?;
                check(safe(&full)?.is_file(), "证据文件已变化。")?;
                if !bound.contains(&full) {
                    bound.push(full)
                }
            }
            leaf["evidence"] = json!(bound);
        }
        if a.get("evidence").is_some() {
            knowledge::bind(self, n, &mut leaf)?;
        }
        knowledge::save_card(self, n, &mut leaf, a, &self.data["revision"])?;
        if leaf["included"] == true && !text(&path)?.trim().is_empty() {
            leaf["conclusionStamp"] = json!(stamp(&path));
        }
        if ["verdict", "hypothesis", "evidence", "knowledge"]
            .iter()
            .any(|k| leaf[*k] != before[*k])
        {
            leaf["modified"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis());
        }
        if leaf["included"] == true && before["included"] != true && leaf["knowledge"].is_object() {
            // A changed conclusion or evidence file must not publish a stale personal card.
            let mut projection = leaf.clone();
            knowledge::project(self, n, &mut projection, &text(&path)?, true);
            if projection["needsReview"] == true {
                leaf.as_object_mut().unwrap().remove("knowledge");
            }
        }
        // Apply the same verdict transition to descendants before the single index write.
        for child in &descendants {
            let mut row = self.leaf(child)?;
            row["verdict"] = json!("pruned");
            row["included"] = json!(false);
            row["modified"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis());
            let fields = row.as_object_mut().unwrap();
            if let Some(summary) = fields.remove("summary") {
                fields.insert("previousSummary".into(), summary);
            }
            fields.remove("sourceStamp");
            self.store_leaf(child, row)?;
        }
        self.store_leaf(n, leaf.clone())?;
        self.persist()?;
        for child in &descendants {
            let _ = self.activity("edit", &format!("e:{child}"), "");
        }
        let _ = self.activity("edit", &format!("e:{n}"), "");
        knowledge::project(self, n, &mut leaf, &text(&path).unwrap_or_default(), false);
        Ok(
            json!({"experiment":n,"leaf":leaf,"revision":self.data["revision"],"pruned":descendants}),
        )
    }
    #[cfg(test)]
    fn overview(&self) -> R<V> {
        self.overview_data(false)
    }

    fn overview_data(&self, compact: bool) -> R<V> {
        if self.role == "pending" {
            return Ok(
                json!({"versions":[],"experiments":[],"archived":[],"members":{},"devices":[],"admin":self.data["admin"],"revision":"pending","accessRevision":"","goal":"","leaves":{},"conclusions":{},"running":[]}),
            );
        }
        let mut d = self.data.clone();
        d.as_object_mut().unwrap().remove("activityOwner");
        d["experiments"] = json!(self.active);
        d["archived"] = json!(self.archived);
        let mut all = self
            .active
            .iter()
            .chain(&self.archived)
            .cloned()
            .chain(d["leaves"].as_object().unwrap().keys().cloned())
            .collect::<HashSet<_>>();
        for (i, v) in d["versions"].as_array_mut().unwrap().iter_mut().enumerate() {
            if i + 1 == self.head {
                v["experiments"] = json!(self.active);
                v["archived"] = json!(self.archived)
            }
            for k in ["experiments", "archived"] {
                all.extend(list(&v[k]).filter_map(V::as_str).map(str::to_owned))
            }
            if v.get("summary").is_none() {
                v["summary"] = json!("")
            }
            if v.get("basis").is_none() {
                v["basis"] = json!([])
            }
        }
        d["conclusions"] = json!({});
        for name in all {
            let mut leaf = self.leaf(&name)?;
            let p = conclusion(&name)?;
            let code = safe(format!("experiments/{name}"))?;
            if code.is_dir() {
                let content = text(&p).unwrap_or_default();
                let prior = leaf["knowledge"].clone();
                knowledge::project(self, &name, &mut leaf, &content, false);
                if leaf["needsReview"] == true {
                    leaf["reviewCard"] = prior;
                }
                if !content.trim().is_empty() {
                    if compact && content.len() > 24000 {
                        leaf["conclusionDeferred"] = json!(true);
                        d["conclusions"][&name] =
                            json!(content.trim_start().chars().take(300).collect::<String>() + "…");
                    } else {
                        d["conclusions"][&name] = json!(content);
                    }
                }
                leaf["modified"] = json!(modified(&code)
                    .max(modified(&p))
                    .max(leaf["modified"].as_u64().unwrap_or(0)));
            }
            if d["conclusions"][&name].is_null() {
                leaf["included"] = json!(false)
            }
            d["leaves"][&name] = leaf;
        }
        if self.actor == self.data["admin"] {
            let mut acl = read(self.acl_dir.join(format!("{}.json", self.id)))?;
            d["memberSlots"] = publish::slots(&mut acl)?;
            let pending = acl["invitations"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.values())
                .filter(|v| {
                    v["Issued"].as_u64().unwrap_or_default() > 0
                        && v["Expires"].as_u64().unwrap_or_default() > now()
                })
                .flat_map(|v| {
                    v["Applications"]
                        .as_object()
                        .into_iter()
                        .flat_map(|m| m.values())
                })
                .filter(|v| {
                    v["State"] == "pending" && acl["members"].get(get(v, "Device")).is_none()
                })
                .count();
            d["pendingCount"] = json!(pending);
        }
        self.mark_upstream(&mut d["leaves"]);
        d["contextSchema"] = json!(2);
        Ok(d)
    }
    // Only the open edition uses live folder membership. Older editions use the frozen list.
    fn edition_members(&self, j: usize) -> Vec<&str> {
        if j == self.head {
            self.active.iter().map(String::as_str).collect()
        } else {
            list(&self.data["versions"][j - 1]["experiments"])
                .filter_map(V::as_str)
                .collect()
        }
    }
    fn documents(&self, a: &V) -> R<V> {
        check(
            matches!(get(a, "scope"), "" | "included" | "peers" | "pruned"),
            "未知查询范围。",
        )?;
        let cap = a["ceiling"].as_u64().unwrap_or(self.head as u64) as usize;
        let k = version(a, cap)?;
        check(
            k <= cap && cap <= self.head && (k > 0 || self.head == 0),
            "请核对对话所属主线。",
        )?;
        if a["view"] == "upstream" {
            return self.upstream_view(a, k, cap);
        }
        if a.get("view").is_some() {
            return self.knowledge(a, k, cap);
        }
        // Do not materialize the panel overview here. It also loads conclusions
        // from later editions and from experiments outside this chat's scope.
        let d = &self.data;
        let mut times = json!({});
        let mut docs = json!({});
        let mut spine = vec![];
        let mut leaves = Vec::<V>::new();
        let mut active = vec![];
        // Bound transfer of unsummarized text independently of the number
        // of editions. History must not consume the current edition's share.
        let mut current_text = context_entry::MAX_DIRECTORY;
        let mut history_text = context_entry::MAX_DIRECTORY;
        let mut focus = V::Null;
        for j in (if k == 0 { 0 } else { 1 })..=k {
            let row = if j > 0 { &d["versions"][j - 1] } else { d };
            if j > 0 {
                let basis = list(&row["basis"])
                    .filter(|n| {
                        leaves.iter().any(|l| {
                            l["version"].as_u64().is_some_and(|v| v < j as u64)
                                && l["experiment"] == **n
                        })
                    })
                    .collect::<Vec<_>>();
                let summary = if get(row, "summary").trim().is_empty() {
                    get(row, "title")
                } else {
                    get(row, "summary")
                };
                spine.push(
                    json!({"version":j,"date":row["date"],"summary":summary.trim(),"basis":basis}),
                );
            }
            for n in self.edition_members(j) {
                let meta = &d["leaves"][n];
                let own_edition = j == cap;
                let requested = a["experiment"] == n;
                let bound_focus = requested
                    && own_edition
                    && a["boundExperiment"] == n
                    && a["registration"] == self.id;
                if (meta["verdict"] == "pruned" && !bound_focus)
                    || (!own_edition && meta["included"] != true)
                    || list(&row["archived"]).any(|x| x == n)
                    || !safe(format!("experiments/{n}"))?.is_dir()
                {
                    continue;
                }
                if own_edition && (meta.get("verdict").is_none() || meta["verdict"] == "active") {
                    active.push(n);
                }
                if meta["included"] != true && !requested {
                    continue;
                }
                let mut l = self.leaf(n)?;
                let content = text(&conclusion(n)?).unwrap_or_default();
                let included = l["included"] == true && !content.trim().is_empty();
                if !included && !(requested && own_edition) {
                    continue;
                }
                knowledge::project(self, n, &mut l, &content, false);
                if included {
                    let remaining = if j == k { &mut current_text } else { &mut history_text };
                    leaves.push(context_entry::entry(j as u64, n, &l, &content, remaining));
                }
                if requested {
                    // Keep paths and their projected status in lockstep. The private
                    // evidence index and rejected paths never enter the focus.
                    let mut paths = Vec::new();
                    let mut states = json!({});
                    for path in list(&l["evidence"]).filter_map(V::as_str) {
                        let state = &l["evidenceState"][path];
                        if matches!(get(state, "status"), "verified" | "unchanged") {
                            paths.push(path);
                            states[path] = json!({"status":state["status"]});
                        }
                    }
                    focus = json!({"experimentId":l["experimentId"],"lineageId":l["lineageId"],"continuedFrom":l["continuedFrom"],"continuation":l["continuation"],"sourceRevision":l["sourceRevision"],"knowledge":l["knowledge"],"needsReview":l["needsReview"],"experiment":n,"version":j,"purpose":l["hypothesis"],"verdict":l["verdict"],"conclusion":content,"evidence":paths,"evidenceState":states});
                    focus["summary"] = l["summary"].clone();
                    if bound_focus {
                        self.attach_path(a, cap, &mut focus)?;
                    } else if a.get("ceiling").is_some() {
                        // Focused reads by unrelated chats cannot follow this node's private lineage.
                        focus.as_object_mut().unwrap().remove("continuation");
                    } else if l["continuation"]["references"] == true {
                        let prev = get(&l["continuation"], "source");
                        let parent = version(&l["continuation"], 0)?;
                        if parent > 0
                            && parent < j
                            && self.past.get(&fold(prev)) == Some(&parent)
                            && self.edition_members(parent).contains(&prev)
                        {
                            let old = self.leaf(prev)?;
                            if old["experimentId"] == l["continuedFrom"] {
                                let prior = text(&conclusion(prev)?).unwrap_or_default();
                                focus["priorWork"] = json!({"experiment":prev,"version":parent,"conclusionPreview":prior.chars().take(600).collect::<String>(),
                                  "evidence":old["evidence"],"readOnly":true});
                            }
                        }
                    }
                }
            }
        }
        let row = &d["versions"][k.wrapping_sub(1)];
        if k > 0 {
            for name in ["mainline.md", "baseline.md", "evolution.md"] {
                if name == "baseline.md" && row["baseline"] != true
                    || name == "evolution.md" && k == 1 && row["evolution"] != true
                {
                    continue;
                }
                let p = safe(format!(".explore/{k}/{name}"))?;
                times[name] = json!(stamp(&p));
                docs[name] = json!(fs::read_to_string(p)?.trim_start_matches('\u{feff}'));
            }
        }
        let goal = if k == self.head {
            get(d, "goal")
        } else {
            get(row, "goal")
        };
        let mut reply = json!({"contextSchema":2,"version":k,"revision":d["revision"],"current":k==self.head,"updated":get(row,"updated"),"summary":spine.last().map_or("",|s|get(s,"summary")),"manualSummary":!get(row,"summary").is_empty(),"basis":spine.last().map(|s|s["basis"].clone()).unwrap_or(json!([])),"documents":docs,"documentTimes":times,"attachmentRevision":row["attachmentRevision"],"attachments":row.get("attachments").cloned().unwrap_or(json!([])),"l0":{"goal":goal,"spine":spine,"validLeaves":leaves},"activeExperiments":active});
        if a.get("experiment").is_some() {
            check(!focus.is_null(), "实验不在可见上下文内。")?;
            reply["experimentDetail"] = focus;
        }
        Ok(reply)
    }
    pub fn tree(&mut self, op: &str, a: &V) -> R<V> {
        let n = get(a, "experiment");
        match op {
            "explore_state" => {
                let mut data = self.overview_data(a["action"] == "overview")?;
                if a["action"] == "overview" {
                    data["running"] = json!(self.busy()?)
                }
                Ok(data)
            }
            "explore_documents" => self.documents(a),
            "explore_apply" => self.publish(&a["payload"]),
            "explore_leaf_save" => self.save_leaf(n, a),
            "explore_goal_save" => {
                check(
                    a.get("revision").is_none() || self.data["revision"] == a["revision"],
                    "主线已变化。",
                )?;
                if let Some(s) = a.get("goal") {
                    self.data["goal"] = json!(clean(s, TEXT_BYTES)?);
                }
                if let Some(s) = a.get("summary") {
                    check(
                        self.head > 0 && version(a, self.head)? == self.head,
                        "只能编辑当前主线。",
                    )?;
                    self.data["versions"][self.head - 1]["summary"] = json!(clean(s, TEXT_BYTES)?);
                }
                self.persist()?;
                let _ = self.activity("edit", &format!("v:{}", self.head), "");
                Ok(
                    json!({"revision":self.data["revision"],"goal":self.data["goal"],"summary":self.data["versions"][self.head.wrapping_sub(1)]["summary"]}),
                )
            }
            "explore_conclusion_read" | "explore_conclusion_save" => {
                self.conclusion(n, a, op.ends_with("save"))
            }
            "explore_files" | "explore_read" => self.evidence(op, a, version(a, self.head)?),
            "workspace_status" | "panel_start" | "list_experiments" => {
                let pending = self.role == "pending";
                let mut info = json!({"workspace":self.root,"id":self.id,"isAdmin":self.actor==self.data["admin"],"role":self.role,"registered":true,"writable":matches!(self.role,"full"|"experiment"),"system":std::env::var("WSL_DISTRO_NAME").unwrap_or("Linux".into()),"mainlineVersion":if pending{0}else{self.head},"experiments":[],"versions":[],"running":[]});
                if !pending {
                    for key in [
                        "workspaceLabel",
                        "isolated",
                        "canSucceed",
                        "hasSuccessor",
                        "accessRevision",
                    ] {
                        info[key] = self.data[key].clone();
                    }
                    info["experiments"] = json!(self.active);
                    info["versions"] = self.data["versions"].clone();
                    if op != "workspace_status" {
                        info["running"] = json!(self.busy()?);
                    }
                }
                if op != "list_experiments" {
                    let desc = self
                        .acl_dir
                        .parent()
                        .ok_or("Invalid service directory")?
                        .join("service.json");
                    if desc.is_file() {
                        info["syncService"] = read(desc)?;
                    }
                    info["environments"] = work::environments();
                    if a["overview"] == true {
                        info["overview"] = self.overview_data(true)?;
                    }
                }
                Ok(info)
            }
            _ => Err(format!("Unknown operation {op}").into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The workspace agent resolves paths against cwd. Keep the fixture in a
    // child process so parallel tests cannot observe each other's files.
    #[test]
    fn evidence_and_consent() -> R<()> {
        if std::env::var_os("KM_CONSENT_FIXTURE").is_none() {
            let dir = tempfile::tempdir()?;
            let status = Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "tree::tests::evidence_and_consent",
                    "--nocapture",
                ])
                .current_dir(dir.path())
                .env("KM_CONSENT_FIXTURE", "1")
                .status()?;
            assert!(status.success());
            return Ok(());
        }
        let root = std::env::current_dir()?;
        let mut w = Workspace {
            root: root.clone(),
            id: "demo".into(),
            actor: "first".into(),
            role: "full",
            head: 3,
            data: json!({"versions":[{"version":1,"experiments":["past","accepted"]},{"version":2,"experiments":[]},{"version":3,"basis":["accepted"]}],"leaves":{},"goal":"","revision":"init"}),
            acl_dir: root.join("acl"),
            active: vec!["a".into(), "b".into()],
            past: HashMap::from([("past".into(), 1), ("accepted".into(), 1)]),
            archived: vec![],
        };
        fs::create_dir(&w.acl_dir)?;
        fs::create_dir_all(".explore/3")?;
        fs::write(".explore/3/mainline.md", "head")?;
        fs::write(".explore/3/evolution.md", "evolution")?;
        let long = "实验结论".repeat(3000);
        for name in ["a", "b", "past", "accepted"] {
            fs::create_dir_all(format!("experiments/{name}"))?;
            fs::create_dir_all(format!("outputs/{name}/raw"))?;
            fs::write(conclusion(name)?, &long)?;
        }
        w.data["leaves"]["accepted"] = json!({"included":true,"verdict":"support"});
        assert_eq!(w.documents(&json!({}))?["basis"], json!(["accepted"]));
        assert!(w
            .save_leaf("b", &json!({"verdict":"support","included":true}))
            .is_err());
        w.save_leaf("b", &json!({"verdict":"support"}))?;
        assert_eq!(w.data["leaves"]["b"]["included"], false);
        w.save_leaf("b", &json!({"included":true}))?;
        fs::write("outputs/b/data.csv", "value")?;
        fs::write("outputs/a/raw/data.bin", [1, 2, 3])?;
        let mut paths = vec![
            "outputs/b/data.csv".to_string(),
            "outputs/a/raw/data.bin".to_string(),
        ];
        for i in 0..17 {
            let f = format!("outputs/a/{i}.txt");
            fs::write(&f, "text")?;
            paths.push(f);
        }
        assert!(w.save_leaf("a", &json!({"evidence":paths})).is_err());
        assert!(w
            .save_leaf("a", &json!({"evidence":["outputs/a/../b/data.csv"]}))
            .is_err());
        w.save_leaf(
            "a",
            &json!({"evidence":paths,"rawIndex":true,"verdict":"support"}),
        )?;
        let leaf = w.overview()?["leaves"]["a"].clone();
        assert_eq!(leaf["evidence"].as_array().unwrap().len(), 19);
        let current =
            json!({"experiment":"a","registration":"demo","boundExperiment":"a","ceiling":3});
        let focus = w.documents(&current)?["experimentDetail"].take();
        assert_eq!(
            focus["evidenceState"]["outputs/a/0.txt"]["status"],
            "unchanged"
        );
        assert_eq!(
            focus["evidenceState"]["outputs/a/raw/data.bin"]["status"],
            "verified"
        );
        assert_eq!(focus["evidenceState"].as_object().unwrap().len(), 19);
        fs::write("outputs/a/1.txt", "replacement")?;
        fs::remove_file("outputs/a/2.txt")?;
        let filtered = w.documents(&current)?["experimentDetail"].take();
        assert_eq!(filtered["evidence"].as_array().unwrap().len(), 17);
        for path in ["outputs/a/1.txt", "outputs/a/2.txt"] {
            assert!(filtered["evidenceState"].get(path).is_none());
            assert!(!list(&filtered["evidence"]).any(|v| v == path));
            fs::write(path, "text")?;
        }
        let mut claims = vec![
            json!({"statement":"条件".repeat(700),"conditions":"","limitations":"","evidenceRefs":[]});
            25
        ];
        claims[0]["evidenceRefs"] = json!([{"file":"/outputs/b/data.csv","revision":leaf["evidenceState"]["outputs/b/data.csv"]["revision"],"locator":"坐标".repeat(180)}]);
        w.save_leaf("a",&json!({"knowledge":serde_json::to_string(&claims)?,"sourceRevision":leaf["sourceRevision"],"revision":w.data["revision"]}))?;
        assert_eq!(
            w.overview()?["leaves"]["a"]["knowledge"]["claims"]
                .as_array()
                .unwrap()
                .len(),
            25
        );
        assert!(!fs::read_to_string(".explore/index.json")?.contains("坐标"));
        w.actor = "second".into();
        assert!(w.overview()?["leaves"]["a"]["knowledge"].is_null());
        w.actor = "first".into();
        w.save_leaf("a", &json!({"included":true}))?;
        assert!(w.data["leaves"]["a"]["knowledge"].is_object());
        fs::write("outputs/b/data.csv", "changed")?;
        assert_eq!(w.overview()?["leaves"]["a"]["needsReview"], true);
        let compact = w.overview_data(true)?;
        assert_eq!(compact["leaves"]["a"]["conclusionDeferred"], true);
        assert!(
            compact["conclusions"]["a"]
                .as_str()
                .unwrap()
                .chars()
                .count()
                <= 301
        );
        let r = w.conclusion("a", &json!({}), false)?;
        assert_eq!(r["text"], long);
        assert!(w
            .conclusion("a", &json!({"content":"","revision":r["revision"]}), true)
            .is_err());
        let cleared = w.conclusion(
            "a",
            &json!({"content":"","clear":true,"revision":r["revision"]}),
            true,
        )?;
        w.conclusion(
            "a",
            &json!({"content":"new","revision":cleared["revision"]}),
            true,
        )?;
        assert_eq!(
            read(".explore/index.json")?["leaves"]["a"]["included"],
            false
        );
        w.save_leaf("a", &json!({"verdict":"pruned"}))?;
        assert!(w
            .documents(&json!({"view":"card","experiment":"a"}))
            .is_err());
        assert_eq!(
            w.documents(&json!({"view":"card","scope":"pruned","experiment":"a"}))?["conclusion"],
            "new"
        );
        let legacy = json!({"view":"card","experiment":"past","scope":"authorized"});
        assert!(w.documents(&legacy).is_err());
        assert!(w
            .save_leaf(
                "past",
                &json!({"historyVisible":true,"revision":w.data["revision"]})
            )
            .is_err());
        let old = json!({"version":"1","revision":w.data["revision"],"verdict":"refute"});
        for key in [
            "included",
            "hypothesis",
            "summary",
            "knowledge",
            "evidence",
            "rawIndex",
        ] {
            let mut mixed = old.clone();
            mixed[key] = json!(true);
            assert!(w.save_leaf("accepted", &mixed).is_err());
        }
        w.role = "read";
        assert!(w.save_leaf("accepted", &old).is_err());
        w.role = "experiment";
        w.data["versions"][0]["archived"] = json!(["past"]);
        assert!(w.save_leaf("past", &old).is_err());
        let versions = w.data["versions"].clone();
        let revised = w.save_leaf("accepted", &old)?;
        assert_eq!(revised["leaf"]["verdict"], "refute");
        assert_eq!(revised["leaf"]["included"], false);
        assert_eq!(w.data["versions"], versions);
        assert!(w.save_leaf("accepted", &old).is_err());
        assert!(w
            .documents(&json!({"view":"card","experiment":"accepted"}))
            .is_err());
        assert!(w
            .documents(&json!({"view":"card","experiment":"b","ceiling":2,"version":3}))
            .is_err());
        assert_eq!(text(&conclusion("accepted")?)?, long);
        Ok(())
    }
}
