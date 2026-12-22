use super::*;
#[path = "../../src/context_entry.rs"]
mod context_entry;
pub(crate) mod knowledge;
mod publish;
pub fn label(s: &str) -> bool {
    matches!(s, "support" | "refute" | "anomaly")
}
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
    check(p.metadata()?.len() <= 24004, "实验结论过长。")?;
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
    fn conclusion(&self, n: &str, a: &V, save: bool) -> R<V> {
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
            Ok(format!("{}:{}:{}:{token}", self.head, m.dev(), m.ino()))
        };
        if save {
            let s = field(a, "content")?
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            check(
                !s.trim().is_empty() && !s.contains('\0') && s.chars().count() <= 1500,
                "结论不能为空，且不能超过 1500 个字符。",
            )?;
            check(a["revision"] == revision()?, "结论已变化。")?;
            fs::create_dir_all(p.parent().unwrap())?;
            check(a["revision"] == revision()?, "结论已变化。")?;
            write(&p, s.as_bytes())?;
            let _ = self.activity("edit", &format!("e:{n}"), "");
        }
        Ok(
            json!({"text":text(&p)?,"revision":revision()?,"sourceStamp":stamp(&p),"path":p,"modified":modified(&p)}),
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
        let f = conclusion(n)?;
        if item["sourceStamp"] != stamp(&f) || !f.is_file() {
            let m = item.as_object_mut().unwrap();
            m.remove("summary");
            m.remove("sourceStamp");
        }
        Ok(item)
    }
    fn save_leaf(&mut self, n: &str, a: &V) -> R<V> {
        check(
            self.active.iter().any(|s| s == n) && !self.archived.iter().any(|s| s == n),
            "只能编辑当前实验。",
        )?;
        let mut leaf = self.leaf(n)?;
        let before = leaf.clone();
        let path = conclusion(n)?;
        if let Some(v) = a["verdict"].as_str().filter(|v| leaf["verdict"] != *v) {
            check(
                (matches!(v, "active" | "pruned") || label(v) && !text(&path)?.trim().is_empty())
                    && a.get("included").is_none(),
                "请填写结论，修改裁决后重新确认纳入。",
            )?;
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
                leaf["included"] == true
                    && a["sourceStamp"] == stamp(&path)
                    && !get(a, "sourceStamp").is_empty()
                    && a["sourceVerdict"] == leaf["verdict"]
                    && get(a, "sourcePurpose") == leaf["hypothesis"],
                "摘要依据已变化。",
            )?;
            leaf["summary"] = json!(clean(s, 120)?);
            leaf["sourceStamp"] = a["sourceStamp"].clone()
        }
        if let Some(s) = a.get("hypothesis") {
            leaf["hypothesis"] = json!(clean(s, 500)?);
        }
        if leaf["included"] != true || leaf["hypothesis"] != before["hypothesis"] {
            leaf.as_object_mut().unwrap().remove("summary");
            leaf.as_object_mut().unwrap().remove("sourceStamp");
        }
        if let Some(raw) = a.get("evidence") {
            let ev = if let Some(s) = raw.as_str() {
                serde_json::from_str(if s.trim().is_empty() { "[]" } else { s })?
            } else {
                raw.clone()
            };
            let paths = ev.as_array().ok_or("Invalid evidence")?;
            check(paths.len() <= 16, "关键证据最多绑定 16 个文件。")?;
            let mut bound = vec![];
            for item in paths {
                let part = item
                    .as_str()
                    .ok_or("Invalid evidence")?
                    .trim()
                    .trim_start_matches('/');
                let prefix = format!("outputs/{n}/");
                let name = if part.starts_with("outputs/") {
                    part.strip_prefix(&prefix).ok_or("证据归属不匹配。")?
                } else {
                    part
                };
                check(
                    !name.contains('\\')
                        && name.split('/').all(|p| {
                            valid(p) && !p.starts_with('~') && !p.eq_ignore_ascii_case("raw")
                        }),
                    "无效的证据路径。",
                )?;
                let full = format!("{prefix}{name}");
                check(safe(&full)?.is_file(), "证据文件已变化。")?;
                if !bound.contains(&full) {
                    bound.push(full)
                }
            }
            leaf["evidence"] = json!(bound);
        }
        if a.get("evidence").is_some() {
            knowledge::bind(n, &mut leaf)?;
        }
        knowledge::save_card(n, &mut leaf, a, &self.data["revision"])?;
        if leaf["included"] == true && !text(&path)?.trim().is_empty() {
            leaf["conclusionStamp"] = json!(stamp(&path));
        }
        if ["verdict", "hypothesis", "evidence", "knowledge"]
            .iter()
            .any(|k| leaf[*k] != before[*k])
        {
            leaf["modified"] = json!(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis());
        }
        self.data["leaves"][n] = leaf.clone();
        self.persist()?;
        let _ = self.activity("edit", &format!("e:{n}"), "");
        knowledge::project(n, &mut leaf, &text(&path).unwrap_or_default(), false);
        Ok(json!({"experiment":n,"leaf":leaf,"revision":self.data["revision"]}))
    }
    pub fn overview(&self) -> R<V> {
        if self.role == "pending" {
            return Ok(
                json!({"versions":[],"experiments":[],"archived":[],"members":{},"devices":[],"admin":self.data["admin"],"revision":"pending","accessRevision":"","goal":"","leaves":{},"conclusions":{},"running":[]}),
            );
        }
        let mut d = self.data.clone();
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
                knowledge::project(&name, &mut leaf, &content, false);
                if !content.trim().is_empty() {
                    d["conclusions"][&name] = json!(content)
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
        let cap = a["ceiling"].as_u64().unwrap_or(self.head as u64) as usize;
        let k = version(a, cap)?;
        check(
            k <= cap && cap <= self.head && (k > 0 || self.head == 0),
            "请核对对话所属主线。",
        )?;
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
        let mut focus = V::Null;
        for j in (if k == 0 { 0 } else { 1 })..=k {
            let row = if j > 0 { &d["versions"][j - 1] } else { d };
            if j > 0 {
                let basis = list(&row["basis"])
                    .filter(|n| {
                        leaves
                            .iter()
                            .any(|l| l["version"] == j - 1 && l["experiment"] == **n)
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
                if meta["verdict"] == "pruned"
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
                knowledge::project(n, &mut l, &content, false);
                if included {
                    leaves.push(context_entry::entry(j as u64, n, &l, &content));
                }
                if requested {
                    focus = json!({"experimentId":l["experimentId"],"sourceRevision":l["sourceRevision"],"knowledge":l["knowledge"],"needsReview":l["needsReview"],"experiment":n,"version":j,"purpose":l["hypothesis"],"verdict":l["verdict"],"conclusion":content,"evidence":l["evidence"]});
                }
            }
        }
        let row = &d["versions"][k.wrapping_sub(1)];
        if k > 0 {
            for name in ["mainline.md", "baseline.md", "evolution.md"] {
                if name == "baseline.md" && row["baseline"] != true
                    || name == "evolution.md" && k == 1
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
        let mut reply = json!({"contextSchema":2,"version":k,"revision":d["revision"],"current":k==self.head,"updated":get(row,"updated"),"summary":spine.last().map_or("",|s|get(s,"summary")),"manualSummary":!get(row,"summary").is_empty(),"basis":spine.last().map(|s|s["basis"].clone()).unwrap_or(json!([])),"documents":docs,"documentTimes":times,"attachments":row.get("attachments").cloned().unwrap_or(json!([])),"l0":{"goal":goal,"spine":spine,"validLeaves":leaves},"activeExperiments":active});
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
                let mut data = self.overview()?;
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
                    self.data["goal"] = json!(clean(s, 300)?);
                }
                if let Some(s) = a.get("summary") {
                    check(
                        self.head > 0 && version(a, self.head)? == self.head,
                        "只能编辑当前主线。",
                    )?;
                    self.data["versions"][self.head - 1]["summary"] = json!(clean(s, 400)?);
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
                        info["overview"] = self.overview()?;
                    }
                }
                Ok(info)
            }
            _ => Err(format!("Unknown operation {op}").into()),
        }
    }
}
