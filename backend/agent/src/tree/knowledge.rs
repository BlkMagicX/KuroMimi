//! Read-only projections of the versioned tree. Never persist from a read.
use super::*;
use sha2::{Digest, Sha256};
use std::io::Read;

pub(crate) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn identity(id: &str, n: &str) -> String {
    // Folder identity survives a controlled rename. New experiments get a fresh ID on creation.
    let meta = fs::metadata(format!("experiments/{n}")).ok();
    let key = meta
        .map(|m| format!("{}:{}:{:?}", m.dev(), m.ino(), m.created().ok()))
        .unwrap_or_else(|| n.to_owned());
    digest(format!("{id}/{key}").as_bytes())[..24].to_string()
}

pub(crate) fn file_hash(path: &str) -> R<String> {
    let path = safe(path)?;
    check(path.is_file(), "证据文件已缺失。")?;
    let before = stamp(&path);
    let mut reader = File::open(&path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    check(before == stamp(&path), "证据正在变化，请重新读取。")?;
    Ok(format!("{:x}", hasher.finalize()))
}

pub(super) fn raw(path: &str) -> bool {
    path.split('/')
        .skip(2)
        .any(|s| s.eq_ignore_ascii_case("raw"))
}

// Raw data stays outside the preview and generation pipelines. The index
// tracks filesystem identity and modification, never reads raw contents.
fn evidence_revision(path: &str) -> R<String> {
    if raw(path) {
        let p = safe(path)?;
        check(p.is_file(), "原始数据已缺失。")?;
        let m = p.metadata()?;
        Ok(digest(
            format!("{}:{}:{}:{}", stamp(&p), m.dev(), m.ctime(), m.ctime_nsec()).as_bytes(),
        ))
    } else {
        file_hash(path)
    }
}

fn relative(n: &str, path: &str) -> R<String> {
    let (owner, file) = path
        .strip_prefix("outputs/")
        .and_then(|v| v.split_once('/'))
        .ok_or("证据归属不符。")?;
    check(
        valid(owner) && file.split('/').all(valid),
        "无效的证据路径。",
    )?;
    // A leading slash is reserved for an explicitly qualified cross-reference.
    // Never pass this key to the filesystem.
    Ok(if owner == n {
        file.to_owned()
    } else {
        format!("/{path}")
    })
}
fn resolve(n: &str, key: &str) -> String {
    if key.starts_with("/outputs/") {
        key[1..].to_owned()
    } else {
        format!("outputs/{n}/{key}")
    }
}

pub(super) fn bind(w: &Workspace, n: &str, leaf: &mut V) -> R<()> {
    let mut files = json!({});
    for path in list(&leaf["evidence"]).filter_map(V::as_str) {
        let rel = relative(n, path)?;
        let id = digest(format!("{}/{}", get(leaf, "experimentId"), rel).as_bytes());
        let owner = path.split('/').nth(1).ok_or("无效的证据路径。")?;
        files[rel] = json!({"ownerId":identity(&w.id,owner),"id":id,"revision":evidence_revision(path)?,"stamp":stamp(Path::new(path))});
    }
    leaf["evidenceIndex"] = files;
    Ok(())
}

fn available(w: &Workspace, n: &str, path: &str, record: &V) -> bool {
    let Some(owner) = path.split('/').nth(1) else {
        return false;
    };
    if owner == n {
        return true;
    }
    let version = w.past.get(&fold(n)).copied().unwrap_or(w.head);
    w.past.get(&fold(owner)).copied().unwrap_or(w.head) == version
        && w.edition_members(version).contains(&owner)
        && !list(&w.data["versions"][version.wrapping_sub(1)]["archived"]).any(|v| v == owner)
        && w.data["leaves"][owner]["included"] == true
        && w.data["leaves"][owner]["verdict"] != "pruned"
        && safe(format!("experiments/{owner}")).is_ok_and(|p| p.is_dir())
        && record["ownerId"] == identity(&w.id, owner)
        && conclusion(owner)
            .and_then(|p| text(&p))
            .is_ok_and(|v| !v.trim().is_empty())
}

pub(super) fn states(w: &Workspace, n: &str, leaf: &V, verify: bool) -> V {
    let mut out = json!({});
    for path in list(&leaf["evidence"]).filter_map(V::as_str) {
        let Ok(rel) = relative(n, path) else { continue };
        let record = &leaf["evidenceIndex"][rel];
        let status = if !available(w, n, path, record) {
            "unavailable"
        } else if !safe(path).is_ok_and(|p| p.is_file()) {
            "missing"
        } else if record.is_null() {
            "unverified"
        } else if raw(path) || verify || record["stamp"] != stamp(Path::new(path)) {
            match evidence_revision(path) {
                Ok(hash) if record["revision"] == hash => "verified",
                Ok(_) => "changed",
                Err(_) => "unverified",
            }
        } else {
            "unchanged"
        };
        out[path] = json!({"status":status,"revision":record["revision"],"id":record["id"]});
    }
    out
}

pub(super) fn save_card(w: &Workspace, n: &str, leaf: &mut V, a: &V, revision: &V) -> R<()> {
    let Some(raw) = a["knowledge"].as_str() else {
        return Ok(());
    };
    let source = text(&conclusion(n)?)?;
    check(
        !source.trim().is_empty()
            && a["revision"] == *revision
            && a["sourceRevision"] == digest(source.as_bytes()),
        "结论或版本已变化，请重新打开知识卡。",
    )?;
    let input: Vec<V> = serde_json::from_str(raw)?;
    check(raw.len() <= TEXT_BYTES, "知识卡超过单次传输预算。")?;
    let mut claims = vec![];
    let mut verified = HashMap::new();
    for row in input {
        let statement = clean(&row["statement"], TEXT_BYTES)?;
        check(!statement.is_empty(), "请填写核心结论。")?;
        let conditions = clean(&row["conditions"], TEXT_BYTES)?;
        let limitations = clean(&row["limitations"], TEXT_BYTES)?;
        let mut refs = vec![];
        for r in list(&row["evidenceRefs"]) {
            let file = clean(&r["file"], TEXT_BYTES)?;
            let path = resolve(n, &file);
            check(
                list(&leaf["evidence"]).any(|p| p == &path)
                    && available(w, n, &path, &leaf["evidenceIndex"][&file])
                    && leaf["evidenceIndex"][&file]["revision"] == r["revision"],
                "只可引用已绑定的证据。",
            )?;
            if !verified.contains_key(&path) {
                verified.insert(path.clone(), evidence_revision(&path)?);
            }
            let revision = &verified[&path];
            check(
                r["revision"] == revision.as_str(),
                "证据版本已变化，请重新绑定并复核。",
            )?;
            refs.push(json!({"file":file,"locator":clean(&r["locator"], TEXT_BYTES)?,"revision":revision}));
        }
        let mut item = json!({"statement":statement,"conditions":conditions,"limitations":limitations,"evidenceRefs":refs});
        item["claimId"] = json!(digest(item.to_string().as_bytes()));
        claims.push(item)
    }
    let mut card = json!({"claims":claims,"sourceRevision":a["sourceRevision"],"purpose":leaf["hypothesis"],"verdict":leaf["verdict"]});
    card["revision"] = json!(digest(card.to_string().as_bytes()));
    leaf["knowledge"] = card;
    Ok(())
}

pub(super) fn project(w: &Workspace, n: &str, leaf: &mut V, content: &str, verify: bool) {
    let source = digest(content.as_bytes());
    let files = states(w, n, leaf, verify);
    leaf["sourceRevision"] = json!(source);
    if let Some(card) = leaf.get("knowledge") {
        let valid = card["sourceRevision"] == source
            && card["purpose"] == leaf["hypothesis"]
            && card["verdict"] == leaf["verdict"]
            && list(&card["claims"]).all(|claim| {
                list(&claim["evidenceRefs"]).all(|r| {
                    let path = resolve(n, get(r, "file"));
                    matches!(get(&files[&path], "status"), "verified" | "unchanged")
                        && files[&path]["revision"] == r["revision"]
                })
            });
        if !valid {
            leaf["knowledge"] = V::Null;
            leaf["needsReview"] = json!(true);
        }
    }
    leaf["evidenceState"] = files;
}

impl Workspace {
    fn history_preference(&self, n: &str, k: usize) -> PathBuf {
        let key = digest(json!([self.id, self.actor, k, n]).to_string().as_bytes());
        self.acl_dir.join(format!("history-{key}.grant"))
    }

    fn history_scope(&self, n: &str) -> R<V> {
        let p = conclusion(n)?;
        Ok(json!({"head":self.head,"source":stamp(&p),"id":identity(&self.id,n)}))
    }

    pub(super) fn history_visible(&self, n: &str, k: usize) -> bool {
        if k >= self.head {
            return false;
        }
        let Ok(grant) = read(self.history_preference(n, k)) else {
            return false;
        };
        self.history_scope(n).is_ok_and(|scope| scope == grant)
    }

    pub(super) fn set_history_visibility(&self, n: &str, grant: bool, a: &V) -> R<V> {
        let k = *self.past.get(&fold(n)).ok_or("请选择历史实验。")?;
        let row = &self.data["versions"][k - 1];
        check(
            matches!(self.role, "experiment" | "full")
                && self.edition_members(k).contains(&n)
                && a["revision"] == self.data["revision"]
                && !list(&row["archived"]).any(|x| x == n)
                && self.data["leaves"][n]["included"] != true,
            "历史实验归属或状态已变化。",
        )?;
        let file = self.history_preference(n, k);
        if grant {
            let scope = self.history_scope(n)?;
            check(
                a["sourceRevision"] == digest(text(&conclusion(n)?)?.as_bytes()),
                "结论已变化，请重新核对。",
            )?;
            write(&file, &serde_json::to_vec(&scope)?)?;
        } else if file.try_exists()? {
            fs::remove_file(file)?;
        }
        Ok(json!({"experiment":n,"revision":self.data["revision"],"historyVisible":grant}))
    }

    pub(super) fn knowledge(&self, a: &V, k: usize, cap: usize) -> R<V> {
        let view = field(a, "view")?;
        check(self.role != "pending", "尚未获准访问。")?;
        if view == "section" {
            let name = field(a, "document")?;
            check(
                k > 0 && matches!(name, "mainline.md" | "baseline.md" | "evolution.md"),
                "未知主线文档。",
            )?;
            check(
                (name != "baseline.md" || self.data["versions"][k - 1]["baseline"] == true)
                    && (name != "evolution.md"
                        || k > 1
                        || self.data["versions"][k - 1]["evolution"] == true),
                "该版未发布此文档。",
            )?;
            let path = safe(format!(".explore/{k}/{name}"))?;
            let text = fs::read_to_string(path)?;
            let text = text.trim_start_matches('\u{feff}');
            let hash = digest(text.as_bytes());
            let start = a["start"].as_u64().unwrap_or(1) as usize;
            let lines = a["lines"].as_u64().unwrap_or(200).min(2000) as usize;
            check(
                start > 0
                    && (get(a, "expectedRevision").is_empty() || a["expectedRevision"] == hash),
                "文档已变化，请刷新。",
            )?;
            let part = text
                .split_inclusive('\n')
                .skip(start - 1)
                .take(lines)
                .collect::<String>();
            return Ok(
                json!({"view":view,"version":k,"document":name,"revision":hash,"start":start,"lines":part.lines().count(),"text":part,"more":text.lines().nth(start-1+lines).is_some()}),
            );
        }
        check(matches!(view, "catalog" | "card"), "未知知识查询。")?;
        if view == "card" {
            check(!get(a, "experiment").is_empty(), "请指定实验。")?;
        }
        let query = fold(get(a, "query").trim());
        let mut items = vec![];
        let wanted = get(a, "experiment");
        let mut state = Sha256::new();
        state.update(
            json!([
                self.id,
                k,
                cap,
                self.role,
                a["query"],
                a["scope"],
                a["verdict"],
                a["fileType"],
                wanted
            ])
            .to_string(),
        );
        for j in (if k == 0 { 0 } else { 1 })..=k {
            let row = &self.data["versions"][j.wrapping_sub(1)];
            for n in self.edition_members(j) {
                if !wanted.is_empty() && wanted != n {
                    continue;
                }
                if !valid(n)
                    || self.archived.iter().any(|s| s == n)
                    || list(&row["archived"]).any(|x| x == n)
                {
                    continue;
                }
                let meta = &self.data["leaves"][n];
                let explicit = match get(a, "scope") {
                    "pruned" => j == cap && meta["verdict"] == "pruned",
                    "authorized" => {
                        cap == self.head
                            && j < cap
                            && meta["included"] != true
                            && self.history_visible(n, j)
                    }
                    _ => false,
                };
                let peer = j == cap
                    && meta["verdict"] != "pruned"
                    && (view == "card" || a["scope"] == "peers");
                if matches!(get(a, "scope"), "pruned" | "authorized") && !explicit {
                    continue;
                }
                if !explicit && !peer && (meta["verdict"] == "pruned" || meta["included"] != true) {
                    continue;
                }
                if !safe(format!("experiments/{n}"))?.is_dir() {
                    continue;
                }
                let path = conclusion(n)?;
                let mut leaf = self.leaf(n)?;
                let included = leaf["included"] == true
                    && (leaf["conclusionStamp"] == stamp(&path) && path.is_file()
                        || !text(&path).unwrap_or_default().trim().is_empty());
                if !included && !peer && !explicit {
                    continue;
                }
                if view == "card" {
                    check(!wanted.is_empty(), "请指定实验。")?;
                    let content = text(&path)?;
                    project(self, n, &mut leaf, &content, true);
                    let mut card = json!({"view":"card","experiment":n,"version":j,"experimentId":leaf["experimentId"],"included":included,"purpose":leaf["hypothesis"],"verdict":leaf["verdict"],"conclusion":content,"knowledge":leaf["knowledge"],"needsReview":leaf["needsReview"],"evidence":leaf["evidenceState"],"sourceRevision":leaf["sourceRevision"]});
                    card["revision"] = json!(digest(card.to_string().as_bytes()));
                    return Ok(card);
                }
                if a["scope"] == "peers" && (included || j != cap) {
                    continue;
                }
                if a["verdict"].is_string() && a["verdict"] != leaf["verdict"] {
                    continue;
                }
                let ext = fold(get(a, "fileType").trim_start_matches('.'));
                let files = list(&leaf["evidence"])
                    .filter_map(V::as_str)
                    .collect::<Vec<_>>();
                if !ext.is_empty() && !files.iter().any(|p| fold(p).ends_with(&format!(".{ext}"))) {
                    continue;
                }
                let key = fold(n);
                let rank = if query.is_empty() {
                    4
                } else if query == key
                    || leaf["experimentId"] == query
                    || files.iter().any(|p| fold(p) == query)
                {
                    0
                } else if key.contains(&query) {
                    1
                } else if files.iter().any(|p| fold(p).contains(&query)) {
                    2
                } else if (included || explicit)
                    && ["hypothesis", "summary"]
                        .iter()
                        .any(|f| fold(get(&leaf, f)).contains(&query))
                {
                    3
                } else {
                    continue;
                };
                let item = json!({"version":j,"experiment":n,"experimentId":leaf["experimentId"],"verdict":leaf["verdict"],"included":included,"match":(["exact","name","path","knowledge","browse"][rank])});
                state.update(item.to_string());
                state.update(get(&self.data, "revision"));
                state.update(stamp(&path));
                items.push((rank, std::cmp::Reverse(j), n.to_owned(), item));
            }
        }
        check(view == "catalog", "实验不在可见上下文内。")?;
        items.sort_by(|a, b| (&a.0, &a.1, &a.2).cmp(&(&b.0, &b.1, &b.2)));
        let revision = format!("{:x}", state.finalize());
        let offset = if let Some(raw) = a["cursor"].as_str() {
            let (r, i) = raw.split_once('.').ok_or("无效游标。")?;
            check(r == revision, "目录已变化，请从第一页重新查询。")?;
            i.parse::<usize>()?
        } else {
            0
        };
        let total = items.len();
        check(offset <= total, "请刷新目录。")?;
        let entries = items
            .into_iter()
            .skip(offset)
            .take(20)
            .map(|r| r.3)
            .collect::<Vec<_>>();
        let end = offset + entries.len();
        Ok(
            json!({"view":"catalog","version":k,"revision":revision,"total":total,"entries":entries,"next":(end<total).then(|| format!("{revision}.{end}"))}),
        )
    }
}
